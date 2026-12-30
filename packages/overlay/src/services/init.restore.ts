import { ApiError, apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import {
  settingsStore,
  setSettingsStore,
  saveSettings,
  bumpWorkspaceEpoch,
} from "../store/settings"
import { boardStore, activeTaskID } from "../store/board"
import { beginWorkspaceSelection, ownsWorkspaceSelection } from "./workspace"
import { selectTask } from "./task"
import { WorkspaceLocationError, type ClientWorkspaceLocation, type WorkspaceLocation } from "./workspace-location"
import { AppLog } from "../utils/log"

// ── Types ──

export interface InitOptions {
  /** Restore a Session or launcher through its explicit UI navigation lifecycle. */
  restoreClientLocation?: (location: ClientWorkspaceLocation, authority: ApiAuthority) => Promise<void>
  /**
   * Called when the first healthy workspace initialization settles, including
   * a startup which first connects through the monitor after being offline.
   */
  onConnected?: () => void | Promise<void>
  /**
   * Called after the entry's prepared settings are handed to the mounted app,
   * before API, connection, and data initialization continue.
   */
  onSettingsLoaded?: () => void | Promise<void>
  /**
   * Called on every successful reconnect (after an offline period).
   */
  onReconnect?: () => void | Promise<void>
  /**
   * Reconnect poll interval in ms. Defaults to 10 000 (10 s).
   */
  reconnectInterval?: number
}

export function isTransientWorkspaceLocationError(error: unknown): boolean {
  if (error instanceof WorkspaceLocationError) return false
  if (error instanceof ApiError) {
    return error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500
  }
  return true
}

// ── Workspace restoration ──

type GlobalTaskLookupResult =
  | { kind: "found"; directory: string }
  | { kind: "absent" }
  | { kind: "superseded" }

async function lookupGlobalTaskDirectory(
  taskID: string,
  authority: ApiAuthority,
  selectionEpoch: number,
): Promise<GlobalTaskLookupResult> {
  const query = new URLSearchParams({ taskID, limit: "1" })
  const result = await apiJson<unknown>(`global/tasks?${query}`, {
    authority,
  })
  if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)) return { kind: "superseded" }
  return decodeExactTask(result, taskID)
}

function decodeExactTask(result: unknown, taskID: string): Exclude<GlobalTaskLookupResult, { kind: "superseded" }> {
  if (!result || typeof result !== "object" || !("tasks" in result) || !Array.isArray(result.tasks)) {
    throw new TypeError("Invalid global/tasks response: tasks must be an array")
  }
  if (result.tasks.length === 0) return { kind: "absent" }
  const row: unknown = result.tasks[0]
  const task = row && typeof row === "object" && "task" in row ? row.task : undefined
  if (result.tasks.length !== 1 || !task || typeof task !== "object" || !("id" in task) || task.id !== taskID) {
    throw new TypeError("Invalid global/tasks response: expected one matching task")
  }
  if (!("directory" in task) || typeof task.directory !== "string" || !task.directory.trim()) {
    throw new TypeError("Invalid global/tasks response: task directory is required")
  }
  return { kind: "found", directory: task.directory.trim() }
}

/** A Task URL carries only its ID. Resolve its owner independently of the current project and activity page. */
export async function resolveTaskLocationDirectory(
  taskID: string,
  authority: ApiAuthority,
  selectionEpoch: number,
): Promise<string | undefined> {
  const lookup = await lookupGlobalTaskDirectory(taskID, authority, selectionEpoch)
  if (lookup.kind === "superseded") return undefined
  if (lookup.kind === "absent") {
    throw new WorkspaceLocationError(`Task ${taskID} is unavailable in the global task index`)
  }
  return lookup.directory
}

async function restoreTaskSelection(taskID: string, authority: ApiAuthority): Promise<boolean> {
  const selectionEpoch = beginWorkspaceSelection()
  try {
    let directory: string | undefined
    if (taskID) {
      directory = await resolveTaskLocationDirectory(taskID, authority, selectionEpoch)
      if (!directory || !isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)) return false
    }
    await selectTask(taskID, { directory, selectionEpoch, authority })
  } catch (error) {
    if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)) return false
    throw error
  }
  return isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(selectionEpoch) && activeTaskID() === taskID
}

async function retireUnavailableSavedTaskPreference(
  taskID: string,
  workspaceDirectory: string,
  authority: ApiAuthority,
  selectionEpoch: number,
): Promise<void> {
  if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)) return
  AppLog.warn("workspace", "Saved workspace task no longer exists; retiring stale startup preference", {
    taskID,
    workspaceDirectory,
  })
  if (boardStore.selectedSource?.kind === "task" || boardStore.board?.task) {
    await selectTask("", { selectionEpoch, authority })
    return
  }
  if (settingsStore.workspaceTaskID.trim() !== taskID) return
  try {
    await saveSettings({
      overrides: { workspaceTaskID: "", workspaceDirectory: "" },
      fields: ["workspaceTaskID", "workspaceDirectory"],
      prepare: async () => ({
        assertCurrent: () => {
          if (
            !isApiAuthorityCurrent(authority) ||
            !ownsWorkspaceSelection(selectionEpoch) ||
            settingsStore.workspaceTaskID.trim() !== taskID
          ) {
            throw new DOMException("Stale workspace task retirement superseded", "AbortError")
          }
        },
        onConfirmed: () => {
          if (
            isApiAuthorityCurrent(authority) &&
            ownsWorkspaceSelection(selectionEpoch) &&
            settingsStore.workspaceTaskID.trim() === taskID
          ) {
            setSettingsStore({ workspaceTaskID: "", workspaceDirectory: "" })
          }
          return undefined
        },
        release: () => {},
      }),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return
    AppLog.warn("workspace", "Failed to persist retirement of unavailable saved workspace task", {
      taskID,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

async function restoreSavedTaskPreference(
  taskID: string,
  workspaceDirectory: string,
  authority: ApiAuthority,
): Promise<boolean> {
  const selectionEpoch = beginWorkspaceSelection()
  try {
    const lookup = await lookupGlobalTaskDirectory(taskID, authority, selectionEpoch)
    if (lookup.kind === "superseded") return false
    if (lookup.kind === "absent") {
      await retireUnavailableSavedTaskPreference(taskID, workspaceDirectory, authority, selectionEpoch)
      return false
    }
    await selectTask(taskID, { directory: lookup.directory, selectionEpoch, authority })
  } catch (error) {
    if (!isApiAuthorityCurrent(authority) || !ownsWorkspaceSelection(selectionEpoch)) return false
    throw error
  }
  return isApiAuthorityCurrent(authority) && ownsWorkspaceSelection(selectionEpoch) && activeTaskID() === taskID
}

export async function restoreInitialWorkspaceLocation(
  options: {
    location: WorkspaceLocation | null
    authority: ApiAuthority
    restoreClientLocation?: InitOptions["restoreClientLocation"]
    force?: boolean
  },
): Promise<boolean> {
  const { authority, location } = options
  if (!isApiAuthorityCurrent(authority)) return false
  if (location) {
    if (location.kind === "task") {
      if (!(await restoreTaskSelection(location.taskID, authority))) return false
    }
    else {
      if (!options.restoreClientLocation) throw new Error("Workspace location requires its UI navigation owner")
      await options.restoreClientLocation(location, authority)
    }
    if (!isApiAuthorityCurrent(authority)) return false
    if (location.kind === "task" && activeTaskID() !== location.taskID) return false
    if ((location.kind === "conversation" || location.kind === "mission") && boardStore.selectedSource?.id !== location.sessionID) return false
    if ((location.kind === "launcher" || location.kind === "project") && boardStore.selectedSource) return false
    bumpWorkspaceEpoch()
    return true
  }
  return restoreInitialWorkspace(authority, { force: options.force })
}

/**
 * Restore the last workspace state (task selection + directory) that was
 * persisted to settings before the overlay was last closed.
 * Returns true when a task was successfully re-selected, false otherwise.
 */
export async function restoreInitialWorkspace(
  authority = captureApiAuthority(),
  options?: { force?: boolean },
): Promise<boolean> {
  if (!isApiAuthorityCurrent(authority)) return false
  const { workspaceTaskID, workspaceDirectory } = settingsStore

  // Skip if a workspace selection is already in progress (epoch > 0), unless
  // explicitly retried after a startup restore failure.
  if (!options?.force && settingsStore.workspaceEpoch > 0) return false
  if (boardStore.selectedSource?.kind === "session") return false

  // Restore the saved identity through its exact reader, independently of the
  // paginated activity list. An empty preference keeps the current Home.
  // Cross-project switching is owned by selectTask -> applyDirectory so project
  // scope data stays consistent and never leaks a mutated directory on failure.
  const taskID = workspaceTaskID.trim()

  if (taskID) {
    if (activeTaskID() !== taskID || !boardStore.board) {
      if (!(await restoreSavedTaskPreference(taskID, workspaceDirectory, authority))) return false
    }
    if (!isApiAuthorityCurrent(authority)) return false
    // body.dataset.workspace/connection is updated reactively by main.tsx createEffect.
    bumpWorkspaceEpoch()
    return true
  }

  if (boardStore.selectedSource?.kind === "task" || boardStore.board?.task) {
    await restoreTaskSelection("", authority)
  }
  return false
}
