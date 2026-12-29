import { projectDirectoryKey } from "../utils/project-directory"
import { batch, createSignal } from "solid-js"
import { appStore, setAppStore } from "../store/app"
import { activeSessionID, activeTaskID, boardStore, rootTaskSessionID } from "../store/board"
import { getSessionConfig, patchSessionConfig, type SessionConfigResponse } from "./config"
import { taskOwningDirectory } from "./task-directory"
import { saveSettings, settingsStore, setSettingsStore } from "../store/settings"
import { ApiError, captureApiAuthority, assertApiAuthorityCurrent, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { formatErrorDetails, reportError } from "./diagnostics"
import { composerDraftModel, retireStagedDraftModel, setComposerDraftModel, workspaceComposerDraftKey } from "./composer-draft"
import { t } from "../utils/i18n"
import {
  resolveProjectModel,
  projectSessionVariant,
  normalizedVariant,
  normalizedModel,
} from "./composer-model.catalog"

export {
  type ComposerModelCatalogStatus,
  type ComposerModelStateInput,
  type ComposerModelState,
  composerModelCatalogStatus,
  loadedConnectedModelIDs,
  resolveTargetModel,
  resolveProjectModel,
  type MissionModelSource,
  resolveMissionModelSource,
  missionModelNoteKey,
  MissionModelUnavailableError,
  resolveMissionModel,
  resolveMissionDraftModelPatch,
  persistMissionDraftModelSelection,
  settleMissionDraftModel,
  selectMissionDraftSavedModel,
  resolveMissionDraftDispatchModel,
  resolveComposerModelState,
  composerModelBlockReason,
  resolveComposerVariantState,
  composerVariantState,
  currentOpenCorvusVariant,
} from "./composer-model.catalog"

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

export interface ComposerSelectionWriteIssue {
  scopeKey: string
  kind: "model" | "variant"
  attemptedValue: string
  selection: Selection
  error: unknown
  retrying: boolean
}

const [composerSelectionWriteIssueSignal, setComposerSelectionWriteIssueSignal] =
  createSignal<ComposerSelectionWriteIssue | null>(null)

export function composerSelectionWriteIssue(): ComposerSelectionWriteIssue | null {
  return composerSelectionWriteIssueSignal()
}

export function clearComposerSelectionWriteIssue(expected?: ComposerSelectionWriteIssue): void {
  const current = composerSelectionWriteIssueSignal()
  if (!current) return
  if (expected && current !== expected) return
  setComposerSelectionWriteIssueSignal(null)
}

export async function retryComposerSelectionWrite(expected?: ComposerSelectionWriteIssue): Promise<void> {
  const current = composerSelectionWriteIssueSignal()
  if (!current || current.retrying) return
  if (expected && current !== expected) return
  setComposerSelectionWriteIssueSignal({ ...current, retrying: true })
  try {
    await selectComposerSelection(current.selection)
  } catch {
    // selectComposerSelection records the refreshed error state for the composer.
  }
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
  retireStagedDraftModel()
  beginComposerModelProjection()
  batch(() => {
    setAppStore("composerModel", "")
    setAppStore("composerVariant", "")
    setAppStore("composerInheritedVariant", "")
    setAppStore("composerModelLoading", false)
    setAppStore("composerModelIssue", null)
    setComposerSelectionWriteIssueSignal(null)
  })
}

/** A delayed storage read may initialize only the launcher that started this recovery. */
export function captureStartupComposerModel() {
  const generation = composerModelSelectionGeneration
  return (authority: ApiAuthority, directory: string) => {
    if (generation !== composerModelSelectionGeneration || !isApiAuthorityCurrent(authority) ||
        boardStore.selectedSource ||
        projectDirectoryKey(settingsStore.directory) !== projectDirectoryKey(directory)) return
    restoreDraftComposerModel(directory)
  }
}

/** Initialize a new draft from its own explicit draft model choice when populated,
 * falling back to the connection-wide preference for fresh drafts. */
export function restoreDraftComposerModel(directory?: string): void {
  beginComposerModelProjection()
  setComposerSelectionWriteIssueSignal(null)
  const targetDirectory = directory ?? settingsStore.directory
  const key = workspaceComposerDraftKey("", "", targetDirectory)
  retireStagedDraftModel(key)
  const saved = composerDraftModel(key)
  batch(() => {
    setAppStore("composerModel", saved?.model ?? settingsStore.lastSelectedModel)
    setAppStore("composerVariant", saved?.variant ?? settingsStore.lastSelectedVariant)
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
    if (result.status === "ready" || result.status === "failed") {
      setComposerSelectionWriteIssueSignal(null)
    }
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

  const selection = resolveProjectModel({
    directory: boardStore.selectedSource?.directory ?? settingsStore.directory,
    model: selected, variant: appStore.composerVariant,
  })
  if (!selection.model) throw new Error(t("provider.test.model_not_projected"))
  await selectComposerSelection({ model: selected, variants: selection.availableVariants })
}

export async function selectComposerVariant(variant: string): Promise<void> {
  await selectComposerSelection({ variant: normalizedVariant(variant) || null })
}

type Selection = { model: string; variants: readonly string[] } | { variant: string | null }
type SelectionDiff = { model?: string; variant?: string | null }
interface SelectionQueue {
  tail: Promise<void>
  pending?: Promise<void>
  confirmed?: SessionConfigResponse
  selectedModel?: boolean
  selectedVariant?: boolean
}

const selectionQueues = new Map<string, SelectionQueue>()

export async function waitForPendingComposerModelSelection(target: {
  sessionID: string
  directory: string
  authority: ApiAuthority
}): Promise<void> {
  const key = JSON.stringify([target.authority.revision, projectDirectoryKey(target.directory), target.sessionID])
  const queue = selectionQueues.get(key)
  if (!queue?.pending) return
  await queue.pending
}

function modelSelectionDiff(selection: Selection, variant: string): SelectionDiff {
  if ("variant" in selection) return selection
  const clear = variant && !selection.variants.includes(variant)
  return { model: selection.model, ...(clear ? { variant: null } : {}) }
}

function confirmsSelection(saved: SessionConfigResponse, diff: SelectionDiff) {
  return (!diff.model || normalizedModel(saved.config.model) === diff.model) &&
    (diff.variant === undefined || projectSessionVariant(saved).explicit === (diff.variant ?? ""))
}

async function selectComposerSelection(selection: Selection) {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const selectedTarget = activeComposerModelSessionTarget()
  if (boardStore.selectedSource && !selectedTarget) {
    throw new Error("selectComposerModel: selected root Session is not resolved")
  }
  const signal = beginComposerModelProjection()
  const generation = ++composerModelSelectionGeneration
  const current = () => epoch === boardStore.selectEpoch && generation === composerModelSelectionGeneration &&
    isApiAuthorityCurrent(authority)
  if (!selectedTarget) {
    const diff = modelSelectionDiff(selection, appStore.composerVariant)
    const model = diff.model ?? appStore.composerModel
    const variant = diff.variant === undefined ? appStore.composerVariant : diff.variant ?? ""
    setAppStore({ composerModel: model, composerVariant: variant, composerModelLoading: false })
    setComposerDraftModel(workspaceComposerDraftKey("", "", settingsStore.directory), { model, variant },
      () => current() && !boardStore.selectedSource)
    return rememberComposerSelection({
      ...(diff.model ? { lastSelectedModel: model } : {}),
      ...(diff.variant !== undefined ? { lastSelectedVariant: variant } : {}),
    }, generation, authority)
  }

  const target = { ...selectedTarget, authority }
  const owns = () => current() && activeTargetMatches(target)
  const key = JSON.stringify([authority.revision, projectDirectoryKey(target.directory), target.sessionID])
  const queue: SelectionQueue = selectionQueues.get(key) ?? { tail: Promise.resolve() }
  selectionQueues.set(key, queue)
  const variant = appStore.composerVariant
  const issueKind: "model" | "variant" = "variant" in selection ? "variant" : "model"
  const attemptedValue = "variant" in selection ? (selection.variant ?? "") : selection.model
  // Only a server receipt or a canonical read can change a persisted projection.
  // A later click can supersede publication, but must still follow this write.
  const write = async () => {
    assertApiAuthorityCurrent(authority)
    const explicit = queue.confirmed ? projectSessionVariant(queue.confirmed).explicit : variant
    const diff = modelSelectionDiff(selection, explicit)
    let saved: SessionConfigResponse | undefined
    let failure: { error: unknown } | undefined
    try {
      saved = await patchSessionConfig({ ...target, diff })
    } catch (error) {
      assertApiAuthorityCurrent(authority)
      // Validation rejection leaves the previously confirmed configuration
      // intact. No optimistic value has been installed in the composer.
      if (error instanceof ApiError && error.status === 400 && !(owns() && signal.aborted)) {
        if (!queue.confirmed) {
          if (owns()) {
            setAppStore("composerModelLoading", false)
            setComposerSelectionWriteIssueSignal({
              scopeKey: key,
              kind: issueKind,
              attemptedValue,
              selection,
              error,
              retrying: false,
            })
          }
          throw error
        }
        saved = queue.confirmed
      }
      failure = { error }
    }
    assertApiAuthorityCurrent(authority)
    if (!saved?.config || (!failure && !confirmsSelection(saved, diff)) || (owns() && signal.aborted)) {
      // The server may have committed before the response was lost. A passive
      // refresh may also have raced the write. Read after the write settles.
      try {
        saved = await getSessionConfig(target)
      } catch (error) {
        queue.confirmed = undefined
        if (owns()) {
          beginComposerModelProjection()
          setAppStore({ composerModelLoading: false, composerModelIssue: { error, retrying: false } })
          setComposerSelectionWriteIssueSignal(null)
        }
        throw failure?.error ?? error
      }
    }
    assertApiAuthorityCurrent(authority)
    if (saved !== queue.confirmed && confirmsSelection(saved, diff)) {
      if (diff.model) queue.selectedModel = true
      if (diff.variant !== undefined) queue.selectedVariant = true
    }
    queue.confirmed = saved
    if (owns()) {
      beginComposerModelProjection()
      const model = normalizedModel(saved.config.model)
      const { explicit, inherited } = projectSessionVariant(saved)
      batch(() => {
        setAppStore({
          composerModel: model, composerVariant: explicit, composerInheritedVariant: inherited,
          composerModelLoading: false, composerModelIssue: null,
        })
        if (failure && !confirmsSelection(saved, diff)) {
          setComposerSelectionWriteIssueSignal({
            scopeKey: key,
            kind: issueKind,
            attemptedValue,
            selection,
            error: failure.error,
            retrying: false,
          })
        } else {
          setComposerSelectionWriteIssueSignal(null)
        }
      })
      if (queue.selectedModel || queue.selectedVariant) {
        await rememberComposerSelection({
          ...(queue.selectedModel ? { lastSelectedModel: model } : {}),
          ...(queue.selectedVariant ? { lastSelectedVariant: explicit } : {}),
        }, generation, authority)
      }
    }
    if (failure) throw failure.error
  }
  const result = queue.tail.then(write)
  const tail = result.then(() => {}, () => {})
  queue.tail = tail
  queue.pending = result
  try {
    await result
  } finally {
    if (queue.pending === result) queue.pending = undefined
    if (queue.tail === tail) selectionQueues.delete(key)
  }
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
