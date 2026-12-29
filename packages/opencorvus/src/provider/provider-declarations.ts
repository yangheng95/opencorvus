import { ProviderError } from "./error"
import z from "zod"
import { resolveProtocol, ProviderProtocolError } from "./protocol-resolver"
import { Config } from "../config/config"
import { mapValues } from "remeda"
import { type LanguageModel } from "ai"
import { Log } from "../util/log"
import { ModelsDev } from "./models"
import { NamedError } from "@opencorvus-ai/util/error"
import { ProviderInfoSchema, ProviderModelSchema, type ProviderInfo, type ProviderModel } from "./model-schema"
import { ProviderTransform } from "./transform"
import { type CredentialSource, type CustomModelID } from "./vendor"
import { InvalidModelReferenceError as ProviderInvalidModelReferenceError } from "./model-ref"
import { PluginHookError } from "@/plugin/host/hook-lifetime"
import { CanonicalCache } from "@/util/canonical-cache"

export const log = Log.create({ service: "provider" })

export type LanguageModelProvider = {
  languageModel(modelId: string): LanguageModel
}

export const Model = ProviderModelSchema
export type Model = ProviderModel

function sourceModelStatus(provider: ModelsDev.ProviderSnapshot, model: ModelsDev.ModelSnapshot): Model["status"] {
  if (model.status === "deprecated") {
    throw new Error(`Deprecated source model ${provider.id}/${model.id} cannot be published`)
  }
  return model.status ?? "active"
}

function sanitizePublicOptions(options: Record<string, unknown>): Record<string, unknown> {
  const publicOptions = Object.fromEntries(
    Object.entries(options).filter(
      ([key, value]) =>
        typeof value !== "function" && !ProviderError.isStructuredCredentialField(key) && key !== "credentialProvider",
    ),
  )
  return ProviderError.redactSensitiveProviderValue(publicOptions) as Record<string, unknown>
}

export function publicModel(model: ProviderModel): ProviderModel {
  return {
    ...model,
    options: sanitizePublicOptions(model.options),
    api: { ...model.api, url: model.api.url && ProviderError.redactSensitiveProviderURL(model.api.url) },
    headers: ProviderError.redactSensitiveProviderValue(model.headers, "headers") as ProviderModel["headers"],
    variants: ProviderError.redactSensitiveProviderValue(model.variants) as ProviderModel["variants"],
  }
}

/** Only the connection-presence fact crosses the public catalog boundary. */
export function publicProvider(info: ProviderInfo): ProviderInfo {
  const { key: _key, options, models, ...publicInfo } = info
  return {
    ...publicInfo,
    options: sanitizePublicOptions(options) as ProviderInfo["options"],
    models: mapValues(models, publicModel),
  }
}

export const Info = ProviderInfoSchema
export type Info = ProviderInfo

export const LoadIssue = z
  .object({
    phase: z.string(),
    code: z
      .enum([
        "PROVIDER_PROTOCOL_UNSUPPORTED",
        "PROVIDER_PROTOCOL_AUTH_CONFLICT",
        "PLUGIN_HOOK_TIMEOUT",
        "PLUGIN_HOOK_CANCELLED",
      ])
      .optional(),
    providerID: z.string().optional(),
    modelID: z.string().optional(),
    message: z.string(),
  })
  .strict()
export type LoadIssue = z.infer<typeof LoadIssue>

export function loadIssue(phase: string, error: unknown, providerID?: string, modelID?: string): LoadIssue {
  const code =
    error instanceof ProviderProtocolError
      ? error.code
      : error instanceof PluginHookError
        ? error.code
        : undefined
  const issue = {
    phase,
    ...(providerID ? { providerID } : {}),
    ...(modelID ? { modelID } : {}),
    ...(code ? { code } : {}),
    message: ProviderError.redactSensitiveProviderText(error instanceof Error ? error.message : String(error)),
  }
  log.error("provider load phase failed", issue)
  return issue
}

export function dedupeLoadIssues(issues: LoadIssue[]): LoadIssue[] {
  const seen = new Set<string>()
  const deduped: LoadIssue[] = []
  for (const issue of issues) {
    const key = `${issue.phase}\0${issue.providerID ?? ""}\0${issue.modelID ?? ""}\0${issue.message}`
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(issue)
  }
  return deduped
}

export function mergeModelCost(
  existing: Model["cost"] | undefined,
  configured: Partial<NonNullable<ModelsDev.ModelSnapshot["cost"]>> | undefined,
): Model["cost"] {
  const tier = configured?.context_over_200k
  const cacheReadAvailable =
    configured?.cache_read !== undefined
      ? true
      : existing?.cacheReadAvailable ?? (configured !== undefined ? false : undefined)
  const cacheWriteAvailable =
    configured?.cache_write !== undefined
      ? true
      : existing?.cacheWriteAvailable ?? (configured !== undefined ? false : undefined)
  return {
    available: configured !== undefined || existing?.available === true,
    input: configured?.input ?? existing?.input ?? 0,
    output: configured?.output ?? existing?.output ?? 0,
    reasoning: configured?.reasoning ?? existing?.reasoning,
    cache: {
      read: configured?.cache_read ?? existing?.cache.read ?? 0,
      write: configured?.cache_write ?? existing?.cache.write ?? 0,
    },
    ...(cacheReadAvailable !== undefined ? { cacheReadAvailable } : {}),
    ...(cacheWriteAvailable !== undefined ? { cacheWriteAvailable } : {}),
    experimentalOver200K: tier
      ? {
          input: tier.input,
          output: tier.output,
          reasoning: tier.reasoning ?? existing?.experimentalOver200K?.reasoning,
          cache: { read: tier.cache_read ?? 0, write: tier.cache_write ?? 0 },
          cacheReadAvailable: tier.cache_read !== undefined,
          cacheWriteAvailable: tier.cache_write !== undefined,
        }
      : existing?.experimentalOver200K,
  }
}

function fromModelsDevModel(provider: ModelsDev.ProviderSnapshot, model: ModelsDev.ModelSnapshot): Model {
  const m: Model = {
    id: model.id,
    providerID: provider.id,
    name: model.name,
    family: model.family,
    api: {
      id: model.id,
      url: model.provider?.api ?? provider.api,
      ...resolveProtocol({
        providerID: provider.id,
        modelID: model.id,
        npm: model.provider?.npm ?? provider.npm,
        catalogProtocol: model.provider?.protocol ?? provider.protocol,
      }),
    },
    status: sourceModelStatus(provider, model),
    headers: { ...model.headers },
    options: structuredClone(model.options ?? {}),
    cost: mergeModelCost(undefined, model.cost),
    limit: {
      context: model.limit.context,
      input: model.limit.input,
      output: model.limit.output,
    },
    capabilities: {
      temperature: model.temperature,
      reasoning: model.reasoning,
      attachment: model.attachment,
      toolcall: model.tool_call,
      input: {
        text: model.modalities?.input?.includes("text") ?? false,
        audio: model.modalities?.input?.includes("audio") ?? false,
        image: model.modalities?.input?.includes("image") ?? false,
        video: model.modalities?.input?.includes("video") ?? false,
        pdf: model.modalities?.input?.includes("pdf") ?? false,
      },
      output: {
        text: model.modalities?.output?.includes("text") ?? false,
        audio: model.modalities?.output?.includes("audio") ?? false,
        image: model.modalities?.output?.includes("image") ?? false,
        video: model.modalities?.output?.includes("video") ?? false,
        pdf: model.modalities?.output?.includes("pdf") ?? false,
      },
      interleaved: typeof model.interleaved === "object" ? { ...model.interleaved } : (model.interleaved ?? false),
    },
    release_date: model.release_date,
    variants: {},
  }

  m.variants = mapValues(ProviderTransform.variants(m), (v) => v)

  return m
}

function fromModelsDevModels(provider: ModelsDev.ProviderSnapshot): Info["models"] {
  return Object.fromEntries(
    Object.entries(provider.models)
      .filter(([, model]) => model.status !== "deprecated")
      .map(([id, model]) => [id, fromModelsDevModel(provider, model)]),
  )
}

export function fromModelsDevProvider(provider: ModelsDev.ProviderSnapshot): Info {
  return {
    id: provider.id,
    source: "custom",
    name: provider.name,
    env: [...(provider.env ?? [])],
    options: {},
    models: fromModelsDevModels(provider),
  }
}

export function fromCatalogSnapshot(provider: ModelsDev.ProviderSnapshot): Info {
  const result = fromModelsDevProvider({ ...provider, models: {} })
  let initialized = false
  let models: Info["models"]
  Object.defineProperty(result, "models", {
    enumerable: true,
    configurable: true,
    get: () => {
      if (!initialized) {
        models = fromModelsDevModels(provider)
        initialized = true
      }
      return models
    },
    set: (value: Info["models"]) => {
      if (Object.isFrozen(result)) throw new TypeError("Cannot assign to read only Provider.models")
      models = value
      initialized = true
    },
  })
  return result
}

export type ProviderState = {
  credentialSources: Record<string, CredentialSource>
  config: Config.Info
  models: Map<string, LanguageModel>
  providers: { [providerID: string]: Info }
  database: { [providerID: string]: Info }
  issues: LoadIssue[]
  sdk: CanonicalCache<LanguageModelProvider>
  modelIDs: {
    [providerID: string]: CustomModelID
  }
}

function hasRunnableModels(provider: Info | undefined): provider is Info {
  return provider !== undefined && Object.keys(provider.models).length > 0
}

export function runnableProvider(state: Pick<ProviderState, "providers">, providerID: string): Info | undefined {
  const provider = state.providers[providerID]
  return hasRunnableModels(provider) ? provider : undefined
}

export function runnableProviders(state: Pick<ProviderState, "providers">): Record<string, Info> {
  return Object.fromEntries(Object.entries(state.providers).filter(([, provider]) => hasRunnableModels(provider)))
}

export function selectedAPIKey(options: Record<string, unknown>, key: string | undefined): string | undefined {
  return typeof options["apiKey"] === "string" ? options["apiKey"] : typeof key === "string" ? key : undefined
}

export const InvalidModelReferenceError = ProviderInvalidModelReferenceError

export const ModelNotFoundError = NamedError.create(
  "ProviderModelNotFoundError",
  z.object({
    providerID: z.string(),
    modelID: z.string(),
    suggestions: z.array(z.string()).optional(),
  }),
)

// Provider.MissingModelConfigError removed with defaultModel() (spec §13.2,
// rule 8). The single MissingModelConfigError lives in config/model-resolution-error.ts;
// its NamedError name string is unchanged so name-based handling still works.

export const InitError = NamedError.create(
  "ProviderInitError",
  z.object({
    providerID: z.string(),
  }),
)
