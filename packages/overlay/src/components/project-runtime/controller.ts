import type { VcsInfo as ProjectVcsInfo } from "@opencorvus-ai/sdk"
import {
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
  untrack,
} from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { activeTaskID, boardStore, loadBoard } from "../../store/board"
import { apiPrincipal } from "../../services/api-state"
import { ApiAuthorityChangedError, captureApiAuthority, getServerUrl, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import { appStore } from "../../store/app"
import { activeDirectory, browseDirectory, openDirectory, pathRevealLabelKey } from "../../services/workspace"
import { invalidateVcsBranches, loadMeta, loadVcsBranches, switchVcsBranch, type VcsBranch } from "../../services/meta"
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
import {
  changeGroupsRevisionKey,
  currentChangeGroups,
  resolveCurrentChangeGroups,
  summarizeChangeGroups,
} from "../../services/diff"
import { fileWorkbenchRevision, loadFileDirectory, selectedFileTarget } from "../../services/file-workbench"
import { focusGoalSummary } from "../../services/goal-summary-focus"
import { requestReviewPanel } from "../../services/review-focus"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { cardTreeStore } from "../../store/card-tree"
import { RIGHT_DOCK_ENVIRONMENT_TOOL_CATALOG, type RightDockPanel } from "../RightDock"
import { createVcsCommitController } from "../../services/vcs-commit-controller"
import {
  compareConfigMergePatch,
  configDraftMergePatch,
  currentProjectConfigRequestOptions,
  patchConfig,
  projectConfigWriteEvidence,
} from "../../services/config"
import { loadConfigInfo } from "../../services/config-load"
import { subscribeWorkLedgerChanges } from "../../services/sse"
import { conversationAgentRecordsForSource } from "../../store/conversation-agents"
import { isSubagentActivityRecord } from "../../utils/subagent-presentation"
import { isAgentActivityTerminalStatus } from "../../utils/agent-activity"
import { closeCommandMenuSurface, openCommandMenuSurface } from "../../services/command-menu-surface"
import { settingsStore } from "../../store/settings"
import { rightDockOpen } from "../../store/right-dock"
import { layoutTokenPx } from "../../utils/layout-tokens"
import { currentConversationDeliveryCount } from "../ProjectDeliveries"
import {
  WORKTREE_PROJECTION_RETRY_MS,
  RUNTIME_PANEL_IDLE_WARM_DELAY_MS,
  RUNTIME_PROJECTION_FRESH_MS,
  errorMessage,
  type ProjectRuntimeToolShortcut,
  type ProjectRuntimeFileInformation,
  type ProjectRuntimeStatusPanelProps,
  type LocalEnvironmentVariableDraft,
  type LocalEnvironmentConfig,
  type LocalEnvironmentFeedback,
  vcsToneFor,
  vcsArrowsFor,
} from "./model"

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
  const [branchMenu, setBranchMenu] = createSignal<{ phase: "reading" | "open"; request: AbortController }>()
  const branchMenuOpen = () => branchMenu()?.phase === "open"
  const branchMenuReading = () => branchMenu()?.phase === "reading"
  const [branchSwitchBusy, setBranchSwitchBusy] = createSignal("")
  const [branchError, setBranchError] = createSignal("")
  const branchMenuOwner = "project-runtime-branch"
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
  const [localEnvironmentOpen, setLocalEnvironmentOpen] = createSignal(false)
  const localEnvironmentFormID = `project-runtime-local-environment-${createUniqueId()}`
  let localEnvironmentNameInput: HTMLInputElement | undefined
  let localEnvironmentCheckControl: HTMLButtonElement | undefined
  let localEnvironmentPrimaryControl: HTMLButtonElement | undefined
  const runtimePanelOpen = createMemo(
    () => props.anchorVisible && panelOpen() && !git.open() && !localEnvironmentOpen(),
  )
  const deliveryCount = createMemo(() => (runtimePanelOpen() ? currentConversationDeliveryCount() : 0))
  const showingGitMetadata = () => runtimePanelOpen() || git.open()
  const [localEnvironmentName, setLocalEnvironmentName] = createSignal("")
  const [localEnvironmentVariables, setLocalEnvironmentVariables] = createStore<LocalEnvironmentVariableDraft[]>([])
  const [localEnvironmentSetupScript, setLocalEnvironmentSetupScript] = createSignal("")
  const [localEnvironmentPending, setLocalEnvironmentPending] = createSignal<"saving" | "checking">()
  const localEnvironmentBusy = () => localEnvironmentPending() !== undefined
  const [localEnvironmentFeedback, setLocalEnvironmentFeedback] = createSignal<LocalEnvironmentFeedback>()
  const localEnvironmentFinished = () => {
    const kind = localEnvironmentFeedback()?.kind
    return kind === "verified" || kind === "committed"
  }
  let localEnvironmentBaseline: LocalEnvironmentConfig | undefined
  let localEnvironmentVariableID = 0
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

  const [acceptedFileCount, setAcceptedFileCount] = createSignal<{
    key: string
    count: number
  }>()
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
  const changeGroups = createMemo(() => (runtimePanelOpen() ? currentChangeGroups() : []))
  const changeGroupsRequestKey = createMemo(() => {
    if (!runtimePanelOpen()) return false
    const taskID = activeTaskID()
    const groups = changeGroups()
    return taskID && groups.length > 0
      ? `${captureApiAuthority().revision}:${taskID}:${changeGroupsRevisionKey(groups)}`
      : false
  })
  const [resolvedChangeGroups] = createResource(changeGroupsRequestKey, async (key) => ({
    key,
    groups: await resolveCurrentChangeGroups(),
  }))
  const visibleChangeGroups = createMemo(() => {
    if (!runtimePanelOpen()) return []
    const resolved = resolvedChangeGroups()
    return resolved?.key === changeGroupsRequestKey() ? resolved.groups : changeGroups()
  })
  const changeTotals = createMemo(() => summarizeChangeGroups(visibleChangeGroups()))
  const changedFileCount = createMemo(
    () => new Set(visibleChangeGroups().flatMap((group) => group.changes.map((change) => change.file))).size,
  )
  const hasLineChanges = () => {
    const totals = changeTotals()
    return totals.additions === null || totals.deletions === null || totals.additions > 0 || totals.deletions > 0
  }
  const requestSources = createMemo(() => {
    if (!runtimePanelOpen()) return []
    const attachments = (boardStore.board as any)?.task?.attachments
    return Array.isArray(attachments) ? attachments : []
  })
  const subagentRecords = createMemo(() =>
    runtimePanelOpen()
      ? conversationAgentRecordsForSource(boardStore.selectedSource).filter(isSubagentActivityRecord)
      : [],
  )
  const workingSubagentCount = createMemo(
    () =>
      subagentRecords().filter(
        (record) => record.status !== "unobserved" && !isAgentActivityTerminalStatus(record.status),
      ).length,
  )
  const doneSubagentCount = createMemo(
    () => subagentRecords().filter((record) => isAgentActivityTerminalStatus(record.status)).length,
  )
  const recordedSubagentCount = createMemo(
    () => subagentRecords().filter((record) => record.status === "unobserved").length,
  )
  const subagentConversationTarget = createMemo(
    () =>
      subagentRecords().find(
        (record) => record.status !== "unobserved" && !isAgentActivityTerminalStatus(record.status),
      ) ?? subagentRecords().at(-1),
  )
  const subagentSummaryLabel = createMemo(() => {
    const counts = [
      t("project_runtime.subagents_working", { count: formatNumber(workingSubagentCount()) }),
      t("project_runtime.subagents_done", { count: formatNumber(doneSubagentCount()) }),
    ]
    if (recordedSubagentCount()) {
      counts.push(t("project_runtime.subagents_recorded", { count: formatNumber(recordedSubagentCount()) }))
    }
    return `${t("project_runtime.subagents")}: ${counts.join(", ")}`
  })
  const hasGoalInformation = createMemo(() => {
    if (!runtimePanelOpen()) return false
    const goals = (boardStore.board as any)?.goals
    return Array.isArray(goals) && goals.length > 0
  })
  const taskScopeShortcuts = createMemo(() => {
    if (!runtimePanelOpen()) return []
    const board = boardStore.board as any
    const requirements = Array.isArray(board?.requirements) ? board.requirements : []
    const goals = Array.isArray(board?.goals) ? board.goals : []
    const passedRequirements = requirements.filter((item: any) => item?.acceptance?.accepted === true).length
    const passedGoals = goals.filter((item: any) => item?.acceptance?.accepted === true).length

    const shortcuts: ProjectRuntimeToolShortcut[] = []
    if (requirements.length > 0) {
      shortcuts.push({
        id: "requirements",
        label: t("right_dock.tool.requirements"),
        summary: `${formatNumber(passedRequirements)}/${formatNumber(requirements.length)}`,
        resource: false,
      })
    }
    if (goals.length > 0) {
      shortcuts.push({
        id: "goals",
        label: t("task_scope.goals"),
        summary: `${formatNumber(passedGoals)}/${formatNumber(goals.length)}`,
        resource: false,
      })
    }
    return shortcuts
  })
  const browserCanInspect = createMemo(() => {
    if (!runtimePanelOpen()) return false
    const read = props.taskBrowserPreview
    const scope = read.scope()
    return (
      !!scope &&
      scope.taskID === activeTaskID() &&
      scope.directory === dir().trim() &&
      (read.loading() || !!read.failure() || !!read.target()?.url?.trim())
    )
  })
  const browserReadSummary = () =>
    props.taskBrowserPreview.loading()
      ? t("common.loading")
      : props.taskBrowserPreview.retryable()
        ? t("browser_preview.target_read_status")
        : ""
  const fileScopeKey = (authority: ApiAuthority, selectionEpoch: number, directory: string) =>
    `${authority.revision}:${selectionEpoch}:${directory}`
  const fileInformationScope = createMemo(() => {
    const directory = dir().trim()
    if (!appStore.connected || (!runtimePanelOpen() && !panelWarm()) || !directory) return undefined
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return {
      directory,
      signal: controller.signal,
      refreshKey: fileWorkbenchRevision(),
      authority: captureApiAuthority(),
      selectionEpoch: boardStore.selectEpoch,
    }
  })
  const [fileInformation] = createResource(
    fileInformationScope,
    async (scope): Promise<ProjectRuntimeFileInformation | undefined> => {
      const key = fileScopeKey(scope.authority, scope.selectionEpoch, scope.directory)
      try {
        const items = await loadFileDirectory("", scope, scope.signal)
        if (!ownsProject(scope.authority, scope.directory, scope.selectionEpoch) || scope !== fileInformationScope())
          return undefined
        setAcceptedFileCount({ key, count: items.length })
        return { status: "loaded", directory: scope.directory, count: items.length }
      } catch (error) {
        if (!ownsProject(scope.authority, scope.directory, scope.selectionEpoch) || scope !== fileInformationScope())
          return undefined
        setAcceptedFileCount((current) => (current?.key === key ? undefined : current))
        const message = errorMessage(error)
        AppLog.warn("ui", "Failed to load project Files information", {
          directory: scope.directory,
          error: message,
        })
        return { status: "failed", directory: scope.directory, error: message }
      }
    },
  )
  const filesHaveInformation = createMemo(() => {
    const scope = fileInformationScope()
    if (!scope || !ownsAuthority(scope.authority)) return false
    const key = fileScopeKey(scope.authority, scope.selectionEpoch, scope.directory)
    const retained = acceptedFileCount()
    if (fileInformation.loading) {
      return Boolean(retained && retained.key === key && retained.count > 0)
    }
    const information = fileInformation()
    if (information && information.directory === scope.directory) {
      return information.status === "loaded" && information.count > 0
    }
    return Boolean(retained && retained.key === key && retained.count > 0)
  })
  const resourceToolInformation = createMemo(() =>
    !runtimePanelOpen()
      ? new Set<RightDockPanel>()
      : new Set<RightDockPanel>([
          ...taskScopeShortcuts().map((shortcut) => shortcut.id),
          ...(deliveryCount() !== 0 ? (["deliveries"] as const) : []),
          ...(browserCanInspect() ? (["browser"] as const) : []),
          ...(changedFileCount() > 0 ? (["diff"] as const) : []),
          ...(filesHaveInformation() ? (["explorer"] as const) : []),
          ...(cardTreeStore.screenshotItems.length > 0 ? (["screenshots"] as const) : []),
          ...(selectedFileTarget() ? (["file"] as const) : []),
        ]),
  )
  const runtimeToolShortcuts = createMemo<ProjectRuntimeToolShortcut[]>(() => {
    const taskScopeByID = new Map(taskScopeShortcuts().map((shortcut) => [shortcut.id, shortcut]))
    return RIGHT_DOCK_ENVIRONMENT_TOOL_CATALOG.filter(
      (meta) => meta.id !== "goals" && resourceToolInformation().has(meta.id),
    ).map((meta) => {
      const taskScope = taskScopeByID.get(meta.id)
      return (
        taskScope ?? {
          id: meta.id,
          label: t(meta.labelKey),
          summary: meta.id === "deliveries" ? (deliveryCount()?.toLocaleString(localeTag()) ?? "") : "",
          resource: true,
        }
      )
    })
  })
  const taskInformationShortcuts = createMemo(() => runtimeToolShortcuts().filter((shortcut) => !shortcut.resource))
  const resourceToolShortcuts = createMemo(() => runtimeToolShortcuts().filter((shortcut) => shortcut.resource))
  const hasRuntimeResourceSections = createMemo(
    () =>
      hasGoalInformation() ||
      taskInformationShortcuts().length > 0 ||
      canReadWorktrees() ||
      resourceToolShortcuts().length > 0,
  )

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

  function configuredLocalEnvironment(config = appStore.config): LocalEnvironmentConfig | undefined {
    const value = config?.local_environment
    return value && typeof value === "object" && !Array.isArray(value) ? (value as LocalEnvironmentConfig) : undefined
  }

  const editingLocalEnvironment = () =>
    Boolean(localEnvironmentOpen() ? localEnvironmentBaseline : configuredLocalEnvironment())
  const localEnvironmentActionLabel = () =>
    t(editingLocalEnvironment() ? "project_runtime.local_environment_edit" : "project_runtime.local_environment_create")

  function setLocalEnvironmentDraft(environment: LocalEnvironmentConfig | undefined): void {
    localEnvironmentBaseline = environment && {
      ...environment,
      ...(environment.variables ? { variables: { ...environment.variables } } : {}),
    }
    setLocalEnvironmentName(environment?.name?.trim() || t("project_runtime.local_environment_default_name"))
    setLocalEnvironmentSetupScript(environment?.setup_script ?? "")
    setLocalEnvironmentVariables(
      reconcile(
        Object.entries(environment?.variables ?? {}).map(([key, value]) => ({
          id: ++localEnvironmentVariableID,
          key,
          value,
        })),
      ),
    )
  }

  function openLocalEnvironmentEditor(): void {
    setLocalEnvironmentDraft(configuredLocalEnvironment())
    setLocalEnvironmentFeedback(undefined)
    closeRuntimePanel()
    setLocalEnvironmentOpen(true)
  }

  function closeLocalEnvironmentEditor(): void {
    if (localEnvironmentBusy()) return
    localEnvironmentBaseline = undefined
    setLocalEnvironmentOpen(false)
    setLocalEnvironmentFeedback(undefined)
    closeRuntimePanel()
  }

  function addLocalEnvironmentVariable(): void {
    setLocalEnvironmentVariables(localEnvironmentVariables.length, {
      id: ++localEnvironmentVariableID,
      key: "",
      value: "",
    })
    setLocalEnvironmentFeedback(undefined)
  }

  function updateLocalEnvironmentVariable(id: number, field: "key" | "value", value: string): void {
    setLocalEnvironmentVariables((item) => item.id === id, field, value)
    setLocalEnvironmentFeedback(undefined)
  }

  function removeLocalEnvironmentVariable(id: number): void {
    setLocalEnvironmentVariables(reconcile(localEnvironmentVariables.filter((item) => item.id !== id)))
    setLocalEnvironmentFeedback(undefined)
  }

  function restoreLocalEnvironmentActionFocus(owns: () => boolean): void {
    queueMicrotask(() => {
      if (!localEnvironmentOpen() || !owns() || localEnvironmentBusy()) return
      const active = document.activeElement
      if (active !== document.body && active !== document.documentElement) return
      const feedback = localEnvironmentFeedback()
      const target = feedback && "patch" in feedback ? localEnvironmentCheckControl : localEnvironmentPrimaryControl
      if (target?.isConnected) target.focus({ preventScroll: true })
    })
  }

  async function saveLocalEnvironment(): Promise<void> {
    if (!localEnvironmentOpen() || localEnvironmentBusy()) return
    const name = localEnvironmentName().trim()
    if (!name) {
      setLocalEnvironmentFeedback({ kind: "nameRequired" })
      return
    }
    const variables: Record<string, string> = {}
    for (const item of localEnvironmentVariables) {
      const key = item.key.trim()
      if (!key) {
        setLocalEnvironmentFeedback({ kind: "keyRequired" })
        return
      }
      if (Object.hasOwn(variables, key)) {
        setLocalEnvironmentFeedback({ kind: "duplicate", key })
        return
      }
      variables[key] = item.value
    }

    const baseline = localEnvironmentBaseline
    const setupScript = localEnvironmentSetupScript().trim()
    const diff = configDraftMergePatch(baseline ? { local_environment: baseline } : {}, {
      local_environment: {
        name,
        ...(Object.keys(variables).length || baseline?.variables ? { variables } : {}),
        ...(setupScript ? { setup_script: setupScript } : {}),
      },
    })
    if (!diff) {
      closeLocalEnvironmentEditor()
      return
    }

    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    const ownsSave = () => ownsProject(authority, directory, selectionEpoch)
    setLocalEnvironmentPending("saving")
    setLocalEnvironmentFeedback(undefined)
    try {
      await patchConfig({ ...diff, expectedLocalEnvironment: baseline ?? null }, { ...currentProjectConfigRequestOptions(), authority })
      if (ownsSave()) {
        localEnvironmentBaseline = undefined
        setLocalEnvironmentOpen(false)
      }
    } catch (error) {
      if (!ownsSave()) return
      const result = projectConfigWriteEvidence(error)
      const diagnostic = errorMessage(error)
      if (result.kind === "committed") {
        setLocalEnvironmentDraft(configuredLocalEnvironment(result.config))
        setLocalEnvironmentFeedback({ kind: "committed", diagnostic })
      } else if (result.kind === "conflict") {
        setLocalEnvironmentFeedback({ kind: "rejected", diagnostic: t("project_runtime.environment_conflict", {
          fields: result.fields.join(", "),
        }) })
      } else if (result.kind === "rejected") {
        setLocalEnvironmentFeedback({ kind: "rejected", diagnostic })
      } else {
        setLocalEnvironmentFeedback({ kind: "unconfirmed", patch: diff, diagnostic })
      }
    } finally {
      if (ownsSave()) {
        setLocalEnvironmentPending(undefined)
        restoreLocalEnvironmentActionFocus(ownsSave)
      }
    }
  }

  async function checkSavedLocalEnvironment(): Promise<void> {
    const feedback = localEnvironmentFeedback()
    if (!feedback || !("patch" in feedback) || localEnvironmentBusy()) return
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    const ownsCheck = () => localEnvironmentOpen() && ownsProject(authority, directory, selectionEpoch)
    setLocalEnvironmentPending("checking")
    try {
      let saved: Record<string, unknown> | undefined
      const issues = await loadConfigInfo(undefined, {
        ...currentProjectConfigRequestOptions(),
        authority,
        onAcceptedConfig: (config) => {
          saved = config
        },
      })
      if (!ownsCheck()) return
      if (!saved) {
        setLocalEnvironmentFeedback({
          kind: "checkFailed",
          patch: feedback.patch,
          diagnostic: issues.find((issue) => issue.resource === "config")?.message,
        })
      } else if (compareConfigMergePatch(saved, feedback.patch) === "matches") {
        setLocalEnvironmentDraft(configuredLocalEnvironment(saved))
        setLocalEnvironmentFeedback({ kind: "verified" })
      } else {
        setLocalEnvironmentFeedback({ kind: "different", patch: feedback.patch })
      }
    } catch (error) {
      if (ownsCheck())
        setLocalEnvironmentFeedback({ kind: "checkFailed", patch: feedback.patch, diagnostic: errorMessage(error) })
    } finally {
      if (ownsCheck()) {
        setLocalEnvironmentPending(undefined)
        restoreLocalEnvironmentActionFocus(ownsCheck)
      }
    }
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

  createEffect(() => {
    if (!branchMenuOpen()) void closeCommandMenuSurface(branchMenuOwner)
  })

  createEffect(
    on(
      () => lastVcs()?.branch,
      () => closeBranchMenu(),
      { defer: true },
    ),
  )

  onCleanup(() => {
    closeBranchMenu()
    void closeCommandMenuSurface(localMenuOwner)
    void closeCommandMenuSurface(branchMenuOwner)
  })

  function closeBranchMenu(): void {
    const current = untrack(branchMenu)
    if (!current) return
    setBranchMenu(undefined)
    current.request.abort()
  }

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

  function prewarmVcsBranches(): void {
    const directory = dir().trim()
    if (!directory || !appStore.connected || !gitMetadataFresh() || !lastVcs()?.initialized) return
    void loadVcsBranches(directory, captureApiAuthority()).catch(() => undefined)
  }

  function warmRuntimeProjections(): void {
    if (!props.anchorVisible || !appStore.connected || !dir().trim()) return
    if (!panelWarm()) setPanelWarm(true)
    prewarmVcsBranches()
  }

  async function openBranchMenu(anchor: HTMLElement): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    const ownsMenu = () => runtimePanelOpen() && appStore.connected && ownsProject(authority, directory, selectionEpoch)
    if (branchMenu()) {
      closeBranchMenu()
      return
    }
    if (!directory || !ownsMenu() || !gitMetadataFresh()) return

    setLocalMenuOpen(false)
    setBranchError("")
    const request = new AbortController()
    const ownsIntent = () => ownsMenu() && branchMenu()?.request === request
    let branches: VcsBranch[] = []
    let failure: string | undefined
    setBranchMenu({ phase: "reading", request })
    try {
      branches = await loadVcsBranches(directory, authority, request.signal)
    } catch (error) {
      if (!ownsIntent()) return
      failure = errorMessage(error)
      setBranchError(failure)
      AppLog.warn("ui", "Failed to load project branches", { directory, error: failure })
    }
    if (!ownsIntent()) return

    const branchActions = new Map<string, VcsBranch>()
    const items = failure
      ? [
          {
            id: "branch-error",
            label: failure,
            icon: "status-failed" as const,
            enabled: false,
          },
          {
            id: "branch-retry",
            label: t("common.retry"),
            icon: "refresh" as const,
          },
        ]
      : branches.length === 0
        ? [
            {
              id: "branch-empty",
              label: t("project_runtime.git_unavailable"),
              icon: "git-branch" as const,
              enabled: false,
            },
          ]
        : branches.map((branch, index) => {
            const id = `branch-${index}`
            branchActions.set(id, branch)
            return {
              id,
              label: branch.name,
              icon: "git-branch" as const,
              checked: branch.current,
              enabled: !branchSwitchBusy(),
            }
          })

    try {
      setBranchMenu({ phase: "open", request })
      await openCommandMenuSurface({
        owner: branchMenuOwner,
        anchor,
        placement: "right-start",
        variant: "compact-list",
        maxHeight: document.documentElement.clientHeight * 0.5,
        groups: [{ items }],
        onDismiss: () => {
          if (ownsIntent()) setBranchMenu(undefined)
        },
        onError: (error) => {
          if (!ownsIntent()) return
          setBranchError(errorMessage(error))
          reportError({
            id: "project-runtime-branch-menu:close",
            title: t("common.error"),
            message: errorMessage(error),
            details: formatErrorDetails(error),
          })
        },
        onAction: (itemID) => {
          if (!ownsMenu()) return
          if (itemID === "branch-retry") {
            void openBranchMenu(anchor)
            return
          }
          const branch = branchActions.get(itemID)
          if (branch) void selectBranch(branch)
        },
      })
    } catch (error) {
      if (!ownsMenu() || request.signal.aborted || (branchMenu() && !ownsIntent())) return
      if (ownsIntent()) closeBranchMenu()
      setBranchError(errorMessage(error))
    }
  }

  async function selectBranch(branch: VcsBranch): Promise<void> {
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const projectDirectory = dir().trim()
    if (!projectDirectory || !gitMetadataFresh() || branch.current || branchSwitchBusy()) return
    setBranchSwitchBusy(branch.name)
    setBranchError("")
    try {
      await switchVcsBranch(branch.name, projectDirectory, authority)
    } catch (err) {
      if (!ownsProject(authority, projectDirectory, selectionEpoch)) return
      const message = errorMessage(err)
      setBranchError(message)
      openRuntimePanel()
      AppLog.error("ui", "Failed to switch project branch", {
        branch: branch.name,
        directory: projectDirectory,
        error: message,
      })
    } finally {
      if (ownsProject(authority, projectDirectory, selectionEpoch)) setBranchSwitchBusy("")
    }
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
    setAcceptedFileCount(undefined)

    lastMetaOpenedKey = ""
    lastMetaOpenedAt = 0
    setGitBusy(false)
    setBranchSwitchBusy("")
    localEnvironmentBaseline = undefined
    setLocalEnvironmentOpen(false)
    setLocalEnvironmentPending(undefined)
    setLocalEnvironmentFeedback(undefined)
    setDeletingWorktrees(new Set<string>())
    setBulkDeleteOperationDirectory("")
    setOperationError("")
    clearWorktreeProjection()
    setLocalMenuOpen(false)
    closeBranchMenu()
    setBranchError("")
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
    branchMenuOpen,
    branchMenuReading,
    branchError,
    git,
    gitBusy,
    localEnvironmentOpen,
    localEnvironmentFormID,
    runtimePanelOpen,
    localEnvironmentName,
    setLocalEnvironmentName,
    localEnvironmentVariables,
    localEnvironmentSetupScript,
    setLocalEnvironmentSetupScript,
    localEnvironmentPending,
    localEnvironmentBusy,
    localEnvironmentFeedback,
    setLocalEnvironmentFeedback,
    localEnvironmentFinished,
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
    changeTotals,
    changedFileCount,
    hasLineChanges,
    requestSources,
    subagentRecords,
    workingSubagentCount,
    doneSubagentCount,
    recordedSubagentCount,
    subagentSummaryLabel,
    hasGoalInformation,
    browserReadSummary,
    taskInformationShortcuts,
    resourceToolShortcuts,
    hasRuntimeResourceSections,
    closeRuntimePanel,
    setRuntimePanelOpen,
    openChanges,
    editingLocalEnvironment,
    localEnvironmentActionLabel,
    openLocalEnvironmentEditor,
    closeLocalEnvironmentEditor,
    addLocalEnvironmentVariable,
    updateLocalEnvironmentVariable,
    removeLocalEnvironmentVariable,
    saveLocalEnvironment,
    checkSavedLocalEnvironment,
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
    openBranchMenu,
    refreshWorktrees,
    handleInitGit,
    removeWorktree,
    deleteAllWorktrees,
    bindings,
  }
}
