import type { Path, VcsInfo, TaskGlobalListResponse, TaskConversationBoardResponse, SessionConversationResponse } from "@opencorvus-ai/sdk"

export type TaskRow = TaskGlobalListResponse["tasks"][number]
type PendingTask = { requestID: string; task: Pick<TaskRow["task"], "id" | "time"> & Partial<TaskRow["task"]> }
type VisibleTask = TaskRow | PendingTask
type SessionBoard = SessionConversationResponse["board"]
export type TaskBoard = TaskConversationBoardResponse & { rewindCursor?: number }
export type Board = (TaskBoard & Partial<Record<keyof SessionBoard, never>>) |
  (SessionBoard & Partial<Record<keyof TaskBoard, never>>)

// ── Board Store ──
// Solid reactive store for board + task list data.
// Replaces direct reads of state.board / state.tasks.

import { createStore, reconcile, unwrap } from "solid-js/store"
import { batch } from "solid-js"
import { appStore } from "./app"
import { ApiError, apiJson, apiRequest } from "../services/api"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { directoryScopedPath } from "../services/task-path"
import { formatErrorDetails } from "../utils/error-details"
import { t } from "../utils/i18n"
import { AppLog } from "../utils/log"
import { requireTimelineOrderKeyDomain } from "../utils/timeline-order"
import { replaceWorkspaceLocation } from "../services/workspace-location"

// ── Store ──

export type BoardSource =
  | { kind: "task"; id: string; directory?: string }
  | {
      kind: "session"
      id: string
      directory?: string
      sessionKind?: "conversation" | "mission"
      experience?: "chat" | "work"
    }

export interface TaskSelectionError {
  taskID: string
  directory: string
  title: string
  summary?: string
  details: string
}

export type ProjectMetadataFailure = { cause: unknown }

export const [boardStore, setBoardStore] = createStore({
  board: null as Board | null,
  tasks: [] as TaskRow[],
  selectedSource: null as BoardSource | null,
  taskSequence: 0 as number,
  loading: false,
  /** Monotonic workspace selection lifetime, advanced by admitted selection,
   *  departure or explicit supersession. Ready reselection and cancellation
   *  retain it; async phases capture it before awaiting. */
  selectEpoch: 0 as number,
  /** The current selection's loading lifetime, including a directory move.
   *  Suspends selected readers and drives the shared conversation progress bar.
   *  Only the owning selection epoch can settle its asynchronous handoff. */
  taskSwitching: false,
  /** Last failed task hydrate. The selected task remains visible so the
   *  conversation surface can explain the failure and retry the same load. */
  taskSelectionError: null as TaskSelectionError | null,
  /** Tasks that have been created locally but not yet confirmed by the server */
  pendingTasks: [] as PendingTask[],
  // ── Board refresh internals ──
  /** ETag of the last board response, used for conditional fetches */
  boardEtag: "" as string,
  /** Retry attempt counter for board fetch failures */
  boardRetryCount: 0,
  /** Snapshot version string returned by the server with the board payload */
  snapshotVersion: "" as string,
  // ── VCS state (mirrors state.path / state.vcs) ──
  /** Git path info object for the active working directory */
  path: null as Pick<Path, "directory"> | null,
  /** Git / VCS status object for the active task */
  vcs: null as VcsInfo | null,
  vcsDirectory: "",
  metadataAuthorityRevision: null as number | null,
  pathLoading: false,
  pathError: null as ProjectMetadataFailure | null,
  vcsLoading: false,
  vcsError: null as ProjectMetadataFailure | null,
  // ── File changes (mirrors state.changes) ──
  /** File change entries for the current task's working tree */
  changes: [] as SessionBoard["changes"],
  // ── Streaming previews ──
  /** Streaming preview text for the plan section */
  planPreview: "" as string,
  /** Streaming preview text for the spec section */
  specPreview: "" as string,
  /** Last error from loadTasks(); non-empty means the list is stale and UI
   *  must surface the error instead of rendering an empty list. Cleared on
   *  the next successful reload. */
  tasksError: "" as string,
  /** An actual task page has been accepted since the current list was established. */
  tasksLoaded: false as boolean,
})

export function currentProjectMetadata(directory: string): boolean {
  return appStore.connected && !!directory && directory === boardStore.vcsDirectory &&
    boardStore.metadataAuthorityRevision === captureApiAuthority().revision
}

export function currentProjectVcs(directory: string): VcsInfo | null {
  return currentProjectMetadata(directory) ? boardStore.vcs : null
}

/** A selection is a complete union value; fields from the previous kind retire. */
export function setSelectedSource(source: BoardSource | null): void {
  setBoardStore("selectedSource", reconcile(source, { merge: false }))
  if (!source) replaceWorkspaceLocation(null)
}

// ── Loaders ──

export interface LoadBoardOptions {
  authority?: ApiAuthority
  /** Wait for any older request, then issue this caller's own board reload and reject on failure. */
  requireFresh?: boolean
}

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

function requireBoardSnapshotVersion(board: TaskBoard): string {
  if (board == null || typeof board !== "object") {
    throw new Error("board payload must include snapshotVersion")
  }
  const version = board?.snapshotVersion
  if (typeof version !== "string" || version.length === 0) {
    throw new Error("board.snapshotVersion must be a non-empty string")
  }
  return version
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
  const directories = [boardDirectory, rowDirectory, sourceDirectory].filter(Boolean)
  if (new Set(directories).size > 1) {
    throw new Error(`selected task ${taskID} has inconsistent project directories`)
  }
  const directory = boardDirectory || rowDirectory || sourceDirectory
  if (!directory) throw new Error(`selected task ${taskID} has no owning project directory`)
  return directory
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

// ── Boundary invariants ──
//
// The board snapshot from the server must satisfy a small set of structural
// invariants so that downstream view code can trust its inputs without
// defensive `?? Date.now()` / `?? 0` fallbacks. Any violation is a real bug
// (server payload corruption or schema drift) that must surface, not be
// papered over here. We throw — `loadBoard`'s catch will retry with backoff
// and console.error makes the corruption visible.
function assertBoardInvariants(data: TaskBoard): void {
  if (data == null || typeof data !== "object") {
    throw new Error(`board payload must be object, got ${data === null ? "null" : typeof data}`)
  }
  requireBoardSnapshotVersion(data)
  const task = data.task
  if (task) {
    requireTimelineOrderKeyDomain(task?.orderKey, `task ${String(task?.id || "<unknown>")}`, "task")
    const created = task?.time?.created
    if (!Number.isFinite(created) || created <= 0) {
      throw new Error(`board.task.time.created invalid: ${JSON.stringify(task?.time)}`)
    }
  }
  const interactions = data.interactions
  if (Array.isArray(interactions)) {
    for (const it of interactions) {
      const created = it?.time?.created
      if (!Number.isFinite(created) || created <= 0) {
        throw new Error(`board.interactions[id=${it?.id}].time.created invalid: ${JSON.stringify(it?.time)}`)
      }
      if (it?.status === "answered" || it?.status === "rejected") {
        const resolved = it?.time?.resolved
        if (!Number.isFinite(resolved) || resolved <= 0) {
          throw new Error(
            `board.interactions[id=${it?.id}] resolved/rejected without valid time.resolved: ${JSON.stringify(it?.time)}`,
          )
        }
        requireTimelineOrderKeyDomain(
          it?.responseOrderKey,
          `board.interactions[id=${it?.id}] responseOrderKey`,
          "interaction",
        )
      }
    }
  }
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

function taskStableKey(item: VisibleTask): string {
  const task = item?.task
  const key = task?.id || task?.requestID || ("requestID" in item && item.requestID)
  if (typeof key === "string" && key.trim()) return key
  throw new Error("task list item is missing stable id/requestID")
}

function taskContentSignature(item: VisibleTask): string {
  const signature = JSON.stringify(item)
  if (typeof signature === "string") return signature
  throw new Error(`task list item ${taskStableKey(item)} is not JSON serializable`)
}

function reconcileTaskItems<T extends VisibleTask>(next: T[], previous: T[]): T[] {
  const previousByKey = new Map<string, { item: T; signature: string }>()
  for (const item of previous) {
    const key = taskStableKey(item)
    if (previousByKey.has(key)) throw new Error(`duplicate task list item id/requestID: ${key}`)
    previousByKey.set(key, { item, signature: taskContentSignature(item) })
  }

  const seen = new Set<string>()
  const reconciled = next.map((item) => {
    const key = taskStableKey(item)
    if (seen.has(key)) throw new Error(`duplicate task list item id/requestID: ${key}`)
    seen.add(key)
    const previousItem = previousByKey.get(key)
    if (previousItem?.signature === taskContentSignature(item)) return previousItem.item
    return item
  })

  if (reconciled.length === previous.length && reconciled.every((item, index) => item === previous[index])) {
    return previous
  }
  return reconciled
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

export interface LoadTasksOptions {
  authority?: ApiAuthority
  /** Require a request that starts after the caller's mutation boundary. */
  requireFresh?: boolean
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

// ── Direct setters (used by / SSE handlers) ──

export function validateBoardData(data: TaskBoard): string {
  assertBoardInvariants(data)
  return requireBoardSnapshotVersion(data)
}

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

// ── Derived accessors ──

/**
 * Returns the selected task's ROOT sessionID.
 *
 * R5.1 item 9: this resolver must not look only at `boardStore.board` — a
 * task can be selected before its board has
 * loaded, in which case the root session lives on the task-list entry. So we
 * prefer the loaded board's task sessionID and fall back to the
 * selected source's entry in `boardStore.tasks`. Returns "" when the selected
 * task's root session is not yet resolved — callers MUST treat "" as
 * "do not write /config" (never silently fall back to the project config).
 */
export function rootTaskSessionID(): string {
  const taskID = activeTaskID()
  if (!taskID) return ""
  const boardTask = boardStore.board?.task
  const boardSession = boardTask?.id === taskID ? boardTask?.sessionID : ""
  if (typeof boardSession === "string" && boardSession) return boardSession
  const entry = boardStore.tasks.find((item) => item?.task?.id === taskID)
  return typeof entry?.task?.sessionID === "string" ? entry.task.sessionID : ""
}

/** Returns the **selected task's** frozen working directory (the directory
 *  the task was created in, carried on `board.task.directory`).
 *
 *  NOTE: this is NOT the user's current cwd. That lives in
 *  `settingsStore.directory` and is exposed by `services/workspace.ts`'s
 *  own `activeDirectory()`. The two used to share a name, which silently
 *  routed UI that meant "current cwd" (e.g. the Init Git button) to the
 *  frozen task directory instead — leading to visible stale state after
 *  the user switched workspaces. Callers should pick the semantic they
 *  actually want. */
export function selectedTaskDirectory(): string {
  const source = boardStore.selectedSource
  if (source?.kind !== "task") return ""
  const boardTask = boardStore.board?.task
  if (boardTask?.id === source.id && typeof boardTask.directory === "string" && boardTask.directory) {
    return boardTask.directory
  }
  const entry = boardStore.tasks.find((item) => item?.task?.id === source.id)
  if (typeof entry?.task?.directory === "string" && entry.task.directory) {
    return entry.task.directory
  }
  return source.directory || ""
}

/** Project identity for the selected transcript, independent of the workspace cwd. */
export function selectedConversationDirectory(): string {
  const source = boardStore.selectedSource
  if (source?.kind === "task") return selectedTaskDirectory()
  return source?.kind === "session" ? source.directory || "" : ""
}

export function activeTaskID(): string {
  const source = boardStore.selectedSource
  return source?.kind === "task" ? source.id : ""
}

/** Settled stop waves end retained pre-stop execution displays without
 * rewriting their original lifecycle, Message or Tool records. */
export function cancelledTaskExecutionEndedAt(source: BoardSource | null, startedAt: number): number | undefined {
  const board = boardStore.board
  if (source?.kind !== "task" || board?.task.id !== source.id || !Number.isFinite(startedAt) || startedAt <= 0) {
    return undefined
  }
  return board.executionProjection.stopBoundaries.find(
    (stop: { settledAt: number }) => stop.settledAt >= startedAt,
  )?.settledAt
}

export function activeBrowserPreviewTaskID(): string {
  const taskID = activeTaskID()
  if (taskID) return taskID
  const source = boardStore.selectedSource
  if (source?.kind !== "session" || source.sessionKind !== "conversation") return ""
  const selectedTaskID = boardStore.board?.selectedTaskID
  return typeof selectedTaskID === "string" ? selectedTaskID : ""
}

export function activeSessionID(): string {
  const source = boardStore.selectedSource
  return source?.kind === "session" ? source.id : ""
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

// ── Task list derived utilities ──

/**
 * Returns the authoritative global-task ordering timestamp.
 */
function taskUpdatedAt(item: VisibleTask): number {
  const task = item?.task
  const updated = task?.time?.updated
  if (typeof updated === "number" && Number.isFinite(updated)) return updated
  throw new Error(`task list item ${task?.id || "<unknown>"} is missing task.time.updated`)
}

function taskIDForGlobalOrder(item: VisibleTask): string {
  const taskID = item?.task?.id
  if (typeof taskID === "string" && taskID.trim() && taskID === taskID.trim()) return taskID
  throw new Error("global task list item is missing task.id")
}

/**
 * Match the backend's global-task order: updated time descending, then task
 * ID descending so equal timestamps retain the compound-cursor order.
 */
function sortedTasks<T extends VisibleTask>(data: { tasks: T[] }): T[] {
  return [...data.tasks].sort((a, b) => {
    const updatedDelta = taskUpdatedAt(b) - taskUpdatedAt(a)
    if (updatedDelta !== 0) return updatedDelta
    const aID = taskIDForGlobalOrder(a)
    const bID = taskIDForGlobalOrder(b)
    return aID === bID ? 0 : aID < bID ? 1 : -1
  })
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
 * Returns true when the currently selected task can be interrupted (stopped).
 * Derived from the task status in the board — single source of truth for
 * the stop button's availability.
 */
export function isTaskInterruptable(): boolean {
  const task = boardStore.board?.task
  return task?.status === "running" || task?.cancellation?.status === "cancelling"
}
