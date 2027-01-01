import { t } from "../utils/i18n"
// ── Task Service ──
// Responsibilities:
// - Select a task (stop SSE, clear the board, load board + transcript, start SSE)
// - Delete a task
// - Retry / cancel / interrupt a task (direct API)
// This module owns no render-side effects. Callers are responsible for
// driving UI updates through reactive Solid stores.

import { batch } from "solid-js"
import type { TaskSessionCancelResponse } from "@opencorvus-ai/sdk"
import { refreshWorkLedgerViews } from "../app/composer-runtime"
import {
  TaskArchiveRequestBody,
  TaskCancellationRequestBody,
  type TaskCancellationRequestBody as TaskCancellationRequestBodyValue,
} from "@opencorvus-ai/transport-protocol"

import { apiJson, ApiError, serverSettledRequest } from "./api"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { splitPathQuery } from "./api-state"
import { settleArchiveState, requestDeletion, type ArchiveDeletionOptions } from "./archive-state"
import { captureArchiveSelection } from "./conversation-session"
import { refreshConversationTurnArtifacts } from "./conversation"
import { isSelectedTaskSSEConnected, startSSE, stopSSE } from "./sse"
import { retireChatRequestProjection, setChatAttachments, messageStore } from "../store/messages"
import { clearConversationUiState, loadConversationUiStateForSource } from "../store/conversation-ui"
import {
  loadTasks,
  applyTasks,
  loadBoard,
  waitForTaskStop,
  selectedTaskDirectory,
  clearBoard,
  boardStore,
  setBoardStore,
  setSelectedSource,
  taskByID,
  activeTaskID,
  activeTaskSelectionError,
  rootTaskSessionID,
} from "../store/board"
import { settingsStore, setSettingsStore, saveSettings, workspaceRestoreDirectory } from "../store/settings"
import { taskScopedPath } from "./task-path"
import { projectDirectoryKey } from "../utils/project-directory"
import { taskOwningDirectory } from "./task-directory"
import type { DownloadBlobOutcome } from "./file-download"
import { downloadZipArchive } from "./project-archive"
import {
  applyDirectory,
  beginWorkspaceSelection,
  ownsWorkspaceSelection,
  requestWorkspaceSelection,
  isWorkspaceSelectionReady,
} from "./workspace"
import {
  retireConversationSource,
  hydrateTaskConversation,
  resetConversationProjection,
} from "./conversation"
import { resetSelectedLiveCursor } from "./selected-stream-cursor"
import { formatErrorDetails } from "./diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import { cardTreeStore } from "../store/card-tree"
import { AppLog } from "../utils/log"
import { requestTaskCancellation, type TaskCancellationSurface } from "./task-cancellation"
import {
  clearComposerModelProjection,
  composerVariantState,
  projectComposerModelFromSession,
  restoreDraftComposerModel,
} from "./composer-model"
import { verifyWorkLedgerArchiveState, workLedgerTaskExecution } from "./work-ledger"
import {
  initialSelectionWorkspaceLocation,
  pushWorkspaceLocation,
  replaceWorkspaceLocation,
  workspaceLocationFromSearch,
} from "./workspace-location"

// ── Types ──

export interface SelectTaskOptions {
  authority?: ApiAuthority
  selectionEpoch: number
  directory?: string
  /** Keep staged new-request files when only the composer intent changes. */
  preserveComposerAttachments?: boolean
  preserveSavedWorkspace?: boolean
}

// ── Helpers ──

function taskPath(taskID: string, suffix = ""): string {
  return taskScopedPath(taskID, taskOwningDirectory(taskID), suffix)
}

export function currentOpenCorvusModel(): string | undefined {
  return composerVariantState().model
}

export { currentOpenCorvusVariant } from "./composer-model"

export function currentOpenCorvusPromptModel():
  | {
      providerID: string
      modelID: string
    }
  | undefined {
  const model = currentOpenCorvusModel()
  if (!model) return undefined
  const slash = model.indexOf("/")
  return {
    providerID: model.slice(0, slash),
    modelID: model.slice(slash + 1),
  }
}

// ── Public: selectTask ──

/**
 * Switch to a task: stop SSE, reset message state, load board + transcript,
 * start SSE for the new task.
 * Pass an empty string to deselect all tasks.
 */
const TASK_SELECTION_INITIAL_TAIL_LIMIT = 8

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
}

export function isMissingTaskConversation(error: unknown, taskID: string, directory: string): boolean {
  if (!(error instanceof ApiError) || error.method !== "GET" || error.status !== 404) return false
  const { body } = error
  if (!body || typeof body !== "object" || !("name" in body) || body.name !== "NotFoundError") return false
  const { pathOnly, query } = splitPathQuery(error.path)
  if (!query?.directory || projectDirectoryKey(query.directory) !== projectDirectoryKey(directory)) return false
  const conversation = `task/${encodeURIComponent(taskID)}/conversation`
  return pathOnly === conversation || pathOnly === `${conversation}/events`
}

function ownsTaskLocation(taskID: string): boolean {
  if (typeof window === "undefined") return true
  try {
    const location = workspaceLocationFromSearch(window.location.search)
    return location?.kind === "task" && location.taskID === taskID
  } catch {
    return false
  }
}

function hasConversationPanelState(): boolean {
  return (
    !!messageStore.chatRequest ||
    messageStore.chatAttachments.length > 0 ||
    cardTreeStore.order.length > 0 ||
    Object.keys(cardTreeStore.cards).length > 0 ||
    cardTreeStore.screenshotItems.length > 0 ||
    cardTreeStore.rewindCursor !== null
  )
}

export async function selectTask(taskID: string, options: SelectTaskOptions): Promise<void> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  if (!ownsWorkspaceSelection(options.selectionEpoch)) return
  const nextTaskID = taskID || ""
  const explicitDirectory = options.directory?.trim() ?? ""

  // User admission handles the in-flight no-op before advancing the epoch.
  // An explicit new epoch must take over a pending hydrate, or its old owner
  // would become stale while nobody could settle taskSwitching.
  if (
    nextTaskID &&
    !boardStore.taskSwitching &&
    isWorkspaceSelectionReady({ kind: "task", id: nextTaskID, directory: explicitDirectory })
  ) {
    if (nextTaskID && boardStore.board && !boardStore.taskSwitching && !isSelectedTaskSSEConnected(nextTaskID)) {
      const directory = String(boardStore.board?.task?.directory || settingsStore.directory || "").trim()
      if (!directory) throw new Error("selectTask: selected task has no project directory")
      startSSE({ kind: "task", id: nextTaskID }, boardStore.taskSequence, { directory, authority })
    }
    return
  }
  if (
    !nextTaskID &&
    !boardStore.selectedSource &&
    !boardStore.board &&
    !boardStore.taskSwitching &&
    !hasConversationPanelState()
  ) {
    return
  }

  const taskItem = nextTaskID ? taskByID(nextTaskID) : null
  const taskDirectory = nextTaskID ? taskOwningDirectory(nextTaskID, explicitDirectory) : ""
  const ledgerTask = nextTaskID ? workLedgerTaskExecution(nextTaskID) : null
  const taskTitle = String(
    taskItem?.task?.title || ledgerTask?.title || nextTaskID,
  ).trim()
  const epoch = options.selectionEpoch

  // ── Synchronous phase ────────────────────────────────────────────────
  // Everything the UI needs to feel "switched instantly" happens here:
  // cancel in-flight work, wipe task-scoped stores, flip the selected ID,
  // flip taskSwitching=true so the top progress bar appears. Any async work
  // is deferred to the next phase under epoch guard so rapid-fire clicks
  // don't trample each other.
  retireChatRequestProjection()
  clearComposerModelProjection()
  retireConversationSource()
  if (!options.preserveComposerAttachments) setChatAttachments([])
  stopSSE()
  resetSelectedLiveCursor()
  batch(() => {
    if (nextTaskID) loadConversationUiStateForSource({ kind: "task", id: nextTaskID }, authority)
    else clearConversationUiState()
    setSelectedSource(
      nextTaskID ? { kind: "task", id: nextTaskID, ...(taskDirectory ? { directory: taskDirectory } : {}) } : null,
    )
    setBoardStore("selectEpoch", epoch)
    setBoardStore("taskSwitching", !!nextTaskID)
    clearBoard()
    resetConversationProjection({ scrollIntent: "bottom", cause: "task-switch" })
  })
  if (nextTaskID) {
    const immediateLocation = initialSelectionWorkspaceLocation({ kind: "task", id: nextTaskID })
    if (immediateLocation) pushWorkspaceLocation(immediateLocation)
  }

  if (!nextTaskID) {
    restoreDraftComposerModel()
    // Deselection has no async work; make sure any lingering progress UI
    // from a superseded switch is cleared.
    // Clear persisted workspace identity so next launch does not resume a
    // task the user just deselected.
    if (options.preserveSavedWorkspace) return
    setSettingsStore("workspaceTaskID", "")
    setSettingsStore("workspaceDirectory", "")
    await saveSettings({ fields: ["workspaceTaskID", "workspaceDirectory"] })
    return
  }

  // ── Async phase ──────────────────────────────────────────────────────
  const stale = () => !isApiAuthorityCurrent(authority) || boardStore.selectEpoch !== epoch
  const selection = captureArchiveSelection({ kind: "task", taskID: nextTaskID, directory: taskDirectory, authority })

  try {
    let selectedDirectory = ""
    try {
      // Cross-project switch: apply the new directory so every project-scoped
      // Project-scoped API traffic targets the correct
      // backend Instance before we load the new task's board.
      const needsProjectSwitch = taskDirectory && projectDirectoryKey(taskDirectory) !== projectDirectoryKey(settingsStore.directory)
      if (needsProjectSwitch) {
        const applied = await applyDirectory(taskDirectory, {
          authority,
          save: true,
          preserveSelection: true,
          selectionEpoch: epoch,
        })
        if (!applied) return
        if (stale()) return
      }
      if (explicitDirectory && !needsProjectSwitch) {
        await loadTasks({ requireFresh: true, authority })
        if (stale()) return
      }

      const conversationDirectory = (taskDirectory || settingsStore.directory || "").trim()
      const consumed = await hydrateTaskConversation(nextTaskID, {
        authority,
        scrollIntent: "bottom",
        resetCause: "task-switch-hydrate",
        tailLimit: TASK_SELECTION_INITIAL_TAIL_LIMIT,
        directory: conversationDirectory || undefined,
      })
      if (stale()) return

      selectedDirectory = taskOwningDirectory(nextTaskID)
      const rootSessionID = rootTaskSessionID()
      if (!rootSessionID) throw new Error(`selectTask: task ${nextTaskID} has no root session`)
      startSSE({ kind: "task", id: nextTaskID }, consumed, {
        directory: selectedDirectory,
        authority,
        refreshComposerModelOnConnect: false,
      })
      void projectComposerModelFromSession(
        { sessionID: rootSessionID, directory: selectedDirectory, authority },
        () => !stale() && ownsWorkspaceSelection(epoch) && activeTaskID() === nextTaskID,
      )
    } catch (error) {
      if (stale() && isAbortError(error)) return
      if (isMissingTaskConversation(error, nextTaskID, taskDirectory)) {
        const cleanupEpoch = selection.cleanupEpoch()
        if (stale() || cleanupEpoch === undefined || !ownsTaskLocation(nextTaskID)) {
          throw new DOMException("Task selection superseded", "AbortError")
        }
        // Deselection replaces the matching history entry through setSelectedSource(null).
        await reconcileRemovedTask(nextTaskID, taskDirectory, "missing", selection)
        if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(cleanupEpoch)) {
          throw new DOMException("Task selection superseded", "AbortError")
        }
        refreshWorkLedgerViews({ taskID: nextTaskID })
        void loadTasks({ requireFresh: true, authority }).catch((cause) => {
          if (isApiAuthorityCurrent(authority)) AppLog.warn("task", t("task_scope.load_failed"), {
            taskID: nextTaskID, error: formatErrorDetails(cause),
          })
        })
        throw error
      }
      if (!stale()) {
        stopSSE()
        batch(() => {
          // A failed continuation still owns its last committed page. Preserve
          // that projection and cursor for recovery of the selected source.
          if (boardStore.board?.task?.id !== nextTaskID) {
            clearBoard()
            resetConversationProjection({ scrollIntent: "bottom", cause: "task-switch-failed" })
          }
          setBoardStore("taskSelectionError", {
            selectionEpoch: epoch,
            taskID: nextTaskID,
            directory: taskDirectory,
            title: taskTitle,
            summary: formatErrorSummary(error),
            details: formatErrorDetails(error),
          })
        })
      }
      throw error
    }

    // Persist this explicit Task selection through the current host settings.
    // Cold start resolves the same identity through the global exact reader.
    const restoreDir = workspaceRestoreDirectory(selectedDirectory)
    setSettingsStore("workspaceTaskID", nextTaskID)
    setSettingsStore("workspaceDirectory", restoreDir)
    await saveSettings({ fields: ["workspaceTaskID", "workspaceDirectory"] })
    if (!stale()) replaceWorkspaceLocation({ kind: "task", taskID: nextTaskID })
  } finally {
    // Only clear the progress flag if we are still the active selection.
    // A newer selectTask() call has taken over and will manage its own flag.
    if (!stale()) {
      setBoardStore("taskSwitching", false)
    }
  }
}

export async function retrySelectedTaskSelection(): Promise<void> {
  const authority = captureApiAuthority()
  const failure = activeTaskSelectionError()
  if (!failure) return
  const admission = await requestWorkspaceSelection({ kind: "task", id: failure.taskID, directory: failure.directory })
  if (admission.kind === "unchanged") return
  await selectTask(failure.taskID, { directory: failure.directory, selectionEpoch: admission.epoch, authority })
}

// ── Public: setTaskArchived ──

type TaskRecordTarget = { taskID: string; directory: string; authority?: ApiAuthority }

export type TaskArchiveReceipt = {
  settled: boolean
  admissionSequence: number
  cleanupEpoch?: number
}

export function setTaskArchived(
  target: TaskRecordTarget,
  archived: true,
  provenance: TaskCancellationRequestBodyValue,
): Promise<TaskArchiveReceipt>
export function setTaskArchived(target: TaskRecordTarget, archived: false): Promise<TaskArchiveReceipt>
export async function setTaskArchived(
  target: TaskRecordTarget,
  archived: boolean,
  provenance?: TaskCancellationRequestBodyValue,
): Promise<TaskArchiveReceipt> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const taskID = target.taskID.trim()
  const directory = target.directory.trim()
  if (!taskID || !directory) {
    throw new Error("setTaskArchived: taskID and directory are required")
  }
  const body = TaskArchiveRequestBody.parse(
    archived
      ? {
          archived,
          ...TaskCancellationRequestBody.parse(provenance),
        }
      : { archived },
  )
  const request = {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  } satisfies Parameters<typeof apiJson>[1]
  const path = taskScopedPath(taskID, directory, "/archive")
  const selection = captureArchiveSelection({ kind: "task", taskID, directory, authority })
  const { admissionSequence } = selection
  await settleArchiveState({
    authority,
    write: async () => {
      const receipt = await apiJson<unknown>(path, archived ? serverSettledRequest(request) : request)
      if (receipt !== true) throw new Error("The Task archive receipt is invalid.")
    },
    verify: () => verifyWorkLedgerArchiveState({ kind: "task", taskID, directory, authority, archived }),
  })
  if (!isApiAuthorityCurrent(authority)) return { settled: false, admissionSequence }
  if (archived) {
    const cleanupEpoch = await reconcileRemovedTask(taskID, directory, "archive", selection)
    return { settled: true, admissionSequence, ...(cleanupEpoch !== undefined ? { cleanupEpoch } : {}) }
  } else {
    void loadTasks({ requireFresh: true, authority }).catch((error) => {
      if (!isApiAuthorityCurrent(authority)) return
      AppLog.error("task", "failed to refresh tasks after confirmed restore", {
        taskID,
        error: formatErrorDetails(error),
        diagnosticID: `task:restore-refresh-failed:${taskID}`,
        diagnosticTitle: error instanceof Error ? error.message : String(error),
        diagnosticMessage: error instanceof Error ? error.message : String(error),
        diagnosticDetails: formatErrorDetails(error),
      })
    })
    return { settled: true, admissionSequence }
  }
}

function removeTaskProjection(taskID: string, directory: string): void {
  const keep = (item: typeof boardStore.tasks[number] | typeof boardStore.pendingTasks[number]) =>
    (!!item.task.directory && projectDirectoryKey(item.task.directory) !== projectDirectoryKey(directory)) ||
    (item.task.id !== taskID && (!("requestID" in item) || item.requestID !== taskID))
  applyTasks(boardStore.tasks.filter(keep), boardStore.pendingTasks.filter(keep))
}

async function reconcileRemovedTask(
  taskID: string, directory: string, operation: "archive" | "delete" | "missing",
  selection: ReturnType<typeof captureArchiveSelection>,
): Promise<number | undefined> {
  try {
    removeTaskProjection(taskID, directory)
    const ownsSavedTask = selection.ownsSavedTask()
    if (selection.cleanupEpoch() !== undefined) {
      const nextEpoch = beginWorkspaceSelection()
      await selectTask("", { selectionEpoch: nextEpoch, preserveSavedWorkspace: !ownsSavedTask })
      return nextEpoch
    } else if (ownsSavedTask) {
      setSettingsStore({ workspaceTaskID: "", workspaceDirectory: "" })
      await saveSettings({ fields: ["workspaceTaskID", "workspaceDirectory"] })
    }
    return undefined
  } catch (error) {
    AppLog.error("task", t(operation === "missing" ? "chat.task_load_failed" : "committed.refresh"), {
      taskID,
      operation,
      error: formatErrorDetails(error),
      diagnosticID: `task:${operation}-projection-reconcile-failed:${taskID}`,
      diagnosticTitle: error instanceof Error ? error.message : String(error),
      diagnosticMessage: error instanceof Error ? error.message : String(error),
      diagnosticDetails: formatErrorDetails(error),
    })
    return undefined
  }
}

function taskDeletionReceipt(value: unknown, taskID: string) {
  if (value && typeof value === "object" &&
      "committed" in value && value.committed === true &&
      "disposition" in value && value.disposition === "tombstoned" &&
      "auditGraphRetained" in value && value.auditGraphRetained === true &&
      "browserPreviewEvidenceRetained" in value && typeof value.browserPreviewEvidenceRetained === "boolean" &&
      "taskID" in value && value.taskID === taskID && "outcome" in value) {
    if (value.outcome === "deleted") return { outcome: value.outcome } as const
    if (value.outcome === "deleted_with_residue" &&
        "message" in value && typeof value.message === "string" && value.message.length > 0 &&
        "residuePaths" in value && Array.isArray(value.residuePaths) && value.residuePaths.length > 0 &&
        value.residuePaths.every((path: unknown) => typeof path === "string" && path.length > 0)) {
      return { outcome: value.outcome, message: value.message, residuePaths: value.residuePaths } as const
    }
  }
  throw new Error("The Task deletion receipt is invalid.")
}

/**
 * Delete the confirmed task in its owning project.
 * Returns true on a committed server receipt, including deletion replay.
 */
export async function deleteTask(target: TaskRecordTarget & ArchiveDeletionOptions, provenance: TaskCancellationRequestBodyValue): Promise<boolean> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const taskID = target.taskID.trim()
  const directory = target.directory.trim()
  if (!taskID || !directory) throw new Error("deleteTask: taskID and directory are required")
  const body = TaskCancellationRequestBody.parse(provenance)
  const selection = captureArchiveSelection({ kind: "task", taskID, directory, authority })
  const receipt = taskDeletionReceipt(await requestDeletion(taskScopedPath(taskID, directory), authority, target, body), taskID)
  if (receipt.outcome === "deleted_with_residue" && isApiAuthorityCurrent(authority)) {
    AppLog.warn("task", "task tombstoned with artifact cleanup residue", {
      taskID,
      residuePaths: receipt.residuePaths,
      diagnosticID: `task:delete-artifact-cleanup-residue:${taskID}`,
      diagnosticTitle: receipt.message,
      diagnosticMessage: receipt.message,
      diagnosticDetails: receipt.residuePaths.join("\n"),
    })
  }
  if (isApiAuthorityCurrent(authority)) await reconcileRemovedTask(taskID, directory, "delete", selection)
  return true
}

// ── Public: renameTask ──

/**
 * Rename a task in place. Trimming and length enforcement match the server-side
 * Zod schema (1–200 chars after trim). Invalid client-side input returns false;
 * backend failures reject; a later refresh error retains the committed result
 * and the original read error in the board store and diagnostic log.
 */
export async function renameTask(target: TaskRecordTarget, title: string): Promise<boolean> {
  const taskID = target.taskID.trim()
  if (!taskID) return false
  const trimmed = title.trim()
  if (!trimmed || trimmed.length > 200) return false
  const authority = target.authority ?? captureApiAuthority()
  await apiJson(taskScopedPath(taskID, target.directory, "/title"), {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: trimmed }),
  })
  if (!isApiAuthorityCurrent(authority)) return true
  try {
    await loadTasks({ requireFresh: true, authority })
    if (isApiAuthorityCurrent(authority) && activeTaskID() === taskID) {
      await loadBoard({ authority })
      await refreshConversationTurnArtifacts()
    }
  } catch (error) {
    if (isApiAuthorityCurrent(authority)) {
      AppLog.warn("task", "Task rename committed; refresh failed", { taskID, error: formatErrorDetails(error) })
    }
  }
  return true
}

// ── Public: downloadTaskProjectArchive ──

/**
 * Download a ZIP containing the task's project files plus its persisted
 * execution-flow projections.
 */
export async function downloadTaskProjectArchive(input: { taskID: string; directory: string }): Promise<DownloadBlobOutcome> {
  const taskID = String(input.taskID || "").trim()
  if (!taskID) throw new TypeError("downloadTaskProjectArchive: taskID is required")
  return downloadZipArchive({
    path: taskScopedPath(taskID, input.directory, "/project-archive"),
  })
}

// ── Public: sendOperatorSteer ──

export interface OperatorSteerResult {
  task_id: string
  session_id: string
  request_id: string
  wake_status: "accepted"
}

class OperatorSteerInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "OperatorSteerInputError"
  }
}

/**
 * Record targeted operator steer as a durable coordination request. This is
 * the only route the inline agent steer box may call.
 */
export async function sendOperatorSteer(
  taskID: string,
  sessionID: string,
  requestID: string,
  message: string,
): Promise<OperatorSteerResult> {
  const text = message.trim()
  if (!taskID) throw new OperatorSteerInputError("No active task is selected for operator steer.")
  if (!sessionID) throw new OperatorSteerInputError("No target agent session is available for operator steer.")
  if (!text) throw new OperatorSteerInputError("Operator steer message is empty.")
  return (await apiJson(taskPath(taskID, `/session/${encodeURIComponent(sessionID)}/operator-steer`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request_id: requestID, message: text }),
  })) as OperatorSteerResult
}

// ── Public: cancelAgentSession ──

/**
 * Cancel a task child-agent session without changing global orchestration.
 * Running tool chips call this too because tools execute inside the session.
 */
export async function cancelAgentSession(taskID: string, sessionID: string): Promise<void> {
  if (!taskID || !sessionID || activeTaskID() !== taskID) return
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const owns = () => isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch && activeTaskID() === taskID
  const receipt = await apiJson<TaskSessionCancelResponse>(
    taskPath(taskID, `/session/${encodeURIComponent(sessionID)}/cancel`),
    { method: "POST", authority },
  )
  if (!owns()) return
  if (receipt.task_id !== taskID || receipt.session_id !== sessionID) {
    throw new Error("Child cancellation receipt identity mismatch")
  }
  await loadBoard({ authority, requireFresh: true })
  // The originating card decides whether this occurrence is still running.
  if (owns() && receipt.cancelled !== true) throw new Error(t("chat.stop_unconfirmed"))
}

// ── Public: cancelTask ──

/**
 * Cancel the given task. Direct API call, no LLM involvement.
 */
export async function cancelTask(
  target: TaskRecordTarget,
  input: { surface: TaskCancellationSurface; reason: string },
): Promise<void> {
  const { taskID, directory } = target
  const authority = target.authority ?? captureApiAuthority()
  if (!taskID) return
  const epoch = boardStore.selectEpoch
  const owns = () => isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch &&
    taskID === activeTaskID() && projectDirectoryKey(directory) === projectDirectoryKey(selectedTaskDirectory())
  const selected = owns()
  const receipt = await requestTaskCancellation({
    authority,
    taskID,
    directory,
    surface: input.surface,
    reason: input.reason,
  })
  if (!selected || !owns()) return
  refreshWorkLedgerViews({ taskID })
  await loadBoard({ authority, requireFresh: true })
  if (receipt.status === "cancelling" && owns()) {
    await waitForTaskStop(receipt, owns)
    if (owns()) refreshWorkLedgerViews({ taskID })
  }
}
