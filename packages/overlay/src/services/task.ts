// ── Task Service ──
// Responsibilities:
// - Select a task (stop SSE, clear the board, load board + transcript, start SSE)
// - Delete a task
// - Retry / cancel / interrupt a task (direct API)
// This module owns no render-side effects. Callers are responsible for
// driving UI updates through reactive Solid stores.

import { batch } from "solid-js"
import {
  TaskArchiveRequestBody,
  TaskCancellationRequestBody,
  type TaskCancellationRequestBody as TaskCancellationRequestBodyValue,
} from "@opencorvus-ai/transport-protocol"

import { apiJson, ApiError, serverSettledRequest } from "./api"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { settleArchiveState } from "./archive-state"
import { isSelectedTaskSSEConnected, startSSE, stopSSE } from "./sse"
import { retireChatRequestProjection, setChatAttachments, messageStore } from "../store/messages"
import { clearConversationUiState, loadConversationUiStateForSource } from "../store/conversation-ui"
import {
  loadTasks,
  applyTasks,
  loadBoard,
  clearBoard,
  boardStore,
  setBoardStore,
  setSelectedSource,
  taskByID,
  activeTaskID,
  rootTaskSessionID,
} from "../store/board"
import { settingsStore, setSettingsStore, saveSettings, workspaceRestoreDirectory } from "../store/settings"
import { appStore } from "../store/app"
import { taskScopedPath } from "./task-path"
import { taskOwningDirectory } from "./task-directory"
import { downloadProjectArchive } from "./project-archive"
import {
  applyDirectory,
  beginWorkspaceSelection,
  ownsWorkspaceSelection,
  requestWorkspaceSelection,
  isWorkspaceSelectionReady,
} from "./workspace"
import {
  cancelConversationReplay,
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
  projectComposerModelFromSession,
  restoreDraftComposerModel,
} from "./composer-model"
import { verifyWorkLedgerArchiveState, workLedgerTaskExecution } from "./work-ledger"
import { replaceWorkspaceLocation } from "./workspace-location"

// ── Types ──

export interface SelectTaskOptions {
  authority?: ApiAuthority
  selectionEpoch: number
  directory?: string
  /** Keep staged new-request files when only the composer intent changes. */
  preserveComposerAttachments?: boolean
}

// ── Helpers ──

function taskPath(taskID: string, suffix = ""): string {
  return taskScopedPath(taskID, taskOwningDirectory(taskID), suffix)
}

export function currentOpenCorvusModel(): string | undefined {
  const model = appStore.composerModel
  return typeof model === "string" && model.includes("/") && model.trim() === model ? model : undefined
}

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
// Task IDs are opencorvus identifiers: a lowercase prefix, an underscore, and
// a ULID/base32 body, optionally with hyphens (requestIDs). Anything outside
// [A-Za-z0-9_-] (path separators, whitespace, colons, etc.) indicates the
// caller passed a corrupted value — for example a mission message metadata
// field polluted with a filesystem path. Fail loudly so the call stack points
// directly at the source instead of triggering silent 400-request floods.
const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const TASK_SELECTION_INITIAL_TAIL_LIMIT = 8

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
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

  if (nextTaskID && !TASK_ID_PATTERN.test(nextTaskID)) {
    throw new Error(`selectTask: invalid taskID ${JSON.stringify(nextTaskID)} — expected [A-Za-z0-9_-]{1,128}`)
  }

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
  const taskDirectory =
    nextTaskID ? explicitDirectory || taskOwningDirectory(nextTaskID) : ""
  if (nextTaskID && explicitDirectory && (
    taskItem || boardStore.board?.task?.id === nextTaskID ||
    (boardStore.selectedSource?.kind === "task" && boardStore.selectedSource.id === nextTaskID)
  ) && taskOwningDirectory(nextTaskID) !== explicitDirectory) {
    throw new Error(`task ${nextTaskID} has inconsistent project directories`)
  }
  const ledgerTask = nextTaskID ? workLedgerTaskExecution(nextTaskID) : null
  const taskTitle = String(
    taskItem?.task?.title || taskItem?.overview?.headline || ledgerTask?.title || nextTaskID,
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
  cancelConversationReplay()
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
    setBoardStore("taskSelectionError", null)
    clearBoard()
    resetConversationProjection({ scrollIntent: "bottom", cause: "task-switch" })
  })

  if (!nextTaskID) {
    restoreDraftComposerModel()
    // Deselection has no async work; make sure any lingering progress UI
    // from a superseded switch is cleared.
    // Clear persisted workspace identity so next launch does not resume a
    // task the user just deselected.
    setSettingsStore("workspaceTaskID", "")
    setSettingsStore("workspaceDirectory", "")
    await saveSettings({ fields: ["workspaceTaskID", "workspaceDirectory"] })
    return
  }

  // ── Async phase ──────────────────────────────────────────────────────
  const stale = () => !isApiAuthorityCurrent(authority) || boardStore.selectEpoch !== epoch

  try {
    let selectedDirectory = ""
    try {
      // Cross-project switch: apply the new directory so every project-scoped
      // Project-scoped API traffic targets the correct
      // backend Instance before we load the new task's board.
      const needsProjectSwitch = taskDirectory && taskDirectory !== settingsStore.directory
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
      const lastSequence = await hydrateTaskConversation(nextTaskID, {
        authority,
        scrollIntent: "bottom",
        resetCause: "task-switch-hydrate",
        tailLimit: TASK_SELECTION_INITIAL_TAIL_LIMIT,
        directory: conversationDirectory || undefined,
      })
      if (stale()) return

      selectedDirectory = taskOwningDirectory(nextTaskID)
      startSSE({ kind: "task", id: nextTaskID }, lastSequence, { directory: selectedDirectory, authority })
      const rootSessionID = rootTaskSessionID()
      if (!rootSessionID) throw new Error(`selectTask: task ${nextTaskID} has no root session`)
      void projectComposerModelFromSession(
        { sessionID: rootSessionID, directory: selectedDirectory, authority },
        () => !stale() && ownsWorkspaceSelection(epoch) && activeTaskID() === nextTaskID,
      )
    } catch (error) {
      if (stale() && isAbortError(error)) return
      if (!stale()) {
        stopSSE()
        batch(() => {
          clearBoard()
          resetConversationProjection({ scrollIntent: "bottom", cause: "task-switch-failed" })
          setBoardStore("taskSelectionError", {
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
  const failure = boardStore.taskSelectionError
  if (!failure) return
  if (boardStore.selectedSource?.kind !== "task" || boardStore.selectedSource.id !== failure.taskID) return
  const admission = await requestWorkspaceSelection({ kind: "task", id: failure.taskID, directory: failure.directory })
  if (admission.kind === "unchanged") return
  await selectTask(failure.taskID, { directory: failure.directory, selectionEpoch: admission.epoch, authority })
}

// ── Public: setTaskArchived ──

type TaskRecordTarget = { taskID: string; directory: string; authority?: ApiAuthority }

export function setTaskArchived(
  target: TaskRecordTarget,
  archived: true,
  provenance: TaskCancellationRequestBodyValue,
): Promise<void>
export function setTaskArchived(target: TaskRecordTarget, archived: false): Promise<void>
export async function setTaskArchived(
  target: TaskRecordTarget,
  archived: boolean,
  provenance?: TaskCancellationRequestBodyValue,
): Promise<void> {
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
  await settleArchiveState({
    authority,
    write: async () => {
      const receipt = await apiJson<unknown>(path, archived ? serverSettledRequest(request) : request)
      if (receipt !== true) throw new Error("The Task archive receipt is invalid.")
    },
    verify: () => verifyWorkLedgerArchiveState({ kind: "task", taskID, directory, authority, archived }),
  })
  if (!isApiAuthorityCurrent(authority)) return
  if (archived) {
    await reconcileRemovedTaskAfterCommit(taskID, "archive")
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
  }
}

function removeTaskProjection(taskID: string): void {
  const keep = (item: any) => item?.task?.id !== taskID && item?.id !== taskID && item?.requestID !== taskID
  applyTasks(boardStore.tasks.filter(keep), boardStore.pendingTasks.filter(keep))
}

async function reconcileRemovedTaskAfterCommit(taskID: string, operation: "archive" | "delete"): Promise<void> {
  try {
    removeTaskProjection(taskID)
    if (activeTaskID() === taskID) await selectTask("", { selectionEpoch: beginWorkspaceSelection() })
  } catch (error) {
    AppLog.error("task", "failed to reconcile task projection after committed mutation", {
      taskID,
      operation,
      error: formatErrorDetails(error),
      diagnosticID: `task:${operation}-projection-reconcile-failed:${taskID}`,
      diagnosticTitle: error instanceof Error ? error.message : String(error),
      diagnosticMessage: error instanceof Error ? error.message : String(error),
      diagnosticDetails: formatErrorDetails(error),
    })
  }
}

function isCommittedTaskDeletion(error: unknown, taskID: string): error is ApiError {
  if (!(error instanceof ApiError) || error.status !== 500) return false
  if (!error.body || typeof error.body !== "object") return false
  const body = error.body as { name?: unknown; data?: unknown }
  if (body.name !== "TaskArtifactDeletionCommittedError" || !body.data || typeof body.data !== "object") return false
  const data = body.data as { committed?: unknown; taskIDs?: unknown }
  return data.committed === true && Array.isArray(data.taskIDs) && data.taskIDs.includes(taskID)
}

/**
 * Delete the confirmed task in its owning project.
 * Returns true on a committed server receipt, including deletion replay.
 */
export async function deleteTask(target: TaskRecordTarget, provenance: TaskCancellationRequestBodyValue): Promise<boolean> {
  const authority = target.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const taskID = target.taskID.trim()
  const directory = target.directory.trim()
  if (!taskID || !directory) throw new Error("deleteTask: taskID and directory are required")
  const body = TaskCancellationRequestBody.parse(provenance)
  try {
    const receipt = await apiJson<unknown>(
      taskScopedPath(taskID, directory),
      serverSettledRequest({
        authority,
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    )
    if (receipt !== true) throw new Error("The Task deletion receipt is invalid.")
  } catch (error) {
    if (!isApiAuthorityCurrent(authority) || !isCommittedTaskDeletion(error, taskID)) throw error
    AppLog.warn("task", "task row deleted with artifact cleanup residue", {
      taskID,
      error: formatErrorDetails(error),
      diagnosticID: `task:delete-artifact-cleanup-residue:${taskID}`,
      diagnosticTitle: error.message,
      diagnosticMessage: error.message,
      diagnosticDetails: formatErrorDetails(error),
    })
  }
  if (isApiAuthorityCurrent(authority)) await reconcileRemovedTaskAfterCommit(taskID, "delete")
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
export async function downloadTaskProjectArchive(input: { taskID: string; directory: string }): Promise<boolean> {
  const taskID = String(input.taskID || "").trim()
  if (!taskID) return false
  return downloadProjectArchive({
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

export class OperatorSteerInputError extends Error {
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
  if (!taskID || !sessionID) return
  await apiJson(taskPath(taskID, `/session/${encodeURIComponent(sessionID)}/cancel`), {
    method: "POST",
  })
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
  await requestTaskCancellation({
    authority,
    taskID,
    directory,
    surface: input.surface,
    reason: input.reason,
  })
  if (isApiAuthorityCurrent(authority)) await loadBoard({ authority })
}

// ── Public: interruptTask ──

/**
 * Interrupt an active task: abort any in-flight chat request, then cancel
 * the task via direct API. This is the unified "stop" operation.
 */
export async function interruptTask(taskID: string): Promise<boolean> {
  const authority = captureApiAuthority()
  if (!taskID) return false
  try {
    await requestTaskCancellation({
      authority,
      taskID,
      directory: taskOwningDirectory(taskID),
      surface: "overlay.interrupt_task",
      reason: "Operator interrupted the active task",
    })
    if (isApiAuthorityCurrent(authority)) await loadBoard({ authority })
    return true
  } catch (e) {
    if (e instanceof ApiAuthorityChangedError) throw e
    console.error("[interruptTask] failed", { error: String(e), taskID })
    return false
  }
}
