// ── Init Service ──
// Application startup sequence:
// Entry has already restored host settings, locale data, theme and zoom.
// - Configure the API client
// - Check server connection
// - Load initial board / tasks / meta / config
// - Restore last workspace
// - Set up a periodic reconnect loop

import {
  configure as configureApi,
  apiJson,
  onApiError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { refreshConnectionWorkspace, retireConnectionProjections } from "./connection-projection"
import { checkConnection as checkServerConnection, startConnectionMonitor, stopConnectionMonitor } from "./connection"
import { startWorkLedgerSSE } from "./sse"
import { startRsiInbox, stopRsiInbox } from "./rsi-events"
import { t } from "../utils/i18n"
import {
  settingsStore,
  setSettingsStore,
  saveSettings,
  bumpWorkspaceEpoch,
} from "../store/settings"
import { boardStore, setBoardStore, loadTasks, clearTasksForMissingDirectory, activeTaskID } from "../store/board"
import { loadMeta } from "./meta"
import { loadExtensions } from "./extensions"
import { reloadProjectScope } from "./config"
import {
  activeDirectory,
  ensureDefaultDirectory,
  ensureWorkspaceDirectory,
  isMissingProjectDirectoryError,
  leaveUnavailableProject,
  beginWorkspaceSelection,
  ownsWorkspaceSelection,
} from "./workspace"
import { selectTask } from "./task"
import { workspaceLocationFromSearch, WorkspaceLocationError, type ClientWorkspaceLocation, type WorkspaceLocation } from "./workspace-location"
import { reportError, formatErrorDetails } from "./diagnostics"
import { CONFIG_INFO_LOAD_TIMEOUT_MILLISECONDS, loadConfigInfo, loadProviderInfo } from "./config-load"
import { collectProjectLoadIssues } from "./project-load-issues"
import { setAppStore } from "../store/app"
import { AppLog } from "../utils/log"
import { refreshProjectMemory } from "./project-memory"
import { createComputed, createRoot, on } from "solid-js"
import { composerDraftsReady } from "./composer-draft"
import { captureStartupComposerModel, restoreDraftComposerModel } from "./composer-model"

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

let initLifecycleGeneration = 0
let stopStartupDraftRead: (() => void) | undefined
let stopMissingProjectDirectoryRecovery: (() => void) | undefined

function isCurrentInitLifecycle(generation: number): boolean {
  return generation === initLifecycleGeneration
}

function startMissingProjectDirectoryRecovery(): void {
  stopMissingProjectDirectoryRecovery?.()
  stopMissingProjectDirectoryRecovery = onApiError((error) => {
    const directory = [activeDirectory(), settingsStore.directory]
      .map((candidate) => candidate.trim())
      .find((candidate) => candidate && isMissingProjectDirectoryError(error, candidate))
    if (!directory) return
    void recoverMissingActiveDirectory(error, directory).catch((recoveryError) => {
      AppLog.error("project-load", "Failed to leave unavailable Project", {
        directory,
        error: recoveryError instanceof Error ? recoveryError.message : String(recoveryError),
      })
    })
  })
}

/**
 * Push current settings into the API client so subsequent fetch calls use
 * the correct server URL and credentials.
 * Push current settings into the API client.
 */
function syncApiConfig(): void {
  configureApi({
    serverUrl: settingsStore.serverUrl,
    username: settingsStore.username,
    password: settingsStore.password,
    directory: settingsStore.directory,
  })
}

/**
 * Load all initial data that requires a live server connection.
 * Load all initial data in parallel after connection is established.
 */
interface InitialDataResult {
  loaded: boolean
  reconcileCapabilities?: () => Promise<void>
}

async function recoverMissingActiveDirectory(error: unknown, directory: string): Promise<boolean> {
  if (!isMissingProjectDirectoryError(error, directory)) return false
  AppLog.warn("project-load", "Active Project directory disappeared; entering directory-free workspace", {
    directory,
  })
  await leaveUnavailableProject(directory)
  return true
}

async function loadInitialData(
  lifecycleGeneration: number,
  resolveInitialDirectory: () => Promise<boolean>,
  directoryReady?: (directory: string) => void,
): Promise<InitialDataResult> {
  const authority = captureApiAuthority()
  const workspaceEpoch = settingsStore.workspaceEpoch
  const owns = () =>
    isCurrentInitLifecycle(lifecycleGeneration) &&
    isApiAuthorityCurrent(authority) &&
    settingsStore.workspaceEpoch === workspaceEpoch
  if (workspaceEpoch === 0) await resolveInitialDirectory()
  if (!owns()) return { loaded: false }
  const directory = await ensureWorkspaceDirectory()
  if (!owns()) return { loaded: false }
  syncApiConfig()
  directoryReady?.(directory)
  if (!directory) {
    clearTasksForMissingDirectory()
    setBoardStore({
      board: null,
      path: null,
      vcs: null,
      vcsDirectory: "",
      metadataAuthorityRevision: null,
      pathLoading: false,
      pathError: null,
      vcsLoading: false,
      vcsError: null,
      changes: [],
    })
    return {
      loaded: false,
      reconcileCapabilities: async () => {
        if (isCurrentInitLifecycle(lifecycleGeneration) && isApiAuthorityCurrent(authority) && !activeDirectory().trim())
          await reloadProjectScope({ authority })
      },
    }
  }
  // Opening a client observes its directory. Git initialization is an explicit
  // operator action and may change identity while another client owns work.
  const [tasksResult, metaResult] = await Promise.allSettled([
    loadTasks({ authority }),
    loadMeta(directory, authority, { awaitVcs: false }),
  ])
  if (!owns()) return { loaded: false }
  const unavailableDirectoryFailure = [tasksResult, metaResult].find(
    (result): result is PromiseRejectedResult =>
      result.status === "rejected" && isMissingProjectDirectoryError(result.reason, directory),
  )
  if (
    unavailableDirectoryFailure &&
    (await recoverMissingActiveDirectory(unavailableDirectoryFailure.reason, directory))
  ) {
    return { loaded: false }
  }
  void refreshProjectMemory({ authority, directory }).catch((error) => {
    if (owns()) AppLog.warn("project-memory", "Project MEMORY.MD status refresh failed", { error: String(error) })
  })
  if (settingsStore.directory.trim() !== directory) return { loaded: false }
  const issues = collectProjectLoadIssues({ tasks: tasksResult, meta: metaResult })
  setAppStore("projectLoadIssues", issues)
  for (const issue of issues) {
    AppLog.error("project-load", `${issue.resource} load failed`, { directory, error: issue.message })
  }

  // Conversation readiness is owned by the Task list and metadata above.
  // Extension/config projections start only after restoration, then reconcile
  // their own stores independently; a slow package scan must not delay the
  // selected conversation.
  const reconcileCapabilities = async () => {
    const currentScope = () => isCurrentInitLifecycle(lifecycleGeneration) && isApiAuthorityCurrent(authority) &&
      settingsStore.directory.trim() === directory && activeDirectory().trim() === directory
    if (!currentScope()) return
    const selectionEpoch = boardStore.selectEpoch
    const capabilityEpoch = settingsStore.workspaceEpoch
    const ownsCapabilities = () => currentScope() && ownsWorkspaceSelection(selectionEpoch) && settingsStore.workspaceEpoch === capabilityEpoch
    const loadOptions = {
      authority,
      directory,
      isCurrentDirectory: (candidate: string) => candidate === directory && ownsCapabilities(),
    }
    // A restored composer needs its model capabilities before the picker is opened.
    void loadProviderInfo(undefined, loadOptions).catch(error => {
      if (ownsCapabilities()) AppLog.warn("project-load", "provider catalog load failed", { directory, error: String(error) })
    })
    const [extensionsResult, configResult] = await Promise.allSettled([
      loadExtensions(loadOptions),
      loadConfigInfo(CONFIG_INFO_LOAD_TIMEOUT_MILLISECONDS, loadOptions),
    ])
    if (!ownsCapabilities()) return
    const capabilityIssues = collectProjectLoadIssues({ extensions: extensionsResult, config: configResult })
    const reconciled = [...(owns() ? issues : []), ...capabilityIssues]
    setAppStore("projectLoadIssues", reconciled)
    for (const issue of capabilityIssues) {
      AppLog.error("project-load", `${issue.resource} load failed`, { directory, error: issue.message })
    }
  }
  return { loaded: true, reconcileCapabilities }
}

// ── Public API ──

function reportWorkspaceLocationFailure(
  error: unknown,
  kind: "link" | "restore" = "link",
  retry?: () => Promise<void>,
): void {
  bumpWorkspaceEpoch()
  const err = error instanceof Error ? error : new Error(String(error), { cause: error })
  // Task hydration already owns a dedicated failure surface with retry.
  const taskFailure = boardStore.taskSelectionError
  if (boardStore.selectedSource?.kind !== "task" || taskFailure?.taskID !== boardStore.selectedSource.id) {
    setAppStore(
      "workspaceLocationError",
      kind === "restore" && retry ? { kind: "restore", error: err, retry, retrying: false } : { kind: "link", error: err },
    )
  }
  const titleKey = kind === "restore" ? "workspace.restore_failed_title" : "workspace.location_open_failed_title"
  const messageKey = kind === "restore" ? "workspace.restore_failed_message" : "workspace.location_open_failed_message"
  reportError({
    id: `workspace-location:${kind}`,
    title: t(titleKey),
    message: t(messageKey),
    details: formatErrorDetails(err),
  })
}

/**
 * Initialise the Solid overlay layer.
 * Call order:
 * Entry prepares persisted settings and presentation before mounting.
 * 1. Restore the draft model and hand settings to the mounted app
 * 2. Apply settings to the API client
 * 3. Check server connection
 * 4. If connected: load board + tasks, call onConnected
 * 5. Start periodic reconnect loop
 */
export async function initApp(options: InitOptions = {}): Promise<void> {
  const { onConnected, onSettingsLoaded, onReconnect, reconnectInterval = 10_000 } = options
  const lifecycleGeneration = ++initLifecycleGeneration
  // Capture before directory initialization can clear a prior workspace projection.
  const initialSearch = typeof window === "undefined" ? "" : window.location.search
  const resolveInitialDirectory = createInitialDirectoryResolver()

  // 1. Consume the settings prepared before application mounting.
  stopStartupDraftRead?.()
  const reconcileLauncher = captureStartupComposerModel()
  restoreDraftComposerModel()
  startMissingProjectDirectoryRecovery()
  await onSettingsLoaded?.()
  if (!isCurrentInitLifecycle(lifecycleGeneration)) return

  // 2. Push settings into the API client (server URL + auth)
  syncApiConfig()

  const settleWorkspaceRestore = async (
    restore: (retryOptions?: { force?: boolean }) => Promise<unknown>,
    authority: ApiAuthority,
    kind: "link" | "restore",
  ) => {
    try {
      await restore()
    } catch (error) {
      if (!isCurrentInitLifecycle(lifecycleGeneration) || !isApiAuthorityCurrent(authority)) return
      if (error instanceof Error && error.name === "AbortError") return
      const retry =
        kind === "restore"
          ? async () => {
              const currentAuthority = captureApiAuthority()
              if (!isCurrentInitLifecycle(lifecycleGeneration)) return
              setAppStore("workspaceLocationError", (prev) =>
                prev?.kind === "restore" ? { ...prev, retrying: true } : prev,
              )
              try {
                await restore({ force: true })
                if (isCurrentInitLifecycle(lifecycleGeneration) && isApiAuthorityCurrent(currentAuthority)) {
                  setAppStore("workspaceLocationError", null)
                }
              } catch (retryError) {
                if (!isCurrentInitLifecycle(lifecycleGeneration) || !isApiAuthorityCurrent(currentAuthority)) return
                if (retryError instanceof Error && retryError.name === "AbortError") return
                reportWorkspaceLocationFailure(retryError, "restore", retry)
              }
            }
          : undefined
      reportWorkspaceLocationFailure(error, kind, retry)
    }
  }

  let initialLocation: { kind: "valid"; location: WorkspaceLocation | null } | { kind: "invalid" } | undefined
  try {
    initialLocation = { kind: "valid", location: workspaceLocationFromSearch(initialSearch) }
  } catch (error) {
    if (!(error instanceof WorkspaceLocationError)) throw error
    initialLocation = { kind: "invalid" }
    reportWorkspaceLocationFailure(error, "link")
  }

  const initialSelectionEpoch = boardStore.selectEpoch
  const ownsStartupIntent = () => settingsStore.workspaceEpoch === 0 && boardStore.selectEpoch === initialSelectionEpoch
  let workspaceReady = false
  const recoverWorkspace = async (authority: ApiAuthority) => {
    const current = () => isCurrentInitLifecycle(lifecycleGeneration) && isApiAuthorityCurrent(authority)
    if (!current()) return
    const startup = initialLocation
    workspaceReady = false
    startWorkLedgerSSE()
    startRsiInbox(authority)
    // The first healthy connection consumes the document's launch intent,
    // unless an ordinary navigation owner has already superseded it.
    if (startup?.kind === "valid" && startup.location && ownsStartupIntent()) {
      const location = startup.location
      await settleWorkspaceRestore(
        () => restoreInitialWorkspaceLocation({ authority, location, restoreClientLocation: options.restoreClientLocation }),
        authority,
        "link",
      )
    }
    if (!current()) return
    const prepareLauncher = (directory: string) => {
      const directoryEpoch = settingsStore.directoryEpoch
      stopStartupDraftRead?.()
      stopStartupDraftRead = createRoot(dispose => {
        createComputed(on(composerDraftsReady, ready => {
          if (!ready) return
          dispose()
          if (current() && directoryEpoch === settingsStore.directoryEpoch) reconcileLauncher(authority, directory)
        }))
        return dispose
      })
    }
    const initialData = await loadInitialData(lifecycleGeneration, resolveInitialDirectory, startup ? prepareLauncher : undefined)
    if (!current()) return
    if (startup) {
      if (startup.kind === "valid" && !startup.location && initialData.loaded) {
        await settleWorkspaceRestore(
          (retryOptions) =>
            restoreInitialWorkspaceLocation({
              authority: captureApiAuthority(),
              location: null,
              restoreClientLocation: options.restoreClientLocation,
              force: retryOptions?.force,
            }),
          authority,
          "restore",
        )
      }
      if (!current()) return
      void initialData.reconcileCapabilities?.()
      await onConnected?.()
      if (!current()) return
      initialLocation = undefined
    } else {
      if (initialData.loaded)
        await settleWorkspaceRestore(
          (retryOptions) => restoreInitialWorkspace(captureApiAuthority(), retryOptions),
          authority,
          "restore",
        )
      if (!current()) return
      await refreshConnectionWorkspace(authority)
      if (!current()) return
      void initialData.reconcileCapabilities?.()
      await onReconnect?.()
    }
    if (current()) workspaceReady = true
  }

  try {
    let startupAuthority: ApiAuthority | undefined
    const connected = await checkServerConnection({
      onHealthy: (authority) => {
        startupAuthority = authority
        return undefined
      },
    })
    if (isCurrentInitLifecycle(lifecycleGeneration) && connected && startupAuthority && isApiAuthorityCurrent(startupAuthority)) {
      await recoverWorkspace(startupAuthority)
    }
  } finally {
    if (isCurrentInitLifecycle(lifecycleGeneration)) {
      startConnectionMonitor(async () => {
        if (!isCurrentInitLifecycle(lifecycleGeneration)) return
        syncApiConfig()
        await recoverWorkspace(captureApiAuthority())
      }, () => workspaceReady, reconnectInterval)
    }
  }
}

function createInitialDirectoryResolver(
  resolve: () => Promise<boolean> = ensureDefaultDirectory,
): () => Promise<boolean> {
  let resolution: { promise: Promise<boolean>; authority: ApiAuthority } | undefined
  return () => {
    if (resolution && isApiAuthorityCurrent(resolution.authority)) return resolution.promise
    const authority = captureApiAuthority()
    const current = resolve().catch((error) => {
      if (resolution?.promise === current) resolution = undefined
      throw error
    })
    resolution = { promise: current, authority }
    return current
  }
}

/**
 * Retire application projections, including pending reads and reconnects.
 * Call on final page destruction or component cleanup.
 */
export function teardownApp(): void {
  initLifecycleGeneration += 1
  stopStartupDraftRead?.()
  stopStartupDraftRead = undefined
  stopMissingProjectDirectoryRecovery?.()
  stopMissingProjectDirectoryRecovery = undefined
  stopConnectionMonitor()
  retireConnectionProjections(true)
  stopRsiInbox()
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

async function restoreTaskSelection(taskID: string, authority: ApiAuthority): Promise<boolean> {
  const selectionEpoch = beginWorkspaceSelection()
  try {
    let directory: string | undefined
    if (taskID) {
      const lookup = await lookupGlobalTaskDirectory(taskID, authority, selectionEpoch)
      if (lookup.kind === "superseded") return false
      if (lookup.kind === "absent") {
        throw new WorkspaceLocationError(`Task ${taskID} is unavailable in the global task index`)
      }
      directory = lookup.directory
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
    if (location.kind === "launcher" && boardStore.selectedSource) return false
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
