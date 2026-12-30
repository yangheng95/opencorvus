import { APICallError } from "ai"
import { resolveLanguageRoute } from "./provider-language"
import { globalStateFor } from "./provider-state"
import { collectLLMText, NonReplayableLLMActivityPolicy } from "../llm/activity"
import { LanguageProtocol } from "./protocol"
import { protocolSupportedBySdk, resolveProtocol } from "./protocol-resolver"
import { mergeProviderHeaders, providerCredential, resolveFetchProxy, providerFetchInit } from "./provider-fetch"
import { ProviderTransform } from "./transform"
import { streamText } from "../llm/api"
import { Auth } from "../auth"
import { isIPv4 } from "node:net"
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

export const DiscoverProviderModelsInput = z
  .object({
    api: z.string().min(1).meta({ description: "Provider API base URL, usually ending in /v1" }),
    apiKey: z.string().optional().meta({ description: "Optional API key used for model discovery" }),
    providerID: z
      .string()
      .optional()
      .meta({ description: "Optional provider ID whose saved auth key may be used" }),
    protocol: LanguageProtocol.optional(),
    npm: z
      .string()
      .optional()
      .meta({
        description: "Optional AI SDK package selector (e.g. @ai-sdk/openai-compatible, @ai-sdk/anthropic)",
      }),
  })
  .strict()

export type DiscoverProviderModelsInput = z.infer<typeof DiscoverProviderModelsInput>

export const ProviderAuthMethodIndex = z
  .number()
  .int()
  .nonnegative()
  .meta({ description: "Auth method index" })

export const ProviderAuthMethodInput = z
  .object({
    method: ProviderAuthMethodIndex,
    inputs: z.record(z.string(), z.string()).optional().meta({ description: "Collected inputs" }),
  })
  .strict()

const DiscoveredProviderModelLimit = z
  .object({
    context: z.number().int().positive().optional(),
    input: z.number().int().positive().optional(),
    output: z.number().int().positive().optional(),
  })
  .strict()

const DiscoveredProviderModelMetadata = z
  .object({
    limit: DiscoveredProviderModelLimit.optional(),
  })
  .strict()

export const DiscoverProviderModelsResult = z
  .object({
    ok: z.boolean(),
    models: z.array(z.string()),
    count: z.number(),
    modelMetadata: z.record(z.string(), DiscoveredProviderModelMetadata).optional(),
    error: z.string().optional(),
  })
  .meta({ ref: "DiscoverProviderModelsResult" })

export type DiscoverProviderModelsResult = z.infer<typeof DiscoverProviderModelsResult>

export type ProviderOperationResult<T> = {
  body: T
  status: 200 | 400
}

export const ProviderConnectionTestInput = z
  .object({
    protocol: LanguageProtocol.optional(),
    npm: z.string().optional(),
    modelID: z
      .string()
      .regex(/\S/, "modelID must contain non-whitespace characters")
      .trim()
      .min(1)
      .optional(),
  })
  .strict()

export type ProviderConnectionTestInput = z.infer<typeof ProviderConnectionTestInput>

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
    statusCode: z.number().int().min(100).max(599).optional(),
    isRetryable: z.boolean().optional(),
    errorKind: z
      .enum(["quota_exceeded", "rate_limited", "auth_failed", "context_overflow", "api_error"])
      .optional(),
  })
  .meta({ ref: "ProviderConnectionTestResult" })

export type ProviderConnectionTestResult = z.infer<typeof ProviderConnectionTestResult>

function normalizeApiBaseURL(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  try {
    const url = new URL(raw.trim())
    if (url.username || url.password || url.search || url.hash) return undefined
    // Only native loopback destinations may receive plaintext discovery requests.
    // URL canonicalizes numeric address spellings before this check.
    const host = url.hostname
    const loopback = host === "localhost" || host === "[::1]" || (isIPv4(host) && host.startsWith("127."))
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return undefined
    url.pathname = url.pathname.replace(/\/+$/, "") || "/"
    return url.toString()
  } catch {
    return undefined
  }
}

function ownRecordEntry<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function extractDiscoveredModelLimit(
  record: Record<string, unknown>,
  google: boolean,
): z.infer<typeof DiscoveredProviderModelLimit> | undefined {
  const limitObj = asRecord(record.limit)
  const limitsObj = asRecord(record.limits)
  const capabilitiesLimits = asRecord(asRecord(record.capabilities)?.limits)
  const topProvider = asRecord(record.top_provider)

  const context =
    positiveInteger(record.loaded_context_length) ??
    positiveInteger(record.context_length) ??
    positiveInteger(record.max_context_length) ??
    positiveInteger(record.max_model_len) ??
    positiveInteger(record.context_window) ??
    positiveInteger(limitObj?.context) ??
    positiveInteger(limitsObj?.max_context_window_tokens) ??
    positiveInteger(capabilitiesLimits?.max_context_window_tokens) ??
    positiveInteger(topProvider?.context_length)

  const input =
    positiveInteger(record.max_input_tokens) ??
    positiveInteger(limitObj?.input) ??
    positiveInteger(limitsObj?.max_prompt_tokens) ??
    positiveInteger(capabilitiesLimits?.max_prompt_tokens) ??
    (google ? positiveInteger(record.inputTokenLimit) : undefined)

  const output =
    positiveInteger(record.max_output_tokens) ??
    positiveInteger(record.max_completion_tokens) ??
    positiveInteger(limitObj?.output) ??
    positiveInteger(limitsObj?.max_output_tokens) ??
    positiveInteger(capabilitiesLimits?.max_output_tokens) ??
    positiveInteger(topProvider?.max_completion_tokens) ??
    (google ? positiveInteger(record.outputTokenLimit) : undefined)

  if (context === undefined && input === undefined && output === undefined) return undefined
  return {
    ...(context !== undefined ? { context } : {}),
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
  }
}

export async function discoverProviderModels(
  input: DiscoverProviderModelsInput,
  scope: ProviderOperationScope,
): Promise<ProviderOperationResult<DiscoverProviderModelsResult>> {
  scope.signal?.throwIfAborted()
  const explicitKey = input.apiKey?.trim()
  const requestedApi = normalizeApiBaseURL(input.api)
  if (!requestedApi) {
    return {
      status: 400,
      body: {
        ok: false,
        models: [],
        count: 0,
        error: "API URL must use HTTPS or loopback HTTP without credentials, query string, or fragment.",
      },
    }
  }
  const config = await scope.config()
  const settings = input.providerID ? ownRecordEntry(config.provider, input.providerID) : undefined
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
      provider && input.providerID && settings?.api === undefined
        ? ownRecordEntry(await ModelsDev.get(), input.providerID)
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
    const payload =
      json !== null && typeof json === "object" && !Array.isArray(json)
        ? (json as { data?: unknown; models?: unknown })
        : undefined
    const rawItems = Array.isArray(payload?.data)
      ? payload.data
      : google && Array.isArray(payload?.models)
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
    const metadataByID = new Map<string, z.infer<typeof DiscoveredProviderModelMetadata>>()
    const ids = new Set<string>()
    for (const item of rawItems) {
      const record = asRecord(item)
      if (!record) continue
      const id =
        typeof record.id === "string" && record.id.trim()
          ? record.id.trim()
          : google && typeof record.name === "string" && record.name.trim()
            ? record.name.trim().replace(/^models\//, "")
            : undefined
      if (!id) continue
      ids.add(id)
      const limit = extractDiscoveredModelLimit(record, google)
      if (limit) {
        const previous = metadataByID.get(id)?.limit
        metadataByID.set(id, {
          limit: {
            ...limit,
            ...previous,
          },
        })
      }
    }
    const models = Array.from(ids).sort((a, b) => a.localeCompare(b))
    if (models.length === 0) {
      return {
        status: 200,
        body: { ok: false, models: [], count: 0, error: `GET ${modelsURL} returned no model ids.` },
      }
    }
    const modelMetadata =
      metadataByID.size > 0
        ? Object.fromEntries(
            models.flatMap((id) => {
              const meta = metadataByID.get(id)
              return meta ? [[id, meta] as const] : []
            }),
          )
        : undefined
    return {
      status: 200,
      body: {
        ok: true,
        models,
        count: models.length,
        ...(modelMetadata ? { modelMetadata } : {}),
      },
    }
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
  const providerConfig = ownRecordEntry(snapshot.provider, providerID)
  const selected = modelID ? ownRecordEntry(providerConfig?.models, modelID) : undefined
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
  if (scope.protocol || scope.npm) {
    const baseline = await Provider.operationProjection(providerID, { config: snapshot, global: scope.global }, modelID)
    scope.signal?.throwIfAborted()
    if (baseline.code !== undefined) {
      return {
        status: 400,
        body: {
          ok: false,
          status: "error",
          code: baseline.code,
          providerID,
          modelID: modelID ?? "",
          message: ProviderError.redactSensitiveProviderText(baseline.message),
          output: "",
        },
      }
    }
  }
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
  const selectedModelID =
    modelID ?? Provider.selectDefaultChatModel(Object.values(provider.models))?.id ?? Provider.sort(Object.values(provider.models))[0]?.id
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
    const route = await resolveLanguageRoute(provider.models[selectedModelID], {
      config, state: scope.global ? globalStateFor(config) : undefined,
    })
    const { model } = route
    const language = ProviderLLM.wrapModel(await route.language({ origin: "agent" }), model)
    const auth = await Auth.get(providerID)
    const isCodexOauth = providerID === "openai" && auth?.type === "oauth" && !isChatGptTokenSharingCredential(auth)
    scope.signal?.throwIfAborted()
    const defaults = ProviderTransform.modelOptions({
      model,
      sessionID: "provider-connectivity",
      providerOptions: route.provider.options,
    })
    const requestOptions = ProviderTransform.finalizeStreamingRequestOptions({
      model,
      config,
      outputCap: isCodexOauth ? "omit" : 64,
      options: isCodexOauth ? { ...defaults, instructions: "You are a coding assistant. Reply concisely." } : defaults,
    })
    const text = await collectLLMText({
      context: {
        sessionID: "provider-connectivity",
        provider: providerID,
        model: model.id,
        protocol: model.api.protocol,
        transport: route.provider.options,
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
          ...requestOptions,
          abortSignal: run.signal,
          messages: [{ role: "user", content: "Reply with OK." }],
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
    const apiError = APICallError.isInstance(error)
      ? error
      : cause && APICallError.isInstance(cause)
        ? cause
        : undefined
    if (apiError) {
      const parsed = ProviderError.parseAPICallError({ providerID, error: apiError })
      const quota = ProviderError.quotaExhaustedSignal({
        statusCode: apiError.statusCode,
        responseHeaders: apiError.responseHeaders,
        responseBody: apiError.responseBody,
        message: parsed.message,
      })
      const statusCode =
        typeof apiError.statusCode === "number" &&
        Number.isInteger(apiError.statusCode) &&
        apiError.statusCode >= 100 &&
        apiError.statusCode <= 599
          ? apiError.statusCode
          : undefined
      const isRetryable = parsed.type === "context_overflow" ? false : parsed.isRetryable
      const errorKind: NonNullable<ProviderConnectionTestResult["errorKind"]> =
        parsed.type === "context_overflow"
          ? "context_overflow"
          : quota
            ? "quota_exceeded"
            : statusCode === 429
              ? "rate_limited"
              : statusCode === 401 || statusCode === 403
                ? "auth_failed"
                : "api_error"
      return {
        status: 200,
        body: {
          ok: false,
          status: "error",
          code: "request_failed",
          providerID,
          modelID: selectedModelID,
          message: parsed.message,
          output,
          ...(statusCode !== undefined ? { statusCode } : {}),
          isRetryable,
          errorKind,
        },
      }
    }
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
