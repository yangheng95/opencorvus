import type { VcsInfo as ProjectVcsInfo } from "@opencorvus-ai/sdk"
import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { boardStore, loadBoard } from "../../store/board"
import { apiPrincipal } from "../../services/api-state"
import {
  ApiAuthorityChangedError,
  captureApiAuthority,
  getServerUrl,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "../../services/api"
import { appStore } from "../../store/app"
import { activeDirectory, browseDirectory, openDirectory, pathRevealLabelKey } from "../../services/workspace"
import { invalidateVcsBranches, loadMeta } from "../../services/meta"
import { formatNumber, localeTag, t } from "../../utils/i18n"
import { AppLog } from "../../utils/log"
import { canInitGit, initGitCurrent } from "../../utils/git"
import { projectDirectoryKey } from "../../utils/project-directory"
import {
  deleteProjectWorktree,
  ProjectWorktreeBulkDeleteError,
  type WorktreeRemoval,
  deleteProjectWorktrees,
  loadProjectWorktrees,
  type ProjectWorktreeInfo,
} from "../../services/worktree"
import { showAppDialog } from "../../services/app-dialog"
import { focusGoalSummary } from "../../services/goal-summary-focus"
import { requestReviewPanel } from "../../services/review-focus"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { createVcsCommitController } from "../../services/vcs-commit-controller"
import { subscribeWorkLedgerChanges } from "../../services/sse"
import { closeCommandMenuSurface, openCommandMenuSurface } from "../../services/command-menu-surface"
import { settingsStore } from "../../store/settings"
import { rightDockOpen } from "../../store/right-dock"
import { layoutTokenPx } from "../../utils/layout-tokens"
import {
  WORKTREE_PROJECTION_RETRY_MS,
  RUNTIME_PANEL_IDLE_WARM_DELAY_MS,
  RUNTIME_PROJECTION_FRESH_MS,
  errorMessage,
  type ProjectRuntimeToolShortcut,
  type ProjectRuntimeStatusPanelProps,
  vcsToneFor,
  vcsArrowsFor,
} from "./model"
import { createLocalEnvironment } from "./environment"
import { createRuntimeProjections } from "./projections"
import { createRuntimeBranches } from "./branches"

function projectVcsInfo(): ProjectVcsInfo | null {
  return appStore.connected &&
    boardStore.vcsDirectory === activeDirectory() &&
    boardStore.metadataAuthorityRevision === captureApiAuthority().revision
    ? (boardStore.vcs as ProjectVcsInfo | null)
    : null
}

export function createProjectRuntimeStatusPanelController(props: ProjectRuntimeStatusPanelProps) {
  const dir = createMemo(activeDirectory)
  let disposed = false
  onCleanup(() => {
    disposed = true
  })
  const ownsAuthority = (authority: ApiAuthority) => !disposed && isApiAuthorityCurrent(authority)
  const ownsProject = (authority: ApiAuthority, directory: string, selectionEpoch: number) =>
    ownsAuthority(authority) && boardStore.selectEpoch === selectionEpoch && dir().trim() === directory
  const projectName = createMemo(() => dir().split(/[\\/]/).filter(Boolean).at(-1) || t("project_runtime.local"))
  const environmentAnchorShift = createMemo(() => {
    settingsStore.zoom
    return layoutTokenPx("--ui-runtime-environment-anchor-shift")
  })
  const [panelOpen, setPanelOpen] = createSignal(false)
  const [panelWarm, setPanelWarm] = createSignal(false)
  const [panelExpanded, setPanelExpanded] = createSignal(true)
  let panelShell!: HTMLDivElement
  let runtimePanelTrigger: HTMLButtonElement | undefined
  const [localMenuOpen, setLocalMenuOpen] = createSignal(false)
  const localMenuOwner = "project-runtime-local"
  let localMenuAnchor!: HTMLButtonElement
  let branchMenuAnchor!: HTMLButtonElement
  const [initializing, setGitBusy] = createSignal(false)
  const git = createVcsCommitController({ directory: dir, blocked: initializing })
  const gitBusy = () => initializing() || git.busy()
  const [pendingFileMetadata, setPendingFileMetadata] = createSignal<{
    directory: string
    authority: ApiAuthority
    selectionEpoch: number
    directoryEpoch: number
  }>()
  let localEnvironmentNameInput: HTMLInputElement | undefined
  let localEnvironmentCheckControl: HTMLButtonElement | undefined
  let localEnvironmentPrimaryControl: HTMLButtonElement | undefined
  const { resetLocalEnvironment, ...environment } = createLocalEnvironment({
    dir,
    ownsProject,
    closeRuntimePanel,
    checkControl: () => localEnvironmentCheckControl,
    primaryControl: () => localEnvironmentPrimaryControl,
  })
  const runtimePanelOpen = createMemo(
    () => props.anchorVisible && panelOpen() && !git.open() && !environment.localEnvironmentOpen(),
  )
  const showingGitMetadata = () => runtimePanelOpen() || git.open()
  let gitOperationID = 0
  const [worktrees, setWorktrees] = createSignal<ProjectWorktreeInfo[]>([])
  const [worktreeDirectory, setWorktreeDirectory] = createSignal("")
  const [worktreeRead, setWorktreeRead] = createSignal<{ loading: boolean; failure?: { cause: unknown } }>({
    loading: false,
  })
  let worktreeRefreshButton: HTMLButtonElement | undefined
  let worktreeReadFeedback: HTMLDivElement | undefined
  type Cleanup = { owner: string; authority: ApiAuthority; accepted: WorktreeRemoval[]; remaining: string[] }
  const [cleanups, setCleanups] = createSignal<Cleanup[]>([])
  const cleanupOwner = (directory: string) => {
    const server = new URL(getServerUrl())
    return JSON.stringify([server.origin, server.pathname, apiPrincipal(), projectDirectoryKey(directory)])
  }
  const currentCleanupOwner = createMemo(() => {
    captureApiAuthority()
    return cleanupOwner(dir())
  })
  function recordCleanup(owner: string, authority: ApiAuthority, targets: readonly ProjectWorktreeInfo[], accepted: WorktreeRemoval[]) {
    const completed = new Set(accepted.map(item => item.occurrenceID))
    const remaining = targets.filter(item => !completed.has(item.occurrenceID)).map(item => item.directory)
    if (!accepted.length || (!remaining.length && !accepted.some(item => item.receipt.status === "removed_with_preservation"))) return
    setCleanups(previous => [...previous, { owner, authority, accepted, remaining }])
    if (isApiAuthorityCurrent(authority) && owner === currentCleanupOwner()) openRuntimePanel()
  }
  const cleanupWarning = createMemo(() => cleanups()
    .filter(item => item.owner === currentCleanupOwner())
    .flatMap(({ accepted, remaining }) => [
      ...(remaining.length ? [t("worktree.cleanup_partial", {
        accepted: accepted.map(item => item.directory).join(", "), remaining: remaining.join(", "),
      })] : []),
      ...accepted.flatMap(({ directory, receipt }) => receipt.status === "removed_with_preservation"
        ? receipt.preservations.map(({ operation, code, message }) =>
          t("worktree.preserved", { directory, operation, code, message }))
        : []),
    ]).join("\n"))
  const [operationError, setOperationError] = createSignal("")
  const [deletingWorktrees, setDeletingWorktrees] = createSignal(new Set<string>())
  const [bulkDeleteOperationDirectory, setBulkDeleteOperationDirectory] = createSignal("")
  let worktreeProjectionRetryTimer: ReturnType<typeof setTimeout> | undefined
  let worktreeProjectionGeneration = 0
  let lastWorktreeLoadedAt = 0
  let lastMetaOpenedKey = ""
  let lastMetaOpenedAt = 0
  const pendingWorktreeRefresh = new Set<string>()
  const visibleWorktrees = createMemo(() => worktrees().filter((item) => item.status !== "primary"))
  const removableWorktrees = createMemo(() => visibleWorktrees().filter((item) => item.removable))
  const bulkDeleteBusy = createMemo(() => bulkDeleteBusyFor(worktreeDirectory()))
  const metadataCurrent = () =>
    boardStore.vcsDirectory === dir() && boardStore.metadataAuthorityRevision === captureApiAuthority().revision
  const pathReadFailure = () => (metadataCurrent() ? boardStore.pathError : null)
  const gitReadFailure = () => (metadataCurrent() ? boardStore.vcsError : null)
  const metadataBusy = () => metadataCurrent() && (boardStore.pathLoading || boardStore.vcsLoading)
  const lastVcs = createMemo(projectVcsInfo)
  const vcs = createMemo(() => (gitReadFailure() ? null : lastVcs()))
  const gitMetadataFresh = () => !!vcs() && !boardStore.vcsLoading
  const canDeleteAll = createMemo(
    () =>
      gitMetadataFresh() &&
      removableWorktrees().length > 0 &&
      !bulkDeleteBusy() &&
      !removableWorktrees().some((item) => deletingWorktrees().has(item.directory)),
  )
  const canReadWorktrees = createMemo(() => appStore.connected && !!dir().trim() && lastVcs()?.initialized === true)
  const metadataRefreshLabel = () =>
    t(
      metadataBusy()
        ? "common.loading"
        : pathReadFailure() || gitReadFailure()
          ? "project_runtime.retry_metadata"
          : "project_runtime.refresh_metadata",
    )
  const worktreeRefreshLabel = () =>
    t(worktreeRead().loading ? "worktree.loading" : worktreeRead().failure ? "worktree.retry" : "worktree.refresh")
  const gitTone = createMemo(() => vcsToneFor(vcs()))
  const gitArrows = createMemo(() => vcsArrowsFor(lastVcs()))
  const gitStatusLabel = createMemo(() => {
    if (!appStore.connected) return t("project_runtime.disconnected")
    const value = lastVcs()
    if (!value)
      return t(metadataCurrent() && boardStore.vcsLoading ? "common.loading" : "project_runtime.git_unavailable")
    const status = t(!value.initialized ? "project_runtime.git_uninitialized" : value.dirty ? "vcs.dirty" : "vcs.clean")
    return gitReadFailure() ? t("project_runtime.git_last_confirmed", { status }) : status
  })
  const branchLabel = createMemo(
    () =>
      lastVcs()?.branch ||
      (lastVcs()?.commit
        ? t("project_runtime.detached", { commit: lastVcs()!.commit!.slice(0, 8) })
        : t("project_runtime.unborn")),
  )
  const repositoryCounts = createMemo(() =>
    [
      ["project_runtime.staged", lastVcs()?.staged],
      ["project_runtime.modified", lastVcs()?.modified],
      ["project_runtime.untracked", lastVcs()?.untracked],
      ["project_runtime.conflicts", lastVcs()?.conflicts],
    ]
      .filter(([, count]) => Number(count) > 0)
      .map(([key, count]) => t(String(key), { count: formatNumber(Number(count)) }))
      .join(" · "),
  )
  const triggerTitle = createMemo(() => t("project_runtime.environment_title"))
  const { clearFileCount, subagentConversationTarget, ...projections } = createRuntimeProjections({
    props, dir, runtimePanelOpen, panelWarm, canReadWorktrees, ownsAuthority, ownsProject,
  })

  function closeRuntimePanel(): void {
    setPanelOpen(false)
  }

  function openRuntimePanel(): void {
    if (props.anchorVisible) setPanelOpen(true)
  }

  function setRuntimePanelOpen(nextOpen: boolean): void {
    if (nextOpen) {
      openRuntimePanel()
      return
    }
    closeRuntimePanel()
  }

  function openChanges(): void {
    requestReviewPanel()
    closeRuntimePanel()
  }

  function toggleGitAction(): void {
    if (git.open()) return closeGitAction()
    if (!gitMetadataFresh()) return
    closeRuntimePanel()
    git.show(true)
  }

  function closeGitAction(): void {
    git.close()
    closeRuntimePanel()
  }

  function focusGitAction(): void {
    const dialog = document.querySelector<HTMLElement>("#projectRuntimeGitDialog")
    const target =
      dialog?.querySelector<HTMLElement>('[data-ui="project-runtime-commit-message"]') ??
      dialog?.querySelector<HTMLElement>('[data-ui="project-runtime-push"]') ??
      dialog?.querySelector<HTMLElement>('[data-ui="project-runtime-git-dialog-close"]')
    target?.focus()
  }

  function openRuntimeShortcut(shortcut: ProjectRuntimeToolShortcut): void {
    props.onOpenRightDockPanel(shortcut.id)
    closeRuntimePanel()
  }

  function openGoalSummary(deliverySliceID: string): void {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    props.onOpenRightDockPanel("goals")
    closeRuntimePanel()
    void focusGoalSummary(deliverySliceID).catch((error) => {
      if (!ownsProject(authority, directory, selectionEpoch)) return
      reportError({
        id: `delivery-slice-summary:focus:${deliverySliceID}`,
        title: t("common.error"),
        message: errorMessage(error),
        details: formatErrorDetails(error),
      })
    })
  }

  function openSubagentSummary(): void {
    const target = subagentConversationTarget()
    if (!target) return
    props.onOpenSubagentConversation(target.sessionID)
    closeRuntimePanel()
  }

  function openRightDockAddMenu(): void {
    closeRuntimePanel()
    props.onOpenRightDockAddMenu()
  }

  createEffect(() => {
    if (!localMenuOpen()) void closeCommandMenuSurface(localMenuOwner)
  })

  const { resetBranches, prewarmVcsBranches, closeBranchMenu, ...branches } = createRuntimeBranches({
    dir, ownsProject, lastVcs, gitMetadataFresh, runtimePanelOpen, openRuntimePanel,
    closeLocalMenu: () => setLocalMenuOpen(false),
  })
  onCleanup(() => {
    void closeCommandMenuSurface(localMenuOwner)
  })

  async function openLocalMenu(anchor: HTMLElement): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    const ownsMenu = () => ownsProject(authority, directory, selectionEpoch)
    if (localMenuOpen()) {
      await closeCommandMenuSurface(localMenuOwner)
      return
    }

    closeBranchMenu()
    setLocalMenuOpen(true)
    try {
      await openCommandMenuSurface({
        owner: localMenuOwner,
        anchor,
        placement: "right-start",
        variant: "compact-list",
        maxHeight: document.documentElement.clientHeight * 0.5,
        groups: [
          {
            items: [
              {
                id: "local-context",
                label: t("cwd.title"),
                description: dir(),
                ariaLabel: `${t("cwd.title")}: ${dir()}`,
                icon: "terminal-powershell",
                enabled: false,
              },
            ],
          },
          {
            items: [
              { id: "local-open", label: t(pathRevealLabelKey()), icon: "folder-open" },
              { id: "local-browse", label: t("cwd.browse"), icon: "folder" },
            ],
          },
        ],
        onDismiss: () => {
          if (ownsMenu()) setLocalMenuOpen(false)
        },
        onError: (error) => {
          if (!ownsMenu()) return
          reportError({
            id: "project-runtime-local-menu:close",
            title: t("common.error"),
            message: errorMessage(error),
            details: formatErrorDetails(error),
          })
        },
        onAction: (itemID) => {
          if (!ownsMenu()) return
          if (itemID === "local-open") {
            void openDirectory(directory)
            return
          }
          if (itemID === "local-browse") void browseDirectory()
        },
      })
    } catch (error) {
      if (!ownsMenu()) return
      setLocalMenuOpen(false)
      reportError({
        id: "project-runtime-local-menu:open",
        title: t("common.error"),
        message: errorMessage(error),
        details: formatErrorDetails(error),
      })
    }
  }

  function warmRuntimeProjections(): void {
    if (!props.anchorVisible || !appStore.connected || !dir().trim()) return
    if (!panelWarm()) setPanelWarm(true)
    prewarmVcsBranches()
  }

  function setDeleting(directories: string[], deleting: boolean): void {
    setDeletingWorktrees((current) => {
      const next = new Set(current)
      for (const directory of directories) {
        if (deleting) next.add(directory)
        else next.delete(directory)
      }
      return next
    })
  }

  function matchesWorktreeProject(key: string, directory: string, items: readonly ProjectWorktreeInfo[]): boolean {
    return (
      projectDirectoryKey(directory) === key ||
      items.some((item) => item.status === "primary" && projectDirectoryKey(item.directory) === key)
    )
  }

  async function syncWorktrees(
    options: { requireFresh?: boolean; authority?: ApiAuthority; selectionEpoch?: number } = {},
  ): Promise<void> {
    const authority = options.authority ?? captureApiAuthority()
    const selectionEpoch = options.selectionEpoch ?? boardStore.selectEpoch
    if (!ownsAuthority(authority) || boardStore.selectEpoch !== selectionEpoch) return
    const projectDirectory = dir().trim()
    if (!canReadWorktrees()) {
      clearWorktreeProjection()
      return
    }
    clearWorktreeProjectionRetry()
    pendingWorktreeRefresh.clear()
    const requestGeneration = ++worktreeProjectionGeneration
    setWorktreeRead((current) => ({ ...current, loading: true }))
    try {
      const items = await loadProjectWorktrees(projectDirectory, authority)
      if (!ownsWorktreeProjection(requestGeneration, projectDirectory, authority, selectionEpoch)) return
      const refresh = [...pendingWorktreeRefresh].some((key) => matchesWorktreeProject(key, projectDirectory, items))
      pendingWorktreeRefresh.clear()
      if (worktreeRead().failure) {
        AppLog.info("ui", "Project worktree projection recovered", { directory: projectDirectory })
        if (
          worktreeReadFeedback?.isConnected &&
          worktreeRefreshButton?.isConnected &&
          worktreeReadFeedback.contains(worktreeReadFeedback.ownerDocument.activeElement)
        ) {
          worktreeRefreshButton.focus()
        }
      }
      batch(() => {
        lastWorktreeLoadedAt = Date.now()
        setWorktrees(items)
        setWorktreeDirectory(projectDirectory)
        setWorktreeRead({ loading: false })
      })
      if (
        refresh &&
        runtimePanelOpen() &&
        ownsWorktreeProjection(requestGeneration, projectDirectory, authority, selectionEpoch)
      ) {
        void syncWorktrees({ authority, selectionEpoch })
      }
    } catch (cause) {
      if (!ownsWorktreeProjection(requestGeneration, projectDirectory, authority, selectionEpoch)) return
      const message = errorMessage(cause)
      const previous = worktreeRead().failure
      if (!previous || errorMessage(previous.cause) !== message) {
        AppLog.warn("ui", "Failed to load project worktrees", { directory: projectDirectory, error: message })
      }
      batch(() => {
        if (worktreeDirectory() !== projectDirectory) {
          setWorktrees([])
          setWorktreeDirectory("")
        }
        setWorktreeRead({ loading: false, failure: { cause } })
      })
      scheduleWorktreeProjectionRetry(requestGeneration, projectDirectory, authority, selectionEpoch)
      if (options.requireFresh) throw cause
    }
  }

  function clearWorktreeProjectionRetry(): void {
    if (worktreeProjectionRetryTimer === undefined) return
    clearTimeout(worktreeProjectionRetryTimer)
    worktreeProjectionRetryTimer = undefined
  }

  function invalidateWorktreeProjection(): void {
    worktreeProjectionGeneration += 1
    pendingWorktreeRefresh.clear()
    clearWorktreeProjectionRetry()
  }

  function clearWorktreeProjection(): void {
    invalidateWorktreeProjection()
    lastWorktreeLoadedAt = 0
    batch(() => {
      setWorktrees([])
      setWorktreeDirectory("")
      setWorktreeRead({ loading: false })
    })
  }

  function ownsWorktreeProjection(
    generation: number,
    projectDirectory: string,
    authority: ApiAuthority,
    selectionEpoch: number,
  ): boolean {
    return (
      generation === worktreeProjectionGeneration &&
      appStore.connected &&
      ownsProject(authority, projectDirectory, selectionEpoch)
    )
  }

  function scheduleWorktreeProjectionRetry(
    generation: number,
    projectDirectory: string,
    authority: ApiAuthority,
    selectionEpoch: number,
  ): void {
    if (!ownsWorktreeProjection(generation, projectDirectory, authority, selectionEpoch)) return
    if (worktreeProjectionRetryTimer !== undefined) return
    worktreeProjectionRetryTimer = setTimeout(() => {
      worktreeProjectionRetryTimer = undefined
      if (!ownsWorktreeProjection(generation, projectDirectory, authority, selectionEpoch)) return
      void syncWorktrees({ authority, selectionEpoch })
    }, WORKTREE_PROJECTION_RETRY_MS)
  }

  function ownsWorktreeOperation(projectDirectory: string, authority: ApiAuthority, selectionEpoch: number): boolean {
    return ownsProject(authority, projectDirectory, selectionEpoch) && worktreeDirectory() === projectDirectory
  }

  function bulkDeleteBusyFor(projectDirectory: string): boolean {
    const directory = projectDirectory.trim()
    return directory.length > 0 && bulkDeleteOperationDirectory() === directory
  }

  function refreshWorktrees(event: MouseEvent): void {
    event.stopPropagation()
    if (!canReadWorktrees() || worktreeRead().loading || bulkDeleteBusy()) return
    void syncWorktrees()
  }

  async function handleInitGit(event: MouseEvent): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    event.stopPropagation()
    if (!canInitGit() || gitBusy()) return
    const directory = dir().trim()
    const operationID = ++gitOperationID
    const ownsPresentation = () => gitOperationID === operationID && ownsProject(authority, directory, selectionEpoch)
    setGitBusy(true)
    try {
      await initGitCurrent({ authority })
    } catch (err) {
      if (!ownsPresentation()) return
      AppLog.error("ui", "Failed to initialize git repository", { error: errorMessage(err) })
    } finally {
      if (ownsPresentation()) setGitBusy(false)
    }
  }

  async function removeWorktree(item: ProjectWorktreeInfo, event: MouseEvent): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    event.stopPropagation()
    const projectDirectory = worktreeDirectory() || dir().trim()
    if (
      !gitMetadataFresh() ||
      !item.removable ||
      deletingWorktrees().has(item.directory) ||
      bulkDeleteBusyFor(projectDirectory)
    )
      return
    if (!projectDirectory) return
    const confirmed = await showAppDialog({
      title: t("worktree.delete"),
      message: t("worktree.delete_confirm", { path: item.directory }),
      cancel: true,
      okLabel: t("common.delete"),
      okTone: "danger",
    })
    if (!confirmed.confirmed) return
    if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch) || !gitMetadataFresh()) return
    if (deletingWorktrees().has(item.directory) || bulkDeleteBusyFor(projectDirectory)) return
    setDeleting([item.directory], true)
    setOperationError("")
    try {
      try {
        const receipt = await deleteProjectWorktree(projectDirectory, item, authority)
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        recordCleanup(cleanupOwner(projectDirectory), authority, [item], [{ ...item, receipt }])
        setWorktrees((current) => current.filter((candidate) => candidate.occurrenceID !== item.occurrenceID))
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        const message = errorMessage(err)
        setOperationError(t("worktree.delete_failed", { error: message }))
        openRuntimePanel()
        AppLog.error("ui", "Failed to delete project worktree", { directory: item.directory, error: message })
        return
      }
      try {
        await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        await loadBoard({ requireFresh: true, authority })
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        const message = errorMessage(err)
        setOperationError(t("worktree.delete_reload_failed", { error: message }))
        openRuntimePanel()
        AppLog.error("ui", "Failed to reload project worktree state after delete", {
          directory: item.directory,
          error: message,
        })
      }
    } finally {
      if (ownsProject(authority, projectDirectory, selectionEpoch)) setDeleting([item.directory], false)
    }
  }

  async function deleteAllWorktrees(event: MouseEvent): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    event.stopPropagation()
    const targets = removableWorktrees()
    const projectDirectory = worktreeDirectory() || dir().trim()
    if (!gitMetadataFresh() || !targets.length || !projectDirectory || !canDeleteAll()) return
    const confirmed = await showAppDialog({
      title: t("worktree.delete_all"),
      message: t("worktree.delete_all_confirm", { count: targets.length.toLocaleString(localeTag()) }),
      cancel: true,
      okLabel: t("common.delete"),
      okTone: "danger",
    })
    if (!confirmed.confirmed) return
    if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch) || !gitMetadataFresh()) return
    const directories = targets.map((item) => item.directory)
    if (!canDeleteAll() || directories.some((directory) => deletingWorktrees().has(directory))) return
    const receiptOwner = cleanupOwner(projectDirectory)
    setBulkDeleteOperationDirectory(projectDirectory)
    setDeleting(directories, true)
    setOperationError("")
    try {
      try {
        const receipts = await deleteProjectWorktrees(projectDirectory, targets, authority,
          () => ownsWorktreeOperation(projectDirectory, authority, selectionEpoch))
        recordCleanup(receiptOwner, authority, targets, receipts)
      } catch (err) {
        if (err instanceof ProjectWorktreeBulkDeleteError || (err instanceof ApiAuthorityChangedError && "receipts" in err)) {
          recordCleanup(receiptOwner, authority, targets, err.receipts as WorktreeRemoval[])
        }
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        let message = errorMessage(err)
        try {
          await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
        } catch (syncErr) {
          if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
          const syncMessage = errorMessage(syncErr)
          message = `${message}\n${t("worktree.delete_all_reload_failed", { error: syncMessage })}`
          AppLog.error("ui", "Failed to reload project worktrees after cleanup failure", {
            directories,
            error: syncMessage,
          })
        }
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        setOperationError(t("worktree.delete_all_failed", { error: message }))
        openRuntimePanel()
        AppLog.error("ui", "Failed to delete all removable project worktrees", { directories, error: message })
        return
      }
      try {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        setWorktrees((current) =>
          current.filter((candidate) => !targets.some((target) => target.occurrenceID === candidate.occurrenceID)),
        )
        await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        await loadBoard({ requireFresh: true, authority })
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        const message = errorMessage(err)
        setOperationError(t("worktree.delete_all_reload_failed", { error: message }))
        openRuntimePanel()
        AppLog.error("ui", "Failed to reload project worktree state after cleanup", {
          directories,
          error: message,
        })
      }
    } finally {
      if (ownsProject(authority, projectDirectory, selectionEpoch)) setDeleting(directories, false)
      if (
        ownsProject(authority, projectDirectory, selectionEpoch) &&
        bulkDeleteOperationDirectory() === projectDirectory
      )
        setBulkDeleteOperationDirectory("")
    }
  }

  createEffect(() => {
    void appStore.connected
    captureApiAuthority()
    boardStore.selectEpoch
    dir()
    gitOperationID += 1
    setPanelWarm(false)
    clearFileCount()

    lastMetaOpenedKey = ""
    lastMetaOpenedAt = 0
    setGitBusy(false)
    resetLocalEnvironment()
    setDeletingWorktrees(new Set<string>())
    setBulkDeleteOperationDirectory("")
    setOperationError("")
    clearWorktreeProjection()
    setLocalMenuOpen(false)
    resetBranches()
  })

  onCleanup(invalidateWorktreeProjection)

  createEffect(() => {
    if (!props.anchorVisible) closeRuntimePanel()
  })

  createEffect(() => {
    if (runtimePanelOpen()) return
    setLocalMenuOpen(false)
    closeBranchMenu()
  })

  createEffect((wasOpen: boolean) => {
    const open = rightDockOpen()
    if (open && !wasOpen) closeRuntimePanel()
    return open
  }, rightDockOpen())

  createEffect(() => {
    const directory = dir().trim()
    captureApiAuthority().revision
    boardStore.selectEpoch
    if (!props.anchorVisible || !appStore.connected || !directory || panelWarm()) return
    const timer = window.setTimeout(() => {
      if (!disposed && props.anchorVisible && appStore.connected && dir().trim() === directory) {
        setPanelWarm(true)
      }
    }, RUNTIME_PANEL_IDLE_WARM_DELAY_MS)
    onCleanup(() => window.clearTimeout(timer))
  })

  createEffect(() => {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    const readable = !!directory && canReadWorktrees()
    const active = runtimePanelOpen() || panelWarm()
    untrack(() => {
      if (!readable) {
        clearWorktreeProjection()
        return
      }
      if (!active) return
      if (
        worktreeDirectory() === directory &&
        !worktreeRead().failure &&
        !worktreeRead().loading &&
        Date.now() - lastWorktreeLoadedAt < RUNTIME_PROJECTION_FRESH_MS
      ) {
        return
      }
      void syncWorktrees({ authority, selectionEpoch })
    })
  })

  createEffect(() => {
    const directory = dir().trim()
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    if ((!runtimePanelOpen() && !panelWarm()) || !appStore.connected || !directory) return
    untrack(() => {
      prewarmVcsBranches()
      const scopeKey = `${authority.revision}:${selectionEpoch}:${directory}`
      if (
        metadataCurrent() &&
        Boolean(lastVcs()) &&
        !pathReadFailure() &&
        !gitReadFailure() &&
        !pendingFileMetadata() &&
        lastMetaOpenedKey === scopeKey &&
        Date.now() - lastMetaOpenedAt < RUNTIME_PROJECTION_FRESH_MS
      ) {
        return
      }
      lastMetaOpenedKey = scopeKey
      lastMetaOpenedAt = Date.now()
      void loadMeta(directory, authority, { joinPending: true }).catch(() => undefined)
    })
  })

  createEffect(() => {
    if ((!runtimePanelOpen() && !panelWarm()) || !gitMetadataFresh()) return
    lastVcs()?.branch
    lastVcs()?.commit
    untrack(() => prewarmVcsBranches())
  })

  onCleanup(
    subscribeWorkLedgerChanges((event) => {
      if (event.type === "work-ledger.connected" ||
          (event.type === "work-ledger.changed" && event.sourceType === "vcs.branch.updated")) invalidateVcsBranches()
      if (
        event.type === "work-ledger.connected" ||
        (event.type === "work-ledger.changed" && event.sourceType === "project.updated")
      ) {
        if (!runtimePanelOpen() || !canReadWorktrees()) return
        const directory = dir().trim()
        const changedDirectory = event.type === "work-ledger.connected" ? directory : event.directory
        if (!changedDirectory) return
        const key = projectDirectoryKey(changedDirectory)
        if (worktreeRead().loading) {
          pendingWorktreeRefresh.add(key)
        } else if (matchesWorktreeProject(key, directory, worktrees())) {
          void syncWorktrees()
        }
        return
      }
      if (event.type !== "work-ledger.file-changed" || !showingGitMetadata() || !appStore.connected) return
      const directory = dir().trim()
      if (
        !directory ||
        projectDirectoryKey(directory) !== projectDirectoryKey(event.directory) ||
        lastVcs()?.initialized === false
      )
        return
      setPendingFileMetadata({
        directory,
        authority: captureApiAuthority(),
        selectionEpoch: boardStore.selectEpoch,
        directoryEpoch: settingsStore.directoryEpoch,
      })
    }),
  )

  createEffect(() => {
    const request = pendingFileMetadata()
    if (!request) return
    if (
      !showingGitMetadata() ||
      !appStore.connected ||
      request.directoryEpoch !== settingsStore.directoryEpoch ||
      !ownsProject(request.authority, request.directory, request.selectionEpoch)
    ) {
      setPendingFileMetadata(undefined)
      return
    }
    if (metadataBusy() || gitBusy()) return
    setPendingFileMetadata(undefined)
    untrack(() => void loadMeta(request.directory, request.authority).catch(() => undefined))
  })

  const bindings = {
    get panelShell() {
      return panelShell
    },
    set panelShell(value: typeof panelShell) {
      panelShell = value
    },
    get runtimePanelTrigger() {
      return runtimePanelTrigger
    },
    set runtimePanelTrigger(value: typeof runtimePanelTrigger) {
      runtimePanelTrigger = value
    },
    get localMenuAnchor() {
      return localMenuAnchor
    },
    set localMenuAnchor(value: typeof localMenuAnchor) {
      localMenuAnchor = value
    },
    get branchMenuAnchor() {
      return branchMenuAnchor
    },
    set branchMenuAnchor(value: typeof branchMenuAnchor) {
      branchMenuAnchor = value
    },
    get localEnvironmentNameInput() {
      return localEnvironmentNameInput
    },
    set localEnvironmentNameInput(value: typeof localEnvironmentNameInput) {
      localEnvironmentNameInput = value
    },
    get localEnvironmentCheckControl() {
      return localEnvironmentCheckControl
    },
    set localEnvironmentCheckControl(value: typeof localEnvironmentCheckControl) {
      localEnvironmentCheckControl = value
    },
    get localEnvironmentPrimaryControl() {
      return localEnvironmentPrimaryControl
    },
    set localEnvironmentPrimaryControl(value: typeof localEnvironmentPrimaryControl) {
      localEnvironmentPrimaryControl = value
    },
    get worktreeRefreshButton() {
      return worktreeRefreshButton
    },
    set worktreeRefreshButton(value: typeof worktreeRefreshButton) {
      worktreeRefreshButton = value
    },
    get worktreeReadFeedback() {
      return worktreeReadFeedback
    },
    set worktreeReadFeedback(value: typeof worktreeReadFeedback) {
      worktreeReadFeedback = value
    },
  }
  return {
    dir,
    ownsAuthority,
    projectName,
    environmentAnchorShift,
    panelExpanded,
    setPanelExpanded,
    localMenuOpen,
    setLocalMenuOpen,
    ...branches,
    git,
    gitBusy,
    ...environment,
    runtimePanelOpen,
    worktrees,
    worktreeDirectory,
    worktreeRead,
    cleanupWarning,
    operationError,
    deletingWorktrees,
    visibleWorktrees,
    bulkDeleteBusy,
    pathReadFailure,
    gitReadFailure,
    metadataBusy,
    lastVcs,
    vcs,
    gitMetadataFresh,
    canDeleteAll,
    canReadWorktrees,
    metadataRefreshLabel,
    worktreeRefreshLabel,
    gitTone,
    gitArrows,
    gitStatusLabel,
    branchLabel,
    repositoryCounts,
    triggerTitle,
    ...projections,
    closeRuntimePanel,
    setRuntimePanelOpen,
    openChanges,
    toggleGitAction,
    closeGitAction,
    focusGitAction,
    openRuntimeShortcut,
    openGoalSummary,
    openSubagentSummary,
    openRightDockAddMenu,
    closeBranchMenu,
    openLocalMenu,
    warmRuntimeProjections,
    refreshWorktrees,
    handleInitGit,
    removeWorktree,
    deleteAllWorktrees,
    bindings,
  }
}
