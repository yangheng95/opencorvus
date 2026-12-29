import type { MissionCreateDraftResponse, ProviderListResponse } from "@opencorvus-ai/sdk"
import { projectDirectoryKey } from "../utils/project-directory"
import { directoryScopedPath } from "./task-path"
import { sortReasoningVariants } from "./reasoning-effort"
import { connectedModelOptions } from "./llm-catalog"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { getSessionConfig, patchSessionConfig } from "./config"
import { isWorkspaceProviderCatalogRefreshing } from "./config-load"
import { settingsStore } from "../store/settings"
import { apiJson, assertApiAuthorityCurrent, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { t } from "../utils/i18n"

export type ComposerModelCatalogStatus = "ready" | "pending" | "failed"

export interface ComposerModelStateInput {
  selectedSource: boolean
  composerModel: string
  config: { model?: unknown } | null
  modelLoading?: boolean
  /** Readiness of the provider catalog for the current scope. Only `"ready"` (or omitted) can mark an ID unavailable. */
  catalogStatus?: ComposerModelCatalogStatus
  /** When the provider catalog loaded cleanly, the set of currently runnable `provider/model` IDs. */
  connectedModelIDs?: ReadonlySet<string>
}

export interface ComposerModelState {
  /** Canonical `provider/model` active for submission (explicit selection or configured server default). */
  effectiveModel: string
  /** True when submitting a prompt can resolve a model without failing unresolved-model admission. */
  available: boolean
  /** True when the operator must explicitly pick a model before sending. */
  requiresSelection: boolean
  /** True when `effectiveModel` is saved/configured but missing from currently connected providers. */
  unavailable?: boolean
  /** True while the provider catalog for the current scope is still loading. */
  checking?: boolean
  catalogFailed?: boolean
}

type ProjectModelConfig = { model?: unknown; variant?: unknown }
type ModelCatalog = {
  directory: string
  models: ReadonlyMap<string, readonly string[]>
  config: ProjectModelConfig | null
}

function projectModels(directory: string, catalog: ProviderListResponse, config: ProjectModelConfig | null): ModelCatalog {
  const connected = new Set(catalog.connected)
  const models = new Map<string, readonly string[]>()
  for (const provider of catalog.all) {
    if (!connected.has(provider.id)) continue
    for (const [key, model] of Object.entries(provider.models)) {
      const variants = Object.keys(model.variants ?? {})
      models.set(`${provider.id}/${key}`, variants)
      if (model.id) models.set(`${provider.id}/${model.id}`, variants)
    }
  }
  return { directory, models, config }
}

function currentCatalog(): ModelCatalog | undefined {
  const catalog = appStore.providerCatalog
  if (!catalog || appStore.providerLoadIssues.some(issue => issue.resource === "catalog")) return
  return projectModels(settingsStore.directory, catalog, appStore.config)
}

function catalogFor(directory: string, catalog: ModelCatalog | undefined) {
  return catalog && projectDirectoryKey(directory) === projectDirectoryKey(catalog.directory) ? catalog : undefined
}

export function composerModelCatalogStatus(): ComposerModelCatalogStatus {
  const directory = boardStore.selectedSource?.directory ?? settingsStore.directory
  const catalog = catalogFor(directory, currentCatalog())
  if (isWorkspaceProviderCatalogRefreshing(directory)) {
    const candidate = normalizedModel(
      appStore.composerModel || (boardStore.selectedSource ? "" : appStore.config?.model),
    )
    if (!catalog || (candidate && !catalog.models.has(candidate))) return "pending"
  }
  if (catalog) return "ready"
  if (appStore.providerLoadIssues.some((issue) => issue.resource === "catalog")) return "failed"
  return "pending"
}

export function loadedConnectedModelIDs(): ReadonlySet<string> {
  const directory = boardStore.selectedSource?.directory ?? settingsStore.directory
  return new Set(catalogFor(directory, currentCatalog())?.models.keys())
}

export function resolveTargetModel(input: {
  directory: string
  catalog: ModelCatalog | undefined
  model?: string
  variant?: string
  inheritedVariant?: string
  selectedSource?: boolean
}) {
  const owned = catalogFor(input.directory, input.catalog)
  const state = resolveComposerModelState({
    selectedSource: !!input.selectedSource,
    composerModel: input.model ?? "",
    config: owned?.config ?? null,
    catalogStatus: owned ? "ready" : "pending",
    connectedModelIDs: new Set(owned?.models.keys()),
  })
  const model = state.effectiveModel
  const admitted = !!owned && !!model && state.available && model.indexOf("/") > 0 && !model.endsWith("/") &&
    (!input.model || input.model === model)
  const reasoning = resolveComposerVariantState({
    selectedSource: !!input.selectedSource,
    effectiveModel: admitted ? model : "",
    composerVariant: input.variant ?? "",
    inheritedVariant: input.inheritedVariant,
    config: owned?.config ?? null,
    availableVariants: admitted ? owned?.models.get(model) ?? [] : [],
    catalogLoaded: true,
  })
  return { model: admitted ? model : undefined, ...reasoning }
}

export function resolveProjectModel(input: Omit<Parameters<typeof resolveTargetModel>[0], "catalog">) {
  return resolveTargetModel({ ...input, catalog: currentCatalog() })
}

export type MissionModelSource = "project_config" | "current_composer" | "remembered_selection"

export function resolveMissionModelSource(input: {
  useComposer: boolean
  hasActiveSessionInDirectory: boolean
  composerModel: string
  lastSelectedModel: string
}): MissionModelSource {
  if (input.useComposer && input.hasActiveSessionInDirectory && normalizedModel(input.composerModel)) {
    return "current_composer"
  }
  if ((input.useComposer && normalizedModel(input.composerModel)) || normalizedModel(input.lastSelectedModel)) {
    return "remembered_selection"
  }
  return "project_config"
}

export function missionModelNoteKey(source: MissionModelSource): string {
  switch (source) {
    case "current_composer":
      return "mission_board.create.composer_model_note"
    case "remembered_selection":
      return "mission_board.create.remembered_model_note"
    case "project_config":
      return "mission_board.create.project_model_note"
  }
}

export class MissionModelUnavailableError extends Error {
  constructor(message = t("provider.test.model_not_projected")) {
    super(message)
    this.name = "MissionModelUnavailableError"
  }
}

/** Read an exact destination snapshot without publishing it to the active workspace. */
export async function resolveMissionModel(directory: string, authority: ApiAuthority) {
  const same = projectDirectoryKey(directory) === projectDirectoryKey(settingsStore.directory)
  const hasActiveSessionInDirectory =
    !!boardStore.selectedSource &&
    (!boardStore.selectedSource.directory ||
      projectDirectoryKey(boardStore.selectedSource.directory) === projectDirectoryKey(directory))
  const useComposer = same && !!appStore.composerModel && !appStore.composerModelLoading &&
    (!boardStore.selectedSource?.directory || projectDirectoryKey(boardStore.selectedSource.directory) === projectDirectoryKey(directory))
  const model = useComposer ? appStore.composerModel : settingsStore.lastSelectedModel
  const variant = useComposer ? appStore.composerVariant : settingsStore.lastSelectedVariant
  const source = resolveMissionModelSource({
    useComposer,
    hasActiveSessionInDirectory,
    composerModel: appStore.composerModel,
    lastSelectedModel: settingsStore.lastSelectedModel,
  })
  const [catalog, config] = await Promise.all([
    apiJson<ProviderListResponse>(directoryScopedPath("provider", directory), { authority }),
    apiJson<ProjectModelConfig>(directoryScopedPath("config", directory), { authority }),
  ])
  assertApiAuthorityCurrent(authority)
  const selection = resolveTargetModel({
    directory, model, variant: model ? variant : "", catalog: projectModels(directory, catalog, config),
  })
  if (!selection.model) throw new MissionModelUnavailableError()
  const [providerID, ...parts] = selection.model.split("/")
  const modelID = parts.join("/")
  const provider = catalog.all.find(item => item.id === providerID)
  const resolvedID = provider?.models[modelID]?.id || modelID
  const option = connectedModelOptions(catalog).find(item =>
    item.providerID === providerID && item.modelID === resolvedID)
  if (!option) throw new MissionModelUnavailableError()
  return {
    model: selection.model,
    variant: selection.explicit ? selection.effectiveVariant : undefined,
    option,
    effectiveVariant: selection.supported ? selection.effectiveVariant : undefined,
    source,
  }
}

export function resolveMissionDraftModelPatch(input: {
  model: string
  variant?: string
}): { model: string; variant?: string } {
  const model = normalizedModel(input.model)
  const variant = normalizedVariant(input.variant)
  return variant ? { model, variant } : { model }
}

/** Persist the previewed execution model onto a newly created Mission draft's canonical Session Config. */
export async function persistMissionDraftModelSelection(input: {
  sessionID: string
  directory: string
  model: string
  variant?: string
  authority: ApiAuthority
}): Promise<void> {
  const diff = resolveMissionDraftModelPatch(input)
  if (!diff.model) return
  const target = { sessionID: input.sessionID, directory: input.directory, authority: input.authority }
  try {
    await patchSessionConfig({ ...target, diff })
  } catch (error) {
    // A lost write receipt is ambiguous. Read the exact committed Session before reporting failure.
    assertApiAuthorityCurrent(input.authority)
    const saved = await getSessionConfig(target)
    assertApiAuthorityCurrent(input.authority)
    const selection = selectMissionDraftSavedModel(saved)
    if (saved.origin?.model === "project" || selection?.model !== diff.model ||
        selection.variant !== (diff.variant ?? "")) throw error
  }
}

export async function settleMissionDraftModel(
  created: MissionCreateDraftResponse,
  directory: string,
  authority: ApiAuthority,
  resolved?: { model: string; variant?: string },
) {
  if (resolved && isApiAuthorityCurrent(authority)) {
    try {
      await persistMissionDraftModelSelection({
        sessionID: created.sessionID, directory, authority, model: resolved.model, variant: resolved.variant,
      })
    } catch (modelError) {
      return { created, modelError }
    }
  }
  return { created, modelError: undefined }
}

export function selectMissionDraftSavedModel(
  saved: { config: { model?: unknown; variant?: unknown }; origin?: Record<string, unknown> } | undefined,
):
  | {
      model: string
      variant: string
      inheritedVariant: string
    }
  | undefined {
  if (!saved) return undefined
  const model = normalizedModel(saved.config.model)
  if (!model) return undefined
  const projected = projectSessionVariant(saved)
  return { model, variant: projected.explicit, inheritedVariant: projected.inherited }
}

/** Resolve a Mission draft's dispatch model from its canonical persisted Session Config first. */
export async function resolveMissionDraftDispatchModel(input: {
  sessionID: string
  directory: string
  authority: ApiAuthority
}): Promise<{ model: string; variant?: string }> {
  const saved = await getSessionConfig(input)
  assertApiAuthorityCurrent(input.authority)
  if (!saved?.config || typeof saved.config !== "object") throw new Error(t("chat.model_config_failed_title"))
  const draftModel = selectMissionDraftSavedModel(saved)
  if (!draftModel) {
    const resolved = await resolveMissionModel(input.directory, input.authority)
    return { model: resolved.model, variant: resolved.variant }
  }
  const [catalog, config] = await Promise.all([
    apiJson<ProviderListResponse>(directoryScopedPath("provider", input.directory), { authority: input.authority }),
    apiJson<ProjectModelConfig>(directoryScopedPath("config", input.directory), { authority: input.authority }),
  ])
  assertApiAuthorityCurrent(input.authority)
  const selection = resolveTargetModel({
    directory: input.directory,
    model: draftModel.model,
    variant: draftModel.variant,
    inheritedVariant: draftModel.inheritedVariant,
    catalog: projectModels(input.directory, catalog, config),
  })
  if (!selection.model) throw new Error(t("provider.test.model_not_projected"))
  return {
    model: selection.model,
    variant: selection.explicit ? selection.effectiveVariant : undefined,
  }
}

/**
 * Single source of truth for composer model readiness and picker prompts.
 * On a new draft (`!selectedSource`), once server config has loaded without a
 * default `config.model`, no model can be inherited, so the composer prompts
 * the user to choose one instead of creating an orphaned empty Session.
 */
export function resolveComposerModelState(input: ComposerModelStateInput): ComposerModelState {
  const effectiveModel = normalizedModel(input.composerModel) ||
    (input.selectedSource ? "" : normalizedModel(input.config?.model))
  if (input.catalogStatus === "pending") {
    return { effectiveModel, available: false, requiresSelection: false, checking: true }
  }
  if (input.catalogStatus === "failed") {
    return { effectiveModel, available: false, requiresSelection: false, catalogFailed: true }
  }
  if (!effectiveModel) {
    if (input.selectedSource && input.modelLoading) return { effectiveModel, available: false, requiresSelection: false }
    const requiresSelection = input.selectedSource || input.config !== null
    return { effectiveModel, available: !requiresSelection, requiresSelection }
  }
  if (input.connectedModelIDs && !input.connectedModelIDs.has(effectiveModel)) {
    return { effectiveModel, available: false, requiresSelection: true, unavailable: true }
  }
  return { effectiveModel, available: true, requiresSelection: false }
}

export function composerModelBlockReason(state: ComposerModelState): string | undefined {
  if (state.available) return
  const model = state.effectiveModel
  if (state.catalogFailed) return t("model_selector.catalog_failed")
  if (state.checking) return model ? t("model_selector.model_checking_title", { model }) : t("model_selector.catalog_reading")
  if (state.unavailable) return t("model_selector.model_unavailable_title", { model })
  return t("chat.disabled_model_required")
}

export function resolveComposerVariantState(input: {
  selectedSource: boolean
  effectiveModel: string
  composerVariant: string
  inheritedVariant?: string
  config: { model?: unknown; variant?: unknown } | null
  availableVariants: readonly string[]
  catalogLoaded: boolean
}) {
  const availableVariants = input.effectiveModel ? sortReasoningVariants(input.availableVariants) : []
  const supported = !!input.effectiveModel && (!input.catalogLoaded || availableVariants.length > 0)
  const compatible = (value: unknown) => {
    const variant = normalizedVariant(value)
    return supported && (!input.catalogLoaded || availableVariants.includes(variant)) ? variant : ""
  }
  const selected = compatible(input.composerVariant)
  const inheritedDefault = compatible(
    input.inheritedVariant || (input.config?.model === input.effectiveModel ? input.config.variant : ""),
  )
  return {
    supported, effectiveVariant: selected || inheritedDefault, explicit: !!selected, inheritedDefault, availableVariants,
  }
}

export function composerVariantState() {
  const selectedSource = !!boardStore.selectedSource
  return resolveProjectModel({
    directory: boardStore.selectedSource?.directory ?? settingsStore.directory,
    selectedSource,
    model: appStore.composerModel,
    variant: appStore.composerVariant,
    inheritedVariant: selectedSource ? appStore.composerInheritedVariant : undefined,
  })
}

export function currentOpenCorvusVariant(): string | undefined {
  const { explicit, effectiveVariant } = composerVariantState()
  return explicit ? effectiveVariant : undefined
}

export function projectSessionVariant(saved: { config: { variant?: unknown }; origin?: Record<string, unknown> }) {
  const variant = normalizedVariant(saved.config.variant)
  if (saved.origin?.variant === "project") {
    return { explicit: "", inherited: variant }
  }
  return { explicit: variant, inherited: "" }
}

export function normalizedVariant(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

export function normalizedModel(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}
