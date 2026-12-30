import { createRowPages } from "../DeliveryRows"
import { Tooltip } from "../ui/Tooltip"
import type { TooltipInputPriority } from "../ui/createTooltipInputPriority"
import { WorkOutcomeBadge } from "../WorkOutcomeBadge"
import { DropdownMenu } from "../ui/DropdownMenu"
import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import type { DisambiguatedTitleParts } from "../../utils/task-display-title"
import {
  workLedgerArchiveLabel,
  workLedgerConversationTitle,
  workLedgerPresentationLabel,
  workLedgerPresentationStatus,
  workLedgerProject,
  workLedgerRenameLabel,
  type WorkLedgerChatRow,
  type WorkLedgerItemRow,
  type WorkLedgerMissionRow,
  type WorkLedgerTaskRow,
} from "../../services/work-ledger"
import { isWorkLedgerRowUnread } from "../../services/work-ledger-unread"
import { getHostTransport } from "../../services/host-transport-runtime"
import { composerDraftText, workspaceComposerDraftKey } from "../../services/composer-draft"
import { detailStamp, relativeTime } from "../../utils/time"
import { useNowTick } from "../../services/clock"
import { formatNumber, t } from "../../utils/i18n"
import { projectLedgerDisplayName, projectNameWithDirectoryHint } from "../../utils/project-directory"
import { formatLocalizedSessionTitle } from "../../utils/session-title"
import { Icon } from "../ui/Icon"
import { canForkChatInWorktree } from "../../services/session-fork"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { LedgerRowMainButton } from "../LedgerRowMainButton"
import { useTaskRowActionsKeyboard } from "../useTaskRowActionsKeyboard"
import { useDisclosure } from "../../solid/disclosure"
import {
  type WorkLedgerController,
  ledgerRowKey,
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

export interface RowBindings {
  createRowActions: WorkLedgerController["createRowActions"]
  childRowStyle: (insertionIndex: number) => JSX.CSSProperties
}

export function WorkLedgerRowView(props: {
  row: WorkLedgerItemRow
  tooltipInput: TooltipInputPriority
  conversationOrdinal?: number
  itemTitleParts?: (row: WorkLedgerItemRow) => DisambiguatedTitleParts | undefined
  selected: boolean
  isSelected?: (row: WorkLedgerItemRow) => boolean
  onSelect: (row: WorkLedgerItemRow) => void
  onMenuOpenChange?: (open: boolean) => void
  rows: RowBindings
  showProjectBadge?: boolean
  directoryHint?: string
}) {
  const row = () => props.row
  const hasLocalDraft = createMemo(() => {
    const current = row()
    return current.kind === "chat" && composerDraftText(workspaceComposerDraftKey("", current.sessionID, "")).trim().length > 0
  })
  const titleParts = () => props.itemTitleParts?.(row())
  const presentationTitle = () =>
    titleParts()?.full ?? workLedgerConversationTitle(row(), props.conversationOrdinal)
  const tooltipTitle = () => presentationTitle().trim() || row().title.trim()
  const actionsLabel = () => {
    const title = presentationTitle().trim()
    return title ? t("work_ledger.action.more_for", { title }) : t("work_ledger.action.more")
  }
  const tooltipFolderName = () => {
    const directory = row().directory.trim()
    if (!directory) return ""
    const name = projectLedgerDisplayName({
      directory,
      customName: workLedgerProject(directory)?.title,
      unknownName: "",
      implicitProjectName: t("work_ledger.implicit_project_row"),
    }).trim()
    return name ? projectNameWithDirectoryHint(name, props.directoryHint) : ""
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
    const title = fork.sourceTitle?.trim()
    if (title) return formatLocalizedSessionTitle(title)
    if (fork.sourceAvailable === false) return t("fork.lineage.deleted_source_short")
    return fork.sourceSessionID.slice(0, 12)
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
  const taskTotal = () => formatNumber((row() as WorkLedgerMissionRow).taskStats.total)
  const taskDescription = () => [t("mission.ledger.tasks_label"), taskTotal()].join(" · ")
  const [pointerWithinMission, setPointerWithinMission] = createSignal(false)
  const [childMenuOpenCount, setChildMenuOpenCount] = createSignal(0)
  const hasSelectedMissionTask = () => selectedChildIndex() >= 0
  const showChildren = () =>
    hasMissionTasks() && (hasSelectedMissionTask() || pointerWithinMission() || missionFocused() || childMenuOpenCount() > 0)
  const handleChildMenuOpenChange = (open: boolean) => {
    setChildMenuOpenCount((count) => Math.max(0, count + (open ? 1 : -1)))
  }
  const childPages = createRowPages(() => showChildren() ? missionChildren() : [], selectedChildIndex)
  const rowLoading = () => workLedgerPresentationStatus(row()) === "active"
  const turnUnread = () => !rowLoading() && isWorkLedgerRowUnread(row())
  const cancellationPending = () => row().kind === "task" && taskCancellationPending(row() as WorkLedgerTaskRow)

  const canDownload = () => row().kind !== "chat" && !!row().directory
  const showDownloadActions = getHostTransport().kind !== "tauri"
  const hasActions = () => true
  const rowActions = useTaskRowActionsKeyboard(hasActions)
  const rowMenu = useDisclosure()
  createEffect(() => {
    const open = rowMenu.open()
    props.onMenuOpenChange?.(open)
  })
  onCleanup(() => {
    if (rowMenu.open()) props.onMenuOpenChange?.(false)
  })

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
      data-children-open={showChildren() ? "true" : undefined}
      data-pointer-within={hasMissionTasks() && pointerWithinMission() ? "true" : undefined}
      data-has-selected-child={hasSelectedMissionTask() ? "true" : undefined}
      data-child-menu-open={hasMissionTasks() && childMenuOpenCount() > 0 ? "true" : undefined}
      onFocusIn={() => setMissionFocused(true)}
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
              aria-description={hasMissionTasks() ? taskDescription() : undefined}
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
              <div class="work-row-content" data-has-project-badge={props.showProjectBadge && tooltipFolderName() ? "true" : undefined}>
                <div class="task-row-head work-row-head">
                  <Show when={hasMissionTasks()}>
                    <span
                      class="work-row-task-disclosure"
                      data-ui="mission-task-disclosure"
                      title={taskDescription()}
                      aria-hidden="true"
                    >
                      <span>{taskTotal()}</span>
                      <Icon name="chevron" />
                    </span>
                  </Show>
                  <span class="work-row-title">
                    <span class="work-row-title-base">
                      {titleParts()?.suffix ? titleParts()!.base : presentationTitle()}
                    </span>
                    <Show when={titleParts()?.suffix}>
                      {(suffix) => (
                        <>
                          {" "}
                          <span class="work-row-title-suffix">{suffix()}</span>
                        </>
                      )}
                    </Show>
                  </span>
                  <Show when={row().pinned}>
                    <span
                      class="work-row-pin-mark"
                      data-ui="work-row-pin-mark"
                      aria-hidden="true"
                    >
                      <Icon name="pin" size="compact" />
                    </span>
                  </Show>
                  <Show when={chatForkInfo()}>
                    {(fork) => (
                      <Show when={fork().isolation === "worktree" || !titleParts()?.suffix}>
                        <span
                          class="work-row-fork-mark"
                          data-ui="work-row-fork-mark"
                          data-isolation={fork().isolation}
                          aria-hidden="true"
                        >
                          <Icon name={fork().isolation === "worktree" ? "git-branch" : "git-fork"} size="compact" />
                        </span>
                      </Show>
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
                  <Show
                    when={pendingInteractionCount(row()) > 0}
                    fallback={<WorkOutcomeBadge item={row()} compact />}
                  >
                    <Badge
                      class="work-row-attention"
                      tone="warn"
                    size="sm"
                    data-ui="work-row-attention"
                    data-count={String(pendingInteractionCount(row()))}
                    role="img"
                    aria-label={`${t("detail.pending_interactions")}: ${formatNumber(pendingInteractionCount(row()))}`}
                    title={`${t("detail.pending_interactions")}: ${formatNumber(pendingInteractionCount(row()))}`}
                  >
                    <Icon name="interaction-question" size="compact" />
                    <span>{formatNumber(pendingInteractionCount(row()))}</span>
                  </Badge>
                </Show>
                </div>
                <Show when={props.showProjectBadge && tooltipFolderName()}>
                  <span
                    class="work-row-project-badge"
                    data-ui="work-row-project-badge"
                    title={tooltipFolderName()}
                  >
                    {tooltipFolderName()}
                  </span>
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
                  <Show when={row().pinned}>
                    <div class="work-ledger-tooltip__fact" data-ui="work-row-summary-pinned">
                      <Icon name="pin" size="medium" />
                      <span class="work-ledger-tooltip__fact-value">{t("work_ledger.pinned")}</span>
                    </div>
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
                  itemTitleParts={props.itemTitleParts}
                  insertionIndex={insertionIndex()}
                  selected={props.isSelected?.(task) ?? false}
                  isSelected={props.isSelected}
                  onSelect={props.onSelect}
                  onMenuOpenChange={handleChildMenuOpenChange}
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
  itemTitleParts?: (row: WorkLedgerItemRow) => DisambiguatedTitleParts | undefined
  tooltipInput: TooltipInputPriority
  insertionIndex: number
  selected: boolean
  isSelected?: (row: WorkLedgerItemRow) => boolean
  onSelect: (row: WorkLedgerItemRow) => void
  onMenuOpenChange?: (open: boolean) => void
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
        itemTitleParts={props.itemTitleParts}
        tooltipInput={props.tooltipInput}
        selected={props.selected}
        isSelected={props.isSelected}
        onSelect={props.onSelect}
        onMenuOpenChange={props.onMenuOpenChange}
        rows={props.rows}
      />
    </li>
  )
}
