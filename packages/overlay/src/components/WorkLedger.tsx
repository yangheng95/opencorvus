import { createRowPages } from "./DeliveryRows"
import { Tooltip } from "./ui/Tooltip"
import { createTooltipInputPriority, type TooltipInputPriority } from "./ui/createTooltipInputPriority"
import { WorkOutcomeBadge } from "./WorkOutcomeBadge"
import { DropdownMenu } from "./ui/DropdownMenu"
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
  untrack,
  type Accessor,
  type ComponentProps,
  type JSX,
} from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { WorkLedgerOrganization, WorkLedgerSort } from "@opencorvus-ai/transport-protocol"
import {
  loadWorkLedger,
  setWorkLedgerItemPinned,
  setWorkLedgerRuntimeRows,
  retireWorkLedgerProjection,
  setWorkLedgerProjectPinned,
  workLedgerActionFailureText,
  workLedgerArchiveLabel,
  workLedgerConversationOrdinals,
  workLedgerConversationTitle,
  workLedgerPresentationLabel,
  workLedgerPresentationStatus,
  workLedgerProject,
  workLedgerRenameLabel,
  workLedgerTaskCanStop,
  type WorkLedgerChatRow,
  type ConversationStopTarget,
  conversationStopTarget,
  ownsConversationStop,
  type WorkLedgerCursor,
  type WorkLedgerItemRow,
  type WorkLedgerMissionRow,
  type WorkLedgerMissionTaskRow,
  type WorkLedgerProjectRow,
  type WorkLedgerRow,
  type WorkLedgerTaskRow,
} from "../services/work-ledger"
import {
  isWorkLedgerRowUnread,
  markWorkLedgerRowSeen,
  syncWorkLedgerUnreadBaseline,
} from "../services/work-ledger-unread"
import { openConfigDialog } from "../services/config-dialog-control"
import { dialogStore } from "../store/dialog"
import { showAppDialog, type AppDialogOpenOptions } from "../services/app-dialog"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import {
  ApiAuthorityChangedError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "../services/api"
import { appStore } from "../store/app"
import { activeProjectDirectory } from "../services/project-directory"
import { cancelMissionBoardLoad, missionBoardStore, reloadMissionBoard } from "../services/mission-board"
import { MISSION_BOARD_LANES, missionBoardCounts } from "../services/mission"
import { getHostTransport } from "../services/host-transport-runtime"
import { browseDirectory } from "../services/workspace"
import { composerDraftText, workspaceComposerDraftKey } from "../services/composer-draft"
import { createPersistedSelectionOwner } from "../services/persisted-selection-owner"
import type { PersistedOverlaySettings } from "../services/persisted-overlay-settings"
import { saveSettings, settingsStore, setSettingsStore } from "../store/settings"
import { detailStamp, relativeTime } from "../utils/time"
import { useNowTick } from "../services/clock"
import { t } from "../utils/i18n"
import {
  conversationExperienceDescription,
  conversationExperienceIcon,
  conversationExperienceLabel,
} from "../services/conversation-experience"
import {
  isImplicitProjectDirectory,
  projectDirectoryHints,
  projectDirectoryKey,
  projectDirectoryLabel,
  projectLedgerDisplayName,
  projectNameWithDirectoryHint,
} from "../utils/project-directory"
import { Icon, type IconName } from "./ui/Icon"
import { canForkChatInWorktree, type SessionForkIsolation } from "../services/session-fork"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { SidebarEvolution } from "./SidebarEvolution"
import { LedgerList } from "./LedgerList"
import { ProgressiveList } from "./ui/ProgressiveList"
import { LedgerRowMainButton } from "./LedgerRowMainButton"
import { createProjectLedgerGroupCollapseState, ProjectLedgerGroup, type ProjectLedgerGroupProps } from "./ProjectLedgerGroup"
import { useTaskRowActionsKeyboard } from "./useTaskRowActionsKeyboard"
import { useDisclosure } from "../solid/disclosure"

const WORK_LEDGER_PAGE_SIZE = 80
const PROJECTION_REFRESH_DELAY_MS = 120

type WorkLedgerGroup = {
  renderKey: string
  directory: string
  latest: number
  project?: RenderWorkLedgerProjectRow
  items: RenderWorkLedgerTopLevelItemRow[]
}

type RenderKey = { renderKey: string }
type RenderWorkLedgerProjectRow = WorkLedgerProjectRow & RenderKey
type RenderWorkLedgerTaskRow = WorkLedgerTaskRow & RenderKey
type RenderWorkLedgerMissionTaskRow = WorkLedgerMissionTaskRow & RenderKey
type RenderWorkLedgerMissionRow = Omit<WorkLedgerMissionRow, "tasks"> &
  RenderKey & {
    tasks: RenderWorkLedgerMissionTaskRow[]
  }
type RenderWorkLedgerChatRow = WorkLedgerChatRow & RenderKey
type RenderWorkLedgerTopLevelItemRow = RenderWorkLedgerMissionRow | RenderWorkLedgerTaskRow | RenderWorkLedgerChatRow
type RenderWorkLedgerRow = RenderWorkLedgerProjectRow | RenderWorkLedgerTopLevelItemRow

export interface WorkLedgerProps {
  onOpenConversations: () => void
  primarySurface: "conversation" | "mission-board"
  selectedTaskID?: string
  selectedSessionID?: string
  refreshToken?: number
  missionBoardRefreshToken: number
  onOpenMissionBoard: () => void | Promise<void>
  onSelectMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onSelectTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onSelectChat: (row: WorkLedgerChatRow) => void | Promise<void>
  onAbortMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onDownloadMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onRenameMission: (row: WorkLedgerMissionRow, presentation?: WorkLedgerRenamePresentation) => void | Promise<void>
  onArchiveMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onCancelTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onDownloadTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onRenameTask: (row: WorkLedgerTaskRow, presentation?: WorkLedgerRenamePresentation) => void | Promise<void>
  onArchiveTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onCreateGlobalChat: () => void | Promise<void>
  onCreateChat: (directory: string) => void | Promise<void>
  onOpenProjectDirectory?: (directory: string) => void | Promise<void>
  onRenameProject: NonNullable<ProjectLedgerGroupProps["onRenameProject"]>
  onPromoteProject: NonNullable<ProjectLedgerGroupProps["onPromoteProject"]>
  onStartMulticaImport: (directory: string) => void | Promise<void>
  onDeleteProject: NonNullable<ProjectLedgerGroupProps["onDeleteProject"]>
  onSelectProject: (directory: string) => void | Promise<void>
  onStopChat: (target: ConversationStopTarget) => void | Promise<void>
  onForkChat?: (row: WorkLedgerChatRow, isolation: SessionForkIsolation) => void | Promise<void>
  onRenameChat: (row: WorkLedgerChatRow, presentation?: WorkLedgerRenamePresentation) => void | Promise<void>
  onArchiveChat: (row: WorkLedgerChatRow) => void | Promise<void>
}

function ledgerRowKey(row: WorkLedgerRow): string {
  return `${row.kind}:${row.id}`
}

function renderWorkLedgerRow(row: WorkLedgerRow): RenderWorkLedgerRow {
  const renderKey = ledgerRowKey(row)
  if (row.kind !== "mission") return { ...row, renderKey } as RenderWorkLedgerRow
  return {
    ...row,
    renderKey,
    tasks: row.tasks.map((task) => ({ ...task, renderKey: rowKey(task) })),
  }
}

function rowKey(row: Pick<WorkLedgerItemRow, "kind" | "id">): string {
  return `${row.kind}:${row.id}`
}

function rowTitle(row: WorkLedgerItemRow): string {
  return row.title || row.id
}

function rowDirectory(row: WorkLedgerRow): string {
  if (row.kind === "chat" && row.projectDirectory) return row.projectDirectory
  return row.directory || ""
}

function projectDisplayName(group: { directory: string; project?: Pick<WorkLedgerProjectRow, "title"> }): string {
  return projectLedgerDisplayName({
    directory: group.directory,
    customName: group.project?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project_row"),
  })
}

function workLedgerGroupItemCount(group: WorkLedgerGroup): number {
  return group.items.reduce((count, row) => count + 1 + (row.kind === "mission" ? row.tasks.length : 0), 0)
}

const WORK_LEDGER_PRIORITY_ORDER: Record<WorkLedgerTaskRow["priority"], number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
}

function ledgerItemPriority(row: RenderWorkLedgerTopLevelItemRow): number {
  if (row.kind === "chat") return WORK_LEDGER_PRIORITY_ORDER.normal
  if (row.kind === "task") return WORK_LEDGER_PRIORITY_ORDER[row.priority]
  if (row.tasks.length === 0) return WORK_LEDGER_PRIORITY_ORDER.normal
  return row.tasks.reduce(
    (priority, task) => Math.min(priority, WORK_LEDGER_PRIORITY_ORDER[task.priority]),
    WORK_LEDGER_PRIORITY_ORDER.low,
  )
}

function compareLedgerItems(
  a: RenderWorkLedgerTopLevelItemRow,
  b: RenderWorkLedgerTopLevelItemRow,
  sort: WorkLedgerSort,
): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (sort === "priority") {
    const priority = ledgerItemPriority(a) - ledgerItemPriority(b)
    if (priority !== 0) return priority
  }
  if (sort === "manual") {
    return a.created - b.created || rowKey(a).localeCompare(rowKey(b))
  }
  return b.updated - a.updated || rowKey(b).localeCompare(rowKey(a))
}

function groupPriority(group: WorkLedgerGroup): number {
  return group.items.reduce(
    (priority, row) => Math.min(priority, ledgerItemPriority(row)),
    WORK_LEDGER_PRIORITY_ORDER.low,
  )
}

function compareLedgerGroups(a: WorkLedgerGroup, b: WorkLedgerGroup, sort: WorkLedgerSort): number {
  const aPinned = a.project?.pinned === true
  const bPinned = b.project?.pinned === true
  if (aPinned !== bPinned) return aPinned ? -1 : 1
  if (sort === "priority") {
    const priority = groupPriority(a) - groupPriority(b)
    if (priority !== 0) return priority
  }
  if (sort === "manual") {
    const aCreated = a.project?.created ?? Math.min(...a.items.map((row) => row.created), Number.MAX_SAFE_INTEGER)
    const bCreated = b.project?.created ?? Math.min(...b.items.map((row) => row.created), Number.MAX_SAFE_INTEGER)
    return aCreated - bCreated || a.directory.localeCompare(b.directory)
  }
  return b.latest - a.latest || a.directory.localeCompare(b.directory)
}

function kindIcon(row: WorkLedgerItemRow): IconName {
  if (row.kind === "mission") return "mission"
  if (row.kind === "chat") return conversationExperienceIcon(row.experience)
  return "tasks"
}

function projectGroupControl(region: HTMLElement | null | undefined, directory: string): HTMLElement | null {
  const key = projectDirectoryKey(directory)
  const group = Array.from(region?.querySelectorAll<HTMLElement>(".project-group[data-project-directory]") ?? [])
    .find((element) => projectDirectoryKey(element.dataset.projectDirectory ?? "") === key)
  return group?.querySelector<HTMLElement>('[data-ui="project-group-select"]') ?? null
}

function workLedgerRowControl(region: HTMLElement | null | undefined, key: string): HTMLElement | null {
  const row = Array.from(region?.querySelectorAll<HTMLElement>('[data-ui="work-ledger-row"]') ?? [])
    .find((element) => element.dataset.rowKey === key)
  return row?.querySelector<HTMLElement>(".work-row-main") ?? null
}

function focusLedgerControl(target: HTMLElement | null): boolean {
  if (
    !target?.isConnected ||
    target.matches(":disabled") ||
    target.getClientRects().length === 0 ||
    target.closest('[hidden], [inert], [aria-hidden="true"]')
  ) return false
  target.focus()
  return target.ownerDocument.activeElement === target
}

function kindLabel(row: WorkLedgerItemRow): string {
  if (row.kind === "mission") return t("work_ledger.kind.mission")
  if (row.kind === "chat") return conversationExperienceLabel(row.experience)
  return t("work_ledger.kind.task")
}

function kindDescription(row: WorkLedgerItemRow): string {
  if (row.kind === "mission") return t("work_ledger.kind_description.mission")
  if (row.kind === "chat") return conversationExperienceDescription(row.experience)
  return t("work_ledger.kind_description.task")
}

function pendingInteractionCount(row: WorkLedgerItemRow): number {
  return row.kind === "chat" ? 0 : row.pendingInteractions
}

function taskCancellationPending(row: WorkLedgerTaskRow): boolean {
  return row.cancellationStatus === "cancelling"
}

function missionHasVisibleStoppableTask(row: WorkLedgerMissionRow): boolean {
  return row.tasks.some(workLedgerTaskCanStop)
}

function WorkLedgerKindMark(props: { row: WorkLedgerItemRow; tooltipInput: TooltipInputPriority }) {
  const label = () => kindLabel(props.row)
  const description = () => kindDescription(props.row)
  return (
    <Tooltip.Root triggerOnFocusOnly={props.tooltipInput.focusOnly()} openDelay={0} closeDelay={0} placement="right" gutter={6}>
      <Tooltip.Trigger
        as="span"
        class="work-row-kind-mark"
        data-ui="work-row-kind-mark"
        data-kind={props.row.kind}
        data-experience={props.row.kind === "chat" ? props.row.experience : undefined}
        aria-label={description()}
        onPointerEnter={props.tooltipInput.trackPointer}
      >
        <Icon name={kindIcon(props.row)} />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.ExplainerContent
          class="card-meta-tooltip"
          data-ui="work-row-kind-tooltip"
          heading={label()}
          description={description()}
        />
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

function isSettingsSidebarControl(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("#configSidebar")
}

function WorkLedgerNavigationAction(props: {
  "data-ui": string
  icon: IconName
  label: string
  description: string
  trailing?: JSX.Element
  tooltipDetail?: JSX.Element
  disabled?: boolean
  active?: boolean
  onClick: () => void
}) {
  const [hintOpen, setHintOpen] = createSignal(false)
  const [hintSuppressed, setHintSuppressed] = createSignal(false)
  let suppressNextFocus = false

  createEffect(() => {
    if (!hintOpen()) return
    const onFocusIn = (event: FocusEvent) => {
      if (isSettingsSidebarControl(event.target)) setHintOpen(false)
    }
    document.addEventListener("focusin", onFocusIn, true)
    onCleanup(() => document.removeEventListener("focusin", onFocusIn, true))
  })

  return (
    <Tooltip.Root
      open={hintOpen() && !hintSuppressed()}
      disabled={hintSuppressed()}
      onOpenChange={(open) =>
        setHintOpen(open && !hintSuppressed() && !suppressNextFocus && !isSettingsSidebarControl(document.activeElement))
      }
      openDelay={450}
      closeDelay={60}
      placement="right"
      gutter={10}
      fitViewport
    >
      <Tooltip.Trigger
        as={Button}
        type="button"
        variant="ghost"
        size="sm"
        tone="neutral"
        class="sidebar-codex-action oc-navigation-row"
        data-ui={props["data-ui"]}
        data-active={props.active ? "true" : undefined}
        aria-current={props.active ? "page" : undefined}
        aria-label={props.label}
        disabled={props.disabled}
        onPointerMove={() => {
          if (!suppressNextFocus && !hintSuppressed()) return
          suppressNextFocus = false
          setHintSuppressed(false)
        }}
        onPointerDown={() => {
          suppressNextFocus = true
          setHintSuppressed(true)
          setHintOpen(false)
        }}
        onPointerLeave={() => {
          setHintSuppressed(false)
        }}
        onFocus={() => {
          if (!suppressNextFocus) return
          suppressNextFocus = false
          setHintSuppressed(true)
          setHintOpen(false)
        }}
        onBlur={() => {
          if (!suppressNextFocus) setHintSuppressed(false)
          setHintOpen(false)
        }}
        onClick={() => {
          suppressNextFocus = true
          setHintSuppressed(true)
          setHintOpen(false)
          props.onClick()
        }}
      >
        <Icon name={props.icon} size="medium" />
        <span class="sidebar-codex-action-label">{props.label}</span>
        <Show when={props.trailing}>
          <span class="sidebar-codex-action-trailing">{props.trailing}</span>
        </Show>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.ExplainerContent
          class="work-ledger-navigation-tooltip"
          data-ui={`${props["data-ui"]}-tooltip`}
          heading={props.label}
          description={props.description}
          detail={props.tooltipDetail}
        />
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

function WorkLedgerMenuButtonItem(props: ComponentProps<typeof DropdownMenu.Item>) {
  return <DropdownMenu.Item {...props} as="button" />
}

export type WorkLedgerRenamePresentation = Pick<AppDialogOpenOptions, "openingGuard" | "returnFocusTarget">

function WorkLedgerSummaryHeadline(props: { title: string; timestamp: number }) {
  const now = useNowTick()
  const relative = createMemo(() => {
    const value = relativeTime(props.timestamp, now())
    return value === detailStamp(props.timestamp) ? "" : value
  })
  return (
    <Show when={props.title || relative()}>
      <div class="work-row-summary-tooltip__headline">
        <Show when={props.title}>
          <strong>{props.title}</strong>
        </Show>
        <Show when={relative()}>
          {(value) => <time dateTime={new Date(props.timestamp).toISOString()} data-ui="work-row-summary-time-relative">{value()}</time>}
        </Show>
      </div>
    </Show>
  )
}

function WorkLedgerRowView(props: {
  row: WorkLedgerItemRow
  tooltipInput: TooltipInputPriority
  conversationOrdinal?: number
  selected: boolean
  isSelected?: (row: WorkLedgerItemRow) => boolean
  onSelect: (row: WorkLedgerItemRow) => void
  onAfterAction: () => void
  onAbortMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onDownloadMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onRenameMission: WorkLedgerProps["onRenameMission"]
  onArchiveMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onCancelTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onDownloadTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onRenameTask: WorkLedgerProps["onRenameTask"]
  onArchiveTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onStopChat: (target: ConversationStopTarget) => void | Promise<void>
  onForkChat?: WorkLedgerProps["onForkChat"]
  onRenameChat: WorkLedgerProps["onRenameChat"]
  onArchiveChat: (row: WorkLedgerChatRow) => void | Promise<void>
}) {
  const [busy, setBusy] = createSignal(false)
  const row = () => props.row
  const hasLocalDraft = createMemo(() => {
    const current = row()
    return current.kind === "chat" && composerDraftText(workspaceComposerDraftKey("", current.sessionID, "")).trim().length > 0
  })
  const presentationTitle = () => workLedgerConversationTitle(row(), props.conversationOrdinal)
  const tooltipTitle = () => props.conversationOrdinal === undefined ? row().title.trim() : presentationTitle()
  const actionsLabel = () => props.conversationOrdinal === undefined
    ? t("work_ledger.action.more")
    : t("work_ledger.action.more_for", { title: presentationTitle() })
  const tooltipFolderName = () => {
    const directory = row().directory.trim()
    return directory ? projectDirectoryLabel(directory, "").name.trim() : ""
  }
  const tooltipMissionRequest = () => {
    const current = row()
    return current.kind === "mission" ? current.pendingPromptText : undefined
  }
  const chatForkInfo = () => {
    const current = row()
    return current.kind === "chat" ? current.fork : undefined
  }
  const tooltipForkSourceLabel = () => {
    const fork = chatForkInfo()
    if (!fork) return ""
    return fork.sourceTitle?.trim() || fork.sourceSessionID.slice(0, 12)
  }
  const tooltipTime = createMemo(() => {
    const current = row()
    const isTask = current.kind === "task"
    const timestamp = isTask ? current.started : current.created
    return {
      timestamp: Number.isFinite(timestamp) && timestamp > 0 ? timestamp : 0,
      label: isTask ? "work_ledger.tooltip.started" : "work_ledger.tooltip.created",
    }
  })
  const tooltipTimeDetail = () => detailStamp(tooltipTime().timestamp)
  const tooltipDateTime = () => new Date(tooltipTime().timestamp).toISOString()
  const hasTooltipSummary = () =>
    Boolean(
      tooltipTitle() ||
        tooltipFolderName() ||
        tooltipTime().timestamp ||
        tooltipMissionRequest() ||
        chatForkInfo(),
    )
  const missionChildren = () => {
    const item = row()
    return item.kind === "mission" ? item.tasks : []
  }
  const selectedChildIndex = createMemo(() => missionChildren().findIndex(task => props.isSelected?.(task)))
  const [missionFocused, setMissionFocused] = createSignal(false)
  const missionTaskCount = () => missionChildren().length
  const hasMissionTasks = () => missionTaskCount() > 0
  const [pointerWithinMission, setPointerWithinMission] = createSignal(false)
  const hasSelectedMissionTask = () => selectedChildIndex() >= 0
  const showChildren = () => hasMissionTasks() && (hasSelectedMissionTask() || pointerWithinMission() || missionFocused())
  const childPages = createRowPages(() => showChildren() ? missionChildren() : [], selectedChildIndex)
  const rowLoading = () => workLedgerPresentationStatus(row()) === "active"
  const turnUnread = () => !rowLoading() && isWorkLedgerRowUnread(row())
  const cancellationPending = () => row().kind === "task" && taskCancellationPending(row() as WorkLedgerTaskRow)

  const canStop = () => {
    const current = row()
    if (current.kind === "mission") return current.interruptible && !missionHasVisibleStoppableTask(current)
    if (current.kind === "task") return workLedgerTaskCanStop(current)
    return !!conversationStopTarget(current)
  }
  const canDownload = () => row().kind !== "chat" && !!row().directory
  const showDownloadActions = getHostTransport().kind !== "tauri"
  const hasActions = () => true
  const rowActions = useTaskRowActionsKeyboard(hasActions)
  const rowMenu = useDisclosure()

  let actionGeneration = 0
  createEffect(() => {
    captureApiAuthority()
    row()
    actionGeneration += 1
    setBusy(false)
    rowMenu.close()
  })
  onCleanup(() => {
    actionGeneration += 1
  })

  async function runAction(actionName: string, action: () => void | Promise<void>) {
    if (busy()) return
    const authority = captureApiAuthority()
    const generation = ++actionGeneration
    const current = row()
    const ownsAction = () => generation === actionGeneration && isApiAuthorityCurrent(authority) && row() === current
    setBusy(true)
    try {
      await action()
      if (!ownsAction()) return
      props.onAfterAction()
    } catch (error) {
      if (!ownsAction() || error instanceof ApiAuthorityChangedError) return
      const details = formatErrorDetails(error)
      reportError({
        id: `work-ledger:${current.kind}:${actionName}:${current.id}`,
        title: t("common.error"),
        message: error instanceof Error ? error.message : String(error),
        details,
      })
      await showAppDialog({
        ...workLedgerActionFailureText(actionName, error, current.title || current.id),
        details,
        kind: "error",
        openingGuard: ownsAction,
        returnFocusTarget: () => ownsAction() ? rowActions.getMainButton() ?? null : null,
      }).catch((cause) => reportError({ title: t("common.error"), details: formatErrorDetails(cause) }))
    } finally {
      if (ownsAction()) setBusy(false)
    }
  }

  function renameCurrentRow() {
    return runAction("rename", () => {
      const current = row()
      const authority = captureApiAuthority()
      const ownsTarget = () => isApiAuthorityCurrent(authority) && row().id === current.id &&
        row().kind === current.kind && row().directory === current.directory
      const presentation: WorkLedgerRenamePresentation = {
        openingGuard: () => ownsTarget() && rowActions.getMainButton()?.isConnected === true,
        returnFocusTarget: () => ownsTarget() ? rowActions.getMainButton() ?? null : null,
      }
      if (current.kind === "task") return props.onRenameTask(current, presentation)
      if (current.kind === "mission") return props.onRenameMission(current, presentation)
      return props.onRenameChat(current, presentation)
    })
  }

  function stopLabel() {
    const current = row()
    if (current.kind === "mission") return t("mission.ledger.abort_title")
    if (current.kind === "chat") return t(current.status === "idle"
      ? "coding_assistant.ledger.stop_background_title" : "coding_assistant.ledger.stop_title")
    if (cancellationPending()) return t("task.cancelling_button_title")
    return t("task.cancel_button_title")
  }

  function stopDataUi() {
    return row().kind === "task" ? "task-row-cancel" : "work-row-stop"
  }

  function stopKindLabel(current: WorkLedgerItemRow): string {
    if (current.kind === "mission") return t("work_ledger.kind.mission")
    if (current.kind === "chat") return conversationExperienceLabel(current.experience)
    return t("work_ledger.kind.task")
  }

  const chatStop = createMemo(() => {
    const current = row()
    return current.kind === "chat" ? conversationStopTarget(current) : undefined
  }, undefined, {
    equals: (previous, next) => previous === next || !!previous && !!next && ownsConversationStop(previous, row()),
  })
  const confirmationScope = createMemo(() => {
    const target = chatStop()
    if (!target) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return { target, signal: controller.signal }
  })

  async function confirmAndStopCurrentRow(): Promise<void> {
    const current = row()
    const authority = captureApiAuthority()
    const confirmationScopeAtOpen = confirmationScope()
    const target = confirmationScopeAtOpen?.target
    if (current.kind === "chat" && !target) return
    const background = target?.stopKind === "background"
    const { id, kind, directory } = current
    const ownsTarget = () => isApiAuthorityCurrent(authority) && row().id === id &&
      row().kind === kind && row().directory === directory && confirmationScopeAtOpen === confirmationScope()
    const description = t(background ? "coding_assistant.background_stop_confirm.message"
      : "work_ledger.stop_confirm.message", { title: current.title || current.id })
    const project = projectDisplayName({
      directory: current.directory,
      project: workLedgerProject(current.directory),
    })
    const projectContext = [project, current.directory].filter(Boolean).join("\n")
    const confirmation = await showAppDialog({
      signal: confirmationScopeAtOpen?.signal,
      title: background ? t("coding_assistant.background_stop_confirm.title")
        : t("work_ledger.stop_confirm.title", { kind: stopKindLabel(current) }),
      message: [description, projectContext].join("\n\n"),
      cancel: true,
      okLabel: t(background ? "coding_assistant.background_stop_confirm.action" : "work_ledger.stop_confirm.action"),
      okTone: "danger",
      openingGuard: () => ownsTarget() && canStop(),
      returnFocusTarget: () => ownsTarget() ? rowActions.getMainButton() ?? null : null,
    })
    if (
      !ownsTarget() ||
      !confirmation.confirmed ||
      !canStop()
    )
      return
    if (current.kind === "mission") return props.onAbortMission(current)
    if (current.kind === "chat") return props.onStopChat(target!)
    return props.onCancelTask(current)
  }

  function downloadLabel(): string {
    return row().kind === "mission" ? t("work_ledger.action.download_mission") : t("task.download_project_button_title")
  }

  function archiveDataUi() {
    if (row().kind === "mission") return "mission-row-archive"
    if (row().kind === "chat") return "chat-row-archive"
    return "task-row-archive"
  }

  return (
    <div
      class="work-row-shell"
      data-ui="work-ledger-row-shell"
      data-kind={row().kind}
      data-row-key={rowKey(row())}
      data-has-child-tasks={hasMissionTasks() ? "true" : undefined}
      data-pointer-within={hasMissionTasks() && pointerWithinMission() ? "true" : undefined}
      data-has-selected-child={hasSelectedMissionTask() ? "true" : undefined}
      onFocusIn={() => setMissionFocused(hasMissionTasks())}
      onFocusOut={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setMissionFocused(false)
      }}
      onPointerEnter={() => setPointerWithinMission(hasMissionTasks())}
      onPointerLeave={() => setPointerWithinMission(false)}
    >
      <div
        class="task-row-mini global-task-row work-row oc-navigation-row"
        data-ui="work-ledger-row"
        data-density="compact"
        data-kind={row().kind}
        data-row-key={rowKey(row())}
        data-active={props.selected ? "true" : undefined}
        data-status={workLedgerPresentationStatus(row())}
        data-turn-unread={turnUnread() ? "true" : undefined}
        data-actions-keyboard-open={rowActions.actionsKeyboardOpenData()}
        ref={(el) => rowActions.setRowRef(el)}
        onFocusOut={(event) => rowActions.closeActionsOnFocusOut(event)}
      >
        <WorkLedgerKindMark row={row()} tooltipInput={props.tooltipInput} />
        <div class="task-row-body work-row-body">
          <Tooltip.Root
            triggerOnFocusOnly={props.tooltipInput.focusOnly()}
            openDelay={350}
            closeDelay={0}
            ignoreSafeArea
            placement="right-start"
            flip={false}
            gutter={8}
            getAnchorRect={rowActions.getSummaryAnchorRect}
          >
            <Tooltip.Trigger
              as={LedgerRowMainButton}
              class="work-row-main"
              ref={(el) => rowActions.setMainButtonRef(el)}
              aria-current={props.selected ? "page" : undefined}
              aria-keyshortcuts={hasActions() ? "ArrowRight" : undefined}
              onPointerEnter={props.tooltipInput.trackPointer}
              onKeyDown={rowActions.openActionsFromKeyboard}
              onClick={() => props.onSelect(row())}
              onDblClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                void renameCurrentRow()
              }}
            >
              <div class="task-row-head work-row-head">
                <Show when={hasMissionTasks()}>
                  <span
                    class="work-row-task-disclosure"
                    data-ui="mission-task-disclosure"
                    title={t("mission.ledger.tasks_label")}
                    aria-hidden="true"
                  >
                    <span>{(row() as WorkLedgerMissionRow).taskStats.total}</span>
                    <Icon name="chevron" />
                  </span>
                </Show>
                <span class="work-row-title">{presentationTitle()}</span>
                <Show when={chatForkInfo()}>
                  {(fork) => (
                    <span
                      class="work-row-fork-mark"
                      data-ui="work-row-fork-mark"
                      data-isolation={fork().isolation}
                      aria-hidden="true"
                    >
                      <Icon name={fork().isolation === "worktree" ? "git-branch" : "git-fork"} size="compact" />
                    </span>
                  )}
                </Show>
                <Show when={hasLocalDraft()}>
                  <Badge
                    class="work-row-local-draft"
                    size="sm"
                    data-ui="work-row-local-draft"
                    role="img"
                    aria-label={t("work_ledger.draft.label")}
                  >
                    <span class="work-row-local-draft-label" aria-hidden="true">{t("work_ledger.draft.label")}</span>
                    <Icon class="work-row-local-draft-icon" name="edit" size="compact" />
                  </Badge>
                </Show>
                <WorkOutcomeBadge item={row()} compact />
                <Show when={pendingInteractionCount(row()) > 0}>
                  <Badge
                    class="work-row-attention"
                    tone="warn"
                    size="sm"
                    data-ui="work-row-attention"
                    data-count={String(pendingInteractionCount(row()))}
                    role="img"
                    aria-label={`${t("detail.pending_interactions")}: ${pendingInteractionCount(row())}`}
                    title={`${t("detail.pending_interactions")}: ${pendingInteractionCount(row())}`}
                  >
                    <Icon name="interaction-question" size="compact" />
                    <span>{pendingInteractionCount(row())}</span>
                  </Badge>
                </Show>
              </div>
            </Tooltip.Trigger>
            <Show when={hasTooltipSummary()}>
              <Tooltip.Portal>
                <Tooltip.Content class="card-meta-tooltip work-row-summary-tooltip" data-ui="work-row-summary-tooltip">
                  <WorkLedgerSummaryHeadline title={tooltipTitle()} timestamp={tooltipTime().timestamp} />
                  <Show when={tooltipMissionRequest()}>
                    {(request) => (
                      <div class="work-row-summary-tooltip__request" data-ui="work-row-summary-mission-request">
                        <span>{t("mission_board.create.manual_draft")} · </span>
                        <bdi>{request()}</bdi>
                      </div>
                    )}
                  </Show>
                  <Show when={tooltipTimeDetail()}>
                    {(detail) => (
                      <div class="work-row-summary-tooltip__time" data-ui="work-row-summary-time-fact">
                        <span class="work-row-summary-tooltip__time-label" data-ui="work-row-summary-time-label">
                          {t(tooltipTime().label)}
                        </span>
                        <time dateTime={tooltipDateTime()} data-ui="work-row-summary-time-detail">{detail()}</time>
                      </div>
                    )}
                  </Show>
                  <Show when={tooltipFolderName()}>
                    <div class="work-ledger-tooltip__fact" data-ui="work-row-summary-folder">
                      <Icon name="folder" size="medium" />
                      <span class="work-ledger-tooltip__fact-value">{tooltipFolderName()}</span>
                    </div>
                  </Show>
                  <Show when={chatForkInfo()}>
                    {(fork) => (
                      <>
                        <div class="work-ledger-tooltip__fact" data-ui="work-row-summary-fork-source">
                          <Icon name="git-fork" size="medium" />
                          <span class="work-ledger-tooltip__fact-value">
                            {t("fork.lineage.from_short", { title: tooltipForkSourceLabel() })}
                          </span>
                        </div>
                        <Show when={fork().isolation === "worktree" && fork().worktreeBranch}>
                          <div class="work-ledger-tooltip__fact" data-ui="work-row-summary-fork-worktree">
                            <Icon name="git-branch" size="medium" />
                            <span class="work-ledger-tooltip__fact-value">{fork().worktreeBranch}</span>
                          </div>
                        </Show>
                      </>
                    )}
                  </Show>
                  <Show when={hasLocalDraft()}>
                    <div class="work-ledger-tooltip__fact" data-ui="work-row-summary-local-draft">
                      <Icon name="edit" size="medium" />
                      <span class="work-ledger-tooltip__fact-value">{t("work_ledger.draft.local_text")}</span>
                    </div>
                  </Show>
                </Tooltip.Content>
              </Tooltip.Portal>
            </Show>
          </Tooltip.Root>
        </div>
        <div class="task-row-right work-row-right">
          <Show when={rowLoading()}>
            <span
              class="work-row-loading-icon"
              data-ui="work-row-loading"
              role="img"
              aria-label={workLedgerPresentationLabel(row())}
              title={workLedgerPresentationLabel(row())}
            >
              <Icon name="loading" />
            </span>
          </Show>
          <Show when={turnUnread()}>
            <span
              class="work-row-unread-dot"
              data-ui="work-row-unread-dot"
              role="img"
              aria-label={t("work_ledger.turn_unread")}
              title={t("work_ledger.turn_unread")}
            />
          </Show>
          <div class="task-row-actions work-row-actions" onKeyDown={rowActions.closeActionsFromKeyboardEvent}>
            <DropdownMenu.Root
              placement="bottom-end"
              gutter={6}
              fitViewport
              open={rowMenu.open()}
              onOpenChange={(open) => {
                if (!open) rowMenu.close()
                else if (!busy()) rowMenu.openIt()
              }}
            >
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-chrome="icon-action"
                data-ui="work-row-actions-menu-trigger"
                aria-disabled={busy() || undefined}
                aria-busy={busy() || undefined}
                tabIndex={rowActions.actionButtonTabIndex()}
                title={actionsLabel()}
                aria-label={actionsLabel()}
              >
                <Icon name="more-horizontal" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content data-ui="work-row-actions-menu">
                  <Show when={canStop()}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      data-ui={stopDataUi()}
                      disabled={busy() || cancellationPending()}
                      onSelect={() => void runAction("stop", confirmAndStopCurrentRow)}
                    >
                      <Icon name={cancellationPending() ? "loading" : "stop"} />
                      {stopLabel()}
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator />
                  </Show>
                  <Show when={showDownloadActions && canDownload()}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      data-ui={row().kind === "mission" ? "mission-row-download" : "task-row-download"}
                      disabled={busy()}
                      onSelect={() =>
                        void runAction("download", () => {
                          const current = row()
                          if (current.kind === "mission") return props.onDownloadMission(current)
                          return props.onDownloadTask(current as WorkLedgerTaskRow)
                        })
                      }
                    >
                      <Icon name="download" />
                      {downloadLabel()}
                    </DropdownMenu.Item>
                  </Show>
                  <Show when={row().kind === "chat" && row().archived === undefined && props.onForkChat}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      data-ui="chat-row-fork"
                      disabled={busy()}
                      onSelect={() =>
                        void runAction("fork", () => {
                          const current = row()
                          if (current.kind === "chat") return props.onForkChat?.(current, "shared")
                        })
                      }
                    >
                      <Icon name="git-fork" />
                      {t("fork.action.session")}
                    </DropdownMenu.Item>
                    <Show when={canForkChatInWorktree(row() as WorkLedgerChatRow)}>
                      <DropdownMenu.Item
                        as="button"
                        type="button"
                        data-ui="chat-row-fork-worktree"
                        disabled={busy()}
                        onSelect={() =>
                          void runAction("fork-worktree", () => {
                            const current = row()
                            if (current.kind === "chat") return props.onForkChat?.(current, "worktree")
                          })
                        }
                      >
                        <Icon name="git-branch" />
                        {t("fork.action.worktree")}
                      </DropdownMenu.Item>
                    </Show>
                    <DropdownMenu.Separator />
                  </Show>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    data-ui={`${row().kind}-row-pin`}
                    disabled={busy()}
                    onSelect={() =>
                      void runAction("pin", () => setWorkLedgerItemPinned({ row: row(), pinned: !row().pinned }))
                    }
                  >
                    <Icon name="pin" />
                    {row().pinned ? t("work_ledger.action.unpin") : t("work_ledger.action.pin")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    data-ui={`${row().kind}-row-rename`}
                    disabled={busy()}
                    onSelect={() => void renameCurrentRow()}
                  >
                    <Icon name="edit" />
                    {workLedgerRenameLabel(row())}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    data-ui={archiveDataUi()}
                    disabled={busy()}
                    onSelect={() =>
                      void runAction("archive", () => {
                        const current = row()
                        if (current.kind === "mission") return props.onArchiveMission(current)
                        if (current.kind === "chat") return props.onArchiveChat(current)
                        return props.onArchiveTask(current)
                      })
                    }
                  >
                    <Icon name="archive" />
                    {workLedgerArchiveLabel(row())}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>
      </div>
      <Show when={showChildren()}>
        <div class="work-row-child-drawer">
          <ul class="work-row-child-list" aria-label={t("mission.ledger.tasks_label")}>
            <Show when={childPages.pages() > 1}><li><childPages.Controls /></li></Show>
            <For each={childPages.visible()}>
              {(task, insertionIndex) => (
                <WorkLedgerTaskChildRow
                  tooltipInput={props.tooltipInput}
                  task={task}
                  insertionIndex={insertionIndex()}
                  selected={props.isSelected?.(task) ?? false}
                  isSelected={props.isSelected}
                  onSelect={props.onSelect}
                  onAfterAction={props.onAfterAction}
                  onCancelTask={props.onCancelTask}
                  onDownloadTask={props.onDownloadTask}
                  onRenameTask={props.onRenameTask}
                  onArchiveTask={props.onArchiveTask}
                  onAbortMission={props.onAbortMission}
                  onDownloadMission={props.onDownloadMission}
                  onRenameMission={props.onRenameMission}
                  onArchiveMission={props.onArchiveMission}
                  onStopChat={props.onStopChat}
                  onRenameChat={props.onRenameChat}
                  onArchiveChat={props.onArchiveChat}
                />
              )}
            </For>
          </ul>
        </div>
      </Show>
    </div>
  )
}

function WorkLedgerTaskChildRow(props: {
  task: WorkLedgerTaskRow
  tooltipInput: TooltipInputPriority
  insertionIndex: number
  selected: boolean
  isSelected?: (row: WorkLedgerItemRow) => boolean
  onSelect: (row: WorkLedgerItemRow) => void
  onAfterAction: () => void
  onAbortMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onDownloadMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onRenameMission: WorkLedgerProps["onRenameMission"]
  onArchiveMission: (row: WorkLedgerMissionRow) => void | Promise<void>
  onCancelTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onDownloadTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onRenameTask: WorkLedgerProps["onRenameTask"]
  onArchiveTask: (row: WorkLedgerTaskRow) => void | Promise<void>
  onStopChat: (target: ConversationStopTarget) => void | Promise<void>
  onForkChat?: WorkLedgerProps["onForkChat"]
  onRenameChat: WorkLedgerProps["onRenameChat"]
  onArchiveChat: (row: WorkLedgerChatRow) => void | Promise<void>
}) {
  return (
    <li
      class="work-row-child"
      data-ui="work-ledger-child-task"
      data-kind="task"
      data-task-id={props.task.id}
      data-status={props.task.activityStatus}
      style={{ "--work-row-child-insertion-index": String(props.insertionIndex) }}
    >
      <WorkLedgerRowView
        row={props.task}
        tooltipInput={props.tooltipInput}
        selected={props.selected}
        isSelected={props.isSelected}
        onSelect={props.onSelect}
        onAfterAction={props.onAfterAction}
        onAbortMission={props.onAbortMission}
        onDownloadMission={props.onDownloadMission}
        onRenameMission={props.onRenameMission}
        onArchiveMission={props.onArchiveMission}
        onCancelTask={props.onCancelTask}
        onDownloadTask={props.onDownloadTask}
        onRenameTask={props.onRenameTask}
        onArchiveTask={props.onArchiveTask}
        onStopChat={props.onStopChat}
        onRenameChat={props.onRenameChat}
        onArchiveChat={props.onArchiveChat}
      />
    </li>
  )
}

function WorkLedgerProjectGroupView(props: {
  group: WorkLedgerGroup
  tooltipInput: TooltipInputPriority
  conversationOrdinal: (row: WorkLedgerItemRow) => number | undefined
  dataUi?: string
  directoryHint?: string
  directoryCollapse: ReturnType<typeof createProjectLedgerGroupCollapseState>
  selected: (row: WorkLedgerItemRow) => boolean
  onSelect: (row: WorkLedgerItemRow) => void
  onAfterAction: () => void
  onAbortMission: WorkLedgerProps["onAbortMission"]
  onDownloadMission: WorkLedgerProps["onDownloadMission"]
  onRenameMission: WorkLedgerProps["onRenameMission"]
  onArchiveMission: WorkLedgerProps["onArchiveMission"]
  onCancelTask: WorkLedgerProps["onCancelTask"]
  onDownloadTask: WorkLedgerProps["onDownloadTask"]
  onRenameTask: WorkLedgerProps["onRenameTask"]
  onArchiveTask: WorkLedgerProps["onArchiveTask"]
  onCreateChat: WorkLedgerProps["onCreateChat"]
  onOpenProjectDirectory: WorkLedgerProps["onOpenProjectDirectory"]
  onRenameProject: WorkLedgerProps["onRenameProject"]
  onPromoteProject: WorkLedgerProps["onPromoteProject"]
  onSetProjectPinned: (project: WorkLedgerProjectRow, pinned: boolean) => void | Promise<void>
  onDeleteProject: WorkLedgerProps["onDeleteProject"]
  onSelectProject: WorkLedgerProps["onSelectProject"]
  onStopChat: WorkLedgerProps["onStopChat"]
  onForkChat?: WorkLedgerProps["onForkChat"]
  onRenameChat: WorkLedgerProps["onRenameChat"]
  onArchiveChat: WorkLedgerProps["onArchiveChat"]
  showProjectHeader?: boolean
  anonymousProjectHeader?: boolean
  revealItem?: RenderWorkLedgerTopLevelItemRow
  onRevealReady?: () => void
}) {
  const collapsed = () => props.directoryCollapse.isCollapsed(props.group.directory)
  const hasRunning = createMemo(() =>
    props.group.items.some(
      (row) =>
        workLedgerPresentationStatus(row) === "active" ||
        (row.kind === "mission" && row.tasks.some((task) => workLedgerPresentationStatus(task) === "active")),
    ),
  )
  const hasUnread = createMemo(() =>
    props.group.items.some(
      (row) =>
        isWorkLedgerRowUnread(row) ||
        (row.kind === "mission" && row.tasks.some((task) => isWorkLedgerRowUnread(task))),
    ),
  )
  const disclosureScope = () => {
    if (props.dataUi === "work-ledger-recents") return t("work_ledger.recents")
    if (props.showProjectHeader === false) return t("work_ledger.title")
    return projectNameWithDirectoryHint(projectDisplayName(props.group), props.directoryHint)
  }
  const renderRows = () => (
    <ProgressiveList
      items={props.group.items}
      initialVisibleCount={props.showProjectHeader === false ? 8 : 5}
      class="work-ledger-rows"
      disclosureScope={disclosureScope()}
      revealItem={props.revealItem}
      onRevealReady={props.onRevealReady}
      onExpansionFocus={(row, list) => focusLedgerControl(workLedgerRowControl(list, rowKey(row)))}
    >
      {(row) => (
        <WorkLedgerRowView
          row={row}
          tooltipInput={props.tooltipInput}
          conversationOrdinal={props.conversationOrdinal(row)}
          selected={props.selected(row)}
          isSelected={props.selected}
          onSelect={props.onSelect}
          onAfterAction={props.onAfterAction}
          onAbortMission={props.onAbortMission}
          onDownloadMission={props.onDownloadMission}
          onRenameMission={props.onRenameMission}
          onArchiveMission={props.onArchiveMission}
          onCancelTask={props.onCancelTask}
          onDownloadTask={props.onDownloadTask}
          onRenameTask={props.onRenameTask}
          onArchiveTask={props.onArchiveTask}
          onStopChat={props.onStopChat}
          onForkChat={props.onForkChat}
          onRenameChat={props.onRenameChat}
          onArchiveChat={props.onArchiveChat}
        />
      )}
    </ProgressiveList>
  )
  return (
    <Show when={props.showProjectHeader !== false} fallback={<div class="work-ledger-one-list">{renderRows()}</div>}>
      <Show
        when={!isImplicitProjectDirectory(props.group.directory) || props.anonymousProjectHeader}
        fallback={
          <div class="work-ledger-implicit-project" data-project-directory={props.group.directory}>
            {renderRows()}
          </div>
        }
      >
        <ProjectLedgerGroup
          directory={props.group.directory}
          count={workLedgerGroupItemCount(props.group)}
          collapsed={collapsed()}
          hasRunning={hasRunning()}
          hasUnread={hasUnread()}
          onToggle={() => props.directoryCollapse.toggle(props.group.directory)}
          onSelectProject={props.onSelectProject}
          projectName={projectDisplayName(props.group)}
          directoryHint={props.directoryHint}
          tooltipInput={props.tooltipInput}
          onCreateChat={props.onCreateChat}
          onOpenProjectDirectory={props.onOpenProjectDirectory}
          onRenameProject={props.onRenameProject}
          onPromoteProject={isImplicitProjectDirectory(props.group.directory) ? props.onPromoteProject : undefined}
          pinned={props.group.project?.pinned}
          onPinnedChange={
            props.group.project ? (pinned) => props.onSetProjectPinned(props.group.project!, pinned) : undefined
          }
          onDeleteProject={props.onDeleteProject}
          dataUi={props.dataUi ?? "work-ledger-project-group"}
        >
          {renderRows()}
        </ProjectLedgerGroup>
      </Show>
    </Show>
  )
}

export function WorkLedger(props: WorkLedgerProps) {
  const tooltipInput = createTooltipInputPriority()
  const missionCounts = createMemo(() => missionBoardCounts(missionBoardStore.records))
  // A hover hint reports what is happening, not what is not: empty lanes stay silent so the
  // Mission Board row collapses to the same two-line explainer every other shortcut shows.
  const busyMissionLanes = createMemo(() => MISSION_BOARD_LANES.filter((lane) => missionCounts()[lane] > 0))
  const [groups, setGroups] = createStore<WorkLedgerGroup[]>([])
  const [oneListGroups, setOneListGroups] = createStore<WorkLedgerGroup[]>([])
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal("")
  const [windowActive, setWindowActive] = createSignal(
    typeof document === "undefined"
      ? true
      : document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus()),
  )
  const directoryCollapse = createProjectLedgerGroupCollapseState()
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    const syncWindowActive = () => {
      setWindowActive(
        document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus()),
      )
    }
    document.addEventListener("visibilitychange", syncWindowActive)
    window.addEventListener("focus", syncWindowActive)
    window.addEventListener("blur", syncWindowActive)
    onCleanup(() => {
      document.removeEventListener("visibilitychange", syncWindowActive)
      window.removeEventListener("focus", syncWindowActive)
      window.removeEventListener("blur", syncWindowActive)
    })
  }
  let controller: AbortController | null = null
  let loadSequence = 0
  let loadedRows: WorkLedgerRow[] = []
  let reloadTimer: ReturnType<typeof setTimeout> | null = null
  let reloadPending: Promise<void> | null = null
  let reloadPendingAuthorityRevision: number | null = null
  let reloadQueued = false
  let reloadQueuedAuthority: ApiAuthority | null = null
  let startGlobalChatAfterCreateMenuClose = false
  let projectsScrollRef!: HTMLDivElement
  let projectsHeading: HTMLDivElement | undefined
  let listRetryButton: HTMLButtonElement | undefined
  let disposed = false
  let projectPinFocusSequence = 0
  const [projectPinFocus, setProjectPinFocus] = createSignal<{
    sequence: number
    authority: ApiAuthority
    projectID: string
    directory: string
    pinned: boolean
    organization: WorkLedgerOrganization
    phase: "saving" | "refreshing"
  } | null>(null)
  const organizationPreferenceOwner = createPersistedSelectionOwner<WorkLedgerOrganization, PersistedOverlaySettings>({
    read: () => settingsStore.workLedgerOrganization,
    write: (value) => setSettingsStore("workLedgerOrganization", value),
    confirmedValue: (settings) => settings.workLedgerOrganization,
    persist: (snapshot, onFailure) =>
      saveSettings({
        overrides: { workLedgerOrganization: snapshot },
        onFailure,
      }),
    onCurrentFailure: (error) =>
      reportError({
        id: "work-ledger:organization",
        title: t("common.error"),
        message: error instanceof Error ? error.message : String(error),
        details: formatErrorDetails(error),
      }),
  })
  const sortPreferenceOwner = createPersistedSelectionOwner<WorkLedgerSort, PersistedOverlaySettings>({
    read: () => settingsStore.workLedgerSort,
    write: (value) => setSettingsStore("workLedgerSort", value),
    confirmedValue: (settings) => settings.workLedgerSort,
    persist: (snapshot, onFailure) =>
      saveSettings({
        overrides: { workLedgerSort: snapshot },
        onFailure,
      }),
    onCurrentFailure: (error) =>
      reportError({
        id: "work-ledger:sort",
        title: t("common.error"),
        message: error instanceof Error ? error.message : String(error),
        details: formatErrorDetails(error),
      }),
  })

  const isPinnedProjectGroup = (group: WorkLedgerGroup) => !!group.project?.pinned

  function renderGroups(): void {
    const sort = settingsStore.workLedgerSort
    const active = projectsScrollRef?.ownerDocument.activeElement
    const focusedControl = active instanceof HTMLElement && projectsScrollRef.contains(active) &&
      active.matches('[data-ui="ledger-row-main"], [data-ui="work-row-actions-menu-trigger"]')
      ? { element: active, authority: untrack(captureApiAuthority) }
      : undefined
    const grouped = new Map<string, WorkLedgerGroup>()
    for (const sourceRow of loadedRows) {
      const row = renderWorkLedgerRow(sourceRow)
      const directory = rowDirectory(row)
      const group = grouped.get(directory) ?? {
        renderKey: `project:${directory}`,
        directory,
        latest: 0,
        items: [],
      }
      if (row.kind === "project") {
        group.project = row
      } else {
        group.items.push(row)
      }
      if (row.updated > group.latest) group.latest = row.updated
      grouped.set(directory, group)
    }
    const nextGroups = [...grouped.values()]
      .map((group) => ({
        ...group,
        items: [...group.items].sort((a, b) => compareLedgerItems(a, b, sort)),
      }))
      .sort((a, b) => compareLedgerGroups(a, b, sort))
    const oneListItems = nextGroups
      .filter((group) => !isPinnedProjectGroup(group))
      .flatMap((group) => group.items)
      .sort((a, b) => compareLedgerItems(a, b, sort))
    batch(() => {
      setGroups(reconcile(nextGroups, { key: "renderKey", merge: true }))
      setOneListGroups(
        reconcile(
          oneListItems.length > 0
            ? [
                {
                  renderKey: "one-list",
                  directory: "",
                  latest: oneListItems.reduce((latest, row) => Math.max(latest, row.updated), 0),
                  items: oneListItems,
                },
              ]
            : [],
          { key: "renderKey", merge: true },
        ),
      )
    })
    if (focusedControl) queueMicrotask(() => {
      const { element, authority } = focusedControl
      const owner = element.ownerDocument
      if (!disposed && isApiAuthorityCurrent(authority) && owner.activeElement === owner.body) {
        focusLedgerControl(element)
      }
    })
  }

  function clearReloadTimer(): void {
    if (reloadTimer !== null) {
      clearTimeout(reloadTimer)
      reloadTimer = null
    }
  }

  function resetReloadLifecycle(): void {
    clearReloadTimer()
    reloadQueued = false
    reloadQueuedAuthority = null
    reloadPending = null
    reloadPendingAuthorityRevision = null
    loadSequence += 1
    controller?.abort()
    controller = null
  }

  async function reload(authority: ApiAuthority = captureApiAuthority()): Promise<void> {
    if (!isApiAuthorityCurrent(authority)) return
    clearReloadTimer()
    if (reloadPending && reloadPendingAuthorityRevision === authority.revision) {
      reloadQueued = true
      reloadQueuedAuthority = authority
      return reloadPending
    }
    controller?.abort()
    const sequence = ++loadSequence
    reloadPendingAuthorityRevision = authority.revision
    const run = (async () => {
      let currentAuthority = authority
      let retriedTimeout = false
      setLoading(true)
      try {
        do {
          reloadQueued = false
          reloadQueuedAuthority = null
          const nextController = new AbortController()
          controller = nextController
          const ownsLoad = () =>
            sequence === loadSequence && controller === nextController && isApiAuthorityCurrent(currentAuthority)
          try {
            const merged = new Map<string, WorkLedgerRow>()
            let cursor: WorkLedgerCursor | null = null
            do {
              const result = await loadWorkLedger({
                limit: WORK_LEDGER_PAGE_SIZE,
                cursor,
                signal: nextController.signal,
                authority: currentAuthority,
              })
              if (!ownsLoad()) return
              for (const row of result.rows) merged.set(ledgerRowKey(row), row)
              cursor = result.nextCursor
            } while (cursor)
            if (!ownsLoad()) return
            if (listRetryButton && listRetryButton.ownerDocument.activeElement === listRetryButton) projectsHeading?.focus()
            batch(() => {
              loadedRows = [...merged.values()]
              syncWorkLedgerUnreadBaseline(loadedRows)
              setWorkLedgerRuntimeRows(loadedRows, currentAuthority)
              renderGroups()
              setError("")
            })
          } catch (error) {
            if (!ownsLoad() || disposed || nextController.signal.aborted || error instanceof ApiAuthorityChangedError) return
            if (error instanceof DOMException && error.name === "AbortError") return
            // A failed read must not consume a newer refresh queued while it was in flight.
            if (appStore.connectionStatus !== "online") return
            if (error instanceof DOMException && error.name === "TimeoutError" && !retriedTimeout) {
              retriedTimeout = true
              continue
            }
            setError(formatErrorDetails(error) || String(error))
          }
          if (reloadQueued && !disposed && appStore.connectionStatus === "online") {
            const nextAuthority = reloadQueuedAuthority ?? captureApiAuthority()
            if (!isApiAuthorityCurrent(nextAuthority)) break
            currentAuthority = nextAuthority
          } else {
            break
          }
        } while (true)
      } finally {
        if (sequence === loadSequence) {
          reloadPending = null
          reloadPendingAuthorityRevision = null
          setLoading(false)
        }
      }
    })()
    reloadPending = run
    return run
  }

  createEffect((previousKey: string | undefined) => {
    const authority = captureApiAuthority()
    const connectionStatus = appStore.connectionStatus
    const key = `${authority.revision}:${connectionStatus}:${props.refreshToken ?? 0}`
    if (key === previousKey) return key
    if (!previousKey?.startsWith(`${authority.revision}:`)) {
      if (previousKey) retireWorkLedgerProjection()
      resetReloadLifecycle()
      loadedRows = []
      renderGroups()
      setError("")
    }
    if (connectionStatus !== "online") {
      resetReloadLifecycle()
      setError("")
      setLoading(connectionStatus === "connecting")
      return key
    }
    if (reloadPending && reloadPendingAuthorityRevision === authority.revision) {
      reloadQueued = true
      reloadQueuedAuthority = authority
      return key
    }
    if (reloadTimer === null) {
      reloadTimer = setTimeout(() => {
        reloadTimer = null
        if (disposed || !isApiAuthorityCurrent(authority) || appStore.connectionStatus !== "online") return
        void reload(authority)
      }, PROJECTION_REFRESH_DELAY_MS)
    }
    return key
  })

  createEffect(() => {
    const authority = captureApiAuthority()
    const connectionStatus = appStore.connectionStatus
    props.missionBoardRefreshToken
    if (connectionStatus !== "online") {
      cancelMissionBoardLoad(connectionStatus === "connecting")
      return
    }
    const timer = setTimeout(() => {
      if (isApiAuthorityCurrent(authority)) void reloadMissionBoard(authority)
    }, PROJECTION_REFRESH_DELAY_MS)
    onCleanup(() => clearTimeout(timer))
  })

  onCleanup(() => {
    disposed = true
    resetReloadLifecycle()
    organizationPreferenceOwner.invalidate()
    sortPreferenceOwner.invalidate()
  })

  createEffect(() => {
    settingsStore.workLedgerSort
    renderGroups()
  })

  const pinnedProjects = createMemo(() => groups.filter(isPinnedProjectGroup))

  const unpinnedGroups = createMemo(() => groups.filter((group) => !isPinnedProjectGroup(group)))

  const directoryHints = createMemo(() =>
    projectDirectoryHints(groups.map((group) => ({ directory: group.directory, name: projectDisplayName(group) }))),
  )

  // This presentation intent belongs to the parent that survives a Project's
  // move between lists. The current projection remains the sole pin authority.
  createEffect(() => {
    const request = projectPinFocus()
    if (!request) return
    if (!isApiAuthorityCurrent(request.authority) || settingsStore.workLedgerOrganization !== request.organization) {
      setProjectPinFocus(null)
      return
    }
    if (request.phase === "saving" || loading()) return
    const group = groups.find((item) => item.project?.id === request.projectID)
    setProjectPinFocus(null)
    if (error() || !group || group.project?.pinned !== request.pinned) return
    if (projectDirectoryKey(group.directory) !== projectDirectoryKey(request.directory)) return
    if (document.activeElement !== document.body) return

    const ordinaryList = projectsScrollRef?.querySelector<HTMLElement>('[data-ui="ledger-list"]')
    let target: HTMLElement | null = null
    if (request.pinned || request.organization === "by-project") {
      target = projectGroupControl(projectsScrollRef, group.directory)
    } else {
      const itemKeys = new Set(group.items.map(rowKey))
      const row = Array.from(ordinaryList?.querySelectorAll<HTMLElement>('[data-ui="work-ledger-row"]') ?? [])
        .find((element) => itemKeys.has(element.dataset.rowKey ?? ""))
      target = row?.querySelector<HTMLElement>(".work-row-main") ?? null
    }
    if (!target) {
      if (request.organization === "by-project" || group.items.length > 0) {
        target = ordinaryList?.querySelector<HTMLElement>(
          ':scope > [data-ui="ledger-progressive-list"] > [data-ui="progressive-list-toggle"]',
        ) ?? null
      }
      target ??= projectsScrollRef?.querySelector<HTMLElement>('[data-ui="work-ledger-organize-trigger"]') ?? null
    }
    focusLedgerControl(target)
  })
  const recentGroup = createMemo<WorkLedgerGroup>(() => ({
    renderKey: "recent",
    directory: "",
    latest: 0,
    items: groups
      .flatMap((group) => group.items)
      .sort((a, b) => b.updated - a.updated)
      .slice(0, 8),
  }))
  const conversationOrdinals = createMemo(() => workLedgerConversationOrdinals(groups.flatMap((group) => group.items)))

  function selected(row: WorkLedgerItemRow): boolean {
    if (props.primarySurface !== "conversation") return false
    if (row.kind === "task") return props.selectedTaskID === row.id
    return props.selectedSessionID === row.id || ("sessionID" in row && props.selectedSessionID === row.sessionID)
  }

  createEffect(() => {
    if (props.primarySurface !== "conversation" || dialogStore.config.open || !windowActive()) return
    for (const group of groups) {
      for (const row of group.items) {
        if (selected(row) && workLedgerPresentationStatus(row) === "inactive") {
          markWorkLedgerRowSeen(row)
        }
        if (row.kind === "mission") {
          for (const task of row.tasks) {
            if (selected(task) && workLedgerPresentationStatus(task) === "inactive") {
              markWorkLedgerRowSeen(task)
            }
          }
        }
      }
    }
  })

  const currentLocation = createMemo(() => {
    for (const group of groups) {
      for (const row of group.items) {
        const child = row.kind === "mission" ? row.tasks.find(selected) : undefined
        if (child || selected(row)) {
          return {
            directory: group.directory,
            parentRowKey: rowKey(row),
            rowKey: rowKey(child ?? row),
            pinned: isPinnedProjectGroup(group),
          }
        }
      }
    }
    if (props.primarySurface === "conversation" && (props.selectedTaskID || props.selectedSessionID)) return null
    const directory = activeProjectDirectory()
    const group = groups.find((item) => projectDirectoryKey(item.directory) === projectDirectoryKey(directory))
    if (!group) return null
    if (!isPinnedProjectGroup(group) && settingsStore.workLedgerOrganization === "one-list") return null
    return {
      directory: group.directory,
      parentRowKey: undefined,
      rowKey: undefined,
      pinned: isPinnedProjectGroup(group),
    }
  })
  const locationContext = () =>
    JSON.stringify([
      captureApiAuthority().revision,
      activeProjectDirectory(),
      props.primarySurface,
      props.selectedTaskID,
      props.selectedSessionID,
      settingsStore.workLedgerOrganization,
      settingsStore.workLedgerSort,
    ])
  const [locateRequest, setLocateRequest] = createSignal<{
    context: string
    authority: ApiAuthority
    target: NonNullable<ReturnType<typeof currentLocation>>
    origin: HTMLButtonElement
  } | null>(null)

  createEffect(() => {
    const request = locateRequest()
    if (!request) return
    const target = currentLocation()
    if (
      loading() ||
      error() ||
      request.context !== locationContext() ||
      !target ||
      target.directory !== request.target.directory ||
      target.rowKey !== request.target.rowKey ||
      target.pinned !== request.target.pinned
    )
      setLocateRequest(null)
  })

  function finishLocate(): void {
    const request = locateRequest()
    if (!request || disposed) return
    if (
      !isApiAuthorityCurrent(request.authority) ||
      request.context !== locationContext() ||
      loading() ||
      error() ||
      (document.activeElement !== request.origin && document.activeElement !== document.body)
    ) {
      setLocateRequest(null)
      return
    }
    const region = projectsScrollRef?.querySelector<HTMLElement>(
      request.target.pinned ? '[data-ui="work-ledger-pinned-groups"]' : '[data-ui="ledger-list"]',
    )
    const target = request.target.rowKey
      ? workLedgerRowControl(region, request.target.rowKey)
      : projectGroupControl(region, request.target.directory)
    if (focusLedgerControl(target)) setLocateRequest(null)
  }

  function focusFirstExpandedProject(group: WorkLedgerGroup): void {
    if (settingsStore.workLedgerOrganization !== "by-project") return
    const region = projectsScrollRef?.querySelector<HTMLElement>('[data-ui="ledger-list"]')
    focusLedgerControl(projectGroupControl(region, group.directory))
  }

  function locateCurrentWork(origin: HTMLButtonElement): void {
    const target = currentLocation()
    if (!target || loading() || error()) return
    setLocateRequest({ target, origin, authority: captureApiAuthority(), context: locationContext() })
    directoryCollapse.expand(target.directory)
    queueMicrotask(finishLocate)
  }

  const revealGroup = () => {
    const request = locateRequest()
    if (!request || request.target.pinned) return undefined
    return settingsStore.workLedgerOrganization === "by-project"
      ? unpinnedGroups().find(
          (group) => projectDirectoryKey(group.directory) === projectDirectoryKey(request.target.directory),
        )
      : oneListGroups[0]
  }

  function revealRow(group: WorkLedgerGroup): RenderWorkLedgerTopLevelItemRow | undefined {
    const request = locateRequest()
    if (!request?.target.parentRowKey) return undefined
    return group.items.find((row) => rowKey(row) === request.target.parentRowKey)
  }

  function selectRow(row: WorkLedgerItemRow): void {
    if (workLedgerPresentationStatus(row) === "inactive") markWorkLedgerRowSeen(row)
    if (row.kind === "mission") void props.onSelectMission(row)
    else if (row.kind === "chat") void props.onSelectChat(row)
    else void props.onSelectTask(row)
  }

  function startMulticaImportInCurrentDirectory(): void {
    const directory = activeProjectDirectory()
    if (!directory) return
    void props.onStartMulticaImport(directory)
  }

  function startGlobalChat(): void {
    const authority = captureApiAuthority()
    void Promise.resolve()
      .then(() => {
        if (isApiAuthorityCurrent(authority)) return props.onCreateGlobalChat()
      })
      .catch((nextError) => {
        if (!isApiAuthorityCurrent(authority) || nextError instanceof ApiAuthorityChangedError) return
        if (nextError instanceof DOMException && nextError.name === "AbortError") return
        reportError({
          id: "work-ledger:new-chat",
          title: t("common.error"),
          message: nextError instanceof Error ? nextError.message : String(nextError),
          details: formatErrorDetails(nextError),
        })
      })
  }

  function prepareStartFromScratch(): void {
    startGlobalChatAfterCreateMenuClose = true
  }

  async function updateProjectPinned(project: WorkLedgerProjectRow, pinned: boolean): Promise<void> {
    const authority = captureApiAuthority()
    const request = {
      sequence: ++projectPinFocusSequence,
      authority,
      projectID: project.id,
      directory: project.directory,
      pinned,
      organization: settingsStore.workLedgerOrganization,
      phase: "saving" as const,
    }
    const ownsFocus = () => projectPinFocus()?.sequence === request.sequence
    setProjectPinFocus(request)
    try {
      await setWorkLedgerProjectPinned({ projectID: project.id, pinned, authority })
      await batch(() => {
        const refresh = reload(authority)
        if (ownsFocus()) setProjectPinFocus({ ...request, phase: "refreshing" })
        return refresh
      })
    } catch (error) {
      if (ownsFocus()) setProjectPinFocus(null)
      throw error
    }
  }

  async function updateWorkLedgerOrganization(next: WorkLedgerOrganization): Promise<void> {
    await organizationPreferenceOwner.select(next)
  }

  async function updateWorkLedgerSort(next: WorkLedgerSort): Promise<void> {
    await sortPreferenceOwner.select(next)
  }

  const checkedMenuIcon = (checked: boolean) => (
    <span class="work-ledger-toolbar-menu-check" aria-hidden="true">
      <Show when={checked}>
        <Icon name="check" size="medium" />
      </Show>
    </span>
  )
  const layoutHeadingID = createUniqueId()
  const sortHeadingID = createUniqueId()

  const projectGroupView = (
    group: Accessor<WorkLedgerGroup>,
    dataUi: string,
    showProjectHeader: boolean,
    anonymousProjectHeader = false,
  ) => (
    <WorkLedgerProjectGroupView
      tooltipInput={tooltipInput}
      group={group()}
      conversationOrdinal={(row) => row.kind === "chat" ? conversationOrdinals().get(row.id) : undefined}
      dataUi={dataUi}
      directoryHint={directoryHints().get(group().directory)}
      directoryCollapse={directoryCollapse}
      selected={selected}
      onSelect={selectRow}
      onAfterAction={() => void reload()}
      onAbortMission={props.onAbortMission}
      onDownloadMission={props.onDownloadMission}
      onRenameMission={props.onRenameMission}
      onArchiveMission={props.onArchiveMission}
      onCancelTask={props.onCancelTask}
      onDownloadTask={props.onDownloadTask}
      onRenameTask={props.onRenameTask}
      onArchiveTask={props.onArchiveTask}
      onCreateChat={props.onCreateChat}
      onOpenProjectDirectory={props.onOpenProjectDirectory}
      onRenameProject={props.onRenameProject}
      onPromoteProject={props.onPromoteProject}
      onSetProjectPinned={updateProjectPinned}
      onDeleteProject={props.onDeleteProject}
      onSelectProject={props.onSelectProject}
      onStopChat={props.onStopChat}
      onForkChat={props.onForkChat}
      onRenameChat={props.onRenameChat}
      onArchiveChat={props.onArchiveChat}
      showProjectHeader={showProjectHeader}
      anonymousProjectHeader={anonymousProjectHeader}
      revealItem={dataUi === "work-ledger-recents" ? undefined : revealRow(group())}
      onRevealReady={finishLocate}
    />
  )

  return (
    <div class="work-ledger" data-ui="work-ledger">
      <div class="sidebar-codex-static-nav sidebar-codex-primary-nav" aria-label={t("work_ledger.navigation")}>
        <div class="sidebar-codex-primary-row">
          <WorkLedgerNavigationAction
            data-ui="work-ledger-new-chat"
            icon="edit"
            label={t("work_ledger.new_chat")}
            description={t("work_ledger.tooltip.new_chat")}
            onClick={startGlobalChat}
          />
        </div>
      </div>
      <nav class="sidebar-codex-static-nav sidebar-codex-shortcuts" aria-label={t("work_ledger.shortcuts")}>
        <WorkLedgerNavigationAction
          data-ui="work-ledger-home"
          icon="home"
          label={t("work_ledger.home")}
          description={t("work_ledger.navigation")}
          active={!dialogStore.config.open && props.primarySurface === "conversation"}
          onClick={props.onOpenConversations}
        />
        <WorkLedgerNavigationAction
          data-ui="work-ledger-mission-board"
          icon="tasks"
          label={t("mission_board.navigation")}
          description={t("mission_board.navigation_description")}
          active={!dialogStore.config.open && props.primarySurface === "mission-board"}
          trailing={<Icon name="arrow-up-right" size="compact" class="mission-board-nav-arrow" />}
          tooltipDetail={
            busyMissionLanes().length > 0 ? (
              <span class="mission-board-nav-summary">
                <For each={busyMissionLanes()}>
                  {(lane) => (
                    <span class="mission-board-nav-summary__lane" data-lane={lane}>
                      <i aria-hidden="true" />
                      <strong>{missionCounts()[lane]}</strong>
                      {t(`mission_board.lane.${lane}`)}
                    </span>
                  )}
                </For>
              </span>
            ) : undefined
          }
          onClick={() => void props.onOpenMissionBoard()}
        />
        <WorkLedgerNavigationAction
          data-ui="work-ledger-automations"
          icon="scheduled"
          label={t("automations.menu")}
          description={t("work_ledger.tooltip.automations")}
          active={dialogStore.config.open && dialogStore.config.activeTab === "scheduled"}
          onClick={() => openConfigDialog("scheduled")}
        />
        <WorkLedgerNavigationAction
          data-ui="work-ledger-expert-squads"
          icon="expert-squad"
          label={t("expert_squad.title")}
          description={t("work_ledger.tooltip.expert_squads")}
          active={
            dialogStore.config.open && ["expert-squad-install", "expert-squad"].includes(dialogStore.config.activeTab)
          }
          onClick={() => openConfigDialog("expert-squad-install")}
        />
        <SidebarEvolution />
        <DropdownMenu.Root placement="bottom-start" fitViewport>
          <DropdownMenu.Trigger
            as={Button}
            type="button"
            variant="ghost"
            size="sm"
            tone="neutral"
            class="sidebar-codex-action oc-navigation-row"
            aria-label={t("common.more")}
            title={t("common.more")}
          >
            <Icon name="more-horizontal" size="medium" />
            <span class="sidebar-codex-action-label">{t("common.more")}</span>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content>
              <DropdownMenu.Item as="button" type="button" onSelect={() => openConfigDialog("archive")}>
                <Icon name="archive" />
                {t("archive.title")}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                as="button"
                type="button"
                disabled={!activeProjectDirectory()}
                onSelect={startMulticaImportInCurrentDirectory}
              >
                <Icon name="download" />
                {t("multica_import.sidebar_action")}
              </DropdownMenu.Item>
              <DropdownMenu.Item as="button" type="button" onSelect={() => openConfigDialog("channel")}>
                <Icon name="config-channel" />
                {t("channel.title")}
              </DropdownMenu.Item>
              <DropdownMenu.Item as="button" type="button" onSelect={() => openConfigDialog("about")}>
                <Icon name="interaction-question" />
                {t("about.title")}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </nav>
      <nav class="sidebar-codex-static-nav sidebar-codex-settings-region" aria-label={t("config.title")}>
        <WorkLedgerNavigationAction
          data-ui="work-ledger-settings"
          icon="config-general"
          label={t("config.title")}
          description={t("work_ledger.tooltip.settings")}
          active={
            dialogStore.config.open &&
            !["scheduled", "expert-squad-install", "expert-squad"].includes(dialogStore.config.activeTab)
          }
          onClick={() => openConfigDialog("general")}
        />
      </nav>
      <div
        ref={projectsScrollRef}
        class="work-ledger-projects-scroll"
        id="workLedgerProjectsScroll"
        data-ui="work-ledger-projects-scroll"
        on:keydown={tooltipInput.preferFocus}
        on:focusin={(event) => {
          if (event.target instanceof Element && event.target.matches(":focus-visible")) tooltipInput.preferFocus()
        }}
        onPointerMove={tooltipInput.trackPointer}
        onPointerDown={tooltipInput.trackPointer}
      >
        <Show when={pinnedProjects().length > 0}>
          <div class="work-ledger-section-title oc-section-heading">{t("work_ledger.pinned")}</div>
          <div class="work-ledger-pinned-groups" data-ui="work-ledger-pinned-groups">
            <For each={pinnedProjects()}>
              {(group) =>
                projectGroupView(
                  () => group,
                  "work-ledger-pinned-project-group",
                  true,
                  isImplicitProjectDirectory(group.directory),
                )
              }
            </For>
          </div>
        </Show>
        <div class="work-ledger-projects-toolbar" data-ui="work-ledger-projects-toolbar">
          <div ref={projectsHeading} class="work-ledger-section-title oc-section-heading" role="heading" aria-level={2} tabIndex={-1}>
            {t("work_ledger.title")}
          </div>
          <div class="work-ledger-projects-toolbar-actions">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-chrome="icon-action"
              data-ui="work-ledger-locate-current"
              title={t(currentLocation() ? "work_ledger.locate_current" : "work_ledger.locate_unavailable")}
              aria-label={t("work_ledger.locate_current")}
              disabled={loading() || Boolean(error()) || !currentLocation()}
              onClick={(event) => locateCurrentWork(event.currentTarget)}
            >
              <Icon name="locate-current" />
            </Button>
            <DropdownMenu.Root placement="bottom-start" gutter={6} fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-chrome="icon-action"
                data-ui="work-ledger-organize-trigger"
                title={t("work_ledger.organize")}
                aria-label={t("work_ledger.organize")}
              >
                <Icon name="more-horizontal" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="work-ledger-toolbar-menu" data-ui="work-ledger-organize-menu">
                  <DropdownMenu.RadioGroup<WorkLedgerOrganization>
                    class="work-ledger-toolbar-menu-group"
                    aria-labelledby={layoutHeadingID}
                    value={settingsStore.workLedgerOrganization}
                    onChange={(value) => void updateWorkLedgerOrganization(value)}
                  >
                    <div id={layoutHeadingID} class="work-ledger-toolbar-menu-heading oc-section-heading">
                      {t("work_ledger.organization.label")}
                    </div>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-organization-by-project"
                        value="by-project"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerOrganization === "by-project")}
                        <span>{t("work_ledger.organization.by_project")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-organization-by-project-tooltip"
                          heading={t("work_ledger.organization.by_project")}
                          description={t("work_ledger.tooltip.organization.by_project")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-organization-one-list"
                        value="one-list"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerOrganization === "one-list")}
                        <span>{t("work_ledger.organization.one_list")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-organization-one-list-tooltip"
                          heading={t("work_ledger.organization.one_list")}
                          description={t("work_ledger.tooltip.organization.one_list")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                  </DropdownMenu.RadioGroup>
                  <DropdownMenu.RadioGroup<WorkLedgerSort>
                    class="work-ledger-toolbar-menu-group"
                    aria-labelledby={sortHeadingID}
                    value={settingsStore.workLedgerSort}
                    onChange={(value) => void updateWorkLedgerSort(value)}
                  >
                    <div id={sortHeadingID} class="work-ledger-toolbar-menu-heading oc-section-heading">
                      {t("work_ledger.sort_by")}
                    </div>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-sort-priority"
                        value="priority"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerSort === "priority")}
                        <span>{t("work_ledger.sort.priority")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-sort-priority-tooltip"
                          heading={t("work_ledger.sort.priority")}
                          description={t("work_ledger.tooltip.sort.priority")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-sort-updated"
                        value="updated"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerSort === "updated")}
                        <span>{t("work_ledger.sort.updated")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-sort-updated-tooltip"
                          heading={t("work_ledger.sort.updated")}
                          description={t("work_ledger.tooltip.sort.updated")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                    <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                      <Tooltip.Trigger
                        as={DropdownMenu.RadioItem}
                        class="work-ledger-toolbar-menu-item"
                        data-ui="work-ledger-sort-manual"
                        value="manual"
                      >
                        {checkedMenuIcon(settingsStore.workLedgerSort === "manual")}
                        <span>{t("work_ledger.sort.manual")}</span>
                      </Tooltip.Trigger>
                      <Tooltip.Portal>
                        <Tooltip.ExplainerContent
                          data-ui="work-ledger-sort-manual-tooltip"
                          heading={t("work_ledger.sort.manual")}
                          description={t("work_ledger.tooltip.sort.manual")}
                        />
                      </Tooltip.Portal>
                    </Tooltip.Root>
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <DropdownMenu.Root placement="bottom-start" gutter={6} fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-chrome="icon-action"
                data-ui="work-ledger-create-trigger"
                title={t("work_ledger.create")}
                aria-label={t("work_ledger.create")}
              >
                <Icon name="plus" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  class="work-ledger-toolbar-menu work-ledger-create-menu"
                  data-ui="work-ledger-create-menu"
                  onCloseAutoFocus={() => {
                    if (!startGlobalChatAfterCreateMenuClose) return
                    startGlobalChatAfterCreateMenuClose = false
                    startGlobalChat()
                  }}
                >
                  <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                    <Tooltip.Trigger
                      as={WorkLedgerMenuButtonItem}
                      type="button"
                      class="work-ledger-toolbar-menu-item"
                      data-ui="work-ledger-start-from-scratch"
                      onSelect={prepareStartFromScratch}
                    >
                      <Icon name="plus" size="medium" />
                      <span>{t("work_ledger.create.from_scratch")}</span>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.ExplainerContent
                        data-ui="work-ledger-start-from-scratch-tooltip"
                        heading={t("work_ledger.create.from_scratch")}
                        description={t("work_ledger.tooltip.create.from_scratch")}
                      />
                    </Tooltip.Portal>
                  </Tooltip.Root>
                  <Tooltip.Root openDelay={240} closeDelay={80} placement="right-start" gutter={8} fitViewport>
                    <Tooltip.Trigger
                      as={WorkLedgerMenuButtonItem}
                      type="button"
                      class="work-ledger-toolbar-menu-item"
                      data-ui="work-ledger-use-existing-folder"
                      onSelect={() => void browseDirectory()}
                    >
                      <Icon name="folder" size="medium" />
                      <span>{t("work_ledger.create.existing_folder")}</span>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.ExplainerContent
                        data-ui="work-ledger-use-existing-folder-tooltip"
                        heading={t("work_ledger.create.existing_folder")}
                        description={t("work_ledger.tooltip.create.existing_folder")}
                      />
                    </Tooltip.Portal>
                  </Tooltip.Root>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>
        <LedgerList
          items={settingsStore.workLedgerOrganization === "by-project" ? unpinnedGroups() : oneListGroups}
          loading={loading()}
          loadingLabel={t("work_ledger.loading")}
          error={error()}
          emptyLabel={t("work_ledger.empty")}
          retryLabel={t("common.retry")}
          retryRef={(button) => { listRetryButton = button }}
          onRetry={() => void reload()}
          revealItem={revealGroup()}
          onRevealReady={finishLocate}
          onExpansionFocus={focusFirstExpandedProject}
        >
          {(group) =>
            projectGroupView(
              () => group,
              "work-ledger-project-group",
              settingsStore.workLedgerOrganization === "by-project",
              isImplicitProjectDirectory(group.directory),
            )
          }
        </LedgerList>
        <Show when={settingsStore.workLedgerOrganization === "by-project" && recentGroup().items.length > 0}>
          <section class="work-ledger-recents" aria-label={t("work_ledger.recents")}>
            <div class="work-ledger-section-title oc-section-heading">{t("work_ledger.recents")}</div>
            {projectGroupView(recentGroup, "work-ledger-recents", false)}
          </section>
        </Show>
      </div>
    </div>
  )
}
