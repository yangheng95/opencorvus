import { batch } from "solid-js"
import { bumpWorkspaceEpoch, setSettingsStore } from "../../store/settings"
import {
  boardStore, setBoardStore, setSelectedSource, activeTaskID, retireBoardRequests, clearTasksForMissingDirectory,
} from "../../store/board"
import { retireChatRequestProjection, setChatAttachments } from "../../store/messages"
import { clearConversationUiState } from "../../store/conversation-ui"
import { appStore, setAppStore } from "../../store/app"
import { AppLog } from "../../utils/log"
import { configure as configureApi, isApiAuthorityCurrent, type ApiAuthority } from "../api"
import { reloadProjectScope } from "../config"
import { stopSSE } from "../sse"
import { activeProjectDirectory, restoreWorkspaceDirectory } from "../project-directory"
import { retireConversationSource, resetConversationProjection } from "../conversation"
import { clearBrowserPreviewRevisionCursors } from "../browser-preview"
import { restoreDraftComposerModel } from "../composer-model"

export type WorkspaceMode = "offline" | "task" | "empty"

export interface EnterEmptyWorkspaceOptions {
  /** When false, the saved/temp directory is NOT restored. Defaults to true. */
  restoreDirectory?: boolean
}

export function workspaceMode(): WorkspaceMode {
  return activeTaskID() ? "task" : "empty"
}

function clearConversationRuntime(cause: string): void {
  retireBoardRequests()
  retireChatRequestProjection()
  setChatAttachments([])
  retireConversationSource()
  clearConversationUiState()
  resetConversationProjection({ scrollIntent: "bottom", cause })
}

export function clearWorkspaceRuntime(): void {
  bumpWorkspaceEpoch()
  clearBrowserPreviewRevisionCursors()

  batch(() => {
    clearConversationRuntime("empty-workspace")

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
  retireBoardRequests()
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
    snapshotVersion: "",
  })
  setAppStore({
    config: null,
    configLoadIssues: [],
    projectLoadIssues: [],
    providerCatalog: null,
    providerAuth: null,
    providerLoadIssues: [],
    channelCatalog: null,
    skills: [],
    skillInventoryScope: null,
    skillMounts: null,
    mcp: { project: null, effective: null },
    memoryFiles: [],
    memorySearchMode: false,
    projectMemory: null,
  })
}

// ── closeProject ──

export function enterDirectoryFreeWorkspace(savedDirectory: string, selectionEpoch: number): void {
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

export function refreshDirectoryFreeConfig(authority: ApiAuthority, selectionEpoch: number): void {
  if (!appStore.connected) return
  void reloadProjectScope({ authority }).catch((error) => {
    if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)) return
    AppLog.error("project-load", "Global configuration refresh failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  })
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

export function clearSelectedWorkItem(): void {
  batch(() => {
    clearConversationRuntime("project-selection")
    setSelectedSource(null)
    setBoardStore({
      board: null,
      loading: false,
      taskSwitching: false,
      taskSequence: 0,
      boardEtag: "",
      snapshotVersion: "",
    })
    restoreDraftComposerModel()
  })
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

export function ownsWorkspaceSelection(epoch: number): boolean {
  return boardStore.selectEpoch === epoch
}
