// TaskDirBar owns the project runtime controls hosted by the chat header.
// Solid components for project runtime controls hosted by the chat header.

import { Popover } from "./ui/Popover"
import {
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
  untrack,
} from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { activeSessionID, activeTaskID, boardStore, loadBoard } from "../store/board"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { appStore } from "../store/app"
import { activeDirectory, browseDirectory, openDirectory, pathRevealLabelKey } from "../services/workspace"
import {
  commitVcsChanges,
  isVcsBranchChange,
  loadMeta,
  loadVcsBranches,
  pushVcsBranch,
  streamVcsCommitMessage,
  VcsCommitMessageError,
  switchVcsBranch,
  type VcsBranch,
} from "../services/meta"
import { localeTag, t, tc } from "../utils/i18n"
import { AppLog } from "../utils/log"
import { canInitGit, initGitCurrent } from "../utils/git"
import { projectDirectoryKey } from "../utils/project-directory"
import {
  deleteProjectWorktree,
  deleteProjectWorktrees,
  loadProjectWorktrees,
  type ProjectWorktreeInfo,
} from "../services/worktree"
import { showAppDialog } from "../services/app-dialog"
import {
  changeGroupsRevisionKey,
  currentChangeGroups,
  resolveCurrentChangeGroups,
  summarizeChangeGroups,
} from "../services/diff"
import type { TaskBrowserPreviewRead } from "../services/browser-preview-target-read"
import { fileWorkbenchRevision, loadFileDirectory, selectedFileTarget } from "../services/file-workbench"
import { focusGoalSummary } from "../services/goal-summary-focus"
import { requestReviewPanel } from "../services/review-focus"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { cardTreeStore } from "../store/card-tree"
import { Icon } from "./ui/Icon"
import { ChangeLineStats } from "./DiffView"
import { Avatar } from "./Avatar"
import { DropdownMenu } from "./ui/DropdownMenu"
import { FilePart } from "./FilePart"
import { Button } from "./ui/Button"
import { RIGHT_DOCK_ENVIRONMENT_TOOL_CATALOG, rightDockPanelMeta, type RightDockPanel } from "./RightDock"
import { TaskProgressBar } from "./TaskProgressBar"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Section } from "./ui/Section"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { TextField } from "./ui/TextField"
import {
  compareConfigMergePatch,
  configDraftMergePatch,
  currentProjectConfigRequestOptions,
  patchConfig,
  projectConfigWriteEvidence,
} from "../services/config"
import { loadConfigInfo } from "../services/config-load"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { conversationAgentRecordsForSource } from "../store/conversation-agents"
import { isSubagentActivityRecord } from "../utils/subagent-presentation"
import { isAgentActivityTerminalStatus } from "../utils/agent-activity"
import { closeCommandMenuSurface, openCommandMenuSurface } from "../services/command-menu-surface"
import { occludeNativeSurfaces, revealNativeSurfaces } from "../services/native-surface-occlusion"
import { settingsStore } from "../store/settings"
import { rightDockOpen } from "../store/right-dock"
import { layoutTokenPx } from "../utils/layout-tokens"
import { currentConversationDeliveries } from "./ProjectDeliveries"

const directoryMemo = () => activeDirectory()
const WORKTREE_PROJECTION_RETRY_MS = 3_000
const RUNTIME_PANEL_IDLE_WARM_DELAY_MS = 220
const RUNTIME_PROJECTION_FRESH_MS = 5_000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// VCS (Version Control System) metadata projected by GET /vcs into boardStore.
interface ProjectVcsInfo {
  initialized?: boolean
  branch?: string
  commit?: string
  clean?: boolean
  dirty?: boolean
  staged?: number
  modified?: number
  untracked?: number
  conflicts?: number
  ahead?: number
  behind?: number
  hasRemote: boolean
}

type ProjectVcsTone = "neutral" | "good" | "warn" | "bad"

interface ProjectRuntimeToolShortcut {
  id: RightDockPanel
  label: string
  summary: string
  resource: boolean
}

type ProjectRuntimeFileInformation =
  | { status: "loaded"; directory: string; count: number }
  | { status: "failed"; directory: string; error: string }

interface ProjectRuntimeStatusPanelProps {
  anchorVisible: boolean
  onOpenRightDockPanel: (panel: RightDockPanel) => void
  taskBrowserPreview: TaskBrowserPreviewRead
  onOpenSubagentConversation: (sessionID: string) => void
  onOpenRightDockAddMenu: () => void
  trailingAction: JSX.Element
}

interface LocalEnvironmentVariableDraft {
  id: number
  key: string
  value: string
}

interface LocalEnvironmentConfig {
  name?: string
  variables?: Record<string, string>
  setup_script?: string
}

type LocalEnvironmentFeedback =
  | { kind: "nameRequired" | "keyRequired" | "verified" }
  | { kind: "duplicate"; key: string }
  | { kind: "rejected" | "committed"; diagnostic: string }
  | { kind: "unconfirmed" | "different" | "checkFailed"; patch: Record<string, unknown>; diagnostic?: string }

function localEnvironmentFeedbackMessage(feedback: LocalEnvironmentFeedback): string {
  switch (feedback.kind) {
    case "nameRequired": return t("project_runtime.local_environment_name_required")
    case "keyRequired": return t("project_runtime.local_environment_key_required")
    case "duplicate": return t("project_runtime.local_environment_duplicate_key", { key: feedback.key })
    case "rejected": return t("project_runtime.local_environment_save_failed")
    case "committed": return t("project_runtime.local_environment_saved_apply_failed")
    case "unconfirmed": return t("project_runtime.local_environment_save_unconfirmed")
    case "different": return t("project_runtime.local_environment_saved_values_different")
    case "checkFailed": return t("project_runtime.local_environment_saved_values_check_failed")
    case "verified": return t("project_runtime.local_environment_saved_values_verified")
  }
}

function localEnvironmentFeedbackTone(feedback: LocalEnvironmentFeedback): "success" | "warning" | "error" {
  if (feedback.kind === "verified") return "success"
  return feedback.kind === "committed" || "patch" in feedback ? "warning" : "error"
}

function projectVcsInfo(): ProjectVcsInfo | null {
  return appStore.connected && boardStore.vcsDirectory === directoryMemo()
    && boardStore.metadataAuthorityRevision === captureApiAuthority().revision
    ? (boardStore.vcs as ProjectVcsInfo | null)
    : null
}

function vcsToneFor(value: ProjectVcsInfo | null): ProjectVcsTone {
  if (!value) return "neutral"
  if (!value.initialized) return "neutral"
  if ((value.conflicts ?? 0) > 0) return "bad"
  if (value.dirty) return "warn"
  return "good"
}

function vcsArrowsFor(value: ProjectVcsInfo | null): string {
  if (!value?.initialized) return ""
  const ahead = value.ahead ?? 0
  const behind = value.behind ?? 0
  if (ahead === 0 && behind === 0) return ""
  return `${ahead > 0 ? `↑${ahead}` : ""}${behind > 0 ? `↓${behind}` : ""}`
}

export function ProjectRuntimeStatusPanel(props: ProjectRuntimeStatusPanelProps) {
  const dir = createMemo(directoryMemo)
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
  const [gitBusy, setGitBusy] = createSignal(false)
  const [gitActionOpen, setGitActionOpen] = createSignal(false)
  const [gitActionBranch, setGitActionBranch] = createSignal<string | null>()
  const [pendingFileMetadata, setPendingFileMetadata] = createSignal<{
    directory: string
    authority: ApiAuthority
    selectionEpoch: number
    directoryEpoch: number
  }>()
  const [commitMessage, setCommitMessage] = createSignal("")
  const [streamedCommitMessage, setStreamedCommitMessage] = createSignal<string>()
  const commitMessageGenerating = () => streamedCommitMessage() !== undefined
  const [commitMessageGenerationError, setCommitMessageGenerationError] = createSignal<Error>()
  const [gitActionError, setGitActionError] = createSignal("")
  const [gitActionNotice, setGitActionNotice] = createSignal("")
  const [localEnvironmentOpen, setLocalEnvironmentOpen] = createSignal(false)
  const localEnvironmentFormID = `project-runtime-local-environment-${createUniqueId()}`
  let localEnvironmentNameInput: HTMLInputElement | undefined
  let localEnvironmentCheckControl: HTMLButtonElement | undefined
  let localEnvironmentPrimaryControl: HTMLButtonElement | undefined
  const runtimePanelOpen = createMemo(
    () => props.anchorVisible && panelOpen() && !gitActionOpen() && !localEnvironmentOpen(),
  )
  const deliveryCount = createMemo(() => (runtimePanelOpen() ? currentConversationDeliveries().length : 0))
  const showingGitMetadata = () => runtimePanelOpen() || gitActionOpen()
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
  let commitMessageStream: ReturnType<typeof streamVcsCommitMessage> | undefined
  let commitMessageRevision = 0
  const [worktrees, setWorktrees] = createSignal<ProjectWorktreeInfo[]>([])
  const [worktreeDirectory, setWorktreeDirectory] = createSignal("")
  const [worktreeRead, setWorktreeRead] = createSignal<{ loading: boolean; failure?: { cause: unknown } }>({ loading: false })
  let worktreeRefreshButton: HTMLButtonElement | undefined
  let worktreeReadFeedback: HTMLDivElement | undefined
  const [operationError, setOperationError] = createSignal("")
  const [deletingWorktrees, setDeletingWorktrees] = createSignal(new Set<string>())
  const [bulkDeleteOperationDirectory, setBulkDeleteOperationDirectory] = createSignal("")
  let worktreeProjectionRetryTimer: ReturnType<typeof setTimeout> | undefined
  let worktreeProjectionGeneration = 0
  let lastWorktreeLoadedAt = 0
  let lastMetaOpenedKey = ""
  let lastMetaOpenedAt = 0
  let warmBranchesCache:
    | {
        key: string
        branches: VcsBranch[]
      }
    | undefined
  let warmBranchesInFlightKey = ""
  const [acceptedFileCount, setAcceptedFileCount] = createSignal<{
    key: string
    count: number
  }>()
  const pendingWorktreeRefresh = new Set<string>()
  const visibleWorktrees = createMemo(() => worktrees().filter((item) => item.status !== "primary"))
  const removableWorktrees = createMemo(() => visibleWorktrees().filter((item) => item.removable))
  const bulkDeleteBusy = createMemo(() => bulkDeleteBusyFor(worktreeDirectory()))
  const metadataCurrent = () => boardStore.vcsDirectory === dir() &&
    boardStore.metadataAuthorityRevision === captureApiAuthority().revision
  const pathReadFailure = () => metadataCurrent() ? boardStore.pathError : null
  const gitReadFailure = () => metadataCurrent() ? boardStore.vcsError : null
  const metadataBusy = () => metadataCurrent() && (boardStore.pathLoading || boardStore.vcsLoading)
  const lastVcs = createMemo(projectVcsInfo)
  const vcs = createMemo(() => gitReadFailure() ? null : lastVcs())
  const gitMetadataFresh = () => !!vcs() && !boardStore.vcsLoading
  const gitActionBranchChanged = () => {
    const expected = gitActionBranch()
    const current = lastVcs()
    return expected !== undefined && !!current && expected !== (current.branch ?? null)
  }
  const gitActionReady = () => gitMetadataFresh() && gitActionBranch() !== undefined && !gitActionBranchChanged()
  const canCommitGit = () => gitActionReady() && vcs()?.dirty === true &&
    !commitMessageGenerating() && !gitBusy() && !!commitMessage().trim()
  const canDeleteAll = createMemo(() => gitMetadataFresh() && removableWorktrees().length > 0 && !bulkDeleteBusy())
  const canReadWorktrees = createMemo(() => appStore.connected && !!dir().trim() && lastVcs()?.initialized === true)
  const metadataRefreshLabel = () => t(metadataBusy() ? "common.loading" :
    pathReadFailure() || gitReadFailure() ? "project_runtime.retry_metadata" : "project_runtime.refresh_metadata")
  const worktreeRefreshLabel = () =>
    t(worktreeRead().loading ? "worktree.loading" : worktreeRead().failure ? "worktree.retry" : "worktree.refresh")
  const gitTone = createMemo(() => vcsToneFor(vcs()))
  const gitArrows = createMemo(() => vcsArrowsFor(lastVcs()))
  const gitStatusLabel = createMemo(() => {
    if (!appStore.connected) return t("project_runtime.disconnected")
    const value = lastVcs()
    if (!value) return t(metadataCurrent() && boardStore.vcsLoading ? "common.loading" : "project_runtime.git_unavailable")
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
      .map(([key, count]) => t(String(key), { count }))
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
    () => subagentRecords().filter(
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
    () => subagentRecords().find(
      (record) => record.status !== "unobserved" && !isAgentActivityTerminalStatus(record.status),
    ) ?? subagentRecords().at(-1),
  )
  const subagentSummaryLabel = createMemo(() => {
    const counts = [
      t("project_runtime.subagents_working", { count: workingSubagentCount() }),
      t("project_runtime.subagents_done", { count: doneSubagentCount() }),
    ]
    if (recordedSubagentCount()) {
      counts.push(t("project_runtime.subagents_recorded", { count: recordedSubagentCount() }))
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
        summary: `${passedRequirements}/${requirements.length}`,
        resource: false,
      })
    }
    if (goals.length > 0) {
      shortcuts.push({
        id: "goals",
        label: t("task_scope.goals"),
        summary: `${passedGoals}/${goals.length}`,
        resource: false,
      })
    }
    return shortcuts
  })
  const browserCanInspect = createMemo(() => {
    if (!runtimePanelOpen()) return false
    const read = props.taskBrowserPreview
    const scope = read.scope()
    return !!scope && scope.taskID === activeTaskID() && scope.directory === dir().trim() &&
      (read.loading() || !!read.failure() || !!read.target()?.url?.trim())
  })
  const browserReadSummary = () => props.taskBrowserPreview.loading()
    ? t("common.loading")
    : props.taskBrowserPreview.retryable() ? t("browser_preview.target_read_status") : ""
  const fileScopeKey = (authority: ApiAuthority, selectionEpoch: number, directory: string) =>
    `${authority.revision}:${selectionEpoch}:${directory}`
  const fileInformationScope = createMemo(() => {
    const directory = dir().trim()
    if (!appStore.connected || (!runtimePanelOpen() && !panelWarm()) || !directory) return undefined
    return {
      directory,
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
        const items = await loadFileDirectory("", { directory: scope.directory, authority: scope.authority })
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
  const resourceToolInformation = createMemo(
    () =>
      !runtimePanelOpen()
        ? new Set<RightDockPanel>()
        : new Set<RightDockPanel>([
            ...taskScopeShortcuts().map((shortcut) => shortcut.id),
            ...(deliveryCount() > 0 ? (["deliveries"] as const) : []),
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
      return taskScope ?? {
        id: meta.id,
        label: t(meta.labelKey),
        summary: meta.id === "deliveries" ? deliveryCount().toLocaleString(localeTag()) : "",
        resource: true,
      }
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
    return value && typeof value === "object" && !Array.isArray(value) ? value as LocalEnvironmentConfig : undefined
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
    setLocalEnvironmentVariables(reconcile(
      Object.entries(environment?.variables ?? {}).map(([key, value]) => ({
        id: ++localEnvironmentVariableID,
        key,
        value,
      })),
    ))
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
    setLocalEnvironmentVariables(localEnvironmentVariables.length, { id: ++localEnvironmentVariableID, key: "", value: "" })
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
      await patchConfig(diff, { ...currentProjectConfigRequestOptions(), authority })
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
        onAcceptedConfig: (config) => { saved = config },
      })
      if (!ownsCheck()) return
      if (!saved) {
        setLocalEnvironmentFeedback({ kind: "checkFailed", patch: feedback.patch, diagnostic: issues.find((issue) => issue.resource === "config")?.message })
      } else if (compareConfigMergePatch(saved, feedback.patch) === "matches") {
        setLocalEnvironmentDraft(configuredLocalEnvironment(saved))
        setLocalEnvironmentFeedback({ kind: "verified" })
      } else {
        setLocalEnvironmentFeedback({ kind: "different", patch: feedback.patch })
      }
    } catch (error) {
      if (ownsCheck()) setLocalEnvironmentFeedback({ kind: "checkFailed", patch: feedback.patch, diagnostic: errorMessage(error) })
    } finally {
      if (ownsCheck()) {
        setLocalEnvironmentPending(undefined)
        restoreLocalEnvironmentActionFocus(ownsCheck)
      }
    }
  }

  function disposeCommitMessageStream(): void {
    const stream = commitMessageStream
    commitMessageStream = undefined
    setStreamedCommitMessage(undefined)
    stream?.close("consumer-dispose")
  }

  function generateCommitMessage(): void {
    if (!gitActionReady() || !vcs()?.dirty || gitBusy() || commitMessageGenerating()) return
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    setStreamedCommitMessage("")
    setCommitMessageGenerationError(undefined)
    let stream: ReturnType<typeof streamVcsCommitMessage>
    const ownsStream = () => ownsProject(authority, directory, selectionEpoch) && commitMessageStream === stream
    stream = streamVcsCommitMessage({
      authority,
      taskID: activeTaskID().trim() || undefined,
      sessionID: activeSessionID().trim() || undefined,
      onDelta: (delta) => {
        if (ownsStream()) setStreamedCommitMessage((current) => (current ?? "") + delta)
      },
      onDone: (message) => {
        if (!ownsStream()) return
        commitMessageStream = undefined
        batch(() => {
          setCommitMessage(message)
          setStreamedCommitMessage(undefined)
        })
      },
      onError: (error) => {
        if (!ownsStream()) return
        commitMessageStream = undefined
        batch(() => {
          setStreamedCommitMessage(undefined)
          setCommitMessageGenerationError(error)
        })
      },
    })
    commitMessageStream = stream
  }

  function toggleGitAction(): void {
    const nextOpen = !gitActionOpen()
    if (nextOpen && !gitMetadataFresh()) return
    setGitActionOpen(nextOpen)
    setGitActionError("")
    setGitActionNotice("")
    setCommitMessageGenerationError(undefined)
    if (nextOpen) {
      closeRuntimePanel()
      if (!commitMessage()) {
        setGitActionBranch(vcs()?.branch ?? null)
        generateCommitMessage()
      }
    }
    if (!nextOpen) disposeCommitMessageStream()
  }

  function closeGitAction(): void {
    setGitActionOpen(false)
    disposeCommitMessageStream()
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

  function confirmCurrentGitBranch(): void {
    if (!gitMetadataFresh() || gitBusy()) return
    setGitActionBranch(vcs()?.branch ?? null)
    setGitActionError("")
    setCommitMessageGenerationError(undefined)
    focusGitAction()
  }

  async function showGitActionFailure(
    error: unknown,
    directory: string,
    authority: ApiAuthority,
    ownsPresentation: () => boolean,
  ): Promise<void> {
    if (!ownsPresentation()) return
    if (!isVcsBranchChange(error)) {
      setGitActionError(t("project_runtime.git_action_failed", { error: errorMessage(error) }))
      return
    }
    setGitActionError(t("project_runtime.git_branch_changed_retry"))
    await loadMeta(directory, authority).catch(() => undefined)
    if (ownsPresentation() && gitActionBranchChanged()) setGitActionError("")
  }

  async function commitChanges(pushAfterCommit: boolean): Promise<void> {
    const message = commitMessage().trim()
    const directory = dir().trim()
    const expectedBranch = gitActionBranch()
    if (!directory || expectedBranch === undefined || !canCommitGit()) return
    const submittedMessageRevision = commitMessageRevision
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const operationID = ++gitOperationID
    const ownsPresentation = () => gitOperationID === operationID && ownsProject(authority, directory, selectionEpoch)
    setGitBusy(true)
    setGitActionError("")
    setGitActionNotice("")
    try {
      const result = await commitVcsChanges(message, directory, expectedBranch, authority)
      const committedBranch = expectedBranch ?? result.info.branch ?? null
      if (ownsPresentation()) {
        setGitActionNotice(t("project_runtime.commit_success", { commit: result.commit }))
        if (commitMessageRevision === submittedMessageRevision) setCommitMessage("")
        setGitActionBranch(committedBranch)
      }
      if (pushAfterCommit) {
        await pushVcsBranch(directory, committedBranch, authority)
        if (ownsPresentation()) {
          setGitActionNotice(t("project_runtime.commit_push_success", { commit: result.commit }))
        }
      }
    } catch (error) {
      await showGitActionFailure(error, directory, authority, ownsPresentation)
    } finally {
      if (ownsPresentation()) setGitBusy(false)
    }
  }

  async function pushChanges(): Promise<void> {
    const directory = dir().trim()
    const expectedBranch = gitActionBranch()
    if (!directory || expectedBranch === undefined || !gitActionReady() || gitBusy()) return
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const operationID = ++gitOperationID
    const ownsPresentation = () => gitOperationID === operationID && ownsProject(authority, directory, selectionEpoch)
    setGitBusy(true)
    setGitActionError("")
    setGitActionNotice("")
    try {
      await pushVcsBranch(directory, expectedBranch, authority)
      if (ownsPresentation()) setGitActionNotice(t("project_runtime.push_success"))
    } catch (error) {
      await showGitActionFailure(error, directory, authority, ownsPresentation)
    } finally {
      if (ownsPresentation()) setGitBusy(false)
    }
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

  createEffect(on(() => lastVcs()?.branch, () => closeBranchMenu(), { defer: true }))

  createEffect(() => {
    if (gitActionBranchChanged()) untrack(disposeCommitMessageStream)
  })

  onCleanup(() => {
    disposeCommitMessageStream()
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

  function warmBranchCacheKey(authority: ApiAuthority, selectionEpoch: number, directory: string): string | undefined {
    const current = lastVcs()
    if (!current?.initialized || !current.commit) return undefined
    return `${authority.revision}:${selectionEpoch}:${directory}:${current.branch ?? ""}:${current.commit}`
  }

  function prewarmVcsBranches(): void {
    const directory = dir().trim()
    if (!directory || !appStore.connected || !gitMetadataFresh()) return
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const key = warmBranchCacheKey(authority, selectionEpoch, directory)
    if (!key || warmBranchesCache?.key === key || warmBranchesInFlightKey === key) return
    warmBranchesInFlightKey = key
    void loadVcsBranches(directory, authority)
      .then((branches) => {
        if (ownsProject(authority, directory, selectionEpoch) && warmBranchCacheKey(authority, selectionEpoch, directory) === key) {
          warmBranchesCache = { key, branches }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (warmBranchesInFlightKey === key) warmBranchesInFlightKey = ""
      })
  }

  function warmRuntimeProjections(): void {
    if (!props.anchorVisible || !appStore.connected || !dir().trim()) return
    if (!panelWarm()) setPanelWarm(true)
    prewarmVcsBranches()
  }

  async function openBranchMenu(anchor: HTMLElement, forceReload = false): Promise<void> {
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
    const cacheKey = !forceReload ? warmBranchCacheKey(authority, selectionEpoch, directory) : undefined
    let branches: VcsBranch[] = []
    let failure: string | undefined
    if (cacheKey && warmBranchesCache?.key === cacheKey) {
      branches = warmBranchesCache.branches
    } else {
      setBranchMenu({ phase: "reading", request })
      try {
        branches = await loadVcsBranches(directory, authority, request.signal)
        const latestKey = warmBranchCacheKey(authority, selectionEpoch, directory)
        if (latestKey && ownsIntent()) warmBranchesCache = { key: latestKey, branches }
      } catch (error) {
        if (!ownsIntent()) return
        failure = errorMessage(error)
        setBranchError(failure)
        AppLog.warn("ui", "Failed to load project branches", { directory, error: failure })
      }
      if (!ownsIntent()) return
    }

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
            void openBranchMenu(anchor, true)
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
    return projectDirectoryKey(directory) === key ||
      items.some((item) => item.status === "primary" && projectDirectoryKey(item.directory) === key)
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
      if (refresh && runtimePanelOpen() && ownsWorktreeProjection(requestGeneration, projectDirectory, authority, selectionEpoch)) {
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
    if (!gitMetadataFresh() || !item.removable || deletingWorktrees().has(item.directory) || bulkDeleteBusyFor(projectDirectory)) return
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
    setDeleting([item.directory], true)
    setOperationError("")
    try {
      try {
        await deleteProjectWorktree(projectDirectory, item.directory, authority)
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        setWorktrees((current) => current.filter((candidate) => candidate.directory !== item.directory))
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
    if (!gitMetadataFresh() || !targets.length || !projectDirectory || bulkDeleteBusyFor(projectDirectory)) return
    const confirmed = await showAppDialog({
      title: t("worktree.delete_all"),
      message: t("worktree.delete_all_confirm", { count: targets.length }),
      cancel: true,
      okLabel: t("common.delete"),
      okTone: "danger",
    })
    if (!confirmed.confirmed) return
    if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch) || !gitMetadataFresh()) return
    const directories = targets.map((item) => item.directory)
    setBulkDeleteOperationDirectory(projectDirectory)
    setDeleting(directories, true)
    setOperationError("")
    try {
      try {
        await deleteProjectWorktrees(projectDirectory, directories, authority)
      } catch (err) {
        if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
        let message = errorMessage(err)
        try {
          await syncWorktrees({ requireFresh: true, authority, selectionEpoch })
        } catch (syncErr) {
          if (!ownsWorktreeOperation(projectDirectory, authority, selectionEpoch)) return
          const syncMessage = errorMessage(syncErr)
          message = `${message}; ${syncMessage}`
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
        setWorktrees((current) => current.filter((candidate) => !directories.includes(candidate.directory)))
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
    const connected = appStore.connected
    captureApiAuthority()
    boardStore.selectEpoch
    dir()
    gitOperationID += 1
    setPanelWarm(false)
    setAcceptedFileCount(undefined)
    warmBranchesCache = undefined
    warmBranchesInFlightKey = ""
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
    disposeCommitMessageStream()
    setGitActionOpen(false)
    setGitActionBranch(undefined)
    setCommitMessage("")
    setCommitMessageGenerationError(undefined)
    setGitActionError("")
    setGitActionNotice("")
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

  onCleanup(subscribeWorkLedgerChanges((event) => {
    if (event.type === "work-ledger.connected" || (event.type === "work-ledger.changed" && event.sourceType === "project.updated")) {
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
    if (!directory || projectDirectoryKey(directory) !== projectDirectoryKey(event.directory) ||
      lastVcs()?.initialized === false) return
    setPendingFileMetadata({
      directory,
      authority: captureApiAuthority(),
      selectionEpoch: boardStore.selectEpoch,
      directoryEpoch: settingsStore.directoryEpoch,
    })
  }))

  createEffect(() => {
    const request = pendingFileMetadata()
    if (!request) return
    if (!showingGitMetadata() || !appStore.connected || request.directoryEpoch !== settingsStore.directoryEpoch ||
      !ownsProject(request.authority, request.directory, request.selectionEpoch)) {
      setPendingFileMetadata(undefined)
      return
    }
    if (metadataBusy() || gitBusy()) return
    setPendingFileMetadata(undefined)
    untrack(() => void loadMeta(request.directory, request.authority).catch(() => undefined))
  })

  const ActionsMenu = () => {
    const [open, setOpen] = createSignal(false)
    const owner = "project-runtime-actions"
    let generation = 0
    const handleError = (error: unknown) => {
      reportError({
        id: owner,
        title: t("common.error"),
        message: errorMessage(error),
        details: formatErrorDetails(error),
      })
    }
    async function changeOpen(next: boolean): Promise<void> {
      const authority = captureApiAuthority()
      const selectionEpoch = boardStore.selectEpoch
      const current = ++generation
      try {
        if (!next) {
          setOpen(false)
          await revealNativeSurfaces(owner)
          return
        }
        setLocalMenuOpen(false)
        closeBranchMenu()
        await occludeNativeSurfaces(owner)
        if (generation === current && ownsAuthority(authority) && boardStore.selectEpoch === selectionEpoch)
          setOpen(true)
      } catch (error) {
        if (generation === current && ownsAuthority(authority) && boardStore.selectEpoch === selectionEpoch)
          handleError(error)
      }
    }
    onCleanup(() => {
      generation++
      void revealNativeSurfaces(owner).catch((error) => {
        AppLog.warn("ui", "Failed to release project runtime menu surface", { error: errorMessage(error) })
      })
    })
    createEffect(() => {
      dir()
      captureApiAuthority()
      boardStore.selectEpoch
      void changeOpen(false)
    })
    return (
      <DropdownMenu.Root
        open={open()}
        onOpenChange={(next) => void changeOpen(next)}
        placement="left-start"
        getAnchorRect={() => panelShell.getBoundingClientRect()}
        gutter={12}
        fitViewport
      >
        <DropdownMenu.Trigger
          as={Button}
          type="button"
          variant="ghost"
          size="icon"
          tone="neutral"
          class="project-runtime-panel-trailing-control"
          data-ui="project-runtime-actions"
          title={t("common.more")}
          aria-label={`${projectName()}: ${t("common.more")}`}
        >
          <Icon name="more-horizontal" size="medium" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="project-runtime-actions-menu">
            <DropdownMenu.Item as="button" type="button" onSelect={openLocalEnvironmentEditor}>
              <Icon name={editingLocalEnvironment() ? "edit" : "plus"} />
              {localEnvironmentActionLabel()}
            </DropdownMenu.Item>
            <DropdownMenu.Item as="button" type="button" onSelect={() => void browseDirectory()}>
              <Icon name="folder" />
              {t("cwd.browse")}
            </DropdownMenu.Item>
            <DropdownMenu.Item as="button" type="button" onSelect={openRightDockAddMenu}>
              <Icon name="plus" />
              {t("right_dock.add")}
            </DropdownMenu.Item>
            <Show when={vcs()?.initialized}>
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                as="button"
                type="button"
                disabled={!gitMetadataFresh()}
                onSelect={toggleGitAction}
              >
                <Icon name="git-compare" />
                {t(vcs()?.hasRemote ? "project_runtime.commit_or_push" : "project_runtime.commit")}
              </DropdownMenu.Item>
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    )
  }

  const PanelShell = () => (
    <div ref={panelShell} class="project-runtime-panel-shell">
      <div class="project-runtime-panel-head">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          tone="neutral"
          class="project-runtime-panel-disclosure"
          data-chrome="text-disclosure"
          data-ui="project-runtime-panel-disclosure"
          aria-expanded={panelExpanded()}
          aria-controls="projectRuntimeExpandedBody"
          title={dir()}
          onClick={() => setPanelExpanded((value) => !value)}
        >
          <span class="project-runtime-panel-title-group">
            <span class="project-runtime-panel-title oc-section-heading">{projectName()}</span>
            <Icon name={panelExpanded() ? "chevron-up" : "chevron"} size="compact" aria-hidden="true" />
          </span>
        </Button>
        <Show when={!panelExpanded() && changedFileCount() > 0}>
          <span class="project-runtime-change-totals project-runtime-collapsed-totals">
            <Show when={hasLineChanges()} fallback={<span>{tc("files.changed", changedFileCount())}</span>}>
              <ChangeLineStats additions={changeTotals().additions} deletions={changeTotals().deletions} aggregate />
            </Show>
          </span>
        </Show>
        <ActionsMenu />
      </div>
      <Show when={panelExpanded()}>
        <div class="project-runtime-expanded-body" id="projectRuntimeExpandedBody">
          <Show when={changedFileCount() > 0}>
            <div class="project-runtime-menu-region">
              <Button
                type="button"
                variant="ghost"
                size="md"
                tone="neutral"
                class="project-runtime-info-row project-runtime-info-action"
                data-ui="project-runtime-changes"
                onClick={openChanges}
              >
                <Icon name="files" size="medium" />
                <span>{t("project_runtime.recorded_changes")}</span>
                <span class="project-runtime-change-totals">
                  <Show when={hasLineChanges()} fallback={<span>{tc("files.changed", changedFileCount())}</span>}>
                    <ChangeLineStats additions={changeTotals().additions} deletions={changeTotals().deletions} aggregate />
                  </Show>
                </span>
              </Button>
            </div>
          </Show>
          <div
            class="project-runtime-environment-body project-runtime-menu-region"
            data-ui="project-runtime-environment-details"
          >
            <div class="project-runtime-project-row">
              <Show
                when={lastVcs()?.initialized}
                fallback={
                  <div class="project-runtime-info-row" data-ui="project-runtime-git-uninitialized">
                    <Icon name="git-branch" size="medium" />
                    <span>{gitStatusLabel()}</span>
                    <Show when={vcs()?.initialized === false && canInitGit()}>
                      <Button
                        type="button"
                        variant="outline"
                        size="mini"
                        tone="accent"
                        data-ui="project-init-git"
                        data-busy={gitBusy() ? "true" : "false"}
                        disabled={gitBusy()}
                        onClick={(event) => void handleInitGit(event)}
                      >
                        <span>{gitBusy() ? t("common.loading") : t("git.init")}</span>
                      </Button>
                    </Show>
                  </div>
                }
              >
                <Button
                  ref={branchMenuAnchor}
                  type="button"
                  variant="ghost"
                  size="md"
                  tone="neutral"
                  class="project-runtime-info-action project-runtime-control-trigger project-runtime-branch-trigger"
                  data-ui="project-runtime-branch"
                  data-expanded={branchMenuOpen() ? "" : undefined}
                  title={`${branchLabel()} · ${gitStatusLabel()}`}
                  aria-label={`${t("chat.git.branch")}: ${branchLabel()}${branchMenuReading() ? ` · ${t("common.loading")}` : ""}`}
                  disabled={!appStore.connected || !lastVcs()?.commit}
                  aria-disabled={!gitMetadataFresh() || undefined}
                  aria-haspopup="menu"
                  aria-expanded={branchMenuOpen()}
                  aria-busy={branchMenuReading() || undefined}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape" || event.isComposing || !branchMenuReading()) return
                    event.preventDefault()
                    event.stopPropagation()
                    closeBranchMenu()
                  }}
                  onClick={() => void openBranchMenu(branchMenuAnchor)}
                >
                  <span class="project-runtime-info-value project-runtime-branch-value">{branchLabel()}</span>
                  <Icon class="project-runtime-info-caret" name="chevron" />
                  <Show when={branchMenuReading()}>
                    <span class="project-runtime-branch-progress" aria-hidden="true">{t("common.loading")}</span>
                  </Show>
                </Button>
              </Show>
              <Button
                ref={localMenuAnchor}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="project-runtime-local-control"
                data-ui="project-runtime-local"
                title={dir()}
                aria-label={`${t("project_runtime.local")}: ${dir()}`}
                aria-haspopup="menu"
                aria-expanded={localMenuOpen()}
                onClick={() => void openLocalMenu(localMenuAnchor)}
              >
                <Icon name="more-horizontal" size="medium" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="project-runtime-local-control"
                data-ui="project-runtime-meta-refresh"
                data-busy={metadataBusy() ? "true" : "false"}
                title={metadataRefreshLabel()}
                aria-label={metadataRefreshLabel()}
                aria-busy={metadataBusy() || undefined}
                aria-disabled={metadataBusy() || !appStore.connected || !dir() || undefined}
                onClick={() => {
                  if (!metadataBusy() && appStore.connected && dir()) void loadMeta(dir()).catch(() => undefined)
                }}
              >
                <Icon name="refresh" size="medium" />
              </Button>
            </div>
            <Show when={lastVcs()?.initialized && (repositoryCounts() || gitArrows() || gitReadFailure())}>
              <div class="project-runtime-repository-status" data-tone={gitTone()}>
                <span>{gitStatusLabel()}</span>
                <Show when={repositoryCounts()}>
                  <span>{repositoryCounts()}</span>
                </Show>
                <Show when={gitArrows()}>
                  <span>{gitArrows()}</span>
                </Show>
              </div>
            </Show>
            <Show when={pathReadFailure()}>
              {(failure) => (
                <Feedback class="project-runtime-meta-feedback" tone="error" details={formatErrorDetails(failure().cause)}>
                  {t("project_runtime.path_read_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={gitReadFailure()}>
              {(failure) => (
                <Feedback class="project-runtime-meta-feedback" tone="error" details={formatErrorDetails(failure().cause)}>
                  {t("project_runtime.git_read_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={branchError() && !branchMenuOpen()}>
              <div
                class="project-runtime-operation-error"
                data-ui="project-runtime-branch-operation-error"
                role="alert"
              >
                <Icon name="status-failed" />
                <span>{branchError()}</span>
              </div>
            </Show>
            <Show when={operationError()}>
              <div class="project-runtime-operation-error" data-ui="project-worktree-operation-error" role="status">
                <Icon name="status-failed" />
                <span>{operationError()}</span>
              </div>
            </Show>
          </div>
          <Show when={subagentRecords().length > 0}>
            <section
              class="project-runtime-subagent-section project-runtime-menu-region"
              aria-labelledby="projectRuntimeSubagentsTitle"
              data-ui="project-runtime-subagents"
            >
              <div
                id="projectRuntimeSubagentsTitle"
                class="project-runtime-menu-region-head project-runtime-subagent-head oc-section-heading"
              >
                {t("project_runtime.subagents")}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                class="project-runtime-subagent-summary"
                data-ui="project-runtime-subagent-summary"
                aria-label={subagentSummaryLabel()}
                onClick={openSubagentSummary}
              >
                <span class="project-runtime-subagent-avatars" aria-hidden="true">
                  <For each={subagentRecords()}>
                    {(record) => (
                      <span class="project-runtime-subagent-avatar">
                        <Avatar role="assistant" status={record.status} />
                      </span>
                    )}
                  </For>
                </span>
                <span class="project-runtime-subagent-counts">
                  <Show when={workingSubagentCount() > 0}>
                    <span class="project-runtime-subagent-working">
                      {t("project_runtime.subagents_working", { count: workingSubagentCount() })}
                    </span>
                  </Show>
                  <Show when={doneSubagentCount() > 0}>
                    <span class="project-runtime-subagent-done">
                      {t("project_runtime.subagents_done", { count: doneSubagentCount() })}
                    </span>
                  </Show>
                  <Show when={recordedSubagentCount() > 0}>
                    <span class="project-runtime-subagent-done">
                      {t("project_runtime.subagents_recorded", { count: recordedSubagentCount() })}
                    </span>
                  </Show>
                </span>
                <Icon class="project-runtime-subagent-chevron" name="chevron" size="compact" />
              </Button>
            </section>
          </Show>
          <Show when={requestSources().length > 0}>
            <div class="project-runtime-source-section project-runtime-menu-region">
              <div class="project-runtime-menu-region-head project-runtime-source-head oc-section-heading">
                <span>{t("project_runtime.sources")}</span>
              </div>
              <div class="project-runtime-source-list project-runtime-bounded-list" data-runtime-list="sources">
                <For each={requestSources()}>
                  {(part) => (
                    <div class="project-runtime-source-row" title={part.filename || part.url || ""}>
                      <div class="project-runtime-source-thumb">
                        <FilePart part={part} />
                      </div>
                      <span>{part.filename || part.url || ""}</span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </Show>
          <Show when={hasRuntimeResourceSections()}>
            <div class="project-runtime-resource-sections project-runtime-menu-region">
              <Show when={hasGoalInformation()}>
                <TaskProgressBar
                  onOpenGoals={() => {
                    props.onOpenRightDockPanel("goals")
                    closeRuntimePanel()
                  }}
                  onOpenGoal={openGoalSummary}
                />
              </Show>
              <For each={taskInformationShortcuts()}>
                {(shortcut) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    class="project-runtime-category-link"
                    data-ui={`project-runtime-category-${shortcut.id}`}
                    onClick={() => openRuntimeShortcut(shortcut)}
                  >
                    <span class="project-runtime-panel-title oc-section-heading">{shortcut.label}</span>
                    <span class="project-runtime-category-summary">{shortcut.summary}</span>
                    <Icon name="chevron" size="compact" aria-hidden="true" />
                  </Button>
                )}
              </For>
              <Show when={canReadWorktrees()}>
                <Section
                  title={t("project_runtime.category_workspace")}
                  indicatorPosition="end"
                  class="project-runtime-category"
                  data-ui="project-runtime-category-workspace"
                  defaultOpen
                >
                  <section class="project-worktree-section" aria-labelledby="projectWorktreeSectionTitle">
                    <div class="project-worktree-head project-runtime-section-title-row">
                      <Icon name="git-branch" size="compact" aria-hidden="true" />
                      <span id="projectWorktreeSectionTitle" class="project-runtime-section-title oc-section-heading">
                        {t("worktree.title")}
                      </span>
                      <div class="project-worktree-head-actions">
                        <Button
                          ref={worktreeRefreshButton}
                          type="button"
                          variant="ghost"
                          size="icon"
                          tone="neutral"
                          data-chrome="icon-action"
                          data-ui="project-worktree-refresh"
                          data-busy={worktreeRead().loading ? "true" : "false"}
                          aria-disabled={worktreeRead().loading || bulkDeleteBusy() || undefined}
                          aria-busy={worktreeRead().loading || undefined}
                          title={worktreeRefreshLabel()}
                          aria-label={worktreeRefreshLabel()}
                          onClick={refreshWorktrees}
                        >
                          <Icon name="refresh" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          tone="danger"
                          data-chrome="icon-action"
                          data-ui="project-worktree-delete-all"
                          data-busy={bulkDeleteBusy() ? "true" : "false"}
                          disabled={!canDeleteAll()}
                          title={bulkDeleteBusy() ? t("common.loading") : t("worktree.delete_all")}
                          aria-label={bulkDeleteBusy() ? t("common.loading") : t("worktree.delete_all")}
                          onClick={(event) => void deleteAllWorktrees(event)}
                        >
                          <Icon name={bulkDeleteBusy() ? "refresh" : "delete"} />
                        </Button>
                      </div>
                    </div>
                    <Show when={worktreeRead().failure}>
                      {(failure) => (
                        <Feedback
                          ref={worktreeReadFeedback}
                          tone="error"
                          data-ui="project-worktree-load-error"
                          details={formatErrorDetails(failure().cause)}
                        >
                          {t("worktree.read_failed")}
                          <Show when={visibleWorktrees().length > 0}>
                            <p>{t("worktree.last_confirmed")}</p>
                          </Show>
                        </Feedback>
                      )}
                    </Show>
                    <Show when={!worktreeRead().failure && visibleWorktrees().length === 0}>
                      <p class="empty-hint" role="status">
                        {t(worktreeDirectory() === dir().trim() ? "worktree.empty" : "worktree.loading")}
                      </p>
                    </Show>
                    <div class="project-worktree-list project-runtime-bounded-list" data-runtime-list="worktrees">
                      <For each={visibleWorktrees()}>
                        {(item) => (
                          <div class="project-worktree-row" data-status={item.status}>
                            <Button
                              type="button"
                              variant="ghost"
                              size="mini"
                              tone="neutral"
                              class="project-worktree-item"
                              aria-busy={deletingWorktrees().has(item.directory) ? "true" : "false"}
                              title={item.directory}
                              onClick={() => void openDirectory(item.directory)}
                            >
                              <Icon name="git-branch" aria-hidden="true" />
                              <span class="project-worktree-name" title={item.directory}>
                                {item.branch}
                              </span>
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              tone="danger"
                              data-chrome="icon-action"
                              data-ui="project-worktree-remove"
                              data-busy={deletingWorktrees().has(item.directory) ? "true" : "false"}
                              title={
                                deletingWorktrees().has(item.directory) ? t("common.loading") : t("worktree.delete")
                              }
                              aria-label={
                                deletingWorktrees().has(item.directory) ? t("common.loading") : t("worktree.delete")
                              }
                              disabled={!gitMetadataFresh() || !item.removable || deletingWorktrees().has(item.directory) || bulkDeleteBusy()}
                              onClick={(event) => void removeWorktree(item, event)}
                            >
                              <Icon
                                name={deletingWorktrees().has(item.directory) ? "refresh" : "close"}
                                size="compact"
                              />
                            </Button>
                          </div>
                        )}
                      </For>
                    </div>
                  </section>
                </Section>
              </Show>
              <Show when={resourceToolShortcuts().length > 0}>
                <Section
                  title={t("project_runtime.category_tools")}
                  indicatorPosition="end"
                  class="project-runtime-category"
                  data-ui="project-runtime-category-tools"
                  defaultOpen
                >
                  <nav
                    class="project-runtime-tool-shortcuts project-runtime-bounded-list"
                    data-runtime-list="tools"
                    aria-label={t("project_runtime.category_tools")}
                  >
                    <For each={resourceToolShortcuts()}>
                      {(shortcut) => (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          tone="neutral"
                          class="project-runtime-tool-shortcut project-runtime-section-title-row oc-navigation-row"
                          data-ui={`project-runtime-tool-${shortcut.id}`}
                          data-resource=""
                          onClick={() => openRuntimeShortcut(shortcut)}
                        >
                          <Icon name={rightDockPanelMeta(shortcut.id).icon} size="compact" />
                          <span class="project-runtime-tool-shortcut-label project-runtime-section-title oc-section-heading">
                            {shortcut.label}
                          </span>
                          <span class="project-runtime-tool-shortcut-summary">
                            {shortcut.id === "browser" ? browserReadSummary() : shortcut.summary}
                          </span>
                        </Button>
                      )}
                    </For>
                  </nav>
                </Section>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )

  return (
    <>
      <span class="project-runtime-trigger-anchor">
        <Popover.Root
          open={runtimePanelOpen()}
          onOpenChange={setRuntimePanelOpen}
          placement="bottom-end"
          gutter={8}
          shift={-environmentAnchorShift()}
          fitViewport
        >
          <Popover.Trigger
            as={Button}
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="chat-header-toolbar-toggle"
            data-ui="project-runtime-status-dropdown"
            ref={(element) => { runtimePanelTrigger = element }}
            data-vcs-tone={gitTone()}
            data-expanded={runtimePanelOpen() ? "" : undefined}
            title={triggerTitle()}
            aria-label={triggerTitle()}
            aria-haspopup="dialog"
            aria-controls="projectRuntimeStatusPanel"
            aria-expanded={runtimePanelOpen()}
            onPointerEnter={warmRuntimeProjections}
            onFocus={warmRuntimeProjections}
          >
            <Icon name="runtime-environment" size="medium" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              class="project-runtime-status-panel"
              id="projectRuntimeStatusPanel"
              data-expanded={String(panelExpanded())}
              aria-label={triggerTitle()}
            >
              <PanelShell />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        {props.trailingAction}
      </span>
      <Dialog
        id="projectRuntimeLocalEnvironmentDialog"
        open={localEnvironmentOpen()}
        title={localEnvironmentActionLabel()}
        overlayClass="project-runtime-local-environment-dialog-overlay"
        formClass="project-runtime-local-environment-dialog-form"
        draggable={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          localEnvironmentNameInput?.focus()
        }}
        returnFocusTarget={() => props.anchorVisible ? runtimePanelTrigger : undefined}
        onClose={() => closeLocalEnvironmentEditor()}
        footer={
          <>
            <Show when={localEnvironmentFeedback()} keyed>
              {(feedback) => (
                <Feedback
                  tone={localEnvironmentFeedbackTone(feedback)}
                  data-ui="project-runtime-local-environment-feedback"
                  details={"diagnostic" in feedback ? feedback.diagnostic : undefined}
                  actions={"patch" in feedback ? (
                    <Button type="button" variant="outline" size="sm" tone="neutral" disabled={localEnvironmentBusy()}
                      ref={(element) => { localEnvironmentCheckControl = element }}
                      onClick={() => void checkSavedLocalEnvironment()}>
                      {t(localEnvironmentPending() === "checking"
                        ? "project_runtime.local_environment_checking_saved_values"
                        : "project_runtime.local_environment_check_saved_values")}
                    </Button>
                  ) : undefined}
                >
                  {localEnvironmentFeedbackMessage(feedback)}
                </Feedback>
              )}
            </Show>
            <Show when={!localEnvironmentFinished()}>
              <Button
                type="button"
                variant="outline"
                size="md"
                tone="neutral"
                disabled={localEnvironmentBusy()}
                onClick={closeLocalEnvironmentEditor}
              >
                {t("common.cancel")}
              </Button>
            </Show>
            <Button
              type={localEnvironmentFinished() ? "button" : "submit"}
              form={localEnvironmentFormID}
              variant="solid"
              size="md"
              tone="accent"
              data-ui="project-runtime-local-environment-save"
              ref={(element) => { localEnvironmentPrimaryControl = element }}
              disabled={localEnvironmentBusy()}
              onClick={(event) => {
                if (!localEnvironmentFinished()) return
                event.preventDefault()
                closeLocalEnvironmentEditor()
              }}
            >
              {t(localEnvironmentFinished() ? "common.close" : localEnvironmentPending() === "saving" ? "common.saving" : "common.save")}
            </Button>
          </>
        }
      >
        <form
          id={localEnvironmentFormID}
          class="project-runtime-local-environment-dialog"
          data-ui="project-runtime-local-environment-dialog"
          onSubmit={(event) => {
            event.preventDefault()
            void saveLocalEnvironment()
          }}
        >
          <p class="project-runtime-local-environment-description">
            {t("project_runtime.local_environment_description")}
          </p>
          <TextField.Root as="label">
            <TextField.Label>{t("project_runtime.local_environment_name")}</TextField.Label>
            <TextField.Input
              data-ui="project-runtime-local-environment-name"
              ref={(element) => { localEnvironmentNameInput = element }}
              value={localEnvironmentName()}
              placeholder={t("project_runtime.local_environment_default_name")}
              disabled={localEnvironmentBusy()}
              onInput={(event) => {
                setLocalEnvironmentName(event.currentTarget.value)
                setLocalEnvironmentFeedback(undefined)
              }}
            />
          </TextField.Root>
          <div class="project-runtime-local-environment-variable-section">
            <div class="project-runtime-local-environment-variable-head">
              <span class="oc-section-heading">{t("project_runtime.local_environment_variables")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="project-runtime-local-environment-add-variable"
                disabled={localEnvironmentBusy()}
                onClick={addLocalEnvironmentVariable}
              >
                <Icon name="plus" size="compact" />
                <span>{t("project_runtime.local_environment_add_variable")}</span>
              </Button>
            </div>
            <Show
              when={localEnvironmentVariables.length > 0}
              fallback={
                <div class="project-runtime-local-environment-empty">
                  {t("project_runtime.local_environment_variables_empty")}
                </div>
              }
            >
              <div class="project-runtime-local-environment-variable-list">
                <For each={localEnvironmentVariables}>
                  {(variable) => (
                    <div class="project-runtime-local-environment-variable-row">
                      <TextField.Root as="label">
                        <TextField.Label>{t("project_runtime.local_environment_key")}</TextField.Label>
                        <TextField.Input
                          data-ui="project-runtime-local-environment-key"
                          value={variable.key}
                          disabled={localEnvironmentBusy()}
                          onInput={(event) =>
                            updateLocalEnvironmentVariable(variable.id, "key", event.currentTarget.value)
                          }
                        />
                      </TextField.Root>
                      <TextField.Root as="label">
                        <TextField.Label>{t("project_runtime.local_environment_value")}</TextField.Label>
                        <TextField.Input
                          data-ui="project-runtime-local-environment-value"
                          value={variable.value}
                          disabled={localEnvironmentBusy()}
                          onInput={(event) =>
                            updateLocalEnvironmentVariable(variable.id, "value", event.currentTarget.value)
                          }
                        />
                      </TextField.Root>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        tone="danger"
                        data-ui="project-runtime-local-environment-remove-variable"
                        title={t("project_runtime.local_environment_remove_variable")}
                        aria-label={t("project_runtime.local_environment_remove_variable")}
                        disabled={localEnvironmentBusy()}
                        onClick={() => removeLocalEnvironmentVariable(variable.id)}
                      >
                        <Icon name="delete" size="compact" />
                      </Button>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <TextField.Root as="label" variant="multiline">
            <TextField.Label>{t("project_runtime.local_environment_setup_script")}</TextField.Label>
            <TextField.TextArea
              data-ui="project-runtime-local-environment-setup-script"
              rows={5}
              value={localEnvironmentSetupScript()}
              disabled={localEnvironmentBusy()}
              onInput={(event) => {
                setLocalEnvironmentSetupScript(event.currentTarget.value)
                setLocalEnvironmentFeedback(undefined)
              }}
            />
            <TextField.Description>{t("project_runtime.local_environment_setup_script_hint")}</TextField.Description>
          </TextField.Root>
        </form>
      </Dialog>
      <Dialog
        id="projectRuntimeGitDialog"
        open={gitActionOpen()}
        title={
          <span class="project-runtime-git-dialog-title">
            <Icon name="git-branch" size="medium" />
            <span>{gitActionBranch() || t("project_runtime.local")}</span>
          </span>
        }
        headerActions={
          <>
            <Show when={vcs()?.dirty}>
              <Button
                type="button"
                variant="outline"
                size="icon"
                tone="neutral"
                data-ui="project-runtime-regenerate-commit-message"
                data-busy={commitMessageGenerating() ? "true" : "false"}
                disabled={!gitActionReady() || gitBusy()}
                aria-disabled={commitMessageGenerating() || undefined}
                title={t("project_runtime.commit_message_regenerate")}
                aria-label={t("project_runtime.commit_message_regenerate")}
                onClick={generateCommitMessage}
              >
                <Icon name={commitMessageGenerating() ? "loading" : "refresh"} />
              </Button>
            </Show>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="project-runtime-git-dialog-close"
              title={t("common.close")}
              aria-label={t("common.close")}
              onClick={() => closeGitAction()}
            >
              <Icon name="close" />
            </Button>
          </>
        }
        overlayClass="project-runtime-git-dialog-overlay"
        formClass="project-runtime-git-dialog-form"
        draggable={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          focusGitAction()
        }}
        onClose={() => closeGitAction()}
      >
        <div class="project-runtime-git-dialog-body" data-ui="project-runtime-git-dialog">
          <Show when={gitActionBranchChanged()}>
            <Feedback
              tone="warning"
              actions={
                <Button type="button" variant="outline" size="sm" tone="neutral" disabled={!gitMetadataFresh() || gitBusy()}
                  onClick={confirmCurrentGitBranch}>
                  {t("project_runtime.git_use_current_branch", { branch: branchLabel() })}
                </Button>
              }
            >
              {t("project_runtime.git_branch_changed", { branch: branchLabel() })}
            </Feedback>
          </Show>
          <Show when={vcs()?.dirty || commitMessage() || commitMessageGenerating()}>
            <AutoGrowTextarea
              class="project-runtime-commit-message"
              data-ui="project-runtime-commit-message"
              value={streamedCommitMessage() || commitMessage()}
              placeholder={
                commitMessageGenerating()
                  ? t("project_runtime.commit_message_generating")
                  : t("project_runtime.commit_message_placeholder")
              }
              aria-label={t("project_runtime.commit_message")}
              readOnly={commitMessageGenerating()}
              onInput={(event) => {
                commitMessageRevision += 1
                setCommitMessage(event.currentTarget.value)
                setCommitMessageGenerationError(undefined)
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey)) return
                event.preventDefault()
                void commitChanges(false)
              }}
            />
          </Show>
          <div class="project-runtime-git-dialog-actions">
            <Show when={vcs()?.dirty}>
              <Button
                type="button"
                variant="ghost"
                size="md"
                tone="neutral"
                class="project-runtime-git-dialog-action"
                data-ui="project-runtime-commit"
                disabled={!canCommitGit()}
                onClick={() => void commitChanges(false)}
              >
                <Icon name="git-compare" size="medium" />
                <span>{gitBusy() ? t("common.loading") : t("project_runtime.commit")}</span>
                <kbd>Ctrl+Enter</kbd>
              </Button>
              <Show when={vcs()?.hasRemote}>
                <Button
                  type="button"
                  variant="ghost"
                  size="md"
                  tone="neutral"
                  class="project-runtime-git-dialog-action"
                  data-ui="project-runtime-commit-and-push"
                  disabled={!canCommitGit()}
                  onClick={() => void commitChanges(true)}
                >
                  <Icon name="upload" size="medium" />
                  <span>{gitBusy() ? t("common.loading") : t("project_runtime.commit_and_push")}</span>
                </Button>
              </Show>
            </Show>
            <Show when={vcs()?.hasRemote && Boolean(vcs()?.commit)}>
              <Button
                type="button"
                variant="ghost"
                size="md"
                tone="neutral"
                class="project-runtime-git-dialog-action"
                data-ui="project-runtime-push"
                disabled={!gitActionReady() || gitBusy()}
                onClick={() => void pushChanges()}
              >
                <Icon name="upload" size="medium" />
                <span>{gitBusy() ? t("common.loading") : t("project_runtime.push")}</span>
              </Button>
            </Show>
          </div>
          <Show when={gitMetadataFresh() && !vcs()?.dirty && (vcs()?.ahead ?? 0) === 0 && !gitActionNotice()}>
            <div class="project-runtime-git-empty">
              {t(vcs()?.hasRemote ? "project_runtime.nothing_to_commit_or_push" : "project_runtime.nothing_to_commit")}
            </div>
          </Show>
          <Show when={gitActionNotice()}>
            <div class="project-runtime-git-notice" role="status">
              <Icon name="check" size="compact" />
              <span>{gitActionNotice()}</span>
            </div>
          </Show>
          <Show when={commitMessageGenerationError()} keyed>
            {(error) => {
              const noModel = error instanceof VcsCommitMessageError && error.code === "model_not_configured"
              const messageKey = noModel
                ? (commitMessage() ? "project_runtime.commit_message_model_required_retained" : "project_runtime.commit_message_model_required")
                : error instanceof VcsCommitMessageError
                  ? "project_runtime.commit_message_generation_failed"
                  : "project_runtime.commit_message_failed"
              return (
                <Feedback tone={noModel ? "info" : "warning"} details={noModel ? undefined : formatErrorDetails(error)}>
                  {t(messageKey, { error: error.message })}
                </Feedback>
              )
            }}
          </Show>
          <Show when={gitActionError()}>
            <div class="project-runtime-operation-error" role="alert">
              <Icon name="status-failed" />
              <span>{gitActionError()}</span>
            </div>
          </Show>
        </div>
      </Dialog>
    </>
  )
}

export function ProjectRuntimeToolbarActions(props: ProjectRuntimeStatusPanelProps) {
  return (
    <div class="project-runtime-toolbar-actions" data-ui="project-runtime-toolbar-actions">
      <ProjectRuntimeStatusPanel {...props} />
    </div>
  )
}
