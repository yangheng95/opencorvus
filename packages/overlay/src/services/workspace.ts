// ── Workspace Service ──
// Responsibilities:
// - Manage the active workspace directory (custom vs. temp vs. task-scoped)
// - Compute the current workspace mode ("offline" | "task" | "empty")
// - Enter / clear workspace contexts (empty workspace, task workspace)
// - Clear board/agent runtime state when switching workspaces
// - Clear project-scope data (tasks, path, vcs, memory files)
// - Directory pick / browse (Tauri-backed)
// - Recent directories persistence (localStorage)
// This module operates on Solid stores (settingsStore, boardStore) and
// delegates timers / loading to callers via callbacks.

import { batch } from "solid-js"
import { bumpWorkspaceEpoch, saveSettings, settingsStore, setSettingsStore } from "../store/settings"
import {
  boardStore,
  setBoardStore,
  setSelectedSource,
  activeTaskID,
  clearTasksForMissingDirectory,
  type BoardSource,
} from "../store/board"
import {
  closeFileEditor,
  openFileTabs,
  reconcileFileTabsForProject,
  prepareFileEditorClose,
  fileEditorReserved,
  FileEditorAdmissionError,
  type FileEditorCloseHandle,
  type FileDocumentOrigin,
} from "./file-workbench"
import { retireChatRequestProjection, setChatAttachments } from "../store/messages"
import { clearConversationUiState } from "../store/conversation-ui"
import { appStore, setAppStore } from "../store/app"
import { fileReferenceReveal, type FileReference, type FileReferenceLocation } from "../utils/file-reference"
import { projectDirectoryKey } from "../utils/project-directory"
import { isAbsoluteServerPath, normalizeWorkspaceDirectoryInput, pathWithForwardSeparators } from "../utils/server-path"
import { AppLog } from "../utils/log"
import { formatErrorSummary } from "../utils/error-details"
import { t } from "../utils/i18n"
import {
  apiJson,
  ApiError,
  configure as configureApi,
  mergeAbortSignals,
  serverSettledRequest,
  captureApiAuthority,
  assertApiAuthorityCurrent,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { getHostTransport } from "./host-transport-runtime"
import { DEFAULT_REQUEST_TIMEOUT_MILLISECONDS, type ProjectEditorID } from "./host-transport"
import { nativeMessage, showAppDialog, type AppDialogOpenOptions } from "./app-dialog"
import { nativeOpen } from "../utils/native"
import { checkConnection } from "./connection"
import { reloadProjectScope } from "./config"
import { loadConfigInfo } from "./config-load"
import { stopSSE } from "./sse"
import { refreshProjectMemory } from "./project-memory"
import { activeProjectDirectory, restoreWorkspaceDirectory, setProjectDirectoryContext } from "./project-directory"
import { directoryScopedPath } from "./task-path"
import { cancelConversationReplay, resetConversationProjection } from "./conversation"
import { clearBrowserPreviewRevisionCursors } from "./browser-preview"
import { restoreDraftComposerModel } from "./composer-model"
import { initializeProjectDirectoryGit } from "./project-git"
import { retireConnectionProjections } from "./connection-projection"
import {
  TaskCancellationRequestBody,
  type TaskCancellationRequestBody as TaskCancellationRequestBodyValue,
} from "@opencorvus-ai/transport-protocol"

// ── Types ──

export type WorkspaceMode = "offline" | "task" | "empty"

export interface ProjectEditor {
  id: ProjectEditorID
  label: string
}

export interface DiscoveredProject {
  id?: string
  directory: string
  name: string
  marker: string
}

export interface ProjectDiscovery {
  root: string
  defaultDirectory: string
  projects: DiscoveredProject[]
}

// IDE means Integrated Development Environment; these IDs are the public
// choices surfaced by the workspace UI and handled by the native host.
export const PROJECT_EDITORS: ProjectEditor[] = [
  { id: "vscode", label: "VS Code" },
  { id: "pycharm", label: "PyCharm" },
  { id: "webstorm", label: "WebStorm" },
  { id: "intellij", label: "IntelliJ IDEA" },
  { id: "cursor", label: "Cursor" },
]

export interface EnterEmptyWorkspaceOptions {
  /** When false, the saved/temp directory is NOT restored. Defaults to true. */
  restoreDirectory?: boolean
}

// ── Module-level task sequence ──

let tasksSeq = 0
interface GlobalComposerProjectAllocation {
  authority: ApiAuthority
  originEpoch: number
  epoch: number
  sequence: number
  phase: "pending" | "fulfilled" | "rejected"
  operation: ComposerProjectOperation
  promise: Promise<GlobalComposerProjectResolution>
}
let globalComposerProjectAllocation: GlobalComposerProjectAllocation | null = null

// ── Internal: schedule-board timer (
// These timers are held here so clearWorkspaceRuntime can cancel them.

let boardKickTimer: ReturnType<typeof setTimeout> | null = null
let tasksKickTimer: ReturnType<typeof setTimeout> | null = null

export function setBoardKickTimer(timer: ReturnType<typeof setTimeout> | null): void {
  boardKickTimer = timer
}

export function setTasksKickTimer(timer: ReturnType<typeof setTimeout> | null): void {
  tasksKickTimer = timer
}

export function getBoardKickTimer(): ReturnType<typeof setTimeout> | null {
  return boardKickTimer
}

export function getTasksKickTimer(): ReturnType<typeof setTimeout> | null {
  return tasksKickTimer
}

// ── workspaceMode ──

/**
 * Compute the current workspace mode based on reactive store state.
 * - "offline" — not connected to the server
 * - "task" — a task is selected
 * - "empty" — connected but no task selected
 * Mirrors workspace.js workspaceMode.
 */
export function workspaceMode(): WorkspaceMode {
  if (!activeTaskID() && !boardStore.board) {
    // Check app connection state — treat no-board as offline proxy
    // Real connected flag lives in appStore, but workspace.js keyed off
    // state.connected. We approximate using boardStore + presence of data.
    // Callers that need a precise offline check should read appStore.connected
    // directly.
  }
  // Use the selected task source as the primary signal
  if (activeTaskID()) return "task"
  return "empty"
}

/**
 * Compute the workspace mode with an explicit connected flag.
 * Mirrors workspace.js workspaceMode more precisely when the caller can
 * supply the connection status.
 */
export function workspaceModeWithConnection(connected: boolean): WorkspaceMode {
  if (!connected) return "offline"
  if (activeTaskID()) return "task"
  return "empty"
}

// ── hasWorkspaceSelection ──

/**
 * Returns true when a task is currently selected.
 * Mirrors workspace.js hasWorkspaceSelection.
 */
export function hasWorkspaceSelection(): boolean {
  return !!activeTaskID()
}

// ── enterSessionWorkspace ──

/**
 * Session workspaces are no longer supported by the overlay.
 * Throws unconditionally, mirroring workspace.js.
 */
export function enterSessionWorkspace(): never {
  throw new Error("Overlay no longer supports session workspaces")
}

// ── clearWorkspaceRuntime ──

/**
 * Clear all volatile runtime state associated with the current workspace
 * (board, messages, runtime events, pending timers).
 * Increments workspaceEpoch so any in-flight requests can detect staleness.
 */
function clearConversationRuntime(cause: string): void {
  retireChatRequestProjection()
  setChatAttachments([])
  cancelConversationReplay()
  clearConversationUiState()
  resetConversationProjection({ scrollIntent: "bottom", cause })
}

export function clearWorkspaceRuntime(): void {
  bumpWorkspaceEpoch()
  clearBrowserPreviewRevisionCursors()

  batch(() => {
    clearConversationRuntime("empty-workspace")

    // Cancel pending board/task schedule timers
    if (boardKickTimer !== null) {
      clearTimeout(boardKickTimer)
      boardKickTimer = null
    }
    if (tasksKickTimer !== null) {
      clearTimeout(tasksKickTimer)
      tasksKickTimer = null
    }

    tasksSeq += 1

    // Clear Solid board store
    setBoardStore({
      board: null,
      loading: false,
      taskSwitching: false,
    })
  })
}

// ── clearProjectScopeData ──

/**
 * Clear project-scoped state that is tied to a directory/connection rather
 * than a single task.
 * Mirrors workspace.js clearProjectScopeData.
 * NOTE: tasks, globalTasks, path, vcs, memoryFiles, memorySearchMode
 * live. Only the boardStore tasks field is managed here; the remaining
 * fields are owned by for now.
 */
export function clearProjectScopeData(): void {
  clearTasksForMissingDirectory()
  setBoardStore({
    path: null,
    vcs: null,
    vcsDirectory: "",
    metadataAuthorityRevision: null,
    pathLoading: false,
    pathError: null,
    vcsLoading: false,
    vcsError: null,
    changes: [],
    planPreview: "",
    specPreview: "",
    taskSequence: 0,
    boardEtag: "",
    boardQueued: false,
    snapshotVersion: "",
  })
  setAppStore({
    config: null,
    configLoadIssues: [],
    projectLoadIssues: [],
    providerCatalog: null,
    providerAuth: null,
    providerLoadIssues: [],
    providerTest: null,
    channelCatalog: null,
    skills: [],
    skillInventoryScope: null,
    skillMounts: null,
    mcp: {},
    memoryFiles: [],
    memorySearchMode: false,
    projectMemory: null,
    criteriaSpecs: [],
  })
}

// ── closeProject ──

function enterDirectoryFreeWorkspace(savedDirectory: string, selectionEpoch: number): void {
  if (!ownsWorkspaceSelection(selectionEpoch)) return
  stopSSE()
  setSettingsStore("directoryEpoch", (n: number) => n + 1)
  setSettingsStore({
    directory: "",
    savedDirectory,
    workspaceTaskID: "",
    workspaceDirectory: "",
  })
  configureApi({ directory: "" })
  enterEmptyWorkspace({ restoreDirectory: false })
  clearProjectScopeData()
}

function refreshDirectoryFreeConfig(authority: ApiAuthority, selectionEpoch: number): void {
  if (!appStore.connected) return
  void reloadProjectScope({ authority }).catch((error) => {
    if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)) return
    AppLog.error("project-load", "Global configuration refresh failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  })
}

/**
 * Close the current project selection without deleting project data.
 * This is the single lifecycle path for Project -> Close Project.
 */
export async function closeProject(): Promise<void> {
  const authority = captureApiAuthority()
  const admission = await admitWorkspaceSelection(undefined, {
    committed: (epoch) => enterDirectoryFreeWorkspace("", epoch),
  })
  if (admission.kind === "unchanged") return
  if (!ownsWorkspaceSelection(admission.epoch)) throw new DOMException("Project closing superseded", "AbortError")
  await saveSettings({ fields: ["directory", "workspaceTaskID", "workspaceDirectory"] })
  if (!ownsWorkspaceSelection(admission.epoch)) throw new DOMException("Project closing superseded", "AbortError")
  if (isApiAuthorityCurrent(authority)) refreshDirectoryFreeConfig(authority, admission.epoch)
}

/**
 * Enter the directory-free global launcher. Durable Project ownership begins
 * only when the operator submits actual content.
 */
export async function openGlobalChatLauncher(selectionEpoch: number): Promise<void> {
  const authority = captureApiAuthority()
  if (!ownsWorkspaceSelection(selectionEpoch)) throw new DOMException("Global launcher superseded", "AbortError")
  enterDirectoryFreeWorkspace(settingsStore.savedDirectory, selectionEpoch)
  refreshDirectoryFreeConfig(authority, selectionEpoch)
}

type WorkspaceDirectoryFailure =
  | { kind: "missing" | "not-directory"; directory: string }
  | { kind: "host-path" }

function readWorkspaceDirectoryFailure(error: unknown): WorkspaceDirectoryFailure | undefined {
  if (!(error instanceof ApiError) || error.status !== 400) return
  const body = error.body
  if (!body || typeof body !== "object" || Array.isArray(body)) return
  const envelope = body as Record<string, unknown>
  const data = envelope.data
  if (!data || typeof data !== "object" || Array.isArray(data)) return
  const detail = data as Record<string, unknown>
  if (
    envelope.name === "ProjectDirectoryIntegrityError" && typeof detail.directory === "string" &&
    (detail.reason === "missing" || detail.reason === "not-directory")
  ) {
    return { kind: detail.reason, directory: detail.directory }
  }
  if (
    envelope.name === "InvalidDirectoryError" && typeof detail.value === "string" &&
    (detail.reason === "windows-path-on-posix" || detail.reason === "posix-path-on-windows")
  ) {
    return { kind: "host-path" }
  }
}

export function isMissingProjectDirectoryError(error: unknown, directory: string): boolean {
  if (error instanceof AggregateError) return error.errors.some((cause) => isMissingProjectDirectoryError(cause, directory))
  const failure = readWorkspaceDirectoryFailure(error)
  return failure?.kind === "missing" && projectDirectoryKey(failure.directory) === projectDirectoryKey(directory)
}

function workspaceDirectoryCheckSummary(error: unknown): string {
  switch (readWorkspaceDirectoryFailure(error)?.kind) {
    case "missing":
      return t("cwd.path_missing")
    case "not-directory":
      return t("cwd.path_not_directory")
    case "host-path":
      return t("cwd.path_host_mismatch")
    default:
      return t("cwd.path_check_failed")
  }
}

/**
 * Leave a Project that no longer exists in the backend or on disk. Both an
 * in-app deletion and startup recovery use this single state transition so a
 * removed Project cannot remain the persisted API request context.
 */
export async function leaveUnavailableProject(directory: string): Promise<void> {
  const authority = captureApiAuthority()
  let recoveryEpoch: number | undefined
  const unavailableDirectory = directory.trim()
  if (!unavailableDirectory) return
  const unavailableKey = projectDirectoryKey(unavailableDirectory)
  const ownsRuntimeDirectory = projectDirectoryKey(activeDirectory()) === unavailableKey
  const ownsPersistedDirectory = projectDirectoryKey(settingsStore.directory) === unavailableKey
  if (!ownsRuntimeDirectory && !ownsPersistedDirectory) return
  const savedDirectory =
    projectDirectoryKey(settingsStore.savedDirectory) === unavailableKey ? "" : settingsStore.savedDirectory
  if (ownsRuntimeDirectory) {
    recoveryEpoch = batch(() => {
      const epoch = beginWorkspaceSelection()
      enterDirectoryFreeWorkspace(savedDirectory, epoch)
      return epoch
    })
  } else {
    // A selected Task or Session can temporarily own another live Project
    // while settings still retain this removed directory. Clear only the
    // persisted restore context so the unrelated live selection is preserved.
    setSettingsStore({
      directory: "",
      savedDirectory,
      workspaceTaskID: "",
      workspaceDirectory: "",
    })
  }
  await saveSettings({ fields: ["directory", "workspaceTaskID", "workspaceDirectory"] })
  if (recoveryEpoch !== undefined && ownsWorkspaceSelection(recoveryEpoch) && isApiAuthorityCurrent(authority))
    refreshDirectoryFreeConfig(authority, recoveryEpoch)
}

/**
 * Resolve the canonical Project for durable global Composer input. Empty New
 * Chat remains write-free; a real attachment or Mission submission is the
 * first durable boundary. Concurrent attachment ingresses share one Project.
 */
export type GlobalComposerProjectRequest =
  | { kind: "attachment"; selectionEpoch: number; authority?: ApiAuthority }
  | { kind: "admitted"; selectionEpoch: number; authority?: ApiAuthority }

export interface GlobalComposerProjectResolution {
  directory: string
  selectionEpoch: number
}

function assertComposerProjectAllocationCurrent(owner: GlobalComposerProjectAllocation): void {
  assertApiAuthorityCurrent(owner.authority)
  if (
    globalComposerProjectAllocation !== owner ||
    owner.sequence !== workspaceAdmissionSequence ||
    !ownsWorkspaceSelection(owner.epoch)
  )
    throw new DOMException("Global Composer Project allocation superseded", "AbortError")
}

export interface ComposerProjectOperation {
  readonly promise: Promise<GlobalComposerProjectResolution>
  readonly selectionEpoch: () => number
  readonly isCurrent: () => boolean
}

function rejectedComposerProjectOperation(selectionEpoch: number, error: unknown): ComposerProjectOperation {
  return { promise: Promise.reject(error), selectionEpoch: () => selectionEpoch, isCurrent: () => false }
}

export function resolveGlobalComposerProject(request: GlobalComposerProjectRequest): ComposerProjectOperation {
  try {
    const authority = request.authority ?? captureApiAuthority()
    assertApiAuthorityCurrent(authority)
    const existing = globalComposerProjectAllocation
    if (
      existing &&
      isApiAuthorityCurrent(existing.authority) &&
      (existing.epoch === request.selectionEpoch ||
        (request.kind === "attachment" && existing.originEpoch === request.selectionEpoch))
    ) {
      assertComposerProjectAllocationCurrent(existing)
      return existing.operation
    }
    if (!ownsWorkspaceSelection(request.selectionEpoch))
      throw new DOMException("Global Composer Project creation superseded", "AbortError")
    const current = activeDirectory().trim()
    if (current)
      return {
        promise: Promise.resolve({ directory: current, selectionEpoch: request.selectionEpoch }),
        selectionEpoch: () => request.selectionEpoch,
        isCurrent: () => ownsWorkspaceSelection(request.selectionEpoch) && isApiAuthorityCurrent(authority),
      }

    // Install the sole owner synchronously, before admission can migrate its
    // epoch. Inputs share both its pending Promise and accepted identity.
    const owner: GlobalComposerProjectAllocation = {
      authority,
      originEpoch: request.selectionEpoch,
      epoch: request.selectionEpoch,
      sequence: workspaceAdmissionSequence,
      phase: "pending",
      get operation() {
        return operation
      },
      promise: Promise.resolve().then(async () => {
        try {
          assertComposerProjectAllocationCurrent(owner)
          if (request.kind === "attachment") {
            await admitWorkspaceSelection(undefined, {
              requested: (sequence) => {
                owner.sequence = sequence
              },
              committed: (epoch) => {
                owner.epoch = epoch
              },
            })
            assertComposerProjectAllocationCurrent(owner)
          }
          const directory = await createAnonymousProject(authority)
          assertComposerProjectAllocationCurrent(owner)
          const activated = await applyDirectory(directory, {
            save: false,
            persist: false,
            restoreWorkspace: false,
            selectionEpoch: owner.epoch,
            authority,
          })
          assertComposerProjectAllocationCurrent(owner)
          if (!activated) throw new DOMException("Global Composer Project activation superseded", "AbortError")
          owner.phase = "fulfilled"
          return { directory, selectionEpoch: owner.epoch }
        } catch (error) {
          owner.phase = "rejected"
          throw error
        } finally {
          if (globalComposerProjectAllocation === owner) globalComposerProjectAllocation = null
        }
      }),
    }
    const operation: ComposerProjectOperation = {
      promise: owner.promise,
      selectionEpoch: () => owner.epoch,
      isCurrent: () =>
        isApiAuthorityCurrent(authority) &&
        ownsWorkspaceSelection(owner.epoch) &&
        (owner.phase === "fulfilled" ||
          (owner.phase === "pending" &&
            globalComposerProjectAllocation === owner &&
            owner.sequence === workspaceAdmissionSequence)),
    }
    globalComposerProjectAllocation = owner
    return operation
  } catch (error) {
    return rejectedComposerProjectOperation(request.selectionEpoch, error)
  }
}

export interface GlobalComposerSubmissionContext {
  directory: string
  model: string | undefined
}

/**
 * Snapshot the directory-free Composer model before Project activation can
 * replace the active frontend projection, then resolve its durable owner.
 */
export async function resolveGlobalComposerSubmissionContext(
  selectionEpoch: number,
  authority = captureApiAuthority(),
): Promise<GlobalComposerSubmissionContext> {
  const model = appStore.composerModel.trim() || undefined
  const { directory } = await resolveGlobalComposerProject({ kind: "admitted", selectionEpoch, authority }).promise
  assertApiAuthorityCurrent(authority)
  return { directory, model }
}

export interface ProjectDeleteResult {
  ok: true
  status: "committed" | "committed_with_residue"
  projectID: string
  directory: string
  deletedTaskCount: number
  residue: Array<{ path: string; message: string }>
}

export type ProjectDeleteOutcome =
  | { status: "deleted"; result: ProjectDeleteResult }
  | { status: "already_absent"; directory: string }

const projectDeletionOperations = new Map<string, { authority: ApiAuthority; promise: Promise<ProjectDeleteOutcome> }>()

export interface ProjectRenameResult {
  id: string
  worktree: string
  name: string
}

export interface AnonymousProjectPromotionResult {
  project: ProjectRenameResult
  sourceDirectory: string
  directory: string
  cleanupPending: boolean
}

export async function promoteAnonymousProject(
  directory: string,
  destinationParent: string,
  name: string,
  authority = captureApiAuthority(),
): Promise<AnonymousProjectPromotionResult> {
  assertApiAuthorityCurrent(authority)
  const source = directory.trim()
  const parent = destinationParent.trim()
  const projectName = name.trim()
  if (!source || !parent || !projectName)
    throw new Error("Anonymous project conversion requires source, parent, and name")
  const query = new URLSearchParams({ directory: source })
  const result: unknown = await apiJson(`project/current/promote-anonymous?${query.toString()}`, {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ destinationParent: parent, name: projectName }),
  })
  if (
    !result ||
    typeof result !== "object" ||
    typeof (result as Record<string, unknown>).directory !== "string" ||
    typeof (result as Record<string, unknown>).sourceDirectory !== "string" ||
    typeof (result as Record<string, unknown>).cleanupPending !== "boolean"
  ) {
    throw new Error("POST project/current/promote-anonymous returned an invalid result")
  }
  return result as AnonymousProjectPromotionResult
}

/** Rename one project record without renaming its workspace directory. */
export async function renameProjectRecord(
  directory: string,
  name: string,
  authority = captureApiAuthority(),
): Promise<ProjectRenameResult> {
  assertApiAuthorityCurrent(authority)
  const projectDirectory = directory.trim()
  const projectName = name.trim()
  if (!projectDirectory) throw new Error("renameProjectRecord requires a project directory")
  if (!projectName) throw new Error("renameProjectRecord requires a project name")
  const query = new URLSearchParams({ directory: projectDirectory })
  const result: unknown = await apiJson(`project/current?${query.toString()}`, {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: projectName }),
  })
  if (
    !result ||
    typeof result !== "object" ||
    typeof (result as Record<string, unknown>).id !== "string" ||
    typeof (result as Record<string, unknown>).worktree !== "string" ||
    typeof (result as Record<string, unknown>).name !== "string" ||
    !(result as Record<string, unknown>).name
  ) {
    throw new Error("PATCH project/current returned an invalid ProjectRenameResult")
  }
  return result as ProjectRenameResult
}

/**
 * Delete one project's OpenCorvus-owned state through the canonical backend
 * lifecycle. The workspace source directory is intentionally outside that
 * endpoint's deletion boundary.
 */
export async function deleteProjectState(
  directory: string,
  provenance: TaskCancellationRequestBodyValue,
  authority = captureApiAuthority(),
): Promise<ProjectDeleteOutcome> {
  assertApiAuthorityCurrent(authority)
  const projectDirectory = directory.trim()
  if (!projectDirectory) throw new Error("deleteProjectState requires a project directory")
  const body = TaskCancellationRequestBody.parse(provenance)
  const operationKey = projectDirectoryKey(projectDirectory)
  const existing = projectDeletionOperations.get(operationKey)
  if (existing && isApiAuthorityCurrent(existing.authority)) return existing.promise

  const operation = (async (): Promise<ProjectDeleteOutcome> => {
    const query = new URLSearchParams({ directory: projectDirectory })
    let result: unknown
    try {
      result = await apiJson(
        `project/current?${query.toString()}`,
        serverSettledRequest({
          authority,
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      )
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return { status: "already_absent", directory: projectDirectory }
      }
      throw error
    }
    if (
      !result ||
      typeof result !== "object" ||
      (result as Record<string, unknown>).ok !== true ||
      typeof (result as Record<string, unknown>).projectID !== "string" ||
      typeof (result as Record<string, unknown>).directory !== "string" ||
      !["committed", "committed_with_residue"].includes(String((result as Record<string, unknown>).status)) ||
      (() => {
        const residue = (result as Record<string, unknown>).residue
        return (
          !Array.isArray(residue) ||
          residue.some(
            (item) =>
              !item ||
              typeof item !== "object" ||
              typeof (item as Record<string, unknown>).path !== "string" ||
              typeof (item as Record<string, unknown>).message !== "string",
          )
        )
      })() ||
      !Number.isInteger((result as Record<string, unknown>).deletedTaskCount) ||
      Number((result as Record<string, unknown>).deletedTaskCount) < 0
    ) {
      throw new Error("DELETE project/current returned an invalid ProjectDeleteResult")
    }
    return { status: "deleted", result: result as ProjectDeleteResult }
  })()
  const pending = { authority, promise: operation }
  projectDeletionOperations.set(operationKey, pending)
  try {
    return await operation
  } finally {
    if (projectDeletionOperations.get(operationKey) === pending) projectDeletionOperations.delete(operationKey)
  }
}

// ── enterEmptyWorkspace ──

/**
 * Switch to the "empty" workspace (no task selected).
 * - Clears the selected source.
 * - Optionally restores the saved/temp directory.
 * - Clears all runtime state.
 * Mirrors workspace.js enterEmptyWorkspace.
 */
export function enterEmptyWorkspace(options: EnterEmptyWorkspaceOptions = {}): void {
  batch(() => {
    setSelectedSource(null)
    restoreDraftComposerModel()
    if (options.restoreDirectory !== false) {
      restoreWorkspaceDirectory()
    }
    clearWorkspaceRuntime()
  })
}

// ── Epoch / sequence accessors ──

/** Returns the current workspace epoch (incremented on every runtime clear). */
export function getWorkspaceEpoch(): number {
  return settingsStore.workspaceEpoch
}

/** Returns the current tasks sequence number (incremented on every runtime clear). */
export function getTasksSeq(): number {
  return tasksSeq
}

/** Produce a user-facing error message: translated key + error summary (with cause, without JS stack frames). */
function errorText(key: string, error: unknown): string {
  const detail = formatErrorSummary(error)
  return detail ? `${t(key)}: ${detail}` : t(key)
}

// ── Path utilities (internal) ──

function absolutePath(value: string): boolean {
  return /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(value)
}

function joinPath(base: string, value: string): string {
  if (!base) return value
  if (absolutePath(value)) return value
  if (/[\\/]$/.test(base)) return `${base}${value}`
  const sep = base.includes("\\") ? "\\" : "/"
  return `${base}${sep}${value}`
}

function clearSelectedWorkItem(): void {
  batch(() => {
    clearConversationRuntime("project-selection")
    setSelectedSource(null)
    setBoardStore({
      board: null,
      loading: false,
      taskSwitching: false,
      taskSequence: 0,
      boardEtag: "",
      boardQueued: false,
      snapshotVersion: "",
    })
    restoreDraftComposerModel()
  })
}

// ── Tauri file / directory pickers ──

/** Open a native directory picker. Returns the selected path, or an empty string when cancelled. */
export async function pickDirectory(start?: string): Promise<string> {
  const selected = await getHostTransport().native({ kind: "workspace.pickDir", start })
  if (selected === null || selected === undefined) return ""
  if (typeof selected !== "string") throw new Error("workspace.pickDir returned a non-string payload")
  return selected
}

/** Choose a server-side directory through this host's declared UI capability. */
export async function chooseWorkspaceDirectory(options: {
  title: string
  message: string
  start?: string
  okLabel?: string
  presentation?: Pick<AppDialogOpenOptions, "openingGuard" | "returnFocusTarget">
}): Promise<string> {
  if (!getHostTransport().capabilities.ui.manualWorkspacePathEntry) return pickDirectory(options.start)
  const authority = captureApiAuthority()
  let checkedDirectory = ""
  const result = await showAppDialog({
    ...options.presentation,
    title: options.title,
    message: options.message,
    input: true,
    inputLabel: t("cwd.path_label"),
    inputPlaceholder: t("cwd.path_placeholder"),
    inputValue: options.start,
    inputRequired: true,
    inputRequiredMessage: t("cwd.path_required"),
    validateInput: (value) =>
      isAbsoluteServerPath(normalizeWorkspaceDirectoryInput(value)) ? undefined : t("cwd.path_absolute_required"),
    submittingLabel: t("cwd.path_checking"),
    cancelWhileSubmitting: true,
    confirmErrorSummary: workspaceDirectoryCheckSummary,
    onConfirm: async (value, signal) => {
      if (!signal) throw new Error("Cancellable directory check requires its dialog signal")
      assertApiAuthorityCurrent(authority)
      const directory = normalizeWorkspaceDirectoryInput(String(value ?? ""))
      const query = new URLSearchParams({ path: directory })
      const checked = await apiJson<{ directory: string }>(`global/projects/check-directory?${query}`, {
        authority,
        signal: mergeAbortSignals(signal, AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MILLISECONDS)),
      })
      assertApiAuthorityCurrent(authority)
      checkedDirectory = checked.directory
    },
    cancel: true,
    okLabel: options.okLabel,
  })
  return result.confirmed ? checkedDirectory : ""
}

/** Open a native multi-file picker. Returns the array of selected paths. */
export async function pickFiles(start?: string): Promise<string[]> {
  const result = await getHostTransport().native({
    kind: "workspace.pickFiles",
    start,
    multiple: true,
  })
  if (result === null || result === undefined) return []
  if (!Array.isArray(result) || result.some((item) => typeof item !== "string")) {
    throw new Error("workspace.pickFiles returned a non-string-array payload")
  }
  return result
}

// ── Directory helper functions ──

/**
 * Returns the currently active working directory for project-scoped UI.
 */
export function activeDirectory(): string {
  return activeProjectDirectory()
}

export function syncActiveDirectoryApiContext(): string {
  const directory = activeDirectory()
  configureApi({ directory })
  return directory
}

// ── Recent directories ──

const RECENT_DIRS_KEY = "oc_recent_directories"
const MAX_RECENT_DIRS = 10

/**
 * Load the recent-directories list from localStorage.
 * Returns a plain array of trimmed path strings.
 */
export function loadRecentDirectories(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_DIRS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((d) => typeof d === "string" && (d as string).trim()) : []
  } catch {
    return []
  }
}

/**
 * Persist the given array of directory paths to localStorage.
 */
export function saveRecentDirectories(dirs: string[]): void {
  try {
    localStorage.setItem(RECENT_DIRS_KEY, JSON.stringify(dirs))
  } catch {
    /* ignore quota errors */
  }
}

/**
 * Prepend `dir` to the recent-directories list (deduplicating by case-
 * insensitive comparison) and persist.
 */
export function addRecentDirectory(dir: string): void {
  if (!dir || typeof dir !== "string") return
  const normalized = dir.trim()
  if (!normalized) return
  const dirs = loadRecentDirectories().filter((d) => d.toLowerCase() !== normalized.toLowerCase())
  dirs.unshift(normalized)
  saveRecentDirectories(dirs.slice(0, MAX_RECENT_DIRS))
}

export async function loadDiscoveredProjects(authority = captureApiAuthority()): Promise<ProjectDiscovery> {
  const result = await apiJson("global/projects/discover", { authority })
  const root = typeof result?.root === "string" ? result.root : ""
  const defaultDirectory = typeof result?.defaultDirectory === "string" ? result.defaultDirectory.trim() : ""
  const projects = Array.isArray(result?.projects)
    ? result.projects
        .filter((item: any) => item && typeof item.directory === "string" && typeof item.name === "string")
        .map((item: any) => ({
          id: typeof item.id === "string" ? item.id : undefined,
          directory: String(item.directory),
          name: String(item.name),
          marker: typeof item.marker === "string" ? item.marker : "",
        }))
    : []
  return { root, defaultDirectory, projects }
}

// ── applyDirectory ──

export interface ApplyDirectoryOptions {
  authority?: ApiAuthority
  /** Explicit caller cancellation; ordinary wall-clock time does not cancel project mutations. */
  signal?: AbortSignal
  /** Shared selection intent that must still own boardStore.selectEpoch. */
  selectionEpoch: number
  /**
   * When true, `next` is written as the saved directory.
   * When false, the saved directory is cleared.
   * When omitted (null/undefined), the saved directory is unchanged.
   */
  save?: boolean
  /**
   * When false, skip persisting overlay settings after the switch.
   * Defaults to true.
   */
  persist?: boolean
  /**
   * When false, skip restoring the initial workspace after the reload.
   * Defaults to true.
   */
  restoreWorkspace?: boolean
  /**
   * Internal task-selection handoff: selectTask owns the target task hydrate
   * after a cross-directory switch, so it keeps selection lifecycle control.
   * Manual directory switches must leave this unset so stale task ids cannot
   * survive after project projections are cleared.
   */
  preserveSelection?: boolean
}

/**
 * Switch the active working directory, update related store fields, and
 * trigger a project-scope reload via the .
 */
export function beginWorkspaceSelection(): number {
  const epoch = boardStore.selectEpoch + 1
  setAppStore("workspaceLocationError", null)
  setBoardStore("selectEpoch", epoch)
  return epoch
}

/**
 * Transfer selection ownership to a non-work-item surface. A stable selected
 * work item remains available when the operator returns, while a partially
 * hydrated selection is cleared so its former owner cannot leave a stuck busy
 * projection behind.
 */
export function supersedePendingWorkspaceSelection(): number {
  if (fileEditorReserved()) return boardStore.selectEpoch
  const pending = boardStore.taskSwitching
  const epoch = beginWorkspaceSelection()
  if (!pending) return epoch
  stopSSE()
  clearSelectedWorkItem()
  return epoch
}

export function ownsWorkspaceSelection(epoch: number): boolean {
  return boardStore.selectEpoch === epoch
}

let workspaceAdmissionSequence = 0

/** This intent belongs to the same admission sequence as ordinary navigation. */
export function createWorkspaceDepartureIntent(): () => Promise<FileEditorCloseHandle> {
  if (fileEditorReserved()) throw new FileEditorAdmissionError("busy")
  let sequence = workspaceAdmissionSequence
  const previousEpoch = boardStore.selectEpoch
  const authority = captureApiAuthority()
  const isCurrent = () =>
    sequence === workspaceAdmissionSequence && ownsWorkspaceSelection(previousEpoch) && isApiAuthorityCurrent(authority)
  return async () => {
    if (!isCurrent()) throw new FileEditorAdmissionError("superseded")
    sequence = ++workspaceAdmissionSequence
    const prepared = await prepareFileEditorClose({
      isCurrent,
      commit: () => {
        retireConnectionProjections(true)
        enterDirectoryFreeWorkspace("", beginWorkspaceSelection())
      },
    })
    if (prepared.status !== "ready") throw new FileEditorAdmissionError(prepared.status)
    return prepared.handle
  }
}

export type WorkspaceAdmission = { kind: "unchanged" } | { kind: "admitted"; epoch: number; retainedProjectFiles?: true }

export function isWorkspaceSelectionReady(target: BoardSource): boolean {
  const current = boardStore.selectedSource
  if (!current || current.kind !== target.kind || current.id !== target.id) return false
  if (
    projectDirectoryKey(current.directory || activeDirectory()) !==
    projectDirectoryKey(target.directory || activeDirectory())
  )
    return false
  if (
    current.kind === "session" &&
    target.kind === "session" &&
    (current.sessionKind !== target.sessionKind || current.experience !== target.experience)
  )
    return false
  if (target.kind === "task" && boardStore.taskSelectionError?.taskID === target.id) return false
  if (boardStore.taskSwitching) return true
  return target.kind === "session"
    ? boardStore.board?.kind === "session" && boardStore.board.sessionID === target.id
    : boardStore.board?.task?.id === target.id
}

/** Admit a user navigation before either its file owner or workspace changes. */
export function requestWorkspaceSelection(target?: BoardSource | "project-launch"): Promise<WorkspaceAdmission> {
  return admitWorkspaceSelection(target)
}

async function admitWorkspaceSelection(
  target?: BoardSource | "project-launch",
  observer?: { requested?: (sequence: number) => void; committed?: (epoch: number) => void },
): Promise<WorkspaceAdmission> {
  if (fileEditorReserved()) throw new FileEditorAdmissionError("busy")
  const sequence = ++workspaceAdmissionSequence
  observer?.requested?.(sequence)
  if (target && target !== "project-launch" && isWorkspaceSelectionReady(target)) return { kind: "unchanged" }
  const launcher = target === "project-launch" && !boardStore.selectedSource && !boardStore.taskSwitching
  const targetDirectory = launcher
    ? activeDirectory().trim()
    : target && target !== "project-launch"
      ? (target.directory || "").trim()
      : ""
  const previousEpoch = boardStore.selectEpoch
  let epoch = previousEpoch
  const accepted = targetDirectory
    ? await reconcileFileTabsForProject(targetDirectory, {
        isCurrent: () => sequence === workspaceAdmissionSequence && ownsWorkspaceSelection(previousEpoch),
        commit: () => {
          epoch = beginWorkspaceSelection()
          observer?.committed?.(epoch)
        },
      })
    : await closeFileEditor({
        isCurrent: () => sequence === workspaceAdmissionSequence && ownsWorkspaceSelection(previousEpoch),
        commit: () => {
          epoch = beginWorkspaceSelection()
          observer?.committed?.(epoch)
        },
      })
  if (!accepted) throw new DOMException("Workspace selection cancelled or superseded", "AbortError")
  const retainedProjectFiles = Boolean(targetDirectory) && (launcher || openFileTabs().length > 0)
  return retainedProjectFiles ? { kind: "admitted", epoch, retainedProjectFiles: true } : { kind: "admitted", epoch }
}

export async function applyDirectory(next: string, options: ApplyDirectoryOptions): Promise<boolean> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const owns = () => ownsWorkspaceSelection(options.selectionEpoch) && isApiAuthorityCurrent(authority)
  const selectionEpoch = options.selectionEpoch
  if (!owns()) return false
  const save = options.save === true ? next : options.save === false ? "" : null

  const curDir = settingsStore.directory
  const curSaved = settingsStore.savedDirectory

  if (next === curDir && (save === null || save === curSaved)) {
    if (options.preserveSelection !== true) {
      stopSSE()
      clearSelectedWorkItem()
    }
    if (next && appStore.connected && appStore.config === null && activeProjectDirectory() === next) {
      // The new selection can retire the startup read even when the directory is the same.
      void loadConfigInfo(undefined, {
        authority,
        directory: next,
        isCurrentDirectory: (directory) => directory === next && owns(),
      }).catch((error) => {
        if (owns()) AppLog.error("project-load", "Project configuration refresh failed", { directory: next, error: String(error) })
      })
    }
    console.log("[applyDir] directory unchanged", { next, save, dir: curDir, saved: curSaved })
    return true
  }

  // A global health probe cannot validate a project directory. Once connected,
  // let the scoped reads below report their own failures.
  if (!appStore.connected) {
    let unavailableCause: unknown
    const ok = await checkConnection({
      background: true,
      authority,
      onUnavailable: (_authority, cause) => {
        unavailableCause = cause
        return undefined
      },
    })
    if (!owns()) return false
    if (!ok) {
      console.warn("[applyDir] connection failed, rejecting switch", unavailableCause)
      throw new Error(t("cwd.set_failed"), unavailableCause !== undefined ? { cause: unavailableCause } : undefined)
    }
  }

  console.log("[applyDir] switching", { from: curDir, to: next, save })

  batch(() => {
    stopSSE()
    if (options.preserveSelection !== true) {
      clearSelectedWorkItem()
    }
    setSettingsStore("directoryEpoch", (n: number) => n + 1)
    setSettingsStore("directory", next)
    if (save !== null) setSettingsStore("savedDirectory", save)

    // Reactive readers must observe the directory and its API context together.
    configureApi({ directory: next })
    setBoardStore("pendingTasks", [])
  })

  // The preference offers initialization on an explicit directory opening;
  // browsing alone never authorizes a repository identity mutation, and
  // selecting an existing Mission/Task/Session must not block on GET /vcs.
  if (settingsStore.initGit && options.preserveSelection !== true) {
    const vcs = await apiJson(`vcs?${new URLSearchParams({ directory: next })}`, { signal: options.signal, authority })
    if (!owns()) return false
    if (vcs?.initialized === false) {
      const choice = await showAppDialog({
        title: t("git.init"),
        message: t("git.init_required"),
        cancel: true,
        okLabel: t("git.init"),
      })
      if (!owns()) return false
      if (choice.confirmed) await initializeProjectDirectoryGit(next, { signal: options.signal, authority })
    }
    if (!owns()) return false
  }

  // Clear transient provider-test state so a result from the previous project
  // does not linger in the Settings › Providers panel after the switch. The
  // Provider owners load providerCatalog / providerAuth when their UI opens;
  // providerTest is user-triggered-only and otherwise never refreshed.
  setAppStore("providerTest", null)

  // Clear stale workspace memory so restoreInitialWorkspace() won't revert the switch.
  setSettingsStore("workspaceTaskID", "")
  setSettingsStore("workspaceDirectory", "")

  // Clear project-scope data (tasks list, messages, runtime events).
  clearProjectScopeData()

  if (options.persist !== false) {
    // Persist the cleared workspace memory through the settings owner before
    // the switch continues, so a reload cannot restore the previous directory.
    await saveSettings({
      fields: save === null ? ["workspaceTaskID", "workspaceDirectory"] : ["directory", "workspaceTaskID", "workspaceDirectory"],
    })
  }

  if (!owns()) return false

  if (options.save === true && next) addRecentDirectory(next)

  // Capture epoch before entering async phase — if another applyDirectory
  // call supersedes us while we await, our epoch will be stale.
  const epoch = settingsStore.directoryEpoch

  console.log("[applyDir] reloading project scope")
  await reloadProjectScope({ ...options, authority })

  if (epoch !== settingsStore.directoryEpoch || !owns()) {
    console.log("[applyDir] superseded after reload, discarding")
    return false
  }
  void refreshProjectMemory().catch((error) =>
    AppLog.warn("project-memory", "Project MEMORY.MD status refresh failed", { error: String(error) }),
  )
  console.log("[applyDir] done, tasks=", boardStore.tasks.length)
  return true
}

// ── setActiveDirectory ──

/**
 * Set the active directory without persisting.
 * No-ops when `value` is empty or already equals the current directory.
 */
export async function setActiveDirectory(
  value: string,
  options: Omit<ApplyDirectoryOptions, "selectionEpoch"> = {},
): Promise<void> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const next = typeof value === "string" ? value.trim() : ""
  if (!next || next === settingsStore.directory) return
  const admission = await requestWorkspaceSelection()
  if (admission.kind === "unchanged") return
  const applied = await applyDirectory(next, { ...options, authority, persist: false, selectionEpoch: admission.epoch })
  if (!applied) throw new DOMException("Project navigation superseded", "AbortError")
}

// ── browseDirectory ──

/**
 * Open a native directory picker and apply the selected directory.
 */
export async function browseDirectory(): Promise<void> {
  const authority = captureApiAuthority()
  try {
    const selected = await chooseWorkspaceDirectory({
      title: t("cwd.title"),
      message: t("work_ledger.tooltip.create.existing_folder"),
      start: activeDirectory(),
      okLabel: t("cwd.choose_level"),
    })
    if (!selected) return
    assertApiAuthorityCurrent(authority)
    await setDirectory(selected, { authority })
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return
    AppLog.error("ui", "Failed to set working directory", { error: String(e) })
    await nativeMessage(errorText("cwd.set_failed", e), {
      title: t("cwd.title"),
      kind: "error",
    })
  }
}

// ── revealPath ──

/** What actually happened when a path was surfaced to the user. */
export type PathRevealOutcome = "opened" | "copied"

/**
 * Hand a filesystem path to the user through whatever this host can really do.
 *
 * The desktop host opens the OS file manager. A browser cannot — no page may
 * drive Explorer or Finder — so there the same intent becomes "put the path on
 * the clipboard", which the browser host does support.
 *
 * This is a capability-selected *action*, not a fallback inside an action:
 * `nativeOpen` keeps throwing on hosts without `open-path` (see the note in
 * utils/native.ts), and `open-path` stays false for the browser. The choice
 * lives here, at the point where the UI decides what to offer, the same way
 * `manualWorkspacePathEntry` and `projectEditors: []` already work.
 */
export async function revealPath(target: string): Promise<PathRevealOutcome> {
  const path = typeof target === "string" ? target : ""
  if (!path.trim()) throw new Error("revealPath requires a non-empty path")
  if (getHostTransport().capabilities.nativeCommands["open-path"]) {
    const opened = await nativeOpen(path)
    if (!opened) throw new Error("native open returned false")
    return "opened"
  }
  await getHostTransport().native({ kind: "clipboard.writeText", text: path })
  return "copied"
}

/** The i18n key naming the path action this host offers. */
export function pathRevealLabelKey(): "cwd.open" | "cwd.copy_path" {
  return getHostTransport().capabilities.nativeCommands["open-path"] ? "cwd.open" : "cwd.copy_path"
}

/** The i18n key confirming a completed reveal, or "" when none is needed. */
export function pathRevealNoticeKey(outcome: PathRevealOutcome): "" | "cwd.path_copied" {
  return outcome === "copied" ? "cwd.path_copied" : ""
}

/** The i18n key describing a failed reveal on this host. */
export function pathRevealFailureKey(): "cwd.open_failed" | "cwd.copy_failed" {
  return getHostTransport().capabilities.nativeCommands["open-path"] ? "cwd.open_failed" : "cwd.copy_failed"
}

/**
 * Ready-to-show wording for a failed reveal, cause included. These keys carry
 * no `{{error}}` placeholder — they are appended to, the way every other
 * `cwd.*_failed` message in this module is — so callers must not try to
 * interpolate one.
 */
export function pathRevealFailureText(error: unknown): string {
  return errorText(pathRevealFailureKey(), error)
}

// ── openDirectory ──

/**
 * Surface the given directory (or the current active directory): the OS file
 * manager on desktop, the clipboard in the browser.
 */
export async function openDirectory(target?: string): Promise<void> {
  const dir = target ?? activeDirectory()
  if (!dir) return
  try {
    const outcome = await revealPath(dir)
    const notice = pathRevealNoticeKey(outcome)
    if (notice) await nativeMessage(t(notice, { path: dir }), { title: t("cwd.title") })
  } catch (e) {
    AppLog.error("ui", "Failed to reveal working directory", { error: String(e) })
    await nativeMessage(pathRevealFailureText(e), {
      title: t("cwd.title"),
      kind: "error",
    })
  }
}

// ── openDirectoryInEditor ──

/**
 * Open the given directory or file path (or the current active directory) with
 * the requested project editor.
 */
export async function openDirectoryInEditor(editor: ProjectEditorID, target?: string): Promise<void> {
  await openProjectPathInEditor(editor, target ?? activeDirectory())
}

/**
 * Open a project path (directory or file) in the selected IDE.
 * Relative paths are resolved against the active project directory.
 */
export async function openProjectPathInEditor(
  editor: ProjectEditorID,
  target?: string,
  location?: Partial<FileReferenceLocation>,
): Promise<void> {
  const rawTarget = typeof target === "string" ? target : ""
  if (!rawTarget) return
  const baseDirectory = activeDirectory()
  const resolvedTarget = absolutePath(rawTarget) ? rawTarget : baseDirectory ? joinPath(baseDirectory, rawTarget) : ""
  if (!resolvedTarget) return
  try {
    await getHostTransport().native({
      kind: "workspace.openProjectEditor",
      editor,
      path: resolvedTarget,
      ...(location?.line === undefined ? {} : { line: location.line }),
      ...(location?.line === undefined || location.column === undefined ? {} : { column: location.column }),
    })
  } catch (e) {
    const label = PROJECT_EDITORS.find((item) => item.id === editor)?.label ?? editor
    AppLog.error("ui", "Failed to open workspace path in editor", {
      editor,
      path: resolvedTarget,
      error: String(e),
    })
    await nativeMessage(errorText("cwd.open_editor_failed", e), {
      title: t("cwd.open_in_editor", { name: label }),
      kind: "error",
    })
  }
}

function isHomeRelativePath(path: string): boolean {
  return path === "~" || path.startsWith("~/") || path.startsWith("~\\")
}

export async function openPathInSelectedEditor(
  target: string,
  location?: Partial<FileReferenceLocation>,
  document?: FileDocumentOrigin,
): Promise<void> {
  const path = editorTargetPath(target)
  if (!path) {
    if (typeof target === "string" && target.trim()) {
      await nativeMessage(t("cwd.path_required"), {
        title: t("cwd.title"),
        kind: "error",
      })
    }
    return
  }
  const directory = document ? document.target.directory : activeDirectory().trim()
  if (directory && !isHomeRelativePath(path)) {
    await openProjectPathInWorkbench(target, location, document)
    return
  }
  if (!getHostTransport().capabilities.nativeCommands["workspace.openProjectEditor"]) {
    await openProjectPathInWorkbench(target, location, document)
    return
  }
  await openProjectPathInEditor(settingsStore.projectEditor, path, location)
}

export async function openProjectFile(target: string, location?: Partial<FileReference>): Promise<void> {
  const path = editorTargetPath(target)
  if (!path) {
    if (typeof target === "string" && target.trim()) {
      await nativeMessage(t("cwd.path_required"), {
        title: t("cwd.title"),
        kind: "error",
      })
    }
    return
  }
  const directory = activeDirectory().trim()
  if (directory && !isHomeRelativePath(path)) {
    await openProjectPathInWorkbench(target, location)
    return
  }
  if (
    location?.workbenchOnly ||
    location?.line !== undefined ||
    location?.markdownSection ||
    !getHostTransport().capabilities.nativeCommands["open-path"]
  ) {
    await openProjectPathInWorkbench(target, location)
    return
  }
  await nativeOpen(path)
}

async function openProjectPathInWorkbench(
  target: string,
  location?: Partial<FileReference>,
  document?: FileDocumentOrigin,
): Promise<void> {
  const authority = captureApiAuthority()
  const directory = document ? document.target.directory : activeDirectory().trim()
  const rawTarget = typeof target === "string" ? target : ""
  if (!directory || !rawTarget) return
  const { openFileReference } = await import("./file-workbench")
  assertApiAuthorityCurrent(authority)
  await openFileReference(rawTarget, { directory, authority }, fileReferenceReveal(location), document)
}

export function editorTargetPath(target: string): string {
  const path = typeof target === "string" ? target : ""
  if (!path || isAbsoluteServerPath(path) || path === "~" || path.startsWith("~/") || path.startsWith("~\\")) {
    return path
  }
  const base = activeDirectory().trim()
  if (!base) return ""
  return `${pathWithForwardSeparators(base, base).replace(/\/+$/, "")}/${pathWithForwardSeparators(path, base).replace(/^\/+/, "")}`
}

// ── setDirectory ──

/**
 * Set the working directory to `value`. `value` must be a non-empty path the
 * user explicitly chose; passing an empty string throws rather than silently
 * creating a temp workspace (that fallback was removed — see CHANGELOG for
 * the temp-workspace deletion rationale).
 */
export async function setDirectory(
  value: string,
  options: Omit<ApplyDirectoryOptions, "selectionEpoch"> = {},
): Promise<void> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const next = typeof value === "string" ? value.trim() : ""
  if (!next) throw new Error(t("cwd.path_required"))
  const admission = await requestWorkspaceSelection()
  if (admission.kind === "unchanged") return
  const applied = await applyDirectory(next, { ...options, authority, save: true, selectionEpoch: admission.epoch })
  if (!applied) throw new DOMException("Project navigation superseded", "AbortError")
}

// ── ensureDefaultDirectory ──

/**
 * Preserve the current runtime directory, restore the user's last explicit
 * directory, or select the server's explicit launch directory. A directory-free
 * startup remains write-free until the operator submits real work.
 */
export async function ensureDefaultDirectory(authority = captureApiAuthority()): Promise<boolean> {
  assertApiAuthorityCurrent(authority)
  const workspaceEpoch = settingsStore.workspaceEpoch
  const directoryEpoch = settingsStore.directoryEpoch
  if (settingsStore.directory) return true
  if (settingsStore.savedDirectory) {
    setProjectDirectoryContext(settingsStore.savedDirectory, false)
    return true
  }
  const discovery = await loadDiscoveredProjects(authority)
  assertApiAuthorityCurrent(authority)
  if (workspaceEpoch !== settingsStore.workspaceEpoch || directoryEpoch !== settingsStore.directoryEpoch) return false
  setProjectDirectoryContext(discovery.defaultDirectory, false)
  return Boolean(discovery.defaultDirectory)
}

async function createAnonymousProject(authority: ApiAuthority): Promise<string> {
  const result: unknown = await apiJson("global/projects/anonymous", serverSettledRequest({ method: "POST", authority }))
  if (
    !result ||
    typeof result !== "object" ||
    typeof (result as Record<string, unknown>).directory !== "string" ||
    !(result as Record<string, string>).directory.trim()
  ) {
    throw new Error("global/projects/anonymous returned an invalid directory")
  }
  return (result as Record<string, string>).directory.trim()
}

/**
 * Ensure the workspace directory is resolved. Returns the active directory
 * resolved by `ensureDefaultDirectory()` from the current runtime, an explicit
 * saved choice, or the server's explicit launch directory. An unscoped startup
 * remains directory-free.
 */
export async function ensureWorkspaceDirectory(): Promise<string> {
  return activeDirectory()
}
