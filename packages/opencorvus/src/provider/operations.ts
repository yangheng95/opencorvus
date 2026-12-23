import { collectLLMText, NonReplayableLLMActivityPolicy } from "../llm/activity"
import { LanguageProtocol } from "./protocol"
import { protocolSupportedBySdk, resolveProtocol } from "./protocol-resolver"
import { mergeProviderHeaders, providerCredential, resolveFetchProxy, providerFetchInit } from "./provider-fetch"
import { ProviderTransform } from "./transform"
import { streamText } from "../llm/api"
import { Auth } from "../auth"
import type { Config } from "../config/config"
import { ProviderLLM } from "./llm"
import { Provider } from "./provider"
import { ProviderError } from "./error"
import { ModelsDev } from "./models"
import { isChatGptTokenSharingCredential } from "@/plugin/openai/codex"
import z from "zod"

export type ProviderOperationScope = {
  config: () => Promise<Config.Info>
  global: boolean
  signal?: AbortSignal
  protocol?: LanguageProtocol
  npm?: string
}

function operationSignal(signal: AbortSignal | undefined, timeout: number) {
  const deadline = AbortSignal.timeout(timeout)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

export type DiscoverProviderModelsInput = {
  api: string
  apiKey?: string
  providerID?: string
  npm?: string
  protocol?: LanguageProtocol
}

export type ProviderOperationResult<T> = {
  body: T
  status: 200 | 400
}

export const ProviderConnectionTestResult = z
  .object({
    ok: z.boolean(),
    status: z.enum(["connected", "error"]),
    code: z.enum([
      "connected",
      "PROVIDER_PROTOCOL_UNSUPPORTED",
      "PROVIDER_PROTOCOL_AUTH_CONFLICT",
      "provider_unavailable",
      "catalog_unreadable",
      "provider_disabled",
      "model_not_projected",
      "credentials_missing",
      "no_models",
      "request_failed",
    ]),
    providerID: z.string(),
    modelID: z.string(),
    message: z.string(),
    output: z.string().meta({ description: "Actual generated text, including text received before a failed test." }),
  })
  .meta({ ref: "ProviderConnectionTestResult" })

export type ProviderConnectionTestResult = z.infer<typeof ProviderConnectionTestResult>

function normalizeApiBaseURL(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  try {
    const url = new URL(raw.trim())
    if (url.username || url.password) return undefined
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    url.hash = ""
    url.search = ""
    url.pathname = url.pathname.replace(/\/+$/, "") || "/"
    return url.toString()
  } catch {
    return undefined
  }
}

function providerAllowsSavedKey(
  provider: Provider.Info | undefined,
  requestedApi: string,
  discoveryEndpoint: string | undefined,
): boolean {
  if (!provider) return false
  const allowed = new Set<string>()
  const endpoint = discoveryEndpoint ? normalizeApiBaseURL(discoveryEndpoint) : undefined
  if (endpoint) allowed.add(endpoint)
  for (const model of Object.values(provider.models)) {
    const normalized = normalizeApiBaseURL(model.api.url)
    if (normalized) allowed.add(normalized)
  }
  return allowed.has(requestedApi)
}

async function scopedLanguage(model: Provider.Model, scope: ProviderOperationScope, config: Config.Info) {
  const requestContext = { origin: "agent" } as const
  return scope.global
    ? Provider.getLanguageGlobal(model, config, requestContext)
    : Provider.getLanguage(model, { config, requestContext })
}

export async function discoverProviderModels(
  input: DiscoverProviderModelsInput,
  scope: ProviderOperationScope,
): Promise<ProviderOperationResult<{ ok: boolean; models: string[]; count: number; error?: string }>> {
  scope.signal?.throwIfAborted()
  const explicitKey = input.apiKey?.trim()
  const requestedApi = normalizeApiBaseURL(input.api)
  if (!requestedApi) {
    return {
      status: 400,
      body: { ok: false, models: [], count: 0, error: "API URL must be an absolute http:// or https:// URL." },
    }
  }
  const config = await scope.config()
  const settings = input.providerID ? config.provider?.[input.providerID] : undefined
  const saved = input.providerID && !explicitKey ? await Auth.get(input.providerID) : undefined
  const projection =
    input.providerID && !explicitKey && (saved || settings)
      ? await Provider.operationProjection(input.providerID, { config, global: scope.global, discovery: true })
      : undefined
  const provider = projection?.provider
  if (projection) {
    if (projection.code) {
      return {
        status: 400,
        body: { ok: false, models: [], count: 0, error: ProviderError.redactSensitiveProviderText(projection.message) },
      }
    }
    const declaration =
      provider && input.providerID && config.provider?.[input.providerID]?.api === undefined
        ? (await ModelsDev.get())[input.providerID]
        : undefined
    const endpoint = input.providerID ? Provider.discoveryEndpoint(input.providerID, config, declaration) : undefined
    if (!providerAllowsSavedKey(provider, requestedApi, endpoint)) {
      return {
        status: 400,
        body: {
          ok: false,
          models: [],
          count: 0,
          error: "Saved provider credentials can only be used with that provider's configured API URL.",
        },
      }
    }
  }
  const modelsURL = `${requestedApi.replace(/\/+$/, "")}/models`
  try {
    const endpoint = Object.values(provider?.models ?? {}).find(
      (model) => normalizeApiBaseURL(model.api.url) === requestedApi,
    )
    const candidateProtocol = input.protocol ?? settings?.protocol
    const candidateNpm =
      input.npm?.trim() ||
      (input.protocol
        ? settings?.npm && protocolSupportedBySdk(settings.npm, input.protocol)
          ? settings.npm
          : undefined
        : (settings?.npm ??
          (candidateProtocol && !protocolSupportedBySdk(endpoint?.api.npm, candidateProtocol)
            ? undefined
            : endpoint?.api.npm)))
    const { protocol, npm } = resolveProtocol({
      providerID: input.providerID ?? "custom",
      protocol: candidateProtocol,
      npm: candidateNpm,
      catalogProtocol: input.npm ? undefined : endpoint?.api.protocol,
      authProtocol: saved?.type === "oauth" ? endpoint?.api.protocol : undefined,
      useCompletionUrls: settings?.options?.useCompletionUrls,
    })
    const { apiKey, authToken } = providerCredential(provider, explicitKey, projection?.credentialSource, {
      protocol,
      url: requestedApi,
    })
    const google = protocol === "google-gemini" || protocol === "google-interactions"
    const headers = new Headers(mergeProviderHeaders(provider?.options.headers, endpoint?.headers))
    if (protocol === "anthropic-messages") headers.set("anthropic-version", "2023-06-01")
    if (authToken) headers.set("authorization", `Bearer ${authToken}`)
    else if (apiKey) {
      if (protocol === "anthropic-messages") headers.set("x-api-key", apiKey)
      else if (google) headers.set("x-goog-api-key", apiKey)
      else if (npm === "@ai-sdk/azure") headers.set("api-key", apiKey)
      else headers.set("authorization", `Bearer ${apiKey}`)
    }
    const fetchFn: typeof fetch = provider?.options.fetch ?? fetch
    const response = await fetchFn(
      modelsURL,
      providerFetchInit(
        {
          headers,
          redirect: "error",
          signal: operationSignal(scope.signal, 15_000),
        },
        resolveFetchProxy(config),
        { origin: "agent" },
      ),
    )
    const text = await response.text()
    scope.signal?.throwIfAborted()
    if (!response.ok) {
      const safeBody = ProviderError.redactSensitiveProviderPayload(text || response.statusText)
      return {
        status: 200,
        body: {
          ok: false,
          models: [],
          count: 0,
          error: ProviderError.redactSensitiveProviderText(
            `GET ${modelsURL} returned HTTP ${response.status}: ${safeBody}`,
          ),
        },
      }
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return {
        status: 200,
        body: { ok: false, models: [], count: 0, error: `GET ${modelsURL} did not return JSON.` },
      }
    }
    const payload = json as { data?: unknown; models?: unknown }
    const rawItems = Array.isArray(payload.data)
      ? payload.data
      : google && Array.isArray(payload.models)
        ? payload.models
        : undefined
    if (!rawItems) {
      return {
        status: 200,
        body: {
          ok: false,
          models: [],
          count: 0,
          error: google
            ? `GET ${modelsURL} response must contain a models or data array.`
            : `GET ${modelsURL} response must contain a data array.`,
        },
      }
    }
    const models = Array.from(
      new Set(
        rawItems
          .map((item) => {
            if (!item || typeof item !== "object") return undefined
            const record = item as { id?: unknown; name?: unknown }
            if (typeof record.id === "string" && record.id.trim()) return record.id.trim()
            if (google && typeof record.name === "string" && record.name.trim()) {
              return record.name.trim().replace(/^models\//, "")
            }
            return undefined
          })
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    ).sort((a, b) => a.localeCompare(b))
    if (models.length === 0) {
      return {
        status: 200,
        body: { ok: false, models: [], count: 0, error: `GET ${modelsURL} returned no model ids.` },
      }
    }
    return { status: 200, body: { ok: true, models, count: models.length } }
  } catch (error) {
    scope.signal?.throwIfAborted()
    const message = error instanceof Error ? error.message : String(error)
    return {
      status: 200,
      body: {
        ok: false,
        models: [],
        count: 0,
        error: ProviderError.redactSensitiveProviderText(`GET ${modelsURL} failed: ${message}`),
      },
    }
  }
}

export async function testProviderConnection(
  providerID: string,
  modelID: string | undefined,
  scope: ProviderOperationScope,
): Promise<ProviderOperationResult<ProviderConnectionTestResult>> {
  scope.signal?.throwIfAborted()
  const snapshot = await scope.config()
  const providerConfig = snapshot.provider?.[providerID]
  const selected = modelID ? providerConfig?.models?.[modelID] : undefined
  const override = {
    ...(scope.protocol ? { protocol: scope.protocol } : {}),
    ...(scope.npm ? { npm: scope.npm } : {}),
  }
  const omitIncompatibleNpm = <T extends { npm?: string } | undefined>(
    target: T,
  ): Omit<NonNullable<T>, "npm"> & { npm?: string } => {
    const copy = { ...(target ?? {}) } as Omit<NonNullable<T>, "npm"> & { npm?: string }
    if (scope.protocol && !scope.npm && copy.npm && !protocolSupportedBySdk(copy.npm, scope.protocol)) {
      delete copy.npm
    }
    return copy
  }
  const config =
    scope.protocol || scope.npm
      ? {
          ...snapshot,
          provider: {
            ...snapshot.provider,
            [providerID]:
              modelID && selected
                ? {
                    ...providerConfig,
                    models: {
                      ...providerConfig?.models,
                      [modelID]: { ...selected, provider: { ...omitIncompatibleNpm(selected.provider), ...override } },
                    },
                  }
                : { ...omitIncompatibleNpm(providerConfig), ...override },
          },
        }
      : snapshot
  scope.signal?.throwIfAborted()
  const result = await Provider.operationProjection(providerID, { config, global: scope.global }, modelID)
  scope.signal?.throwIfAborted()
  if (result.code !== undefined) {
    return {
      status: 400,
      body: {
        ok: false,
        status: "error",
        code: result.code,
        providerID,
        modelID: modelID ?? "",
        message: ProviderError.redactSensitiveProviderText(result.message),
        output: "",
      },
    }
  }
  const provider = result.provider
  const selectedModelID = modelID ?? Provider.sort(Object.values(provider.models))[0]?.id
  if (!selectedModelID) {
    return {
      status: 400,
      body: {
        ok: false,
        status: "error",
        code: "no_models",
        providerID,
        modelID: "",
        message: "Provider has no available models.",
        output: "",
      },
    }
  }

  let output = ""
  try {
    const model = provider.models[selectedModelID]
    const language = ProviderLLM.wrapModel(await scopedLanguage(model, scope, config), model)
    const auth = await Auth.get(providerID)
    const isCodexOauth = providerID === "openai" && auth?.type === "oauth" && !isChatGptTokenSharingCredential(auth)
    scope.signal?.throwIfAborted()
    const defaults = ProviderTransform.options({
      model,
      sessionID: "provider-connectivity",
      providerOptions: provider.options,
    })
    const text = await collectLLMText({
      context: {
        sessionID: "provider-connectivity",
        provider: providerID,
        model: model.id,
        protocol: model.api.protocol,
        transport: provider.options,
      },
      external: operationSignal(scope.signal, 30_000),
      policy: NonReplayableLLMActivityPolicy,
      onTextDelta(delta) {
        output += delta
      },
      start: (run) =>
        streamText({
          model: language,
          usagePurpose: "provider-connectivity",
          ...(isCodexOauth ? {} : { maxOutputTokens: 64 }),
          abortSignal: run.signal,
          messages: [{ role: "user", content: "Reply with OK." }],
          providerOptions: ProviderTransform.providerOptions(model, {
            ...defaults,
            ...(isCodexOauth ? { instructions: "You are a coding assistant. Reply concisely." } : {}),
          }),
        }),
    })
    scope.signal?.throwIfAborted()
    if (!text.trim()) throw new Error("Provider returned an empty response.")
    return {
      status: 200,
      body: {
        ok: true,
        status: "connected",
        code: "connected",
        providerID,
        modelID: selectedModelID,
        message: "Provider is reachable.",
        output,
      },
    }
  } catch (error) {
    scope.signal?.throwIfAborted()
    const authError = Auth.findReadError(error)
    if (authError) throw authError
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined
    const message = ProviderError.redactSensitiveProviderText(
      cause?.message || (error instanceof Error ? error.message : String(error)),
    )
    return {
      status: 200,
      body: {
        ok: false,
        status: "error",
        code: "request_failed",
        providerID,
        modelID: selectedModelID,
        message,
        output,
      },
    }
  }
}
