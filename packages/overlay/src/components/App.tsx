import { Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js"
import { AppDialogHost } from "./AppDialogHost"
import { CommandPalette } from "./CommandPalette"
import { openQuickOpenDialog, QuickOpenDialog } from "./QuickOpenDialog"
import { ConnectionBadge } from "./ConnectionBadge"
import { ConfigDialogHost } from "./ConfigDialogHost"
import { ConnectionBanner } from "./ConnectionBanner"
import { FloatingStatusHud } from "./FloatingStatusHud"
import { ProjectMemoryBanner } from "./ProjectMemoryBanner"
import { BrowserExtensionInstallPrompt } from "./BrowserExtensionInstallPrompt"
import { ProviderDiscoveryBanner } from "./ProviderDiscoveryBanner"
import { RailNoticeTray } from "./ui/RailNoticeCard"
import { ChatHeaderRightDockToggle } from "./ChatHeaderRightDockToggle"
import { ChatHeaderRsiDockToggle } from "./ChatHeaderRsiDockToggle"
import { RsiRightDock } from "./RsiRightDock"
import { ConversationAgentRail } from "./ConversationAgentRail"
import { Icon } from "./ui/Icon"
import { ImagePreviewHost } from "./ImagePreview"
import { AttachmentPreviewHost } from "./AttachmentPreview"
import { HistoryCitationHost } from "./HistoryCitation"
import { RsiEvolutionBubbleHost } from "./RsiEvolutionBubbleHost"
import { InteractionDialogHost } from "./InteractionDialogHost"
import { SidebarVersionLabel } from "./SidebarVersionLabel"
import { SidebarUpdateButton } from "./SidebarUpdateButton"
import { TaskStatusHeader } from "./TaskStatusHeader"
import { ContinuousGoalControl } from "./ContinuousGoalControl"
import { WorkOutcomeBadge } from "./WorkOutcomeBadge"
import { SessionForkLineagePill } from "./SessionForkLineagePill"
import { canForkChatInWorktree, type SessionForkIsolation } from "../services/session-fork"
import { TitlebarBrand } from "./titlebar/TitlebarBrand"
import { TitlebarMenubar } from "./titlebar/TitlebarMenubar"
import { TitlebarNavigation } from "./titlebar/TitlebarNavigation"
import { WindowControls } from "./WindowControls"
import { WorkspaceEditorLaunchers, workspaceEditorLaunchersAvailable } from "./WorkspaceEditorLaunchers"
import { ProjectRuntimeToolbarActions } from "./TaskDirBar"
import type { TaskBrowserPreviewRead } from "../services/browser-preview-target-read"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { formatErrorDetails } from "../services/diagnostics"
import { ArchiveStateUnconfirmedError } from "../services/archive-state"
import { activeDirectory } from "../services/workspace"
import { localeTag, t } from "../utils/i18n"
import { conversationExperienceIcon } from "../services/conversation-experience"
import type { RightDockPanel } from "./RightDock"
import { activeSessionID, boardStore, rootTaskSessionID } from "../store/board"
import { BrowserSessionMenu, BrowserSessionScope } from "./BrowserLiveViewSurface"
import { appStore } from "../store/app"
import { dialogStore } from "../store/dialog"
import { rightDockExpanded } from "../store/right-dock"
import { rsiDockExpanded } from "../store/rsi-dock"
import { prewarmCommandMenuSurface } from "../services/command-menu-surface"
import type { AutomationRunSession } from "../services/automations"
import type { WorkLedgerChatRow, WorkLedgerItemRow, WorkLedgerMissionRow } from "../services/work-ledger"
import { ChatViewTitle, type CopyConversationDebug } from "./App.chat-title"

const MAILBOX_HOVER_OPEN_DELAY_MILLISECONDS = 180

export interface AppProps {
  sidebarToggle: JSX.Element
  leftPanelActions: JSX.Element
  workLedger: JSX.Element
  mailbox: JSX.Element
  primarySurface: () => "conversation" | "mission-board" | "space"
  sideChatVisible: boolean
  missionBoard: JSX.Element
  artifactSpace: JSX.Element
  onOpenSpace?: () => void
  conversation: (container: HTMLDivElement) => JSX.Element
  composer: (onGoal: () => (() => void) | undefined, goalHud: () => JSX.Element) => JSX.Element
  homeActive: boolean
  rightDock: JSX.Element
  logViewer: JSX.Element
  onOpenRightDockPanel: (panel: RightDockPanel) => void
  onOpenProjectFiles: () => void
  onOpenTerminal: () => void
  onOpenWorkspaceSearch: () => void
  onNewBrowserTab: () => void
  onReopenClosedRightDockTab: () => void
  taskBrowserPreview: TaskBrowserPreviewRead
  onOpenSubagentConversation: (sessionID: string) => void
  onOpenRightDockAddMenu: () => void
  onNewChat: () => Promise<void>
  composerDraftKey?: string
  hasStagedAttachments?: boolean
  onSelectMission: (row: WorkLedgerMissionRow) => Promise<void>
  onSelectProject: (directory: string) => Promise<void>
  onSelectTask: (taskID: string, directory: string) => Promise<void>
  onSelectChat: (sessionID: string, directory: string, experience: "chat" | "work") => Promise<void>
  conversationExperience: () => "chat" | "work" | undefined
  conversationTitle: () => string
  conversationItem: () => WorkLedgerItemRow | null
  conversationReadError: () => unknown
  conversationReadRetained: () => boolean
  conversationReadRetrying: boolean
  onRetryConversationRead: () => Promise<void>
  restoringConversation: boolean
  conversationRestoreError: unknown
  onRestoreConversation: () => Promise<void>
  onCopyConversationDebug: CopyConversationDebug
  onConversationPinnedChange: (row: WorkLedgerItemRow, pinned: boolean) => void | Promise<void>
  onRenameConversationItem: (row: WorkLedgerItemRow) => void | Promise<void>
  onArchiveConversationItem: (row: WorkLedgerItemRow) => void | Promise<void>
  onForkConversation?: (row: WorkLedgerChatRow, isolation: SessionForkIsolation) => void | Promise<void>
  onOpenAutomationSession: (session: AutomationRunSession) => Promise<void>
  onOpenArchivedItem: (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => Promise<void>
}

export function App(props: AppProps) {
  createEffect(() => {
    if (!appStore.connected) return
    const timer = window.setTimeout(() => prewarmCommandMenuSurface(), 350)
    onCleanup(() => window.clearTimeout(timer))
  })
  const filesAvailable = createMemo(() => appStore.connected && Boolean(activeDirectory().trim()))
  const conversationIsMission = () => {
    const source = boardStore.selectedSource
    return props.conversationItem()?.kind === "mission" || (source?.kind === "session" && source.sessionKind === "mission")
  }
  const conversationFailure = createMemo(() => {
    const read = props.conversationReadError()
    if (read) return { kind: "read" as const, cause: read }
    const restore = props.conversationRestoreError
    if (restore) return { kind: "restore" as const, cause: restore }
  })
  const openProjectFiles = () => {
    if (filesAvailable()) props.onOpenProjectFiles()
  }
  const [goalOpenRequest, setGoalOpenRequest] = createSignal(0)
  const openGoalForm = () => setGoalOpenRequest((value) => value + 1)
  const composerGoalAction = createMemo<(() => void) | undefined>(() =>
    !props.homeActive && props.conversationItem() ? openGoalForm : undefined,
  )
  const goalReadOnly = () => !props.homeActive && props.conversationItem()?.archived !== undefined
  const renderGoalHud = () => (
    <Show when={!props.homeActive && props.conversationItem()}>
      {(item) => (
        <ContinuousGoalControl
          presentation="hud"
          readOnly={goalReadOnly()}
          openRequest={goalOpenRequest()}
          ownerLabel={props.conversationTitle()}
          composerDraftKey={props.composerDraftKey}
          hasStagedAttachments={props.hasStagedAttachments}
          selectionEpoch={boardStore.selectEpoch}
          owner={(() => {
            const current = item()
            return {
              kind: current.kind,
              id: current.kind === "task" ? current.id : current.sessionID,
              directory: current.directory,
            }
          })()}
        />
      )}
    </Show>
  )
  let chatScroll!: HTMLDivElement
  let mailboxHoverOpenTimer: number | undefined
  let mailboxHoverCloseTimer: number | undefined
  const [mailboxHoverPreview, setMailboxHoverPreview] = createSignal(false)
  const [mailboxPinned, setMailboxPinned] = createSignal(false)
  const mailboxVisible = () => mailboxPinned() || mailboxHoverPreview()

  function cancelMailboxHoverOpen(): void {
    if (mailboxHoverOpenTimer !== undefined) window.clearTimeout(mailboxHoverOpenTimer)
    mailboxHoverOpenTimer = undefined
  }

  function cancelMailboxHoverClose(): void {
    if (mailboxHoverCloseTimer !== undefined) window.clearTimeout(mailboxHoverCloseTimer)
    mailboxHoverCloseTimer = undefined
  }

  function scheduleMailboxHoverPreview(): void {
    cancelMailboxHoverClose()
    cancelMailboxHoverOpen()
    mailboxHoverOpenTimer = window.setTimeout(() => {
      openMailboxHoverPreview()
    }, MAILBOX_HOVER_OPEN_DELAY_MILLISECONDS)
  }

  function scheduleMailboxHoverPreviewClose(): void {
    cancelMailboxHoverOpen()
    cancelMailboxHoverClose()
    mailboxHoverCloseTimer = window.setTimeout(() => {
      mailboxHoverCloseTimer = undefined
      setMailboxHoverPreview(false)
    }, MAILBOX_HOVER_OPEN_DELAY_MILLISECONDS)
  }

  function openMailboxHoverPreview(): void {
    cancelMailboxHoverOpen()
    setMailboxHoverPreview(true)
  }

  function toggleMailbox(): void {
    cancelMailboxHoverOpen()
    cancelMailboxHoverClose()
    if (mailboxPinned()) {
      setMailboxPinned(false)
      setMailboxHoverPreview(false)
      return
    }
    setMailboxPinned(true)
  }

  onCleanup(() => {
    cancelMailboxHoverOpen()
    cancelMailboxHoverClose()
  })

  return (
    <>
      <header class="titlebar oc-material-glass" id="titlebar">
        <div class="titlebar-top-row" data-tauri-drag-region>
          <div class="titlebar-left" data-tauri-drag-region>
            <div id="solidSidebarToggle">{props.sidebarToggle}</div>
            <div id="solidTitlebarNavigation">
              <TitlebarNavigation />
            </div>
            <div id="solidTitlebarMenu">
              <TitlebarMenubar onNewChat={props.onNewChat} />
            </div>
          </div>
          <div class="titlebar-spacer" data-tauri-drag-region />
          <WindowControls />
        </div>
      </header>

      <main class="panel">
        <div class="panel-body" id="panelBody">
          <div class="workspace-page-stack" id="workspacePageStack">
            <div
              class="workspace-primary-page"
              data-active={String(!dialogStore.config.open)}
              inert={dialogStore.config.open}
            >
              <div
                class="left-activity-shell oc-material-glass"
                id="leftActivityShell"
                onMouseEnter={cancelMailboxHoverClose}
                onMouseLeave={scheduleMailboxHoverPreviewClose}
              >
                <div class="workspace-contextbar" id="workspaceContextbar" data-tauri-drag-region>
                  <div class="titlebar-brand">
                    <div id="solidTitlebarBrand">
                      <TitlebarBrand />
                    </div>
                  </div>
                  <div class="titlebar-context-spacer" data-tauri-drag-region />
                  <div class="workspace-context-actions" data-no-drag="true">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      tone="neutral"
                      class="workspace-command-action workspace-command-search"
                      data-chrome="icon-action"
                      data-ui="work-ledger-search-toggle"
                      hidden={mailboxVisible()}
                      title={t("cmdk.placeholder")}
                      aria-label={t("cmdk.placeholder")}
                      onClick={() => window.dispatchEvent(new CustomEvent("oc:open-command-palette"))}
                    >
                      <Icon name="search" size="medium" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      tone="neutral"
                      class="workspace-command-action workspace-command-mailbox"
                      data-chrome="icon-action"
                      data-ui="mailbox-toggle"
                      data-active={String(mailboxVisible())}
                      title={t("mailbox.title")}
                      aria-label={t("mailbox.title")}
                      aria-controls="leftPanelMailbox"
                      aria-expanded={mailboxVisible()}
                      onMouseEnter={scheduleMailboxHoverPreview}
                      onClick={toggleMailbox}
                    >
                      <Icon name="mailbox" size="medium" />
                    </Button>
                  </div>
                </div>
                <aside class="sidebar" id="sidebar" data-collapsed="false">
                  <div class="side-panel-content sidebar-content">
                    <div class="sidebar-header oc-surface-header">
                      <div class="sidebar-title oc-surface-header__title" id="leftPanelTitle">
                        {mailboxVisible() ? t("mailbox.title") : t("work_ledger.title")}
                      </div>
                      <div
                        class="sidebar-header-actions oc-surface-header__actions"
                        id="solidLeftPanelActions"
                        data-active={String(!mailboxVisible())}
                        hidden={mailboxVisible()}
                      >
                        {props.leftPanelActions}
                      </div>
                    </div>
                    <div
                      class="side-activity-body sidebar-activity-body"
                      id="leftPanelWork"
                      data-side-activity="work"
                      data-active={String(!mailboxVisible())}
                    >
                      <div class="sidebar-body">
                        <div class="sidebar-list session-list-panel work-ledger-panel" id="workLedgerPanel">
                          {props.workLedger}
                        </div>
                      </div>
                    </div>
                    <div
                      class="side-activity-body sidebar-activity-body"
                      id="leftPanelMailbox"
                      data-side-activity="mailbox"
                      data-active={String(mailboxVisible())}
                    >
                      <div id="solidMailboxMount" class="mailbox-panel-mount">
                        {props.mailbox}
                      </div>
                    </div>
                    <footer class="sidebar-footer" aria-label={t("titlebar.connection_diagnostics")}>
                      <div class="sidebar-footer-brand">
                        <SidebarVersionLabel />
                      </div>
                      <div class="sidebar-footer-status">
                        <span class="sidebar-connection" id="solidConnBadge">
                          <ConnectionBadge />
                        </span>
                        <SidebarUpdateButton />
                      </div>
                    </footer>
                  </div>
                </aside>
              </div>
              <div
                class="pane-resizer pane-resizer-left"
                id="leftPaneResizer"
                role="separator"
                aria-orientation="vertical"
                aria-label={t("workspace.resize_left_panel")}
                aria-controls="sidebar workspaceMain"
                aria-valuemin="0"
                aria-valuemax="0"
                aria-valuenow="0"
                tabIndex={0}
              />
              <div
                class="workspace-main"
                id="workspaceMain"
                data-right-dock-expanded={String(rightDockExpanded() || rsiDockExpanded())}
              >
                <div class="conversation-workspace" id="conversationWorkspace">
                  <section class="center-workbench" id="centerWorkbench" data-open="false">
                    <div class="center-workbench-body">
                      <div
                        class="center-workbench-view"
                        id="centerWorkbenchConversation"
                        data-workbench-view="conversation"
                        data-open={String(props.primarySurface() === "conversation")}
                        data-active={String(props.primarySurface() === "conversation")}
                      >
                        <div id="solidConversationAgentRailMount" class="conversation-agent-rail-host">
                          <ConversationAgentRail onOpenSubagentConversation={props.onOpenSubagentConversation} />
                        </div>
                        <div class="center-workbench-activity chat-conversation-activity">
                          <BrowserSessionScope sessionID={
                            appStore.connected && props.primarySurface() === "conversation" &&
                            !props.homeActive && !boardStore.taskSwitching
                              ? activeSessionID() || rootTaskSessionID()
                              : ""
                          }>
                          <section
                            class="chat"
                            id="chatSection"
                            data-empty-chat-home={String(props.homeActive)}
                            aria-busy={boardStore.taskSwitching}
                            aria-describedby={boardStore.taskSwitching ? "taskSwitchProgress" : undefined}
                          >
                            <div
                              class="task-switch-progress"
                              id="taskSwitchProgress"
                              role="progressbar"
                              aria-label={t("workspace.loading_conversation")}
                              aria-hidden={!boardStore.taskSwitching}
                              data-active={String(boardStore.taskSwitching)}
                            />
                            <Show when={props.homeActive}>
                              <div class="chat-home-dock-toggle" data-ui="chat-home-dock-toggle">
                                <ChatHeaderRsiDockToggle />
                                <ChatHeaderRightDockToggle />
                              </div>
                            </Show>
                            <header class="chat-header oc-surface-header">
                              <div class="chat-header-main oc-surface-header__main">
                                <span class="chat-title-icon" id="solidChatTitleIcon" aria-hidden="true">
                                  <Icon
                                    name={
                                      props.conversationExperience()
                                        ? conversationExperienceIcon(props.conversationExperience()!)
                                        : "file-document"
                                    }
                                    size="medium"
                                  />
                                </span>
                                <ChatViewTitle
                                  active={props.primarySurface() === "conversation" && !props.homeActive && !dialogStore.config.open}
                                  title={props.conversationTitle}
                                  item={props.conversationItem}
                                  onCopyDebug={props.onCopyConversationDebug}
                                  onPinnedChange={props.onConversationPinnedChange}
                                  onRename={props.onRenameConversationItem}
                                  onArchive={props.onArchiveConversationItem}
                                  onForkChat={props.onForkConversation}
                                />
                                <WorkOutcomeBadge item={props.conversationItem()} />
                                <SessionForkLineagePill
                                  item={props.conversationItem}
                                  onSelectChat={props.onSelectChat}
                                />
                                <div class="chat-header-status" id="solidTaskStatusMount">
                                <TaskStatusHeader item={props.conversationItem} />
                                </div>
                              </div>
                              <div class="chat-header-meta oc-surface-header__actions">
                                <div class="chat-header-actions" data-no-drag="true">
                                  <BrowserSessionMenu />
                                  <Show
                                    when={
                                      props.conversationItem()?.kind === "chat" &&
                                      props.conversationItem()?.archived === undefined &&
                                      props.onForkConversation
                                    }
                                  >
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      tone="neutral"
                                      onClick={() => {
                                        const row = props.conversationItem()
                                        if (row?.kind === "chat") void props.onForkConversation?.(row, "shared")
                                      }}
                                      aria-label={t("fork.action.session")}
                                      title={t("fork.action.session")}
                                      data-ui="header-fork-session"
                                    >
                                      <Icon name="git-fork" size="medium" />
                                    </Button>
                                  </Show>
                                  <Show when={boardStore.selectedSource}>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      tone="neutral"
                                      disabled={!(activeSessionID() || rootTaskSessionID())}
                                      onClick={() => props.onOpenRightDockPanel("side-chat")}
                                      aria-label={t("side_chat.title")}
                                      title={t("side_chat.title")}
                                      data-ui="open-side-chat"
                                    >
                                      <Icon name="side-chat" size="medium" />
                                    </Button>
                                  </Show>
                                  <Show when={workspaceEditorLaunchersAvailable()}>
                                    <div id="solidChatHeaderEditorLaunchers">
                                      <WorkspaceEditorLaunchers />
                                    </div>
                                  </Show>
                                  <div id="solidChatHeaderRuntimeActions">
                                    <ProjectRuntimeToolbarActions
                                      anchorVisible={
                                        props.primarySurface() === "conversation" &&
                                        !props.homeActive &&
                                        !dialogStore.config.open
                                      }
                                      onOpenRightDockPanel={props.onOpenRightDockPanel}
                                      taskBrowserPreview={props.taskBrowserPreview}
                                      onOpenSubagentConversation={props.onOpenSubagentConversation}
                                      onOpenRightDockAddMenu={props.onOpenRightDockAddMenu}
                                      trailingAction={
                                        <div id="solidChatHeaderRightDockToggle">
                                          <ChatHeaderRsiDockToggle />
                                          <ChatHeaderRightDockToggle />
                                        </div>
                                      }
                                    />
                                  </div>
                                </div>
                              </div>
                            </header>
                            <div class="chat-content-frame" id="chatContentFrame">
                              <div class="chat-message-pane" id="chatMessagePane">
                                <Show when={props.conversationItem()?.archived !== undefined}>
                                    <Feedback id="archivedWorkNotice" tabIndex={-1} tone="neutral"
                                      aria-labelledby="archivedWorkNoticeTitle" aria-describedby="archivedWorkNoticeMessage"
                                      title={<span id="archivedWorkNoticeTitle">{t("archive.archived_at", {
                                        time: new Intl.DateTimeFormat(localeTag(), { dateStyle: "medium", timeStyle: "short" }).format(props.conversationItem()!.archived!),
                                      })}</span>} actions={
                                      <Button type="button" variant="outline" size="sm" tone="neutral"
                                        disabled={props.restoringConversation}
                                        onClick={() => void props.onRestoreConversation()}>
                                        {props.restoringConversation
                                          ? t("work_ledger.restoring")
                                          : t(conversationIsMission() ? "work_ledger.restore_mission" : "work_ledger.restore")}
                                      </Button>
                                    }>
                                      <span id="archivedWorkNoticeMessage">
                                        {t(conversationIsMission() ? "work_ledger.archived_mission_readonly" : "work_ledger.archived_readonly")}
                                      </span>
                                    </Feedback>
                                </Show>
                                <Show when={conversationFailure()}>
                                  {(failure) => (
                                    <Feedback
                                      tone="error"
                                      title={failure().kind === "read"
                                        ? t(conversationIsMission() ? "work_ledger.selection_mission_error" : "work_ledger.selection_error")
                                        : failure().cause instanceof ArchiveStateUnconfirmedError
                                          ? t("archive.restore_unconfirmed")
                                          : t(conversationIsMission() ? "work_ledger.restore_mission_error" : "work_ledger.restore_error")}
                                      details={[
                                        formatErrorDetails(failure().cause),
                                        failure().kind === "read" ? formatErrorDetails(props.conversationRestoreError) : "",
                                      ].filter(Boolean).join("\n\n")}
                                      actions={
                                        <Button type="button" variant="outline" size="sm" tone="neutral" class="conversation-read-retry"
                                          aria-disabled={props.conversationReadRetrying || undefined}
                                          aria-busy={props.conversationReadRetrying || undefined}
                                          onClick={() => {
                                            if (props.conversationReadRetrying) return
                                            const retry = failure().kind === "read"
                                              ? props.onRetryConversationRead : props.onRestoreConversation
                                            void retry().catch(() => {})
                                          }}>
                                          {t(props.conversationReadRetrying ? "common.retrying" : "common.retry")}
                                        </Button>
                                      }
                                    >
                                      {failure().kind === "read"
                                        ? t(props.conversationReadRetained() ? "work_ledger.selection_error_retained" : "work_ledger.selection_error_hint")
                                        : failure().cause instanceof ArchiveStateUnconfirmedError
                                          ? t("work_ledger.restore_unconfirmed_hint")
                                          : t(conversationIsMission() ? "work_ledger.restore_mission_error_hint" : "work_ledger.restore_error_hint")}
                                    </Feedback>
                                  )}
                                </Show>
                                <Show when={appStore.workspaceLocationError}>
                                  {(error) => (
                                    <Feedback
                                      tone="error"
                                      title={t("workspace.location_open_failed_title")}
                                      details={formatErrorDetails(error())}
                                    >
                                      {t("workspace.location_open_failed_message")}
                                    </Feedback>
                                  )}
                                </Show>
                                <div class="conversation-body" id="conversationBody">
                                  <div class="conversation-scroll-shell">
                                    <div
                                      class="chat-scroll session-content"
                                      id="chatScroll"
                                      aria-label={t("chat.title")}
                                      tabIndex={0}
                                      ref={chatScroll}
                                    >
                                      {props.conversation(chatScroll)}
                                    </div>
                                    <div class="chat-home-composition" id="chatHomeComposition">
                                      <div id="solidChatHomePromptMount" />
                                      <div id="solidChatComposer">
                                        <Show when={props.primarySurface() === "conversation"}>
                                          <ProjectMemoryBanner />
                                        </Show>
                                        {props.composer(composerGoalAction, renderGoalHud)}
                                      </div>
                                      <div id="solidChatHomeAfterMount" />
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </section>
                          </BrowserSessionScope>
                        </div>
                      </div>
                      <div
                        class="center-workbench-view"
                        id="centerWorkbenchMissionBoard"
                        data-workbench-view="mission-board"
                        data-open={String(props.primarySurface() === "mission-board")}
                        data-active={String(props.primarySurface() === "mission-board")}
                      >
                        <div class="center-workbench-activity mission-board-activity">
                          <Show when={props.primarySurface() === "mission-board"}>
                            <div class="memory-banner-board-slot">
                              <ProjectMemoryBanner />
                            </div>
                          </Show>
                          {props.missionBoard}
                        </div>
                      </div>
                      <div
                        class="center-workbench-view"
                        id="centerWorkbenchSpace"
                        data-workbench-view="space"
                        data-open={String(props.primarySurface() === "space")}
                        data-active={String(props.primarySurface() === "space")}
                      >
                        <div class="center-workbench-activity artifact-space-activity">
                          {props.artifactSpace}
                        </div>
                      </div>
                      <Show when={props.primarySurface() !== "conversation" && !dialogStore.config.open}>
                        <FloatingStatusHud variant="floating" />
                      </Show>
                    </div>
                  </section>
                </div>
                <div
                  class="right-dock-resizer"
                  id="rightDockResizer"
                  data-open="false"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t("workspace.resize_right_panel")}
                  title={t("right_dock.resizer_hint")}
                  aria-controls="rightDock"
                  aria-hidden="true"
                  tabIndex={-1}
                />
                <aside
                  class="right-dock"
                  id="rightDock"
                  data-open="false"
                  aria-label={t("right_dock.tools_panel")}
                  aria-hidden="true"
                >
                  {props.rightDock}
                </aside>
                <div
                  class="rsi-dock-resizer"
                  id="rsiDockResizer"
                  data-open="false"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t("rsi.dock.resize")}
                  title={t("rsi.dock.resizer_hint")}
                  aria-controls="rsiDock"
                  aria-hidden="true"
                  tabIndex={-1}
                />
                <aside
                  class="rsi-dock"
                  id="rsiDock"
                  data-open="false"
                  aria-label={t("rsi.dock.aria_label")}
                  aria-hidden="true"
                >
                  <RsiRightDock />
                </aside>
              </div>
            </div>
            <ConfigDialogHost
              onOpenAutomationSession={props.onOpenAutomationSession}
              onOpenArchivedItem={props.onOpenArchivedItem}
            />
          </div>
        </div>
      </main>

      <div id="connectionBannerHost">
        <ConnectionBanner />
      </div>
      <RailNoticeTray
        id="providerDiscoveryBubbleHost"
        ariaLabel={t("rail_notice.tray_aria_label")}
      >
        <Show when={!dialogStore.config.open}>
          <BrowserExtensionInstallPrompt />
          <ProviderDiscoveryBanner />
        </Show>
      </RailNoticeTray>
      <div id="commandPaletteHost">
        <CommandPalette
          onNewChat={props.onNewChat}
          onForkCurrentChat={
            props.conversationItem()?.kind === "chat" &&
            props.conversationItem()?.archived === undefined &&
            props.onForkConversation
              ? async (isolation) => {
                  const row = props.conversationItem()
                  if (row?.kind === "chat") await props.onForkConversation?.(row, isolation)
                }
              : undefined
          }
          canForkCurrentWorktree={
            props.conversationItem()?.kind === "chat" &&
            canForkChatInWorktree(props.conversationItem() as WorkLedgerChatRow)
          }
          onOpenGoal={props.primarySurface() === "conversation" && !props.homeActive && props.conversationItem() ? openGoalForm : undefined}
          goalReadOnly={goalReadOnly()}
          onOpenFiles={filesAvailable() ? openProjectFiles : undefined}
          onQuickOpenFile={filesAvailable() ? openQuickOpenDialog : undefined}
          onOpenSpace={props.onOpenSpace}
          onOpenRightDockPanel={props.onOpenRightDockPanel}
          onOpenTerminal={activeDirectory().trim() ? props.onOpenTerminal : undefined}
          onOpenSearch={activeDirectory().trim() ? props.onOpenWorkspaceSearch : undefined}
          onNewBrowserTab={props.onNewBrowserTab}
          onReopenClosedRightDockTab={props.onReopenClosedRightDockTab}
          onSelectProject={props.onSelectProject}
          onSelectMission={props.onSelectMission}
          onSelectTask={props.onSelectTask}
          onSelectChat={props.onSelectChat}
        />
        <QuickOpenDialog />
      </div>
      <div id="appDialogHost">
        <AppDialogHost />
      </div>
      <div id="sessionDialogHost">
      </div>
      <div id="interactionDialogHost">
        <InteractionDialogHost deferred={props.sideChatVisible} />
      </div>
      <div id="imagePreviewHost">
        <ImagePreviewHost />
      </div>
      <AttachmentPreviewHost />
      <HistoryCitationHost />
      <RsiEvolutionBubbleHost />
      <div id="solidLogViewer">{props.logViewer}</div>
    </>
  )
}
