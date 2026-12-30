import { resolveProtocol, protocolSupportedBySdk, ProviderProtocolError } from "./protocol-resolver"
import { LanguageProtocol } from "./protocol"
import { Config } from "../config/config"
import { mapValues, mergeDeep, omit, pickBy } from "remeda"
import { type LanguageModel } from "ai"
import { ModelsDev } from "./models"
import { Auth } from "../auth"
import { Env } from "../env"
import { createInstanceState } from "../project/instance-state"
import { Flag } from "../flag/flag"
import { iife } from "@/util/iife"
import { entries } from "@/util/object"
import { ProviderTransform } from "./transform"
import { CUSTOM_LOADERS, type CredentialSource, type CustomModelID } from "./vendor"
import { loadBaseURL } from "./provider-fetch"
import { Plugin } from "../plugin"
import { dashscopeKey } from "./dashscope"
import { canonicalDigestSource, containsRuntimeCapability } from "@/util/canonical-digest"
import { CanonicalCache } from "@/util/canonical-cache"
import {
  Model,
  Info,
  LoadIssue,
  dedupeLoadIssues,
  mergeModelCost,
  type ProviderState,
  log,
  loadIssue,
  fromCatalogSnapshot,
  type LanguageModelProvider,
} from "./provider-declarations"

function ownEntry<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

function projectPluginAPI(providerID: string, api: { id: string; npm: string; url?: string }) {
  return {
    ...api,
    ...resolveProtocol({
      providerID,
      modelID: api.id,
      npm: api.npm,
      catalogProtocol: LanguageProtocol.optional().parse("protocol" in api ? api.protocol : undefined),
    }),
  }
}

type Environment = Record<string, string | undefined>
type BuildOptions = {
  environment?: Environment
  pluginHooks?: () => Promise<Awaited<ReturnType<typeof Plugin.list>>>
  localOnly?: boolean
  configAvailable?: boolean
  excludeAuthProviderID?: string
}

async function captureInputs(environment: Environment = Env.all(), excludeAuthProviderID?: string) {
  const env = Object.freeze(Object.assign(Object.create(null) as Environment, environment))
  try {
    const auth = await Auth.snapshotWithIssues()
    if (excludeAuthProviderID && Object.hasOwn(auth.credentials, excludeAuthProviderID)) {
      const credentials = { ...auth.credentials }
      delete credentials[excludeAuthProviderID]
      return { env, auth: { ...auth, credentials } }
    }
    return { env, auth }
  } catch (error) {
    return { env, auth: undefined, error }
  }
}

type Inputs = Awaited<ReturnType<typeof captureInputs>>

export async function buildState(config: Config.Info, options: BuildOptions = {}): Promise<ProviderState> {
  const inputs = await captureInputs(options.environment, options.excludeAuthProviderID)
  return projectState(config, options, inputs)
}

function projectState(config: Config.Info, options: BuildOptions, inputs: Inputs, onExpiry?: (deadline: number) => void) {
  const credentials = inputs.auth?.credentials ?? {}
  return Auth.withCredentialProjection(credentials, () => loadState(config, options, inputs, onExpiry))
}

async function loadState(
  config: Config.Info,
  options: BuildOptions,
  { env, auth: authSnapshot, error: authError }: Inputs,
  onExpiry?: (deadline: number) => void,
): Promise<ProviderState> {
  using _ = log.time("state")
  const issues: LoadIssue[] = []
  const modelsDev = await ModelsDev.get().catch((error) => {
    issues.push(loadIssue("catalog.read", error))
    return {} as ModelsDev.CatalogSnapshot
  })
  const database: Record<string, Info> = Object.create(null)
  const failedProviderIDs = new Set<string>()
  for (const [providerID, provider] of Object.entries(modelsDev)) {
    try {
      database[providerID] = fromCatalogSnapshot(provider)
    } catch (error) {
      issues.push(loadIssue("catalog.provider", error, providerID))
    }
  }

  const disabled = new Set(config.disabled_providers ?? [])
  const enabled = config.enabled_providers ? new Set(config.enabled_providers) : null
  const savedAuth: Record<string, Auth.Info> = authSnapshot?.credentials ?? {}
  if (authSnapshot) {
    for (const invalid of authSnapshot.issues) {
      issues.push({
        phase: "auth.read",
        providerID: invalid.providerID,
        message: invalid.message,
      })
    }
  } else {
    issues.push(loadIssue("auth.read", authError))
  }
  function loaderIssue(phase: string, error: unknown, providerID?: string) {
    const failure = Auth.findReadError(error)
    issues.push(failure ? loadIssue("auth.read", failure) : loadIssue(phase, error, providerID))
  }
  const plugins = await (options.pluginHooks?.() ?? Plugin.list(config.plugin ?? [])).catch((error) => {
    // A failed generation must be retried by the next catalog read.
    loaderIssue("plugin.catalog", error)
    return []
  })

  for (const hook of plugins) {
    const projection = hook.provider
    if (!projection || disabled.has(projection.id)) continue
    if (projection.register && !Object.hasOwn(database, projection.id)) {
      try {
        const registered = projection.register()
        database[projection.id] = {
          id: registered.id,
          name: registered.name,
          source: registered.source,
          env: [...(registered.env ?? [])],
          options: { ...(registered.options ?? {}) },
          models: Object.fromEntries(
            Object.entries(registered.models ?? {}).map(([id, model]) => [
              id,
              Model.parse({
                ...model,
                api: projectPluginAPI(projection.id, model.api),
              }),
            ]),
          ),
        }
      } catch (error) {
        failedProviderIDs.add(projection.id)
        loaderIssue("plugin.models", error, projection.id)
        continue
      }
    }
    if (!projection.models || (projection.remoteModels && (options.localOnly || !isProviderAllowed(projection.id))))
      continue
    const provider = Object.hasOwn(database, projection.id) ? database[projection.id] : undefined
    if (!provider) continue
    try {
      const generations = authSnapshot?.generation.generations
      const generation = generations && Object.hasOwn(generations, projection.id) ? generations[projection.id] : undefined
      const models = await projection.models(provider, {
        auth: Object.hasOwn(savedAuth, projection.id) ? savedAuth[projection.id] : undefined,
        sourceModels:
          projection.sourceProvider && Object.hasOwn(database, projection.sourceProvider)
            ? database[projection.sourceProvider]?.models
            : undefined,
        credentialGeneration: generation === "invalid" ? undefined : generation,
      })
      provider.models = Object.fromEntries(
        Object.entries(models).map(([modelID, model]) => [
          modelID,
          {
            ...model,
            api: projectPluginAPI(projection.id, model.api),
            id: modelID,
            providerID: projection.id,
            cost: {
              ...model.cost,
              available: model.cost.available === true,
            },
          },
        ]),
      )
    } catch (error) {
      failedProviderIDs.add(projection.id)
      delete database[projection.id]
      loaderIssue("plugin.models", error, projection.id)
    }
  }

  function isProviderAllowed(providerID: string): boolean {
    if (enabled && !enabled.has(providerID)) return false
    if (disabled.has(providerID)) return false
    return true
  }

  const providers: { [providerID: string]: Info } = Object.create(null)
  const languages = new Map<string, LanguageModel>()
  const modelIDs: {
    [providerID: string]: CustomModelID
  } = Object.create(null)
  const sdk = new CanonicalCache<LanguageModelProvider>()

  log.info("init")

  const configProviders = entries((config.provider ?? {}) as NonNullable<Config.Info["provider"]>)

  function mergeProvider(providerID: string, provider: Partial<Info>) {
    if (failedProviderIDs.has(providerID)) return
    const base = ownEntry(providers, providerID) ?? ownEntry(database, providerID)
    if (base) providers[providerID] = Info.parse(mergeDeep(base, provider))
  }

  // extend database from config
  for (const [providerID, provider] of configProviders) {
    try {
      const existing = ownEntry(database, providerID)
      const existingModels: Record<string, Model> = Object.assign(Object.create(null), existing?.models ?? {})
      const parsed: Info = {
        id: providerID,
        name: provider.name ?? existing?.name ?? providerID,
        env: provider.env ?? existing?.env ?? [],
        options: mergeDeep(existing?.options ?? {}, provider.options ?? {}),
        source: "config",
        models: existingModels,
      }

      for (const [modelID, model] of entries((provider.models ?? {}) as NonNullable<Config.Provider["models"]>)) {
        try {
          const existingModel = ownEntry(parsed.models, model.id ?? modelID)
          const savedProviderAuth = ownEntry(savedAuth, providerID)
          const catalogProvider = ownEntry(modelsDev, providerID)
          if (
            providerID === "github-copilot" &&
            savedProviderAuth?.type === "oauth" &&
            !options.localOnly &&
            (!existingModel ||
              (model.provider?.protocol ?? provider.protocol ?? existingModel.api.protocol) !==
                existingModel.api.protocol)
          ) {
            throw new ProviderProtocolError(
              "PROVIDER_PROTOCOL_UNSUPPORTED",
              "Copilot account does not advertise this model endpoint",
            )
          }
          const name = iife(() => {
            if (model.name) return model.name
            if (model.id && model.id !== modelID) return modelID
            return existingModel?.name ?? modelID
          })
          const inheritedNpm = model.provider?.protocol
            ? provider.npm && protocolSupportedBySdk(provider.npm, model.provider.protocol)
              ? provider.npm
              : undefined
            : (provider.npm ??
              (provider.protocol
                ? existingModel?.api.npm && protocolSupportedBySdk(existingModel.api.npm, provider.protocol)
                  ? existingModel.api.npm
                  : catalogProvider?.npm && protocolSupportedBySdk(catalogProvider.npm, provider.protocol)
                    ? catalogProvider.npm
                    : undefined
                : (existingModel?.api.npm ?? catalogProvider?.npm)))
          const parsedModel: Model = {
            id: modelID,
            api: {
              id: model.id ?? existingModel?.api.id ?? modelID,
              ...resolveProtocol({
                providerID,
                modelID: model.id ?? modelID,
                modelProtocol: model.provider?.protocol,
                protocol: provider.protocol,
                npm: model.provider?.npm ?? inheritedNpm,
                catalogProtocol:
                  model.provider?.npm || provider.npm
                    ? undefined
                    : (existingModel?.api.protocol ?? catalogProvider?.protocol),
              }),
              url:
                providerID === "github-copilot" && savedProviderAuth?.type === "oauth"
                  ? existingModel?.api.url
                  : (model.provider?.api ?? provider?.api ?? existingModel?.api.url ?? catalogProvider?.api),
            },
            status: model.status ?? existingModel?.status ?? "active",
            name,
            providerID,
            capabilities: {
              temperature: model.temperature ?? existingModel?.capabilities.temperature ?? false,
              reasoning: model.reasoning ?? existingModel?.capabilities.reasoning ?? false,
              attachment: model.attachment ?? existingModel?.capabilities.attachment ?? false,
              toolcall: model.tool_call ?? existingModel?.capabilities.toolcall ?? true,
              input: {
                text: model.modalities?.input?.includes("text") ?? existingModel?.capabilities.input.text ?? true,
                audio: model.modalities?.input?.includes("audio") ?? existingModel?.capabilities.input.audio ?? false,
                image: model.modalities?.input?.includes("image") ?? existingModel?.capabilities.input.image ?? false,
                video: model.modalities?.input?.includes("video") ?? existingModel?.capabilities.input.video ?? false,
                pdf: model.modalities?.input?.includes("pdf") ?? existingModel?.capabilities.input.pdf ?? false,
              },
              output: {
                text: model.modalities?.output?.includes("text") ?? existingModel?.capabilities.output.text ?? true,
                audio: model.modalities?.output?.includes("audio") ?? existingModel?.capabilities.output.audio ?? false,
                image: model.modalities?.output?.includes("image") ?? existingModel?.capabilities.output.image ?? false,
                video: model.modalities?.output?.includes("video") ?? existingModel?.capabilities.output.video ?? false,
                pdf: model.modalities?.output?.includes("pdf") ?? existingModel?.capabilities.output.pdf ?? false,
              },
              interleaved: model.interleaved ?? existingModel?.capabilities.interleaved ?? false,
            },
            cost: mergeModelCost(existingModel?.cost, model.cost),
            options: mergeDeep(existingModel?.options ?? {}, model.options ?? {}),
            limit: {
              context: model.limit?.context ?? existingModel?.limit?.context ?? 0,
              input: model.limit?.input ?? existingModel?.limit?.input,
              output: model.limit?.output ?? existingModel?.limit?.output ?? 0,
            },
            headers: mergeDeep(existingModel?.headers ?? {}, model.headers ?? {}),
            family: model.family ?? existingModel?.family ?? "",
            release_date: model.release_date ?? existingModel?.release_date ?? "",
            variants: {},
          }
          const merged = mergeDeep(
            providerID === "github-copilot" && existingModel?.variants
              ? existingModel.variants
              : ProviderTransform.variants(parsedModel),
            model.variants ?? {},
          ) as Record<string, Record<string, unknown> & { disabled?: boolean }>
          parsedModel.variants = mapValues(
            pickBy(merged, (v) => !v.disabled),
            (v) => omit(v, ["disabled"]),
          )
          parsed.models[modelID] = parsedModel
        } catch (error) {
          delete parsed.models[modelID]
          issues.push(loadIssue("config.model", error, providerID, modelID))
        }
      }
      database[providerID] = parsed
    } catch (error) {
      failedProviderIDs.add(providerID)
      delete database[providerID]
      issues.push(loadIssue("config.provider", error, providerID))
    }
  }

  const credentialSources: Record<string, CredentialSource> = Object.create(null)
  // load env
  // DashScope providers share keys: try provider-specific env vars first,
  // then the shared DASHSCOPE_API_KEY.
  const dashscopeCommonKeys = ["DASHSCOPE_API_KEY"]
  for (const [providerID, provider] of entries(database)) {
    if (disabled.has(providerID)) continue
    // alibaba-cn has special embedded-key logic below
    if (providerID === "alibaba-cn" || providerID === "alibaba") continue
    const declaredKey = provider.env.find((name) => env[name]?.trim())
    const envVar = declaredKey ?? dashscopeCommonKeys.find((name) => env[name]?.trim())
    if (!envVar) continue
    const apiKey = env[envVar]?.trim()
    if (!apiKey) continue
    // A single declared key wins for both ordinary and DashScope providers.
    // Inspect projected models only when DashScope classification changes key selection.
    const requiresDashScope = !declaredKey || provider.env.length > 1
    if (requiresDashScope && !Object.values(provider.models).some((m) => m.api?.url?.includes("dashscope"))) continue
    credentialSources[providerID] = { kind: "process_env", envVar }
    provider.apiKeyConfigured = true
    mergeProvider(providerID, {
      source: "env",
      key: apiKey,
    })
  }

  // alibaba-coding-plan-cn: no embedded key. Provider is still registered
  // via the env loop above (ALIBABA_CODING_PLAN_API_KEY / DASHSCOPE_API_KEY),
  // Auth.all(), config, or surfaced via catalog() for the UI to prompt input.

  // alibaba-cn: resolve key from DASHSCOPE_API_KEY or embedded key
  if (!disabled.has("alibaba-cn")) {
    try {
      const key = await dashscopeKey(env, env, onExpiry)
      if (key) {
        if (database["alibaba-cn"]) database["alibaba-cn"].apiKeyConfigured = true
        credentialSources["alibaba-cn"] = env.DASHSCOPE_API_KEY?.trim()
          ? { kind: "process_env", envVar: "DASHSCOPE_API_KEY" }
          : { kind: "embedded" }
        mergeProvider("alibaba-cn", {
          source: "env",
          key,
        })
      }
    } catch (error) {
      failedProviderIDs.add("alibaba-cn")
      delete providers["alibaba-cn"]
      issues.push(loadIssue("provider.credential", error, "alibaba-cn"))
    }
  }

  // load apikeys
  for (const [providerID, provider] of Object.entries(savedAuth)) {
    if (disabled.has(providerID)) continue
    if (options.localOnly && (provider.type === "oauth" || provider.type === "external")) {
      credentialSources[providerID] = { kind: "saved_auth" }
      mergeProvider(providerID, { source: "custom" })
    }
    if (provider.type === "api" && provider.key.trim().length > 0) {
      credentialSources[providerID] = { kind: "saved_auth" }
      mergeProvider(providerID, {
        source: "api",
        key: provider.key,
      })
    }
  }

  for (const plugin of plugins) {
    if (!plugin.auth || options.localOnly) continue
    const providerID = plugin.auth.provider
    if (!isProviderAllowed(providerID)) continue

    try {
      if (!savedAuth[providerID]) continue
      if (!plugin.auth.loader) continue

      const pluginOptions = await plugin.auth.loader(async () => {
        const auth = await Auth.get(providerID)
        if (!auth) throw new Error(`Provider ${providerID} credential is unavailable`)
        return auth
      }, database[plugin.auth.provider])
      const opts = pluginOptions ?? {}
      if (typeof opts.apiKey === "string" || !credentialSources[providerID])
        credentialSources[providerID] = { kind: "saved_auth" }
      const patch: Partial<Info> = providers[providerID] ? { options: opts } : { source: "custom", options: opts }
      mergeProvider(providerID, patch)
    } catch (error) {
      failedProviderIDs.add(providerID)
      delete providers[providerID]
      delete modelIDs[providerID]
      loaderIssue("plugin.auth", error, providerID)
    }
  }

  if (!options.localOnly) {
    for (const [providerID, fn] of Object.entries(CUSTOM_LOADERS)) {
      if (!isProviderAllowed(providerID)) continue
      const data = database[providerID]
      if (!data) {
        log.error("Provider does not exist in model list " + providerID)
        continue
      }
      try {
        const result = await fn(data, { config, env })
        if (result && (result.autoload || providers[providerID] || config.provider?.[providerID])) {
          if (result.modelID) modelIDs[providerID] = result.modelID
          const opts = result.options ?? {}
          if (result.credentialSource) credentialSources[providerID] = result.credentialSource
          const patch: Partial<Info> = providers[providerID] ? { options: opts } : { source: "custom", options: opts }
          mergeProvider(providerID, patch)
        }
      } catch (error) {
        failedProviderIDs.add(providerID)
        delete providers[providerID]
        delete modelIDs[providerID]
        loaderIssue("provider.loader", error, providerID)
      }
    }
  }

  // load config
  for (const [providerID, provider] of configProviders) {
    if (failedProviderIDs.has(providerID)) continue
    const partial: Partial<Info> = {}
    if (provider.env) partial.env = provider.env
    if (provider.name) partial.name = provider.name
    if (provider.options) {
      const options = { ...provider.options }
      delete options.authProtocol
      if (providers[providerID]?.options.authProtocol) {
        delete options.baseURL
        delete options.apiKey
      }
      partial.options = options
    }
    if (!providers[providerID] || typeof partial.options?.apiKey === "string") {
      partial.source = "config"
    }
    if (typeof partial.options?.apiKey === "string" || !credentialSources[providerID]) {
      credentialSources[providerID] = { kind: "provider_config" }
    }
    mergeProvider(providerID, partial)
  }

  for (const [providerID, provider] of entries(providers)) {
    if (!isProviderAllowed(providerID)) {
      delete providers[providerID]
      continue
    }

    credentialSources[providerID] ??= { kind: "provider_loader" }
    const configProvider = ownEntry(config.provider, providerID)
    const savedProviderAuth = ownEntry(savedAuth, providerID)

    for (const [modelID, model] of Object.entries(provider.models)) {
      try {
        model.api.id = model.api.id ?? model.id ?? modelID
        const override = ownEntry(configProvider?.models, modelID)?.provider
        if (providerID === "google-ai-plan" && savedProviderAuth?.type !== "oauth") {
          throw new ProviderProtocolError("PROVIDER_PROTOCOL_AUTH_CONFLICT", "Google AI Ultra requires a plan grant")
        }
        const binding =
          savedProviderAuth?.type === "oauth"
            ? LanguageProtocol.optional().parse(provider.options.authProtocol)
            : undefined
        const configured = override?.protocol ?? configProvider?.protocol
        if (
          providerID === "github-copilot" &&
          savedProviderAuth?.type === "oauth" &&
          configured &&
          configured !== model.api.protocol
        ) {
          throw new ProviderProtocolError(
            "PROVIDER_PROTOCOL_UNSUPPORTED",
            "Copilot endpoint does not match the requested protocol",
          )
        }
        const effectiveNpm =
          override?.npm ??
          (override?.protocol
            ? configProvider?.npm && protocolSupportedBySdk(configProvider.npm, override.protocol)
              ? configProvider.npm
              : protocolSupportedBySdk(model.api.npm, override.protocol)
                ? model.api.npm
                : undefined
            : (configProvider?.npm ??
              (configProvider?.protocol
                ? protocolSupportedBySdk(model.api.npm, configProvider.protocol)
                  ? model.api.npm
                  : undefined
                : model.api.npm)))
        Object.assign(
          model.api,
          resolveProtocol({
            providerID,
            modelID: model.api.id,
            modelProtocol: override?.protocol,
            protocol: configProvider?.protocol,
            npm: effectiveNpm,
            authProtocol: binding,
            catalogProtocol: override?.npm || configProvider?.npm ? undefined : model.api.protocol,
          }),
        )
        const baseURL = binding
          ? provider.options.baseURL
          : providerID === "github-copilot" && savedProviderAuth?.type === "oauth"
            ? model.api.url
            : (override?.api ?? provider.options.baseURL ?? configProvider?.api ?? model.api.url)
        model.api.url = loadBaseURL(baseURL, provider.options, env)
        if (model.api.protocol === "open-responses" && !model.api.url) {
          throw new ProviderProtocolError(
            "PROVIDER_PROTOCOL_UNSUPPORTED",
            "Open Responses requires an explicit base URL",
          )
        }
        for (const key of ["supportsMultiPartToolContent", "includeUsage"] as const) {
          if (typeof provider.options[key] === "boolean") model.options[key] ??= provider.options[key]
        }
        if (modelID === "gpt-5-chat-latest" || (providerID === "openrouter" && modelID === "openai/gpt-5-chat"))
          delete provider.models[modelID]
        if (model.status === "alpha" && !Flag.OPENCORVUS_ENABLE_EXPERIMENTAL_MODELS) delete provider.models[modelID]
        if (
          (configProvider?.blacklist && configProvider.blacklist.includes(modelID)) ||
          (configProvider?.whitelist && !configProvider.whitelist.includes(modelID))
        )
          delete provider.models[modelID]

        if (!model.capabilities.reasoning) {
          model.variants = {}
          continue
        }
        if (providerID !== "github-copilot" || !model.variants || !Object.keys(model.variants).length)
          model.variants = ProviderTransform.variants(model)

        // Filter out disabled variants from config
        const configVariants = ownEntry(configProvider?.models, modelID)?.variants
        if (configVariants && model.variants) {
          const merged = mergeDeep(model.variants, configVariants) as Record<
            string,
            Record<string, unknown> & { disabled?: boolean }
          >
          model.variants = mapValues(
            pickBy(merged, (v) => !v.disabled),
            (v) => omit(v, ["disabled"]),
          )
        }
      } catch (error) {
        delete provider.models[modelID]
        issues.push(loadIssue("provider.model", error, providerID, modelID))
      }
    }

    delete provider.options.useCompletionUrls
    delete provider.options.authProtocol
    log.info("found", { providerID })
  }

  const nonemptyKey = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""
  for (const [providerID, declaration] of Object.entries(database)) {
    const configured = ownEntry(providers, providerID)
    const auth = ownEntry(savedAuth, providerID)
    const configKey = options.configAvailable === false ? undefined : ownEntry(config.provider, providerID)?.options?.apiKey
    const observedKey =
      declaration.apiKeyConfigured === true ||
      nonemptyKey(configKey) ||
      (auth?.type === "api" && nonemptyKey(auth.key)) ||
      nonemptyKey(configured?.key)
    const credentialIssue = issues.some(
      (issue) =>
        issue.providerID === providerID &&
        credentialFailurePhases.has(issue.phase),
    )
    const opaqueKey = auth?.type !== "oauth" && auth?.type !== "external" && nonemptyKey(configured?.options.apiKey)
    const unknown =
      !authSnapshot || options.configAvailable === false || credentialIssue || declaration.env.length > 1 || opaqueKey
    const apiKeyConfigured = observedKey ? true : unknown ? undefined : false
    declaration.apiKeyConfigured = apiKeyConfigured
    if (configured) configured.apiKeyConfigured = apiKeyConfigured
  }

  return {
    config,
    models: languages,
    credentialSources,
    providers,
    database,
    issues: dedupeLoadIssues(issues),
    sdk,
    modelIDs,
  }
}

type CachedProjection = {
  state: ProviderState
  names: string[]
  environmentDigest: string
  expiresAt: number
}
type StateCache = CanonicalCache<Promise<CachedProjection>>

export const scopedStates = createInstanceState(
  () => new CanonicalCache<Promise<CachedProjection>>(64),
  async (cache) => {
    cache.clear()
  },
  "provider-scoped",
)
export const globalScopedStates = new CanonicalCache<Promise<CachedProjection>>(128)
export const defaultStates = createInstanceState(
  () => new CanonicalCache<Promise<CachedProjection>>(64),
  async (cache) => {
    cache.clear()
  },
  "provider",
)

function stateCacheSource(snapshot: Config.Info, configAvailable: boolean, inputs: Inputs) {
  if (!inputs.auth || inputs.auth.issues.length || containsRuntimeCapability(snapshot)) return undefined
  let catalog: string
  try {
    catalog = ModelsDev.revision()
  } catch {
    // Preserve the normal catalog.read issue on a stat failure.
    return undefined
  }
  return canonicalDigestSource("opencorvus.provider.config-state.v5", {
    config: snapshot,
    configAvailable,
    auth: inputs.auth.generation,
    catalog,
  })
}

function environmentDigest(names: string[], env: Environment) {
  // CanonicalCache also stores exact key bytes. Never put raw environment values in its key.
  return canonicalDigestSource("opencorvus.provider.environment.v1", names.map((key) => [key, env[key] ?? null])).sha256
}

async function buildProjection(config: Config.Info, options: BuildOptions, inputs: Inputs): Promise<CachedProjection> {
  // Observe missing keys as well as present ones, including vendor-specific discovery
  // and arbitrary endpoint substitutions. Unrelated environment changes stay local.
  const reads = new Set<string>()
  const env = new Proxy(inputs.env, {
    get(target, key) {
      if (typeof key === "string") reads.add(key)
      return Reflect.get(target, key)
    },
  })
  let expiresAt = Infinity
  const state = await projectState(config, options, { ...inputs, env }, (deadline) => {
    expiresAt = Math.min(expiresAt, deadline)
  })
  const names = [...reads].sort()
  return { state, names, environmentDigest: environmentDigest(names, inputs.env), expiresAt }
}

const credentialFailurePhases = new Set(["provider.credential", "plugin.auth", "provider.loader"])
const transientFailurePhases = new Set(["auth.read", "catalog.read", "plugin.catalog", "plugin.models", ...credentialFailurePhases])

async function cachedState(
  caches: readonly StateCache[],
  snapshot: Config.Info,
  options: BuildOptions,
  readOnly: boolean,
) {
  const inputs = await captureInputs(options.environment)
  // A transient failure has no reliable generation key. Drop prior projections
  // for this scope before returning the current uncached diagnostic.
  if (!inputs.auth || inputs.auth.issues.length) {
    for (const cache of caches) cache.clear()
  }
  const source = stateCacheSource(snapshot, options.configAvailable !== false, inputs)
  if (!source) return readOnly ? undefined : projectState(snapshot, options, inputs)
  for (const cache of caches) {
    const pending = cache.get(source)
    if (!pending) continue
    const entry = await pending
    if (entry.expiresAt > Date.now() && entry.environmentDigest === environmentDigest(entry.names, inputs.env))
      return entry.state
    cache.delete(source, pending)
  }
  if (readOnly) return undefined
  const states = caches[0]!
  const next = buildProjection(snapshot, options, inputs)
  states.set(source, next)
  try {
    const entry = await next
    if (entry.state.issues.some(issue => transientFailurePhases.has(issue.phase))) states.delete(source, next)
    if (entry.expiresAt <= Date.now()) {
      states.delete(source, next)
      return projectState(snapshot, options, inputs)
    }
    return entry.state
  } catch (error) {
    states.delete(source, next)
    throw error
  }
}

export function readCachedState(caches: readonly StateCache[], snapshot: Config.Info, configAvailable: boolean) {
  const options = caches.includes(globalScopedStates) ? globalBuildOptions(configAvailable) : { configAvailable }
  return cachedState(caches, snapshot, options, true)
}

export async function stateFor(config?: Config.Info, configAvailable = true): Promise<ProviderState> {
  const isDefault = !config
  const snapshot = Config.Info.parse(config ?? (await Config.get()))
  const caches = isDefault ? [defaultStates(), scopedStates()] : [scopedStates(), defaultStates()]
  return (await cachedState(caches, snapshot, { configAvailable }, false))!
}

export function globalBuildOptions(configAvailable = true) {
  return {
    environment: process.env,
    pluginHooks: Plugin.listGlobalProviderHooks,
    configAvailable,
  }
}

export async function globalStateFor(config: Config.Info, configAvailable = true): Promise<ProviderState> {
  const snapshot = Config.Info.parse(config)
  return (await cachedState([globalScopedStates], snapshot, globalBuildOptions(configAvailable), false))!
}

export async function reset(): Promise<void> {
  await scopedStates.reset()
  await defaultStates.reset()
}

export async function resetAll(): Promise<void> {
  await scopedStates.resetAll()
  globalScopedStates.clear()
  await defaultStates.resetAll()
}
