import { sortReasoningVariants, variantsForModel } from "./reasoning-effort"
import { batch } from "solid-js"
import { appStore, setAppStore } from "../store/app"
import { activeSessionID, activeTaskID, boardStore, rootTaskSessionID } from "../store/board"
import { getSessionConfig, patchSessionConfig } from "./config"
import { taskOwningDirectory } from "./task-directory"
import { saveSettings, settingsStore, setSettingsStore } from "../store/settings"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { formatErrorDetails, reportError } from "./diagnostics"
import { t } from "../utils/i18n"

export interface ComposerModelSessionTarget {
  sessionID: string
  directory: string
  authority?: ApiAuthority
}

export type ComposerModelProjectionResult =
  | { status: "ready"; model: string; variant: string }
  | { status: "failed"; error: unknown }
  | { status: "retired" }

let modelProjection: AbortController | undefined
let composerModelSelectionGeneration = 0

export interface ComposerModelStateInput {
  selectedSource: boolean
  composerModel: string
  config: { model?: unknown } | null
  modelLoading?: boolean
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
}

/**
 * Derive the set of runnable `provider/model` IDs from the loaded provider
 * catalog, or `undefined` while the catalog is not loaded or has load issues.
 */
export function loadedConnectedModelIDs(): ReadonlySet<string> | undefined {
  const catalog = appStore.providerCatalog
  if (!catalog || appStore.providerLoadIssues.some((issue) => issue.resource === "catalog")) return undefined
  const connected = new Set(Array.isArray(catalog.connected) ? catalog.connected : [])
  const ids = new Set<string>()
  for (const provider of catalog.all ?? []) {
    if (!connected.has(provider.id)) continue
    for (const [key, rawModel] of Object.entries(provider.models ?? {})) {
      const modelID =
        rawModel && typeof rawModel === "object" && "id" in rawModel && typeof rawModel.id === "string" && rawModel.id
          ? rawModel.id
          : key
      ids.add(`${provider.id}/${modelID}`)
      if (key !== modelID) ids.add(`${provider.id}/${key}`)
    }
  }
  return ids
}

/**
 * Single source of truth for composer model readiness and picker prompts.
 * On a new draft (`!selectedSource`), once server config has loaded without a
 * default `config.model`, no model can be inherited, so the composer prompts
 * the user to choose one instead of creating an orphaned empty Session.
 */
export function resolveComposerModelState(input: ComposerModelStateInput): ComposerModelState {
  const selected = normalizedModel(input.composerModel)
  if (selected) {
    if (input.connectedModelIDs && !input.connectedModelIDs.has(selected)) {
      return { effectiveModel: selected, available: false, requiresSelection: true, unavailable: true }
    }
    return { effectiveModel: selected, available: true, requiresSelection: false }
  }
  if (input.selectedSource) {
    return {
      effectiveModel: "",
      available: false,
      requiresSelection: !input.modelLoading,
    }
  }
  const configuredDefault = normalizedModel(input.config?.model)
  if (configuredDefault) {
    if (input.connectedModelIDs && !input.connectedModelIDs.has(configuredDefault)) {
      return { effectiveModel: configuredDefault, available: false, requiresSelection: true, unavailable: true }
    }
    return { effectiveModel: configuredDefault, available: true, requiresSelection: false }
  }
  if (input.config !== null) {
    return { effectiveModel: "", available: false, requiresSelection: true }
  }
  return { effectiveModel: "", available: true, requiresSelection: false }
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
  const { effectiveModel } = resolveComposerModelState({
    selectedSource, composerModel: appStore.composerModel, config: appStore.config,
  })
  return resolveComposerVariantState({
    selectedSource,
    effectiveModel,
    composerVariant: appStore.composerVariant,
    inheritedVariant: selectedSource ? appStore.composerInheritedVariant : undefined,
    config: appStore.config,
    availableVariants: variantsForModel(effectiveModel),
    catalogLoaded: appStore.providerCatalog !== null,
  })
}

export function currentOpenCorvusVariant(): string | undefined {
  const { explicit, effectiveVariant } = composerVariantState()
  return explicit ? effectiveVariant : undefined
}

function projectSessionVariant(saved: { config: { variant?: unknown }; origin?: Record<string, unknown> }) {
  const variant = normalizedVariant(saved.config.variant)
  if (saved.origin?.variant === "project") {
    return { explicit: "", inherited: variant }
  }
  return { explicit: variant, inherited: "" }
}

function normalizedVariant(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function normalizedModel(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function targetKey(target: ComposerModelSessionTarget): string {
  return `${target.directory.trim()}\u0000${target.sessionID.trim()}`
}

function activeComposerModelSessionTarget(): ComposerModelSessionTarget | null {
  const source = boardStore.selectedSource
  if (source?.kind === "task") {
    const taskID = activeTaskID().trim()
    const sessionID = rootTaskSessionID().trim()
    if (!taskID || !sessionID) return null
    return {
      sessionID,
      directory: taskOwningDirectory(taskID),
    }
  }
  if (source?.kind === "session") {
    const sessionID = activeSessionID().trim()
    const directory = source.directory?.trim() || ""
    if (!sessionID || !directory) return null
    return { sessionID, directory }
  }
  return null
}

/**
 * Re-read the canonical effective model for the currently selected Task or
 * Session when that root Session's config changes outside the selection
 * response that initiated the write.
 */
export function refreshActiveComposerModelFromSession(
  changedSessionID?: string,
): Promise<ComposerModelProjectionResult> | undefined {
  const target = activeComposerModelSessionTarget()
  if (!target) return undefined
  const changed = changedSessionID?.trim()
  if (changed && target.sessionID !== changed) return undefined
  return projectComposerModelFromSession(target, () => activeTargetMatches(target))
}

function activeTargetMatches(target: ComposerModelSessionTarget): boolean {
  const active = activeComposerModelSessionTarget()
  return !!active && targetKey(active) === targetKey(target)
}

function beginComposerModelProjection(): AbortSignal {
  const previous = modelProjection
  const current = new AbortController()
  modelProjection = current
  previous?.abort(new DOMException("Composer model projection superseded", "AbortError"))
  return current.signal
}

function ownsComposerModelProjection(signal: AbortSignal, target: ComposerModelSessionTarget): boolean {
  return (
    !signal.aborted &&
    activeTargetMatches(target) &&
    (!target.authority || isApiAuthorityCurrent(target.authority))
  )
}

export function retireComposerModel(clearPreference: boolean): void {
  composerModelSelectionGeneration += 1
  clearComposerModelProjection()
  if (clearPreference) setSettingsStore({ lastSelectedModel: "", lastSelectedVariant: "" })
}

/** Clear the current-view projection before changing Task or Session identity. */
export function clearComposerModelProjection(): void {
  beginComposerModelProjection()
  batch(() => {
    setAppStore("composerModel", "")
    setAppStore("composerVariant", "")
    setAppStore("composerInheritedVariant", "")
    setAppStore("composerModelLoading", false)
    setAppStore("composerModelIssue", null)
  })
}

/** Initialize a new draft from the last explicit choice, without changing Session config. */
export function restoreDraftComposerModel(): void {
  beginComposerModelProjection()
  batch(() => {
    setAppStore("composerModel", settingsStore.lastSelectedModel)
    setAppStore("composerVariant", settingsStore.lastSelectedVariant)
    setAppStore("composerInheritedVariant", "")
    setAppStore("composerModelLoading", false)
    setAppStore("composerModelIssue", null)
  })
}

async function rememberComposerSelection(
  preferences: { lastSelectedModel?: string; lastSelectedVariant?: string },
  selectionGeneration: number,
  authority: ApiAuthority,
): Promise<void> {
  if (selectionGeneration !== composerModelSelectionGeneration || !isApiAuthorityCurrent(authority)) return
  setSettingsStore(preferences)
  if (!boardStore.selectedSource) restoreDraftComposerModel()
  await saveSettings({
    fields: Object.keys(preferences) as (keyof typeof preferences)[],
    onFailure: ({ confirmed }) => {
      if (selectionGeneration !== composerModelSelectionGeneration || !isApiAuthorityCurrent(authority)) return
      if ("lastSelectedModel" in preferences) setSettingsStore("lastSelectedModel", confirmed.lastSelectedModel ?? "")
      if ("lastSelectedVariant" in preferences) setSettingsStore("lastSelectedVariant", confirmed.lastSelectedVariant ?? "")
      if (!boardStore.selectedSource) restoreDraftComposerModel()
    },
  })
}

/**
 * Project the canonical effective model of one persisted root Session into
 * the current Composer view. Passive configuration reads settle independently
 * of historical conversation loading; failures retain their original error.
 * The caller owns selection-response ordering.
 */
export async function projectComposerModelFromSession(
  target: ComposerModelSessionTarget,
  ownsResponse: () => boolean,
): Promise<ComposerModelProjectionResult> {
  const authority = target.authority ?? captureApiAuthority()
  target = { ...target, authority }
  if (!ownsResponse() || !activeTargetMatches(target) || !isApiAuthorityCurrent(authority)) {
    return { status: "retired" }
  }
  const signal = beginComposerModelProjection()
  const selectionEpoch = boardStore.selectEpoch
  const owns = () =>
    boardStore.selectEpoch === selectionEpoch && ownsResponse() && ownsComposerModelProjection(signal, target)
  if (!owns()) return { status: "retired" }
  batch(() => {
    setAppStore("composerModelLoading", true)
    const issue = appStore.composerModelIssue
    if (issue) setAppStore("composerModelIssue", { error: issue.error, retrying: true })
  })
  let result: Exclude<ComposerModelProjectionResult, { status: "retired" }>
  let projectedVariant = { explicit: "", inherited: "" }
  try {
    // Keep the read alive for its owner, including while a busy server is still validating the project.
    const saved = await getSessionConfig(target, signal)
    projectedVariant = projectSessionVariant(saved)
    result = { status: "ready", model: normalizedModel(saved.config.model), variant: normalizedVariant(saved.config.variant) }
  } catch (error) {
    result = { status: "failed", error }
  }
  if (!owns()) {
    if (modelProjection?.signal === signal) setAppStore("composerModelLoading", false)
    return { status: "retired" }
  }
  batch(() => {
    setAppStore("composerModel", result.status === "ready" ? result.model : "")
    setAppStore("composerVariant", result.status === "ready" ? projectedVariant.explicit : "")
    setAppStore("composerInheritedVariant", result.status === "ready" ? projectedVariant.inherited : "")
    setAppStore("composerModelLoading", false)
    setAppStore("composerModelIssue", result.status === "failed" ? { error: result.error, retrying: false } : null)
  })
  if (result.status === "failed") {
    reportError({
      id: "composer-model:projection",
      title: t("chat.model_config_failed_title"),
      message: result.error instanceof Error ? result.error.message : String(result.error),
      details: formatErrorDetails(result.error),
    })
  }
  return result
}

/**
 * Select a model for the current Composer scope. Persisted Task/Session
 * scopes write through the root Session Config owner; an empty New Chat
 * saves only the Overlay preference until its existing first-submission
 * create boundary. Passive Session reads never change that preference.
 */
export async function selectComposerModel(model: string): Promise<void> {
  const selected = normalizedModel(model)
  if (!selected || selected !== model || !selected.includes("/")) {
    throw new Error("selectComposerModel: model must be a trimmed provider/model reference")
  }

  const clear = appStore.providerCatalog !== null && !!appStore.composerVariant &&
    !variantsForModel(selected).includes(appStore.composerVariant)
  await selectComposerSelection({ model: selected, ...(clear ? { variant: null } : {}) })
}

export async function selectComposerVariant(variant: string): Promise<void> {
  await selectComposerSelection({ variant: normalizedVariant(variant) || null })
}

async function selectComposerSelection(diff: { model?: string; variant?: string | null }) {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const previous = appStore.composerModel
  const previousVariant = appStore.composerVariant
  const previousInheritedVariant = appStore.composerInheritedVariant
  const previousIssue = appStore.composerModelIssue
    ? { error: appStore.composerModelIssue.error, retrying: false }
    : null
  const selectedTarget = activeComposerModelSessionTarget()
  const target = selectedTarget ? { ...selectedTarget, authority } : null
  if (boardStore.selectedSource && !target) {
    throw new Error("selectComposerModel: selected root Session is not resolved")
  }
  const signal = beginComposerModelProjection()
  const selectionGeneration = ++composerModelSelectionGeneration
  batch(() => {
    if (diff.model) setAppStore("composerModel", diff.model)
    if (diff.variant !== undefined) setAppStore("composerVariant", diff.variant ?? "")
    setAppStore("composerModelLoading", false)
    setAppStore("composerModelIssue", previousIssue)
  })
  const preferences = {
    ...(diff.model ? { lastSelectedModel: diff.model } : {}),
    ...(diff.variant !== undefined ? { lastSelectedVariant: diff.variant ?? "" } : {}),
  }
  if (!target) return rememberComposerSelection(preferences, selectionGeneration, authority)
  const owns = () => epoch === boardStore.selectEpoch && selectionGeneration === composerModelSelectionGeneration &&
    ownsComposerModelProjection(signal, target)

  let savedModel: string
  try {
    const saved = await patchSessionConfig({
      ...target,
      diff,
    })
    savedModel = normalizedModel(saved.config.model)
    const projectedVariant = projectSessionVariant(saved)
    if (owns()) {
      batch(() => {
        setAppStore("composerModel", savedModel)
        setAppStore("composerVariant", projectedVariant.explicit)
        setAppStore("composerInheritedVariant", projectedVariant.inherited)
        setAppStore("composerModelIssue", null)
      })
    }
  } catch (error) {
    if (owns()) {
      batch(() => {
        setAppStore("composerModel", previous)
        setAppStore("composerVariant", previousVariant)
        setAppStore("composerInheritedVariant", previousInheritedVariant)
        setAppStore("composerModelIssue", previousIssue)
      })
    }
    throw error
  }
  if (diff.model) preferences.lastSelectedModel = savedModel
  await rememberComposerSelection(preferences, selectionGeneration, authority)
}

/** Order connected provider model groups alphabetically while pinning the
 *  currently active model's provider first so users immediately see their
 *  selected model without scrolling past large sibling catalogs. */
export function orderProviderModelGroups<T extends { providerID: string; providerName: string }>(
  groups: readonly T[],
  currentProviderID?: string,
): T[] {
  const active = currentProviderID?.trim() ?? ""
  return [...groups].sort((left, right) => {
    if (active) {
      const leftActive = left.providerID === active
      const rightActive = right.providerID === active
      if (leftActive !== rightActive) return leftActive ? -1 : 1
    }
    return left.providerName.localeCompare(right.providerName) || left.providerID.localeCompare(right.providerID)
  })
}
