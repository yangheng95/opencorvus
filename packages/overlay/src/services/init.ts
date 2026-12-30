import {
  configure as configureApi,
  onApiError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { refreshConnectionWorkspace, retireConnectionProjections } from "./connection-projection"
import { checkConnection as checkServerConnection, startConnectionMonitor, stopConnectionMonitor } from "./connection"
import { requestOfflineProbe } from "./stream-reconnect"
import { startWorkLedgerSSE } from "./sse"
import { startRsiInbox, stopRsiInbox } from "./rsi-events"
import { t } from "../utils/i18n"
import { settingsStore, bumpWorkspaceEpoch } from "../store/settings"
import { boardStore, setBoardStore, loadTasks, clearTasksForMissingDirectory } from "../store/board"
import { loadMeta } from "./meta"
import { loadExtensions } from "./extensions"
import { reloadProjectScope } from "./config"
import {
  activeDirectory,
  ensureDefaultDirectory,
  ensureWorkspaceDirectory,
  isMissingProjectDirectoryError,
  leaveUnavailableProject,
  ownsWorkspaceSelection,
} from "./workspace"
import { workspaceLocationFromSearch, WorkspaceLocationError, type WorkspaceLocation } from "./workspace-location"
import { reportError, formatErrorDetails } from "./diagnostics"
import { CONFIG_INFO_LOAD_TIMEOUT_MILLISECONDS, loadConfigInfo, loadProviderInfo } from "./config-load"
import { collectProjectLoadIssues } from "./project-load-issues"
import { setAppStore } from "../store/app"
import { AppLog } from "../utils/log"
import { refreshProjectMemory } from "./project-memory"
import { createComputed, createRoot, on } from "solid-js"
import { composerDraftsReady } from "./composer-draft"
import { captureStartupComposerModel, restoreDraftComposerModel } from "./composer-model"
import {
  type InitOptions,
  isTransientWorkspaceLocationError,
  restoreInitialWorkspaceLocation,
  restoreInitialWorkspace,
} from "./init.restore"

export { type InitOptions, restoreInitialWorkspaceLocation, restoreInitialWorkspace } from "./init.restore"

// ── Init Service ──
// Application startup sequence:
// Entry has already restored host settings, locale data, theme and zoom.
// - Configure the API client
// - Check server connection
// - Load initial board / tasks / meta / config
// - Restore last workspace
// - Set up a periodic reconnect loop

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
  if (workspaceEpoch === 0) {
    const selection = boardStore.selectEpoch
    await resolveInitialDirectory()
    if (!ownsWorkspaceSelection(selection)) return { loaded: false }
  }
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
  ): Promise<"ok" | "transient" | "permanent"> => {
    try {
      await restore()
      if (isCurrentInitLifecycle(lifecycleGeneration) && isApiAuthorityCurrent(authority)) {
        setAppStore("workspaceLocationError", null)
      }
      return "ok"
    } catch (error) {
      if (!isCurrentInitLifecycle(lifecycleGeneration) || !isApiAuthorityCurrent(authority)) return "permanent"
      if (error instanceof Error && error.name === "AbortError") return "permanent"
      const transient = isTransientWorkspaceLocationError(error)
      if (transient) requestOfflineProbe()
      const effectiveKind: "link" | "restore" = kind === "link" && transient ? "restore" : kind
      const retry =
        effectiveKind === "restore"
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
      reportWorkspaceLocationFailure(error, effectiveKind, retry)
      return transient ? "transient" : "permanent"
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
  let pendingStartupLinkTransient = false
  let startupLinkAttemptSelectionEpoch = initialSelectionEpoch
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
    let startupLinkOutcome: "ok" | "transient" | "permanent" | undefined
    const canRetryStartupLink =
      ownsStartupIntent() || (pendingStartupLinkTransient && boardStore.selectEpoch === startupLinkAttemptSelectionEpoch)
    if (startup?.kind === "valid" && startup.location && canRetryStartupLink) {
      const location = startup.location
      startupLinkOutcome = await settleWorkspaceRestore(
        () => restoreInitialWorkspaceLocation({ authority, location, restoreClientLocation: options.restoreClientLocation }),
        authority,
        "link",
      )
      pendingStartupLinkTransient = startupLinkOutcome === "transient"
      if (pendingStartupLinkTransient) startupLinkAttemptSelectionEpoch = boardStore.selectEpoch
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
      if (startupLinkOutcome !== "transient") {
        initialLocation = undefined
        pendingStartupLinkTransient = false
      }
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
