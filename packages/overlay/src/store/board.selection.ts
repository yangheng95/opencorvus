import type { Path, VcsInfo } from "@opencorvus-ai/sdk"
import { createStore, reconcile } from "solid-js/store"
import { batch, createSignal, untrack } from "solid-js"
import { appStore } from "./app"
import { captureApiAuthority } from "../services/api"
import { pushWorkspaceLocation, replaceWorkspaceLocation } from "../services/workspace-location"
import { projectDirectoryKey } from "../utils/project-directory"
import type { Board, SessionBoard, TaskRow, PendingTask, ProjectMetadataFailure } from "./board.types"

// ── Store ──

type PrimaryWorkspaceSurface = "conversation" | "mission-board" | "space"

export const [primaryWorkspaceSurface, setPrimaryWorkspaceSurface] =
  createSignal<PrimaryWorkspaceSurface>("conversation")

export type BoardSource =
  | { kind: "task"; id: string; directory?: string }
  | {
      kind: "session"
      id: string
      directory?: string
      sessionKind?: "conversation" | "mission"
      experience?: "chat" | "work"
      standalone?: boolean
    }

export interface TaskSelectionError {
  selectionEpoch: number
  taskID: string
  directory: string
  title: string
  summary?: string
  details: string
}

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

export function activeTaskSelectionError(
  state: Pick<typeof boardStore, "selectedSource" | "selectEpoch" | "taskSelectionError"> = boardStore,
): TaskSelectionError | null {
  const { selectedSource: source, taskSelectionError: failure, selectEpoch } = state
  return failure && source?.kind === "task" && failure.selectionEpoch === selectEpoch &&
    source.id === failure.taskID && source.directory === failure.directory ? failure : null
}

/** A selection is a complete union value; fields from the previous kind retire. */
export function setSelectedSource(source: BoardSource | null, projectHome?: string): void {
  batch(() => {
    setBoardStore("taskSelectionError", null)
    setBoardStore("selectedSource", reconcile(source, { merge: false }))
    if (!source && projectHome) setPrimaryWorkspaceSurface("conversation")
  })
  // Board and Space retain a background selection, but own their history entry.
  if (!source && untrack(primaryWorkspaceSurface) === "conversation") {
    if (projectHome) pushWorkspaceLocation({ kind: "project", directory: projectHome })
    else replaceWorkspaceLocation(null)
  }
}

/** Compare project identities, retaining the caller's preferred request spelling. */
export function agreedTaskDirectory(taskID: string, ...candidates: string[]): string {
  const directories = candidates.map(value => value.trim()).filter(Boolean)
  const accepted = directories[0]
  if (!accepted) throw new Error(`task ${taskID} has no owning project directory`)
  if (new Set(directories.map(projectDirectoryKey)).size > 1) {
    throw new Error(`task ${taskID} has inconsistent project directories`)
  }
  return accepted
}

interface ReviewOwner {
  authorityRevision: number
  selectEpoch: number
  directory: string
  scope: "session" | "git" | "branch"
}

/** A hidden or superseded review has no visible count. */
export function reviewBadgeCount(owner: ReviewOwner, snapshot: ReviewOwner & { count: number }, visible: boolean) {
  if (!visible || !owner.directory || owner.scope !== snapshot.scope ||
    owner.authorityRevision !== snapshot.authorityRevision || owner.selectEpoch !== snapshot.selectEpoch ||
    projectDirectoryKey(owner.directory) !== projectDirectoryKey(snapshot.directory)) return 0
  return snapshot.count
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
