import { batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { boardStore, currentProjectMetadata, currentProjectVcs, loadBoard } from "../../store/board"
import {
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "../../services/api"
import { appStore } from "../../store/app"
import { activeDirectory, browseDirectory, openDirectory, pathRevealLabelKey } from "../../services/workspace"
import { formatNumber, localeTag, t } from "../../utils/i18n"
import { AppLog } from "../../utils/log"
import { canInitGit, initGitCurrent } from "../../utils/git"
import { projectDirectoryKey } from "../../utils/project-directory"
import {
  confirmedWorktreeTargets,
  managedWorktreeInventory,
  worktreeFailureSummary,
  createWorktreeCleanupHistory,
  loadProjectWorktrees,
  type ProjectWorktreeInfo,
} from "../../services/worktree"
import { showAppDialog } from "../../services/app-dialog"
import { focusGoalSummary } from "../../services/goal-summary-focus"
import { requestReviewPanel } from "../../services/review-focus"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { loadMeta } from "../../services/meta"
import { createVcsCommitController } from "../../services/vcs-commit-controller"
import { closeCommandMenuSurface, openCommandMenuSurface } from "../../services/command-menu-surface"
import { settingsStore } from "../../store/settings"
import { layoutTokenPx } from "../../utils/layout-tokens"
import {
  WORKTREE_PROJECTION_RETRY_MS, errorMessage, type ProjectRuntimeToolShortcut, type ProjectRuntimeStatusPanelProps,
  vcsToneFor, vcsArrowsFor,
} from "./model"
import { createLocalEnvironment } from "./environment"
import { createRuntimeProjections } from "./projections"
import { createRuntimeBranches } from "./branches"

export function createRuntimeOperations(props: ProjectRuntimeStatusPanelProps) {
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
  const cleanup = createWorktreeCleanupHistory()
  const cleanupWarning = createMemo(() => cleanup.warningFeedback(dir()))
  const [operationError, setOperationError] = createSignal<{ message: string; details?: string } | null>(null)
  const [deletingWorktrees, setDeletingWorktrees] = createSignal(new Set<string>())
  const [bulkDeleteOperationDirectory, setBulkDeleteOperationDirectory] = createSignal("")
  let worktreeProjectionRetryTimer: ReturnType<typeof setTimeout> | undefined
  let worktreeProjectionRequest: AbortController | undefined
  const freshness = { worktreeLoadedAt: 0, metaOpenedKey: "", metaOpenedAt: 0 }
  const pendingWorktreeRefresh = new Set<string>()
  const inventory = createMemo(() => managedWorktreeInventory(worktrees()))
  const visibleWorktrees = () => inventory().visible
  const removableWorktrees = () => inventory().removable
  const bulkDeleteBusy = createMemo(() => bulkDeleteBusyFor(worktreeDirectory()))
  const metadataCurrent = () => currentProjectMetadata(dir())
  const pathReadFailure = () => (metadataCurrent() ? boardStore.pathError : null)
  const gitReadFailure = () => (metadataCurrent() ? boardStore.vcsError : null)
  const metadataBusy = () => metadataCurrent() && (boardStore.pathLoading || boardStore.vcsLoading)
  const lastVcs = createMemo(() => currentProjectVcs(dir()))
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

  let worktreeRefresh: Promise<void> | undefined
  function syncWorktrees(options: { requireFresh?: boolean; authority?: ApiAuthority; selectionEpoch?: number } = {}) {
    const refresh = readWorktreeProjection(options).finally(() => {
      if (worktreeRefresh === refresh) worktreeRefresh = undefined
    })
    worktreeRefresh = refresh
    return refresh
  }

  async function readWorktreeProjection(
    options: { requireFresh?: boolean; authority?: ApiAuthority; selectionEpoch?: number },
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
    worktreeProjectionRequest?.abort()
    const request = worktreeProjectionRequest = new AbortController()
    setWorktreeRead((current) => ({ ...current, loading: true }))
    try {
      const items = await loadProjectWorktrees(projectDirectory, authority, request.signal)
      if (!ownsWorktreeProjection(request, projectDirectory, authority, selectionEpoch)) return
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
        freshness.worktreeLoadedAt = Date.now()
        setWorktrees(items)
        setWorktreeDirectory(projectDirectory)
        setWorktreeRead({ loading: false })
      })
      if (
        refresh &&
        runtimePanelOpen() &&
        ownsWorktreeProjection(request, projectDirectory, authority, selectionEpoch)
      ) {
        void syncWorktrees({ authority, selectionEpoch })
      }
    } catch (cause) {
      if (!ownsWorktreeProjection(request, projectDirectory, authority, selectionEpoch)) return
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
      scheduleWorktreeProjectionRetry(request, projectDirectory, authority, selectionEpoch)
      if (options.requireFresh) throw cause
    }
  }

  function clearWorktreeProjectionRetry(): void {
    if (worktreeProjectionRetryTimer === undefined) return
    clearTimeout(worktreeProjectionRetryTimer)
    worktreeProjectionRetryTimer = undefined
  }

  function invalidateWorktreeProjection(): void {
    worktreeProjectionRequest?.abort()
    worktreeProjectionRequest = undefined
    pendingWorktreeRefresh.clear()
    clearWorktreeProjectionRetry()
  }

  function clearWorktreeProjection(): void {
    invalidateWorktreeProjection()
    freshness.worktreeLoadedAt = 0
    batch(() => {
      setWorktrees([])
      setWorktreeDirectory("")
      setWorktreeRead({ loading: false })
    })
  }

  function ownsWorktreeProjection(
    request: AbortController,
    projectDirectory: string,
    authority: ApiAuthority,
    selectionEpoch: number,
  ): boolean {
    return (
      request === worktreeProjectionRequest &&
      appStore.connected &&
      ownsProject(authority, projectDirectory, selectionEpoch)
    )
  }

  function scheduleWorktreeProjectionRetry(
    request: AbortController,
    projectDirectory: string,
    authority: ApiAuthority,
    selectionEpoch: number,
  ): void {
    if (!ownsWorktreeProjection(request, projectDirectory, authority, selectionEpoch)) return
    if (worktreeProjectionRetryTimer !== undefined) return
    worktreeProjectionRetryTimer = setTimeout(() => {
      worktreeProjectionRetryTimer = undefined
      if (!ownsWorktreeProjection(request, projectDirectory, authority, selectionEpoch)) return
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

  async function verifyConfirmedRemoval(
    targets: readonly ProjectWorktreeInfo[], directory: string, authority: ApiAuthority, selectionEpoch: number,
  ): Promise<boolean> {
    const owns = () => ownsWorktreeOperation(directory, authority, selectionEpoch)
    if (!owns()) return false
    try {
      // Join the scoped metadata read, including a successor that superseded it while waiting.
      const awaitMetadata = async () => {
        while (owns() && !gitMetadataFresh()) {
          await loadMeta(directory, authority, { joinPending: true })
          if (!boardStore.vcsLoading) break
        }
      }
      await awaitMetadata()
      if (!owns()) return false
      await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
      while (owns() && (worktreeRefresh || boardStore.vcsLoading)) {
        if (worktreeRefresh) await worktreeRefresh
        else await awaitMetadata()
      }
      if (!owns()) return false
      if (!gitMetadataFresh() || worktreeRead().failure) {
        throw worktreeRead().failure?.cause ?? gitReadFailure()?.cause ?? new Error("Git metadata unavailable")
      }
      const state = confirmedWorktreeTargets(targets, visibleWorktrees())
      if (state === "ready") return true
      setOperationError({ message: t(state === "locked" ? "worktree.in_use" : "worktree.refresh") })
    } catch (cause) {
      if (!owns()) return false
      setOperationError({ message: t("worktree.read_failed"), details: formatErrorDetails(cause) })
    }
    openRuntimePanel()
    return false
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
    if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
    if (deletingWorktrees().has(item.directory) || bulkDeleteBusyFor(projectDirectory)) return
    setDeleting([item.directory], true)
    setOperationError(null)
    try {
      try {
        if (!await verifyConfirmedRemoval([item], projectDirectory, authority, selectionEpoch) ||
          !ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        const warning = await cleanup.remove(projectDirectory, item, authority)
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        if (warning) openRuntimePanel()
        setWorktrees((current) => current.filter((candidate) => candidate.occurrenceID !== item.occurrenceID))
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        const message = worktreeFailureSummary(err, item.directory)
        setOperationError({
          message: t("worktree.delete_failed", { error: message }),
          details: [item.directory, formatErrorDetails(err)].join("\n"),
        })
        openRuntimePanel()
        AppLog.error("ui", "Failed to delete project worktree", { directory: item.directory, error: errorMessage(err) })
        return
      }
      try {
        await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        await loadBoard({ requireFresh: true, authority })
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        setOperationError({
          message: t("worktree.delete_reload_failed", { error: t("worktree.read_failed") }),
          details: formatErrorDetails(err),
        })
        openRuntimePanel()
        AppLog.error("ui", "Failed to reload project worktree state after delete", {
          directory: item.directory,
          error: errorMessage(err),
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
    const lockedCount = inventory().lockedCount
    const isSingle = targets.length === 1
    const title = isSingle ? t("worktree.delete") : t("worktree.delete_all")
    const message = isSingle
      ? lockedCount > 0
        ? t("worktree.delete_confirm_with_locked", {
            path: targets[0]!.directory,
            lockedCount: lockedCount.toLocaleString(localeTag()),
          })
        : t("worktree.delete_confirm", { path: targets[0]!.directory })
      : lockedCount > 0
        ? t("worktree.delete_all_confirm_with_locked", {
            count: targets.length.toLocaleString(localeTag()),
            lockedCount: lockedCount.toLocaleString(localeTag()),
          })
        : t("worktree.delete_all_confirm", { count: targets.length.toLocaleString(localeTag()) })
    const confirmed = await showAppDialog({
      title,
      message,
      cancel: true,
      okLabel: t("common.delete"),
      okTone: "danger",
    })
    if (!confirmed.confirmed) return
    if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
    const directories = targets.map((item) => item.directory)
    if (bulkDeleteBusyFor(projectDirectory) || directories.some((directory) => deletingWorktrees().has(directory))) return
    setBulkDeleteOperationDirectory(projectDirectory)
    setDeleting(directories, true)
    setOperationError(null)
    try {
      try {
        const owns = () => ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)
        if (!await verifyConfirmedRemoval(targets, projectDirectory, authority, selectionEpoch) || !owns()) return
        const warning = await cleanup.remove(projectDirectory, targets, authority, owns)
        if (warning && owns()) openRuntimePanel()
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        const message = worktreeFailureSummary(err)
        let details = formatErrorDetails(err)
        try {
          await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
        } catch (syncErr) {
          if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
          details += "\n\n" + formatErrorDetails(syncErr)
          AppLog.error("ui", "Failed to reload project worktrees after cleanup failure", {
            directories,
            error: errorMessage(syncErr),
          })
        }
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        setOperationError({ message: t("worktree.delete_all_failed", { error: message }), details })
        openRuntimePanel()
        AppLog.error("ui", "Failed to delete all removable project worktrees", { directories, error: errorMessage(err) })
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
        setOperationError({
          message: t("worktree.delete_all_reload_failed", { error: t("worktree.read_failed") }),
          details: formatErrorDetails(err),
        })
        openRuntimePanel()
        AppLog.error("ui", "Failed to reload project worktree state after cleanup", {
          directories,
          error: errorMessage(err),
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

    freshness.metaOpenedKey = ""
    freshness.metaOpenedAt = 0
    setGitBusy(false)
    resetLocalEnvironment()
    setDeletingWorktrees(new Set<string>())
    setBulkDeleteOperationDirectory("")
    setOperationError(null)
    clearWorktreeProjection()
    setLocalMenuOpen(false)
    resetBranches()
  })

  onCleanup(invalidateWorktreeProjection)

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

  const isDisposed = () => disposed

  return {
    runtimeState: {
      dir, ownsAuthority, projectName, environmentAnchorShift, panelExpanded, setPanelExpanded, localMenuOpen,
      setLocalMenuOpen, git, gitBusy, runtimePanelOpen, worktrees, worktreeDirectory, worktreeRead, cleanupWarning,
      operationError, deletingWorktrees, visibleWorktrees, bulkDeleteBusy, pathReadFailure, gitReadFailure,
      metadataBusy, lastVcs, vcs, gitMetadataFresh, canDeleteAll, canReadWorktrees, metadataRefreshLabel,
      worktreeRefreshLabel, gitTone, gitArrows, gitStatusLabel, branchLabel, repositoryCounts, triggerTitle,
      closeRuntimePanel, setRuntimePanelOpen, openChanges, toggleGitAction, closeGitAction, focusGitAction,
      openRuntimeShortcut, openGoalSummary, openSubagentSummary, openRightDockAddMenu, closeBranchMenu,
      openLocalMenu, warmRuntimeProjections, refreshWorktrees, handleInitGit, removeWorktree, deleteAllWorktrees,
      bindings,
    },
    freshness, isDisposed, ownsProject, panelWarm, setPanelWarm, pendingFileMetadata, setPendingFileMetadata,
    environment, showingGitMetadata, pendingWorktreeRefresh, metadataCurrent, projections, prewarmVcsBranches,
    branches, matchesWorktreeProject, syncWorktrees, clearWorktreeProjection,
  }
}
