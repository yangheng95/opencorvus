import { createRowPages } from "../DeliveryRows"
import { Tooltip } from "../ui/Tooltip"
import { createTooltipInputPriority, type TooltipInputPriority } from "../ui/createTooltipInputPriority"
import { WorkOutcomeBadge } from "../WorkOutcomeBadge"
import { DropdownMenu } from "../ui/DropdownMenu"
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
  type Accessor,
  type ComponentProps,
  type JSX,
} from "solid-js"
import type { WorkLedgerOrganization, WorkLedgerSort } from "@opencorvus-ai/transport-protocol"
import {
  workLedgerArchiveLabel,
  workLedgerConversationTitle,
  workLedgerPresentationLabel,
  workLedgerPresentationStatus,
  workLedgerRenameLabel,
  type WorkLedgerChatRow,
  type WorkLedgerItemRow,
  type WorkLedgerMissionRow,
  type WorkLedgerProjectRow,
  type WorkLedgerTaskRow,
} from "../../services/work-ledger"
import { isWorkLedgerRowUnread } from "../../services/work-ledger-unread"
import { openConfigDialog } from "../../services/config-dialog-control"
import { dialogStore } from "../../store/dialog"
import { activeProjectDirectory } from "../../services/project-directory"
import { getHostTransport } from "../../services/host-transport-runtime"
import { browseDirectory } from "../../services/workspace"
import { composerDraftText, workspaceComposerDraftKey } from "../../services/composer-draft"
import { settingsStore } from "../../store/settings"
import { detailStamp, relativeTime } from "../../utils/time"
import { useNowTick } from "../../services/clock"
import { formatNumber, t } from "../../utils/i18n"
import {
  isImplicitProjectDirectory,
  projectDirectoryLabel,
  projectNameWithDirectoryHint,
} from "../../utils/project-directory"
import { Icon, type IconName } from "../ui/Icon"
import { canForkChatInWorktree } from "../../services/session-fork"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { SidebarEvolution } from "../SidebarEvolution"
import { LedgerList } from "../LedgerList"
import { ProgressiveList } from "../ui/ProgressiveList"
import { LedgerRowMainButton } from "../LedgerRowMainButton"
import { type createProjectLedgerGroupCollapseState, ProjectLedgerGroup } from "../ProjectLedgerGroup"
import { useTaskRowActionsKeyboard } from "../useTaskRowActionsKeyboard"
import { useDisclosure } from "../../solid/disclosure"
import {
  type WorkLedgerGroup,
  type RenderWorkLedgerTopLevelItemRow,
  type WorkLedgerProps,
  type WorkLedgerController,
  ledgerRowKey,
  projectDisplayName,
  workLedgerGroupItemCount,
  kindIcon,
  kindLabel,
  kindDescription,
  pendingInteractionCount,
  taskCancellationPending,
} from "./model"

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

interface RowBindings {
  createRowActions: WorkLedgerController["createRowActions"]
  childRowStyle: (insertionIndex: number) => JSX.CSSProperties
}

function WorkLedgerRowView(props: {
  row: WorkLedgerItemRow
  tooltipInput: TooltipInputPriority
  conversationOrdinal?: number
  selected: boolean
  isSelected?: (row: WorkLedgerItemRow) => boolean
  onSelect: (row: WorkLedgerItemRow) => void
  rows: RowBindings
}) {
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

  const canDownload = () => row().kind !== "chat" && !!row().directory
  const showDownloadActions = getHostTransport().kind !== "tauri"
  const hasActions = () => true
  const rowActions = useTaskRowActionsKeyboard(hasActions)
  const rowMenu = useDisclosure()

  const actions = props.rows.createRowActions(row, rowActions.getMainButton, rowMenu.close)
  const { busy, canStop } = actions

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
      data-row-key={ledgerRowKey(row())}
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
        data-row-key={ledgerRowKey(row())}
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
                void actions.rename()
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
                    <span>{formatNumber((row() as WorkLedgerMissionRow).taskStats.total)}</span>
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
                      onSelect={() => void actions.stop()}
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
                      onSelect={() => void actions.download()}
                    >
                      <Icon name="download" />
                      {downloadLabel()}
                    </DropdownMenu.Item>
                  </Show>
                  <Show when={row().kind === "chat" && row().archived === undefined && actions.canFork()}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      data-ui="chat-row-fork"
                      disabled={busy()}
                      onSelect={() => void actions.fork("shared")}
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
                        onSelect={() => void actions.fork("worktree")}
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
                    onSelect={() => void actions.togglePin()}
                  >
                    <Icon name="pin" />
                    {row().pinned ? t("work_ledger.action.unpin") : t("work_ledger.action.pin")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    data-ui={`${row().kind}-row-rename`}
                    disabled={busy()}
                    onSelect={() => void actions.rename()}
                  >
                    <Icon name="edit" />
                    {workLedgerRenameLabel(row())}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    data-ui={archiveDataUi()}
                    disabled={busy()}
                    onSelect={() => void actions.archive()}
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
                  rows={props.rows}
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
  rows: RowBindings
}) {
  return (
    <li
      class="work-row-child"
      data-ui="work-ledger-child-task"
      data-kind="task"
      data-task-id={props.task.id}
      data-status={props.task.activityStatus}
      style={props.rows.childRowStyle(props.insertionIndex)}
    >
      <WorkLedgerRowView
        row={props.task}
        tooltipInput={props.tooltipInput}
        selected={props.selected}
        isSelected={props.isSelected}
        onSelect={props.onSelect}
        rows={props.rows}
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
  rows: RowBindings
  focusExpandedRow: WorkLedgerController["focusExpandedRow"]
  onCreateChat: WorkLedgerProps["onCreateChat"]
  onOpenProjectDirectory: WorkLedgerProps["onOpenProjectDirectory"]
  onRenameProject: WorkLedgerProps["onRenameProject"]
  onPromoteProject: WorkLedgerProps["onPromoteProject"]
  onSetProjectPinned: (project: WorkLedgerProjectRow, pinned: boolean) => void | Promise<void>
  onDeleteProject: WorkLedgerProps["onDeleteProject"]
  onSelectProject: WorkLedgerProps["onSelectProject"]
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
      onExpansionFocus={props.focusExpandedRow}
    >
      {(row) => (
        <WorkLedgerRowView
          row={row}
          tooltipInput={props.tooltipInput}
          conversationOrdinal={props.conversationOrdinal(row)}
          selected={props.selected(row)}
          isSelected={props.selected}
          onSelect={props.onSelect}
          rows={props.rows}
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

export function WorkLedgerView(props: WorkLedgerProps & {
  controller: WorkLedgerController
  childRowStyle: RowBindings["childRowStyle"]
}) {
  const {
    refs, missionCounts, busyMissionLanes, oneListGroups, loading, error, directoryCollapse, reload,
    pinnedProjects, unpinnedGroups, directoryHints, recentGroup, conversationOrdinals, selected, canLocate,
    finishLocate, focusFirstExpandedProject, focusExpandedRow, locateCurrentWork, revealGroup, revealRow,
    selectRow, createRowActions, startMulticaImportInCurrentDirectory, startGlobalChat, prepareStartFromScratch,
    finishCreateMenuClose, updateProjectPinned, updateWorkLedgerOrganization, updateWorkLedgerSort,
  } = props.controller
  const rows = { createRowActions, childRowStyle: props.childRowStyle }
  const tooltipInput = createTooltipInputPriority()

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
      rows={rows}
      focusExpandedRow={focusExpandedRow}
      onCreateChat={props.onCreateChat}
      onOpenProjectDirectory={props.onOpenProjectDirectory}
      onRenameProject={props.onRenameProject}
      onPromoteProject={props.onPromoteProject}
      onSetProjectPinned={updateProjectPinned}
      onDeleteProject={props.onDeleteProject}
      onSelectProject={props.onSelectProject}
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
        ref={(element) => { refs.projectsScrollRef = element }}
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
          <div ref={(element) => { refs.projectsHeading = element }} class="work-ledger-section-title oc-section-heading" role="heading" aria-level={2} tabIndex={-1}>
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
              title={t(canLocate() ? "work_ledger.locate_current" : "work_ledger.locate_unavailable")}
              aria-label={t("work_ledger.locate_current")}
              disabled={loading() || Boolean(error()) || !canLocate()}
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
                  onCloseAutoFocus={finishCreateMenuClose}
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
          retryRef={(button) => { refs.listRetryButton = button }}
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
