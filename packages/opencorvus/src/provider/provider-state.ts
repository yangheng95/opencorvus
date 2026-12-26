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

export async function buildState(
  config: Config.Info,
  options: {
    environment?: Record<string, string | undefined>
    pluginHooks?: () => Promise<Awaited<ReturnType<typeof Plugin.list>>>
    localOnly?: boolean
    configAvailable?: boolean
  } = {},
): Promise<ProviderState> {
  using _ = log.time("state")
  const issues: LoadIssue[] = []
  const modelsDev = await ModelsDev.get().catch((error) => {
    issues.push(loadIssue("catalog.read", error))
    return {} as ModelsDev.CatalogSnapshot
  })
  const database: Record<string, Info> = {}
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
  let savedAuth: Record<string, Auth.Info> = {}
  let authAvailable = true
  try {
    const authSnapshot = await Auth.snapshotWithIssues()
    savedAuth = authSnapshot.credentials
    for (const invalid of authSnapshot.issues) {
      issues.push({
        phase: "auth.read",
        providerID: invalid.providerID,
        message: invalid.message,
      })
    }
  } catch (error) {
    authAvailable = false
    issues.push(loadIssue("auth.read", error))
  }
  const plugins = await (options.pluginHooks?.() ?? Plugin.list(config.plugin ?? [])).catch((error) => {
    // A failed generation must be retried by the next catalog read.
    if (!Auth.findReadError(error)) issues.push(loadIssue("plugin.catalog", error))
    return []
  })

  for (const hook of plugins) {
    const projection = hook.provider
    if (!projection || disabled.has(projection.id)) continue
    if (projection.register && !database[projection.id]) {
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
        if (!Auth.findReadError(error)) issues.push(loadIssue("plugin.models", error, projection.id))
        continue
      }
    }
    if (!projection.models || (projection.remoteModels && (options.localOnly || !isProviderAllowed(projection.id))))
      continue
    const provider = database[projection.id]
    if (!provider) continue
    try {
      const observed = await Auth.inspect(projection.id)
      const models = await projection.models(provider, {
        auth: observed?.info,
        sourceModels: projection.sourceProvider ? database[projection.sourceProvider]?.models : undefined,
        credentialGeneration: observed?.generation,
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
      if (!Auth.findReadError(error)) issues.push(loadIssue("plugin.models", error, projection.id))
    }
  }

  function isProviderAllowed(providerID: string): boolean {
    if (enabled && !enabled.has(providerID)) return false
    if (disabled.has(providerID)) return false
    return true
  }

  const providers: { [providerID: string]: Info } = {}
  const languages = new Map<string, LanguageModel>()
  const modelIDs: {
    [providerID: string]: CustomModelID
  } = {}
  const sdk = new CanonicalCache<LanguageModelProvider>()

  log.info("init")

  const configProviders = entries((config.provider ?? {}) as NonNullable<Config.Info["provider"]>)

  function mergeProvider(providerID: string, provider: Partial<Info>) {
    if (failedProviderIDs.has(providerID)) return
    const base = providers[providerID] ?? database[providerID]
    if (base) providers[providerID] = Info.parse(mergeDeep(base, provider))
  }

  // extend database from config
  for (const [providerID, provider] of configProviders) {
    try {
      const existing = database[providerID]
      const parsed: Info = {
        id: providerID,
        name: provider.name ?? existing?.name ?? providerID,
        env: provider.env ?? existing?.env ?? [],
        options: mergeDeep(existing?.options ?? {}, provider.options ?? {}),
        source: "config",
        models: existing?.models ?? {},
      }

      for (const [modelID, model] of entries((provider.models ?? {}) as NonNullable<Config.Provider["models"]>)) {
        try {
          const existingModel = parsed.models[model.id ?? modelID]
          if (
            providerID === "github-copilot" &&
            savedAuth[providerID]?.type === "oauth" &&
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
                  : modelsDev[providerID]?.npm && protocolSupportedBySdk(modelsDev[providerID].npm, provider.protocol)
                    ? modelsDev[providerID].npm
                    : undefined
                : (existingModel?.api.npm ?? modelsDev[providerID]?.npm)))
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
                    : (existingModel?.api.protocol ?? modelsDev[providerID]?.protocol),
              }),
              url:
                providerID === "github-copilot" && savedAuth[providerID]?.type === "oauth"
                  ? existingModel?.api.url
                  : (model.provider?.api ?? provider?.api ?? existingModel?.api.url ?? modelsDev[providerID]?.api),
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
  const env = options.environment ?? Env.all()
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
      const key = await dashscopeKey(env)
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
      const auth = await Auth.get(providerID)
      if (!auth) continue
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
      if (!Auth.findReadError(error)) issues.push(loadIssue("plugin.auth", error, providerID))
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
        if (!Auth.findReadError(error)) issues.push(loadIssue("provider.loader", error, providerID))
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
    const configProvider = config.provider?.[providerID]

    for (const [modelID, model] of Object.entries(provider.models)) {
      try {
        model.api.id = model.api.id ?? model.id ?? modelID
        const override = configProvider?.models?.[modelID]?.provider
        if (providerID === "google-ai-plan" && savedAuth[providerID]?.type !== "oauth") {
          throw new ProviderProtocolError("PROVIDER_PROTOCOL_AUTH_CONFLICT", "Google AI Ultra requires a plan grant")
        }
        const binding =
          savedAuth[providerID]?.type === "oauth"
            ? LanguageProtocol.optional().parse(provider.options.authProtocol)
            : undefined
        const configured = override?.protocol ?? configProvider?.protocol
        if (
          providerID === "github-copilot" &&
          savedAuth[providerID]?.type === "oauth" &&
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
          : providerID === "github-copilot" && savedAuth[providerID]?.type === "oauth"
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
        const configVariants = configProvider?.models?.[modelID]?.variants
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
    const configured = providers[providerID]
    const auth = savedAuth[providerID]
    const configKey = options.configAvailable === false ? undefined : config.provider?.[providerID]?.options?.apiKey
    const observedKey =
      declaration.apiKeyConfigured === true ||
      nonemptyKey(configKey) ||
      (auth?.type === "api" && nonemptyKey(auth.key)) ||
      nonemptyKey(configured?.key)
    const credentialIssue = issues.some(
      (issue) =>
        issue.providerID === providerID &&
        ["provider.credential", "provider.loader", "plugin.auth"].includes(issue.phase),
    )
    const opaqueKey = auth?.type !== "oauth" && auth?.type !== "external" && nonemptyKey(configured?.options.apiKey)
    const unknown =
      !authAvailable || options.configAvailable === false || credentialIssue || declaration.env.length > 1 || opaqueKey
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

export const scopedStates = createInstanceState(
  () => new CanonicalCache<Promise<ProviderState>>(64),
  async (cache) => {
    cache.clear()
  },
  "provider-scoped",
)
export const globalScopedStates = new CanonicalCache<Promise<ProviderState>>(128)
export const defaultStates = createInstanceState(
  () => new CanonicalCache<Promise<ProviderState>>(64),
  async (cache) => {
    cache.clear()
  },
  "provider",
)

async function stateCacheSource(snapshot: Config.Info, configAvailable: boolean) {
  if (containsRuntimeCapability(snapshot)) return undefined
  // A sibling process may replace auth.json without triggering this process's route invalidation.
  // On a read error, build an uncached projection carrying the normal auth.read issue.
  const auth = await Auth.generations().catch((error) => {
    if (!Auth.findReadError(error)) throw error
    return undefined
  })
  if (!auth) return undefined
  let catalog: string
  try {
    catalog = ModelsDev.revision()
  } catch {
    // Preserve the normal catalog.read issue on a stat failure.
    return undefined
  }
  return canonicalDigestSource("opencorvus.provider.config-state.v4", {
    config: snapshot,
    configAvailable,
    auth,
    catalog,
  })
}

export async function readCachedState(
  caches: ReadonlyArray<CanonicalCache<Promise<ProviderState>>>,
  snapshot: Config.Info,
  configAvailable: boolean,
): Promise<ProviderState | undefined> {
  const source = await stateCacheSource(snapshot, configAvailable)
  if (!source) return undefined
  for (const cache of caches) {
    const existing = cache.get(source)
    if (existing) return existing
  }
  return undefined
}

async function cachedState(
  states: CanonicalCache<Promise<ProviderState>>,
  snapshot: Config.Info,
  configAvailable: boolean,
  init: () => Promise<ProviderState>,
  readThrough?: CanonicalCache<Promise<ProviderState>>,
): Promise<ProviderState> {
  const source = await stateCacheSource(snapshot, configAvailable)
  if (!source) return init()
  const existing = states.get(source) ?? readThrough?.get(source)
  if (existing) return existing
  const next = init()
    .then((state) => {
      if (state.issues.some((issue) => issue.phase === "catalog.read" || issue.phase === "plugin.catalog" || issue.phase === "plugin.models"))
        states.delete(source, next)
      return state
    })
    .catch((error) => {
      states.delete(source, next)
      throw error
    })
  states.set(source, next)
  return next
}

export async function stateFor(config?: Config.Info, configAvailable = true): Promise<ProviderState> {
  const isDefault = !config
  if (!config) config = await Config.get()
  const snapshot = Config.Info.parse(config)
  const init = () => buildState(snapshot, { configAvailable })
  return cachedState(
    isDefault ? defaultStates() : scopedStates(),
    snapshot,
    configAvailable,
    init,
    isDefault ? scopedStates() : defaultStates(),
  )
}

export function globalBuildOptions(configAvailable = true) {
  return {
    environment: { ...process.env },
    pluginHooks: Plugin.listGlobalProviderHooks,
    configAvailable,
  }
}

export function globalStateFor(config: Config.Info, configAvailable = true): Promise<ProviderState> {
  const snapshot = Config.Info.parse(config)
  const init = () => buildState(snapshot, globalBuildOptions(configAvailable))
  return cachedState(globalScopedStates, snapshot, configAvailable, init)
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
