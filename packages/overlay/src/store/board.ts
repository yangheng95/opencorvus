import type { TaskCancelResponse, TaskGlobalListResponse } from "@opencorvus-ai/sdk"
import { reconcile, unwrap } from "solid-js/store"
import { batch, createEffect, createRoot } from "solid-js"
import { ApiError, apiJson, apiRequest } from "../services/api"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { directoryScopedPath } from "../services/task-path"
import { formatErrorDetails } from "../utils/error-details"
import { t } from "../utils/i18n"
import { AppLog } from "../utils/log"
import type {
  Board, TaskRow, TaskBoard, PendingTask, VisibleTask, LoadBoardOptions, LoadTasksOptions,
} from "./board.types"
import { validateBoardData } from "./board.snapshot"
import { reconcileTaskItems, taskUpdatedAt, taskIDForGlobalOrder, sortedTasks } from "./board.items"
import { boardStore, setBoardStore, activeTaskID, agreedTaskDirectory, cancelledTaskExecutionEndedAt } from "./board.selection"
import {
  workLedgerPresentationStatus,
  workLedgerSessionExecution,
  workLedgerTaskExecution,
} from "../services/work-ledger"

export type { Board, TaskRow, TaskBoard, LoadBoardOptions, LoadTasksOptions } from "./board.types"
export { validateBoardData } from "./board.snapshot"
export {
  type BoardSource, type TaskSelectionError, boardStore, setBoardStore, currentProjectMetadata, currentProjectVcs,
  activeTaskSelectionError, setSelectedSource, rootTaskSessionID, selectedTaskDirectory, selectedConversationDirectory,
  activeTaskID, cancelledTaskExecutionEndedAt, activeBrowserPreviewTaskID, activeSessionID,
} from "./board.selection"

// ── Loaders ──

// Module-level runtime state (replaces .state proxy fields).
let _boardRetryTimer: ReturnType<typeof setTimeout> | null = null
let _boardLoading: { controller: AbortController; promise: Promise<void>; authority: ApiAuthority; selectionEpoch: number; taskID: string } | null = null
let boardGeneration = 0
let _boardQueued = false
let _tasksLoading: {
  controller: AbortController
  promise: Promise<void>
  trailing?: Promise<void>
  authority: ApiAuthority
} | null = null
let _taskListGeneration = 0

const TASK_LIST_PAGE_SIZE = 10

// Board-derived goal evidence, interaction cards, and attachment controls are
// projected by services/tree-writer.ts. Register a callback here so the
// projection runs exactly once after each applied board delta instead of
// relying on a shallow reactive read of `boardStore.board`.
let _boardProjectionHandler: (() => void) | null = null

export function setBoardProjectionHandler(handler: (() => void) | null): void {
  _boardProjectionHandler = handler
}

function notifyBoardProjection(): void {
  _boardProjectionHandler?.()
}

function selectedTaskOwningDirectory(taskID: string): string {
  const boardTask = boardStore.board?.task
  const boardDirectory =
    boardTask?.id === taskID && typeof boardTask.directory === "string" ? boardTask.directory.trim() : ""
  const row = boardStore.tasks.find((item) => item?.task?.id === taskID)
  const rowDirectory = typeof row?.task?.directory === "string" ? row.task.directory.trim() : ""
  const selectedSource = boardStore.selectedSource
  const sourceDirectory =
    selectedSource?.kind === "task" && selectedSource.id === taskID && typeof selectedSource.directory === "string"
      ? selectedSource.directory.trim()
      : ""
  return agreedTaskDirectory(taskID, boardDirectory, rowDirectory, sourceDirectory)
}

// ── Fine-grained board update ──
//
// The server returns the entire board object on every refresh; replacing
// `boardStore.board` wholesale (`setBoardStore("board", data)`) bypasses
// SolidJS's fine-grained reactivity contract — every memo that reads any
// `boardStore.board.*` field gets invalidated, even when only one field
// (e.g. a Goal activity, review association, or acceptance facet) actually changed.
//
// `applyBoardDelta` performs a per-field shallow JSON diff and only writes
// back the keys whose serialised value differs. Downstream memos that read
// only unchanged fields (interactions, task, etc.) stop firing on dense
// server-sent event bursts that mutate just one corner of the tree.
//
// Compare raw snapshot values without allocating serialized copies of both boards.
function fieldChanged(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return false
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return true
  if (Array.isArray(a)) return !Array.isArray(b) || a.length !== b.length || a.some((v, i) => fieldChanged(v, b[i]))
  const keys = Object.keys(a)
  return Array.isArray(b) || keys.length !== Object.keys(b).length ||
    keys.some(key => !Object.hasOwn(b, key) || fieldChanged(a[key], b[key]))
}

function applyBoardDelta(data: TaskBoard): boolean {
  if (data == null || typeof data !== "object") {
    if (boardStore.board !== null) {
      setBoardStore("board", null)
      return true
    }
    return false
  }
  const old = unwrap(boardStore.board)
  if (!old || old.kind === "session") {
    setBoardStore("board", reconcile(data, { merge: false }))
    return true
  }
  // Update keys present in the new payload, only when their content changed.
  const seenKeys = new Set<string>()
  let changed = false
  for (const key of Object.keys(data) as (keyof TaskBoard)[]) {
    seenKeys.add(key)
    if (fieldChanged(old[key], data[key])) {
      // Each field is a complete server snapshot. A plain object setter merges
      // omitted terminal facts into the next epoch instead of removing them.
      setBoardStore("board", key, reconcile(data[key]))
      changed = true
    }
  }
  // Drop keys the server no longer reports — set to undefined so reactive
  // readers see the field disappear instead of holding a stale value.
  for (const key of Object.keys(old) as (keyof Board)[]) {
    if (seenKeys.has(key)) continue
    setBoardStore("board", key, undefined)
    changed = true
  }
  return changed
}

function clearBoardRetry(): void {
  if (_boardRetryTimer) {
    clearTimeout(_boardRetryTimer)
    _boardRetryTimer = null
  }
  setBoardRetryCount(0)
}

function retryBoard(): void {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  if (!activeTaskID() || _boardRetryTimer) return
  const delay = Math.min(1000 * Math.pow(2, Math.min(boardStore.boardRetryCount, 4)), 15000)
  setBoardRetryCount(boardStore.boardRetryCount + 1)
  _boardRetryTimer = setTimeout(() => {
    _boardRetryTimer = null
    if (!isApiAuthorityCurrent(authority) || epoch !== boardStore.selectEpoch) return
    observeScheduledBoardLoad("retry", loadBoard({ authority }))
  }, delay)
}

function observeScheduledBoardLoad(owner: string, promise: Promise<void>): void {
  void promise.catch((error) => {
    console.error(`[board] scheduled ${owner} refresh failed`, error)
  })
}

export async function loadBoard(options: LoadBoardOptions = {}): Promise<void> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const epoch = boardStore.selectEpoch
  const generation = boardGeneration
  if (_boardLoading && (!isApiAuthorityCurrent(_boardLoading.authority) || _boardLoading.selectionEpoch !== epoch || _boardLoading.taskID !== activeTaskID())) {
    _boardLoading.controller.abort()
    _boardLoading = null
    _boardQueued = false
  }
  let taskID = activeTaskID()
  if (!taskID) {
    setBoardStore("board", null)
    setSnapshotVersion("")
    return
  }
  while (_boardLoading && generation === boardGeneration) {
    const inFlightBeforeCall = _boardLoading
    if (!options.requireFresh) {
      _boardQueued = true
      return inFlightBeforeCall.promise
    }
    try {
      await inFlightBeforeCall.promise
    } catch {
      // The in-flight request started before the required-fresh boundary.
      // The caller needs its own post-mutation board request below.
    }
  }
  assertApiAuthorityCurrent(authority)
  if (generation !== boardGeneration || epoch !== boardStore.selectEpoch) return
  taskID = activeTaskID()
  if (!taskID) {
    setBoardStore("board", null)
    setSnapshotVersion("")
    return
  }
  const controller = new AbortController()
  const loading = { controller, authority, selectionEpoch: epoch, taskID, promise: Promise.resolve().then(async () => {
    const owns = () => _boardLoading === loading && isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch && taskID === activeTaskID()
    if (!owns()) return
    let failed = false
    try {
      const headers: Record<string, string> = {}
      if (boardStore.boardEtag) headers["If-None-Match"] = boardStore.boardEtag
      const directory = selectedTaskOwningDirectory(taskID)
      const boardPath = directoryScopedPath(`task/${encodeURIComponent(taskID)}/conversation/board`, directory, "loadBoard")
      const method = "GET" as const
      const res = await apiRequest<TaskBoard>(boardPath, {
        method,
        authority,
        signal: controller.signal,
        headers,
        timeoutMilliseconds: 10000,
      })
      if (!owns()) return
      if (res.status === 304) {
        clearBoardRetry()
        return
      }
      if (!res.ok) throw new ApiError(res.status, boardPath, res.body, res.headers, method)
      const etag = res.headers["etag"] || res.headers["ETag"]
      const data = res.body
      const lastSequence = Number(data?.lastSequence || 0)
      // Monotonic guard: discard stale responses whose sequence is lower
      // than what we already have. This prevents flickering when a slower
      // response arrives after a newer one.
      if (
        Number.isFinite(lastSequence) &&
        lastSequence > 0 &&
        boardStore.taskSequence > 0 &&
        lastSequence < boardStore.taskSequence
      ) {
        clearBoardRetry()
        return
      }
      setBoardData(data, { etag })
      clearBoardRetry()
      // Agent cards are derived reactively from boardStore — no manual rebuild needed.
    } catch (e) {
      failed = true
      if (!owns()) {
        if (options.requireFresh) throw e
        return
      }
      if (!options.requireFresh) {
        const message = e instanceof Error ? e.message : String(e)
        AppLog.error("board", "Selected task board refresh failed", {
          taskID,
          error: formatErrorDetails(e),
          diagnosticID: `board:refresh-failed:${taskID}`,
          diagnosticTitle: t("board.refresh_failed_title"),
          diagnosticMessage: t("board.refresh_failed_message", { error: message }),
          diagnosticDetails: formatErrorDetails(e),
        })
      }
      if (taskID === activeTaskID() && !options.requireFresh) retryBoard()
      if (options.requireFresh) throw e
    } finally {
      if (owns()) {
        _boardLoading = null
        setBoardStore("loading", false)
        if (_boardQueued) {
          _boardQueued = false
          if (!failed && !_boardRetryTimer) {
            queueMicrotask(() => {
              if (generation === boardGeneration && isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch)
                observeScheduledBoardLoad("queued", loadBoard({ authority }))
            })
          }
        }
      }
    }
  }) }
  _boardLoading = loading
  setBoardStore("loading", true)
  return loading.promise
}

/**
 * Canonical writer for the active Task list and pending projection.
 * Selected identity is read independently: an archived Task can remain open
 * while it is outside this list. Explicit committed mutations own navigation.
 * `nextPending` updates both projections atomically; omit it to retain pending.
 */
export function applyTasks(tasks: TaskRow[], nextPending?: PendingTask[]): void {
  const list = reconcileTaskItems(tasks, boardStore.tasks)
  const pending = Array.isArray(nextPending)
    ? reconcileTaskItems(nextPending, boardStore.pendingTasks)
    : boardStore.pendingTasks
  // batch coalesces both setBoardStore writes when both fire — without it,
  // every consumer of either `tasks` or `pendingTasks` reruns twice on
  // applyTasks(list, pending) (the common path in loadTasks).
  batch(() => {
    if (list !== boardStore.tasks) setBoardStore("tasks", list)
    if (Array.isArray(nextPending) && pending !== boardStore.pendingTasks) {
      setBoardStore("pendingTasks", pending)
    }
  })
  visibleTaskProjectionCache = null
}

export function retireTaskListRequests(): void {
  taskListRefresh.cancel()
  _taskListGeneration++
  _tasksLoading?.controller.abort()
  _tasksLoading = null
  setBoardStore({ tasksLoaded: false, tasksError: "" })
}

export function clearTasksForMissingDirectory(): void {
  batch(() => {
    retireTaskListRequests()
    applyTasks([], [])
  })
}

export async function loadTasks(options: LoadTasksOptions = {}): Promise<void> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const generation = _taskListGeneration
  if (_tasksLoading && !isApiAuthorityCurrent(_tasksLoading.authority)) {
    _tasksLoading.controller.abort()
    _tasksLoading = null
  }
  if (_tasksLoading) {
    const current = _tasksLoading
    if (!options.requireFresh) return current.promise
    // All invalidations behind this read share the first post-boundary read.
    current.trailing ??= current.promise.catch(() => undefined).then(() => {
      if (generation !== _taskListGeneration) return
      assertApiAuthorityCurrent(authority)
      return loadTasks({ authority })
    })
    return current.trailing
  }
  taskListRefresh.cancel()
  const controller = new AbortController()
  const loading = { authority, controller, promise: loadTasksOnce(authority, generation, controller.signal) }
  _tasksLoading = loading
  try {
    await loading.promise
  } finally {
    if (_tasksLoading === loading) _tasksLoading = null
  }
}

async function loadTasksOnce(authority: ApiAuthority, generation: number, signal: AbortSignal): Promise<void> {
  // Let-it-crash: any fetch/parse error lands in boardStore.tasksError so the
  // UI surfaces the failure explicitly. The previous silent catch left the UI
  // stuck on an empty list with no indication that the backend was unreachable.
  try {
    const data = await apiJson<TaskGlobalListResponse>(`global/tasks?limit=${TASK_LIST_PAGE_SIZE}`, { authority, signal })
    if (!isApiAuthorityCurrent(authority) || generation !== _taskListGeneration) return
    if (!Array.isArray(data?.tasks)) throw new Error("Invalid global/tasks response: tasks must be an array")
    for (const row of data.tasks) {
      taskIDForGlobalOrder(row)
      taskUpdatedAt(row)
    }
    const tasks = sortedTasks(data)
    const seen = new Set(tasks.map((item) => item?.task?.requestID).filter(Boolean))
    const nextPending = boardStore.pendingTasks.filter((item) => !seen.has(item?.requestID))
    batch(() => {
      applyTasks(tasks, nextPending)
      setBoardStore("tasksError", "")
      setBoardStore("tasksLoaded", true)
    })
  } catch (e) {
    if (!isApiAuthorityCurrent(authority) || generation !== _taskListGeneration) return
    setBoardStore("tasksError", e instanceof Error ? e.message : String(e))
    throw e
  }
}

// ── Task lifecycle ──

/**
 * Clear all task-scoped board state on task switch.
 * Cancels pending retry timers and resets all per-task reload machinery so that
 * the next loadBoard() call starts from a clean slate.
 */
export function retireBoardRequests(): void {
  boardGeneration++
  _boardLoading?.controller.abort()
  _boardLoading = null
  clearBoardRetry()
  boardRefresh.cancel()
  _boardQueued = false
  setBoardStore({ loading: false })
}

export function clearBoard(): void {
  retireBoardRequests()
  setBoardStore({
    board: null,
    loading: false,
    taskSequence: 0,
    boardEtag: "",
    snapshotVersion: "",
    changes: [],
  })
  notifyBoardProjection()
}

/** A pending receipt keeps its caller busy until the selected board settles that stop.
 * A later ingress can replace the latest cancellation but keeps the settled boundary. */
export function waitForTaskStop(
  receipt: Extract<TaskCancelResponse, { status: "cancelling" }>,
  owns: () => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    createRoot((dispose) => {
      createEffect(() => {
        if (owns()) {
          const cancellation = boardStore.board?.task?.cancellation
          const settled = cancellation?.requestEventID === receipt.requestEventID
            ? cancellation.status === "stopped"
            : cancelledTaskExecutionEndedAt(boardStore.selectedSource, receipt.requestedAt) !== undefined
          if (!settled) return
        }
        dispose()
        resolve()
      })
    })
  })
}

// ── Direct setters (used by / SSE handlers) ──

export function setBoardData(data: TaskBoard, options: { notifyProjection?: boolean; etag?: string } = {}): void {
  const snapshotVersion = validateBoardData(data)
  let boardChanged = false
  batch(() => {
    boardChanged = applyBoardDelta(data)
    setSnapshotVersion(snapshotVersion)
    setBoardEtag(options.etag ?? "")
  })
  if (boardChanged && options.notifyProjection !== false) notifyBoardProjection()
}

export function setTasksData(tasks: TaskRow[]): void {
  applyTasks(tasks)
}

// ── Scheduled board reload ──

const REFRESH_MAX_DELAY_MS = 2000

function boundedRefresh() {
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline = 0
  function cancel() {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    deadline = 0
  }
  function schedule(delay: number, refresh: () => void) {
    const now = Date.now()
    if (timer === undefined) deadline = now + REFRESH_MAX_DELAY_MS
    else if (now >= deadline) return
    else clearTimeout(timer)
    timer = setTimeout(() => {
      cancel()
      refresh()
    }, Math.min(delay, deadline - now))
  }
  return { cancel, schedule }
}

const boardRefresh = boundedRefresh()
const taskListRefresh = boundedRefresh()

export function scheduleBoard(delay = 0): void {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  clearBoardRetry()
  boardRefresh.schedule(delay, () => {
    if (isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch)
      observeScheduledBoardLoad("debounced", loadBoard({ authority }))
  })
}

export function scheduleTaskList(delay = 0): void {
  const authority = captureApiAuthority()
  taskListRefresh.schedule(delay, () => {
    if (!isApiAuthorityCurrent(authority)) return
    void loadTasks({ authority, requireFresh: true }).catch((error) => {
      if (isApiAuthorityCurrent(authority)) console.error("[task-list-sse] task refresh failed", error)
    })
  })
}

// ── Board refresh state setters ──

function setBoardEtag(etag: string): void {
  setBoardStore("boardEtag", typeof etag === "string" ? etag : "")
}

function setBoardRetryCount(count: number): void {
  setBoardStore("boardRetryCount", typeof count === "number" ? count : 0)
}

function setSnapshotVersion(version: string): void {
  const next = typeof version === "string" ? version : ""
  const board = boardStore.board
  if (board && typeof board === "object") {
    const boardVersion = board.snapshotVersion
    if (typeof boardVersion !== "string" || boardVersion.length === 0) {
      throw new Error("loaded board must include snapshotVersion")
    }
    if (next !== boardVersion) {
      throw new Error("boardStore.snapshotVersion must match board.snapshotVersion")
    }
  }
  setBoardStore("snapshotVersion", next)
}

export function setTaskSequence(sequence: number): void {
  setBoardStore("taskSequence", typeof sequence === "number" ? sequence : 0)
}

/**
 * Find a task item in boardStore.tasks by task ID.
 */
export function taskByID(taskID: string | null | undefined): VisibleTask | null {
  if (!taskID) return null
  return visibleTaskIndex().get(taskID) ?? null
}

let visibleTaskProjectionCache: {
  tasks: TaskRow[]
  pendingTasks: PendingTask[]
  items: VisibleTask[]
  byID: Map<string, VisibleTask>
} | null = null

function visibleTaskProjection(): { items: VisibleTask[]; byID: Map<string, VisibleTask> } {
  const tasks = boardStore.tasks
  const pendingTasks = boardStore.pendingTasks
  if (
    visibleTaskProjectionCache &&
    visibleTaskProjectionCache.tasks === tasks &&
    visibleTaskProjectionCache.pendingTasks === pendingTasks
  ) {
    return visibleTaskProjectionCache
  }
  const seen = new Set(tasks.map((item) => item?.task?.requestID || item?.task?.id).filter(Boolean))
  const items = sortedTasks({
    tasks: [...pendingTasks.filter((item) => !seen.has(item?.requestID || item?.task?.id)), ...tasks],
  })
  const byID = new Map<string, VisibleTask>()
  for (const item of items) {
    const id = item?.task?.id
    if (typeof id === "string" && id) byID.set(id, item)
  }
  visibleTaskProjectionCache = { tasks, pendingTasks, items, byID }
  return visibleTaskProjectionCache
}

function visibleTaskIndex(): Map<string, VisibleTask> {
  return visibleTaskProjection().byID
}

// ── Task state classifiers ──

/**
 * Returns true when the currently selected task is actively running.
 */
export function isTaskActive(): boolean {
  return boardStore.board?.task?.status === "running"
}

/**
 * Returns true when the currently selected conversation (Chat, Mission, or Task)
 * has settled and is no longer actively executing.
 */
export function isConversationSettled(): boolean {
  const board = boardStore.board
  if (!board) return false
  if (board.kind === "session") {
    if (board.status === "active") return false
    const execution = workLedgerSessionExecution(String(board.sessionID || ""))
    if (execution && workLedgerPresentationStatus(execution) === "active") return false
    return true
  }
  if (isTaskActive()) return false
  const taskID = String(boardStore.board?.task?.id || "")
  const execution = taskID ? workLedgerTaskExecution(taskID) : null
  if (execution && workLedgerPresentationStatus(execution) === "active") return false
  return true
}

/**
 * Returns true when the currently selected task can be interrupted (stopped).
 * Derived from the task status in the board — single source of truth for
 * the stop button's availability.
 */
export function isTaskInterruptable(): boolean {
  const task = boardStore.board?.task
  return task?.status === "running" || task?.cancellation?.status === "cancelling"
}
