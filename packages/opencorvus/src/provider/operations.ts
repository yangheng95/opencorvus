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

async function scopedModel(providerID: string, modelID: string, scope: ProviderOperationScope, config: Config.Info) {
  return scope.global
    ? Provider.getModelGlobal(providerID, modelID, config)
    : Provider.getModel(providerID, modelID, { config })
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
  const savedAuth = input.providerID ? await Auth.get(input.providerID) : undefined
  const savedKey = savedAuth?.type === "api" ? savedAuth.key.trim() : ""
  const requestedApi = normalizeApiBaseURL(input.api)
  if (!requestedApi) {
    return {
      status: 400,
      body: { ok: false, models: [], count: 0, error: "API URL must be an absolute http:// or https:// URL." },
    }
  }
  if (!explicitKey && savedKey) {
    const config = await scope.config()
    const projection = input.providerID
      ? await Provider.operationProjection(input.providerID, { config, global: scope.global, discovery: true })
      : undefined
    if (projection?.code) {
      return { status: 400, body: { ok: false, models: [], count: 0, error: projection.message } }
    }
    const provider = projection?.provider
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
  const apiKey = explicitKey || savedKey
  const protocol = input.npm?.trim()
  const requestHeaders: Record<string, string> = {}
  if (protocol === "@ai-sdk/anthropic") {
    requestHeaders["anthropic-version"] = "2023-06-01"
    if (apiKey) requestHeaders["x-api-key"] = apiKey
  } else if (protocol === "@ai-sdk/google") {
    if (apiKey) requestHeaders["x-goog-api-key"] = apiKey
  } else if (apiKey) {
    requestHeaders["Authorization"] = `Bearer ${apiKey}`
  }

  try {
    const response = await fetch(modelsURL, {
      headers: Object.keys(requestHeaders).length > 0 ? requestHeaders : undefined,
      signal: operationSignal(scope.signal, 15_000),
    })
    const text = await response.text()
    scope.signal?.throwIfAborted()
    if (!response.ok) {
      return {
        status: 200,
        body: {
          ok: false,
          models: [],
          count: 0,
          error: `GET ${modelsURL} returned HTTP ${response.status}: ${text || response.statusText}`,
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
      : protocol === "@ai-sdk/google" && Array.isArray(payload.models)
        ? payload.models
        : undefined
    if (!rawItems) {
      return {
        status: 200,
        body: {
          ok: false,
          models: [],
          count: 0,
          error:
            protocol === "@ai-sdk/google"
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
            if (protocol === "@ai-sdk/google" && typeof record.name === "string" && record.name.trim()) {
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
      body: { ok: false, models: [], count: 0, error: `GET ${modelsURL} failed: ${message}` },
    }
  }
}

export async function testProviderConnection(
  providerID: string,
  modelID: string | undefined,
  scope: ProviderOperationScope,
): Promise<ProviderOperationResult<ProviderConnectionTestResult>> {
  scope.signal?.throwIfAborted()
  const config = await scope.config()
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
        message: result.message,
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
    const model = await scopedModel(providerID, selectedModelID, scope, config)
    const language = ProviderLLM.wrapModel(await scopedLanguage(model, scope, config), model)
    const auth = await Auth.get(providerID)
    const isCodexOauth = providerID === "openai" && auth?.type === "oauth" && !isChatGptTokenSharingCredential(auth)
    scope.signal?.throwIfAborted()
    const stream = streamText({
      model: language,
      usagePurpose: "provider-connectivity",
      ...(isCodexOauth ? {} : { maxOutputTokens: 64 }),
      abortSignal: operationSignal(scope.signal, 30_000),
      messages: [{ role: "user", content: "Reply with OK." }],
      ...(isCodexOauth && {
        providerOptions: { openai: { store: false, instructions: "You are a coding assistant. Reply concisely." } },
      }),
    })
    const streamErrors: string[] = []
    for await (const part of stream.stream) {
      if (part.type === "text-delta") output += part.text
      if (part.type === "error") {
        const error = part.error
        streamErrors.push(
          ProviderError.redactSensitiveProviderText(error instanceof Error ? error.message : String(error)),
        )
      }
    }
    scope.signal?.throwIfAborted()
    if (streamErrors.length > 0) {
      return {
        status: 200,
        body: {
          ok: false,
          status: "error",
          code: "request_failed",
          providerID,
          modelID: selectedModelID,
          message: streamErrors.join("; "),
          output,
        },
      }
    }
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
