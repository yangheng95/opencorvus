import { ProviderProtocolError } from "./protocol-resolver"
import z from "zod"
import fuzzysort from "fuzzysort"
import { Config } from "../config/config"
import { sortBy } from "remeda"
import { ModelsDev } from "./models"
import { Auth } from "../auth"
import { parseModelReference } from "./model-ref"
import { resolveFetchProxy, providerFetchInit } from "./provider-fetch"
import {
  Model,
  Info,
  ModelNotFoundError,
  type ProviderState,
  selectedAPIKey,
  runnableProviders,
  runnableProvider,
} from "./provider-declarations"
import {
  globalStateFor,
  stateFor,
  readCachedState,
  globalScopedStates,
  defaultStates,
  scopedStates,
  buildState,
  globalBuildOptions,
} from "./provider-state"

export type RefreshCatalogResult = Awaited<ReturnType<typeof ModelsDev.refresh>>

/** Refresh only the provider registry declaration. Live provider model lists have a separate explicit writer. */
export async function refreshCatalog(): Promise<RefreshCatalogResult> {
  return await ModelsDev.refresh()
}

export type RefreshModelsResult =
  | {
      ok: true
      fetchedAt: number
      providers: Array<{ providerID: string; count: number; ids: string[] }>
    }
  | { ok: false; error: string }

const LiveModelsResponse = z
  .object({
    data: z.array(
      z
        .object({
          id: z.string().trim().min(1),
        })
        .passthrough(),
    ),
  })
  .passthrough()

const LiveModelInfoResponse = z
  .object({
    data: z.array(ModelsDev.LiveModelInfo),
  })
  .strict()

/** Refresh configured live model identities without refreshing the provider registry declaration. */
export async function refreshModels(config?: Config.Info, signal?: AbortSignal): Promise<RefreshModelsResult> {
  signal?.throwIfAborted()
  try {
    const { catalog, revision } = await ModelsDev.versionedCatalog()
    const declaration = catalog.opencorvus
    if (!declaration) throw new Error("Model catalog is missing provider opencorvus")
    await Auth.all()
    const snapshot = Config.Info.parse(config ?? (await Config.get()))
    const target = snapshot.model?.startsWith("opencorvus/") ? snapshot.model.slice("opencorvus/".length) : undefined
    const result = await operationProjection("opencorvus", { config: snapshot, global: config !== undefined }, target)
    if (result.code !== undefined) throw new Error(result.message)
    const provider = result.provider
    const apiKey = selectedAPIKey(provider.options, provider.key)
    if (!apiKey?.trim()) throw new Error("OpenCorvus Provider credentials are not configured")
    const endpoint = discoveryEndpoint("opencorvus", snapshot, declaration)
    if (!endpoint) throw new Error("OpenCorvus Provider is missing its live models endpoint")
    signal?.throwIfAborted()
    const group = new AbortController()
    const deadline = AbortSignal.any([group.signal, AbortSignal.timeout(15_000), ...(signal ? [signal] : [])])
    const request = async (pathname: "/models" | "/model/info") => {
      const response = await fetch(
        `${endpoint}${pathname}`,
        providerFetchInit(
          {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: deadline,
          },
          resolveFetchProxy(snapshot),
        ),
      )
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`GET ${endpoint}${pathname} returned HTTP ${response.status}`)
      }
      return response.json()
    }
    const requests = [request("/models"), request("/model/info")]
    const [identityInput, infoInput] = await Promise.all(requests).catch(async (error) => {
      group.abort(error)
      await Promise.allSettled(requests)
      throw error
    })
    signal?.throwIfAborted()
    const payload = LiveModelsResponse.parse(identityInput)
    const ids = payload.data.map((item) => item.id)
    if (ids.length === 0) throw new Error(`GET ${endpoint}/models returned no model ids`)
    if (new Set(ids).size !== ids.length) throw new Error(`GET ${endpoint}/models returned duplicate model ids`)
    ids.sort((a, b) => a.localeCompare(b))

    const infoRows = LiveModelInfoResponse.parse(infoInput).data
    const infoByID = new Map<string, ModelsDev.Model>()
    for (const model of infoRows) {
      if (infoByID.has(model.id)) throw new Error(`GET ${endpoint}/model/info returned duplicate model metadata`)
      infoByID.set(model.id, model)
    }
    const models = Object.fromEntries(
      ids.map((id) => {
        const model = infoByID.get(id) ?? declaration.models[id]
        if (!model) throw new Error(`GET ${endpoint}/model/info is missing metadata for model ${id}`)
        return [id, { ...model, id }]
      }),
    )
    await ModelsDev.replaceProviderModels("opencorvus", models, revision)
    return {
      ok: true,
      fetchedAt: Date.now(),
      providers: [{ providerID: "opencorvus", count: ids.length, ids }],
    }
  } catch (error) {
    signal?.throwIfAborted()
    const authError = Auth.findReadError(error)
    if (authError) throw authError
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function ownEntry<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

function isProtocolIssueCode(
  code: string | undefined,
): code is "PROVIDER_PROTOCOL_UNSUPPORTED" | "PROVIDER_PROTOCOL_AUTH_CONFLICT" {
  return code === "PROVIDER_PROTOCOL_UNSUPPORTED" || code === "PROVIDER_PROTOCOL_AUTH_CONFLICT"
}

export async function operationProjection(
  providerID: string,
  scope: { config: Config.Info; global: boolean; discovery?: boolean },
  modelID?: string,
) {
  const state = await (scope.global ? globalStateFor(scope.config) : stateFor(scope.config))
  const catalogIssue = state.issues.find((issue) => issue.phase === "catalog.read")
  // Generic discovery can rely solely on an explicitly configured endpoint.
  const settings = ownEntry(scope.config.provider, providerID)
  if (catalogIssue && !(scope.discovery && settings?.api)) {
    return { code: "catalog_unreadable", message: catalogIssue.message } as const
  }
  const { disabled_providers, enabled_providers } = scope.config
  const declaration = ownEntry(state.database, providerID)
  if (
    disabled_providers?.includes(providerID) ||
    (declaration && enabled_providers && !enabled_providers.includes(providerID))
  ) {
    return { code: "provider_disabled", message: `Provider ${providerID} is disabled by configuration.` } as const
  }
  const provider = ownEntry(state.providers, providerID)
  if (!provider && !declaration) {
    return { code: "provider_unavailable", message: "Provider is unavailable in the current configuration." } as const
  }
  const conflict = state.issues.find(
    (issue) =>
      isProtocolIssueCode(issue.code) &&
      issue.providerID === providerID &&
      (issue.modelID === modelID || !provider || Object.keys(provider.models).length === 0),
  )
  if (conflict && isProtocolIssueCode(conflict.code)) return { code: conflict.code, message: conflict.message } as const
  if (
    modelID &&
    (!Object.hasOwn((provider ?? declaration)!.models, modelID) ||
      settings?.blacklist?.includes(modelID) ||
      (settings?.whitelist && !settings.whitelist.includes(modelID)))
  ) {
    return {
      code: "model_not_projected",
      message: `Model ${providerID}/${modelID} is not projected in the current configuration.`,
    } as const
  }
  if (!provider) {
    const issue = state.issues.find((issue) => issue.providerID === providerID || issue.phase === "auth.read")
    if (issue) return { code: "provider_unavailable", message: issue.message } as const
    const name = providerID === "opencorvus" ? "OpenCorvus" : providerID
    return { code: "credentials_missing", message: `${name} Provider credentials are not configured` } as const
  }
  return { provider, credentialSource: ownEntry(state.credentialSources, providerID) } as const
}

/** Explicit discovery reads the same configured facts before model availability is established. */
export async function getConfiguredProvider(providerID: string, scope: { config: Config.Info; global: boolean }) {
  const state = await (scope.global ? globalStateFor(scope.config) : stateFor(scope.config))
  return ownEntry(state.providers, providerID)
}

/** The current declaration owns discovery, independently of individual inference endpoints. */
export function discoveryEndpoint(providerID: string, config: Config.Info, declaration?: ModelsDev.ProviderSnapshot) {
  return (ownEntry(config.provider, providerID)?.api ?? declaration?.api)?.trim().replace(/\/+$/, "")
}

export async function list(opts?: { config?: Config.Info }) {
  return stateFor(opts?.config).then(runnableProviders)
}

export async function listGlobal(config: Config.Info) {
  return globalStateFor(config).then(runnableProviders)
}

function catalogFromState(state: ProviderState) {
  return {
    database: state.database,
    providers: runnableProviders(state),
    credentialSources: state.credentialSources,
    issues: state.issues,
  }
}

export async function localCatalog(config: Config.Info, scope: "project" | "global", configAvailable: boolean) {
  return catalogFromState(
    await buildState(config, {
      ...(scope === "global" ? globalBuildOptions(configAvailable) : { configAvailable }),
      localOnly: true,
    }),
  )
}

export async function catalog(opts?: { config?: Config.Info; configAvailable?: boolean }) {
  return stateFor(opts?.config, opts?.configAvailable).then(catalogFromState)
}

export async function catalogGlobal(config: Config.Info, configAvailable = true) {
  return globalStateFor(config, configAvailable).then(catalogFromState)
}

/** An uncommitted candidate owns one current projection and never publishes into runtime state.
 *  When no custom plugin modules are referenced, an exact digest hit against already-committed
 *  runtime state (matching config, auth generations, and catalog revision) is reused read-only. */
export async function validationCatalog(
  config: Config.Info,
  scope: "project" | "global" = "project",
  options?: { excludeAuthProviderID?: string },
) {
  const snapshot = Config.Info.parse(config)
  if (!snapshot.plugin?.length && !options?.excludeAuthProviderID) {
    const existing = await readCachedState(
      scope === "global" ? [globalScopedStates] : [defaultStates(), scopedStates()],
      snapshot,
      true,
    )
    if (existing) return catalogFromState(existing)
  }
  const baseOptions = scope === "global" ? globalBuildOptions() : {}
  return catalogFromState(
    await buildState(snapshot, {
      ...baseOptions,
      ...(options?.excludeAuthProviderID ? { excludeAuthProviderID: options.excludeAuthProviderID } : {}),
    }),
  )
}

export async function getProvider(providerID: string, opts?: { config?: Config.Info }) {
  return stateFor(opts?.config).then((s) => runnableProvider(s, providerID)!)
}

export async function getProviderGlobal(providerID: string, config: Config.Info) {
  return globalStateFor(config).then((s) => runnableProvider(s, providerID)!)
}

/** Resolve a model from one retained catalog read, including its original suggestions. */
export function getModelFromCatalog(
  s: Pick<ProviderState, "providers"> & Partial<Pick<ProviderState, "issues">>,
  providerID: string,
  modelID: string,
): Model {
  const conflict = s.issues?.find(
    (issue) => isProtocolIssueCode(issue.code) && issue.providerID === providerID && issue.modelID === modelID,
  )
  if (conflict && isProtocolIssueCode(conflict.code)) throw new ProviderProtocolError(conflict.code, conflict.message)
  const provider = runnableProvider(s, providerID)
  if (!provider) {
    const availableProviders = Object.keys(runnableProviders(s))
    const matches = fuzzysort.go(providerID, availableProviders, { limit: 3, threshold: -10000 })
    const suggestions = matches.map((m) => m.target)
    throw new ModelNotFoundError({ providerID, modelID, suggestions })
  }

  const info = provider.models[modelID]
  if (!info) {
    const availableModels = Object.keys(provider.models)
    const matches = fuzzysort.go(modelID, availableModels, { limit: 3, threshold: -10000 })
    const suggestions = matches.map((m) => m.target)
    throw new ModelNotFoundError({ providerID, modelID, suggestions })
  }
  return info
}

export async function getModel(providerID: string, modelID: string, opts?: { config?: Config.Info }) {
  return getModelFromCatalog(await stateFor(opts?.config), providerID, modelID)
}

export async function getModelGlobal(providerID: string, modelID: string, config: Config.Info) {
  return getModelFromCatalog(await globalStateFor(config), providerID, modelID)
}

const priority = ["gpt-5", "claude-sonnet-4", "gemini-3-pro"]

const NON_CHAT_MODEL_ID_PATTERN =
  /(?:^|[-_/.:])(?:whisper|tts|stt|transcribe|transcription|speech|audio|embed|embedding|embeddings|rerank|reranker|moderation|omni-moderation|guard|imagen|dall-e|flux|recraft|ideogram|sdxl|stable-diffusion|sora|veo|kling|t2v|i2v|t2i|i2i|video|image-preview|image-gen|gpt-image|grok-imagine|wan\d*(?:\.\d+)?-(?:t2v|i2v|image)|stepaudio)(?:$|[-_/.:\d])/i

export function isEligibleDefaultChatModel(
  model: Pick<Model, "id"> & Partial<Pick<Model, "capabilities">> & { status?: string },
): boolean {
  if (model.status === "deprecated") return false
  if (NON_CHAT_MODEL_ID_PATTERN.test(model.id)) return false
  const capabilities = model.capabilities
  if (!capabilities) return true
  if (!capabilities.input.text || !capabilities.output.text) return false
  if (capabilities.output.image || capabilities.output.video) return false
  if (capabilities.output.audio && !capabilities.toolcall) return false
  return true
}

export function selectDefaultChatModel<
  T extends Pick<Model, "id"> & Partial<Pick<Model, "capabilities">> & { status?: string },
>(models: T[]): T | undefined {
  const eligible = models.filter(isEligibleDefaultChatModel)
  if (eligible.length === 0) return undefined
  const ranked = sortBy(
    eligible,
    [(model) => (model.capabilities?.toolcall ? 0 : 1), "asc"],
    [(model) => (model.capabilities?.output.audio ? 1 : 0), "asc"],
    [
      (model) =>
        priority.findIndex(
          (filter) => model.id === filter || model.id.startsWith(filter + "-") || model.id.startsWith(filter + "."),
        ),
      "desc",
    ],
    [(model) => (model.id.includes("latest") ? 0 : 1), "asc"],
    [(model) => model.id, "desc"],
  )
  return ranked[0]
}

export function sort<T extends Pick<Model, "id">>(models: T[]) {
  return sortBy(
    models,
    [
      (model) =>
        priority.findIndex(
          (filter) => model.id === filter || model.id.startsWith(filter + "-") || model.id.startsWith(filter + "."),
        ),
      "desc",
    ],
    [(model) => (model.id.includes("latest") ? 0 : 1), "asc"],
    [(model) => model.id, "desc"],
  )
}

// Provider.defaultModel() was removed (spec §13.2, rule 8). It duplicated
// `cfg.model → parseModel → throw` already owned by
// agent/model.ts:resolveConfiguredModelRef, which is now THE single
// configured-model entrypoint (and also applies session overlay). All
// former callers funnel through resolveConfiguredModelRef / resolveAgentModel.

export function parseModel(model: string) {
  return parseModelReference(model)
}
