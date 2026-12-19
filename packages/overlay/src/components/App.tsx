import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js"
import { AppDialogHost } from "./AppDialogHost"
import { CommandPalette } from "./CommandPalette"
import { openQuickOpenDialog, QuickOpenDialog } from "./QuickOpenDialog"
import { ConnectionBadge } from "./ConnectionBadge"
import { ConfigDialogHost } from "./ConfigDialogHost"
import { ConnectionBanner } from "./ConnectionBanner"
import { FloatingStatusHud } from "./FloatingStatusHud"
import { ProjectMemoryBanner } from "./ProjectMemoryBanner"
import { ProviderDiscoveryBanner } from "./ProviderDiscoveryBanner"
import { ChatHeaderRightDockToggle } from "./ChatHeaderRightDockToggle"
import { ChatHeaderRsiDockToggle } from "./ChatHeaderRsiDockToggle"
import { RsiRightDock } from "./RsiRightDock"
import { ConversationAgentRail } from "./ConversationAgentRail"
import { GoalDialogHost } from "./GoalDialogHost"
import { Icon } from "./ui/Icon"
import { ImagePreviewHost } from "./ImagePreview"
import { AttachmentPreviewHost } from "./AttachmentPreview"
import { HistoryCitationHost } from "./HistoryCitation"
import { RsiEvolutionBubbleHost } from "./RsiEvolutionBubbleHost"
import { InteractionDialogHost } from "./InteractionDialogHost"
import { SidebarVersionLabel } from "./SidebarVersionLabel"
import { SidebarUpdateButton } from "./SidebarUpdateButton"
import { SessionDialogHost } from "./SessionDialogHost"
import { TaskStatusHeader } from "./TaskStatusHeader"
import { ContinuousGoalControl, type GoalFormRequest, type GoalLaunchContext } from "./ContinuousGoalControl"
import type { ContinuousGoalCreateInput } from "../services/continuous-goal"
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
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { ArchiveStateUnconfirmedError } from "../services/archive-state"
import { ApiAuthorityChangedError, captureApiAuthority, getServerUrl, isApiAuthorityCurrent } from "../services/api"
import { showAppDialog } from "../services/app-dialog"
import { activeDirectory } from "../services/workspace"
import { hasOlderConversationHistory } from "../services/conversation"
import { downloadBlob } from "../services/file-download"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Popover } from "./ui/Popover"
import { Tooltip } from "./ui/Tooltip"
import { getLocale, localeTag, t } from "../utils/i18n"
import { conversationExport, type ConversationExportFormat } from "../services/conversation-export"
import { loadConversationSessionExport } from "../services/conversation-snapshot"
import { ConversationSearchDialog } from "./ConversationSearchDialog"
import { useHotkey } from "../solid/hotkey"
import { debugCopyFailureMessage } from "../utils/debug-info"
import { conversationExperienceIcon } from "../services/conversation-experience"
import { formatUsageStrip } from "../utils/format-usage"
import type { RightDockPanel } from "./RightDock"
import { activeSessionID, boardStore, rootTaskSessionID } from "../store/board"
import { BrowserSessionMenu, BrowserSessionScope } from "./BrowserLiveViewSurface"
import { appStore } from "../store/app"
import { cardTreeStore } from "../store/card-tree"
import { dialogStore } from "../store/dialog"
import { rightDockExpanded } from "../store/right-dock"
import { rsiDockExpanded } from "../store/rsi-dock"
import { openConfigDialog } from "../services/config-dialog-control"
import { prewarmCommandMenuSurface } from "../services/command-menu-surface"
import type { AutomationRunSession } from "../services/automations"
import {
  workLedgerActionFailureText,
  workLedgerArchiveLabel,
  workLedgerRenameLabel,
  type WorkLedgerChatRow,
  type WorkLedgerItemRow,
  type WorkLedgerMissionRow,
} from "../services/work-ledger"

const MAILBOX_HOVER_OPEN_DELAY_MILLISECONDS = 180

type ChatExportState =
  | { kind: "reading"; controller: AbortController }
  | { kind: "downloaded" }
  | { kind: "failed"; details: string }

type DebugCopyResult = { kind: "copied" } | { kind: "failed"; cause: unknown }
type DebugCopyState = { kind: "copying" } | DebugCopyResult
type CopyConversationDebug = (ownsAction: () => boolean) => Promise<void>

function ChatViewTitle(props: {
  active: boolean
  title: () => string
  item: () => WorkLedgerItemRow | null
  onCopyDebug: CopyConversationDebug
  onPinnedChange: (row: WorkLedgerItemRow, pinned: boolean) => void | Promise<void>
  onRename: (row: WorkLedgerItemRow) => void | Promise<void>
  onArchive: (row: WorkLedgerItemRow) => void | Promise<void>
  onForkChat?: (row: WorkLedgerChatRow, isolation: SessionForkIsolation) => void | Promise<void>
}) {
  const usageText = createMemo(() =>
    formatUsageStrip(cardTreeStore.usageAggregate, localeTag(), t("usage.table_tokens")),
  )
  const [exportState, setExportState] = createSignal<ChatExportState>()
  const exporting = () => exportState()?.kind === "reading"
  const exportFailure = () => {
    const state = exportState()
    return state?.kind === "failed" ? state : undefined
  }
  const exportStatusText = () => {
    switch (exportState()?.kind) {
      case "reading": return t("chat.exporting")
      case "downloaded": return t("chat.export_started")
      case "failed": return t("chat.export_failed")
    }
  }
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [itemActionBusy, setItemActionBusy] = createSignal(false)
  const [titleClipped, setTitleClipped] = createSignal(false)
  let disposed = false
  let titleElement: HTMLSpanElement | undefined
  let searchReturnFocus: HTMLElement | null = null
  let searchMenuTrigger: HTMLElement | undefined
  const [debugCopy, setDebugCopy] = createSignal<DebugCopyState>()
  const copyingDebug = () => debugCopy()?.kind === "copying"
  const debugCopyText = createMemo(() => {
    const feedback = debugCopy()
    if (feedback?.kind === "copying") return t("chat.debug_copying")
    if (feedback?.kind === "copied") return t("chat.debug_copy_success")
    if (feedback?.kind === "failed") return debugCopyFailureMessage(feedback.cause, t("markdown.copy_failed"))
    return ""
  })
  let debugCopyTimer: number | undefined
  let exportFeedbackTimer: number | undefined
  const conversationScope = createMemo(() => {
    const item = props.item()
    return `${boardStore.selectEpoch}:${captureApiAuthority().revision}:${item?.kind}:${item?.id}:${item?.directory}`
  })

  function clearExportFeedbackTimer(): void {
    if (exportFeedbackTimer !== undefined) window.clearTimeout(exportFeedbackTimer)
    exportFeedbackTimer = undefined
  }

  function retireExport(): void {
    const current = exportState()
    if (current?.kind === "reading") current.controller.abort()
    clearExportFeedbackTimer()
    setExportState(undefined)
  }

  function retireDebugCopy(): void {
    if (debugCopyTimer !== undefined) window.clearTimeout(debugCopyTimer)
    debugCopyTimer = undefined
    setDebugCopy(undefined)
  }

  function settleDebugCopy(result: DebugCopyResult): void {
    setDebugCopy(result)
    debugCopyTimer = window.setTimeout(() => {
      debugCopyTimer = undefined
      if (debugCopy() === result) setDebugCopy(undefined)
    }, 4000)
  }

  createEffect(on(
    conversationScope,
    () => {
      retireExport()
      setItemActionBusy(false)
      setSearchOpen(false)
      searchReturnFocus = null
      retireDebugCopy()
    },
  ))

  onCleanup(() => {
    disposed = true
    retireExport()
    retireDebugCopy()
  })

  useHotkey({
    key: "f", cmdOrCtrl: true, alt: false, shift: false, target: "window",
    when: () => props.active && !!props.item() && (searchOpen() || !document.querySelector(".dialog")),
    run: (event) => {
      if (event.defaultPrevented) return
      event.preventDefault()
      if (searchOpen()) document.getElementById("conversationSearchInput")?.focus()
      else openConversationSearch()
    },
  })

  createEffect(() => {
    if (!props.active) {
      setSearchOpen(false)
      searchReturnFocus = null
    }
  })

  function openConversationSearch(target?: HTMLElement): void {
    if (!props.active) return
    searchReturnFocus = target ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    setSearchOpen(true)
  }

  async function runItemAction(actionName: string, action: (row: WorkLedgerItemRow) => void | Promise<void>): Promise<void> {
    const row = props.item()
    if (!row || itemActionBusy()) return
    const authority = captureApiAuthority()
    const scope = conversationScope()
    const ownsAction = () => !disposed && conversationScope() === scope && isApiAuthorityCurrent(authority)
    setItemActionBusy(true)
    try {
      await action(row)
    } catch (error) {
      if (!ownsAction() || error instanceof ApiAuthorityChangedError) return
      const details = formatErrorDetails(error)
      const failure = workLedgerActionFailureText(actionName, error, row.title || row.id)
      reportError({ id: `work-ledger:header:${actionName}:${row.kind}:${row.id}`, title: failure.title, details })
      await showAppDialog({
        ...failure,
        details,
        kind: "error",
        openingGuard: ownsAction,
        returnFocusTarget: () => ownsAction() ? searchMenuTrigger ?? null : null,
      }).catch((cause) => reportError({ title: t("common.error"), details: formatErrorDetails(cause) }))
    } finally {
      if (ownsAction()) setItemActionBusy(false)
    }
  }

  async function copyDebugInfo(): Promise<void> {
    if (!props.active || copyingDebug()) return
    const authority = captureApiAuthority()
    const scope = conversationScope()
    const request = { kind: "copying" } as const
    const ownsCopy = () => !disposed && debugCopy() === request &&
      conversationScope() === scope && isApiAuthorityCurrent(authority)
    retireDebugCopy()
    setDebugCopy(request)
    try {
      await props.onCopyDebug(ownsCopy)
      if (ownsCopy()) settleDebugCopy({ kind: "copied" })
    } catch (error) {
      if (!ownsCopy()) return
      console.error("[chat-view-title] diagnostic copy failed", error)
      settleDebugCopy({ kind: "failed", cause: error })
    } finally {
      if (debugCopy() === request) setDebugCopy(undefined)
    }
  }

  async function exportConversation(format: ConversationExportFormat | "bundle"): Promise<void> {
    const row = props.item()
    if (row?.kind !== "chat" || exporting()) return
    const authority = captureApiAuthority()
    const serverUrl = getServerUrl()
    const epoch = boardStore.selectEpoch
    const request = { kind: "reading", controller: new AbortController() } as const
    const ownsExport = () => {
      const current = props.item()
      return !disposed && exportState() === request && !request.controller.signal.aborted && isApiAuthorityCurrent(authority) &&
        boardStore.selectEpoch === epoch && current?.kind === "chat" &&
        current.sessionID === row.sessionID && current.directory === row.directory
    }
    clearExportFeedbackTimer()
    setExportState(request)
    try {
      const exported = await loadConversationSessionExport(row.sessionID, row.directory, { authority, signal: request.controller.signal })
      if (!ownsExport()) return
      const options = {
        sessionID: row.sessionID, locale: getLocale(), labels: {
          sessionID: t("chat.export.session_id"), messageID: t("chat.export.message_id"),
          created: t("chat.export.created"), updated: t("chat.export.updated"),
          sessionData: t("chat.export.session_data"), messageData: t("chat.export.message_data"),
          structuredResponse: t("chat.structured_response"),
          empty: t("chat.export.empty"), stopped: t("card.cancelled_reason_title"), failed: t("card.response_failed_title"), toolFailure: t("tool.failure_summary"),
          toolSkipped: t("tool.repeat_skipped"),
        },
      }
      const file = format === "bundle"
        ? await (await import("../services/conversation-export-bundle")).exportConversationBundle(exported, options, {
          authority, signal: request.controller.signal,
        })
        : conversationExport(exported, { ...options, attachmentDestination: { kind: "server", url: serverUrl }, format })
      if (!ownsExport()) return
      const saved = await downloadBlob(
        "blob" in file ? file.blob : new Blob([file.text], { type: file.mime }), file.filename,
      )
      if (!ownsExport() || !saved) return
      const downloaded = { kind: "downloaded" } as const
      setExportState(downloaded)
      exportFeedbackTimer = window.setTimeout(() => {
        exportFeedbackTimer = undefined
        if (exportState() === downloaded) setExportState(undefined)
      }, 4000)
    } catch (error) {
      if (!ownsExport()) return
      const details = formatErrorDetails(error)
      setExportState({ kind: "failed", details })
      reportError({
        id: `chat-export:${row.sessionID}`,
        title: t("chat.export_failed"),
        details,
      })
    } finally {
      if (exportState() === request) setExportState(undefined)
    }
  }

  return (
    <div class="chat-title-group">
      <Tooltip.Root
        openDelay={160}
        closeDelay={80}
        placement="bottom-start"
        gutter={8}
        fitViewport
        onOpenChange={(open) => {
          if (open && titleElement) setTitleClipped(titleElement.scrollWidth > titleElement.clientWidth)
        }}
      >
        <Tooltip.Trigger
          as="span"
          ref={(element) => { titleElement = element }}
          class="chat-title chat-title-usage-trigger oc-surface-header__title"
          tabIndex={0}
          id="chatViewTitle"
          onDblClick={() => void copyDebugInfo()}
        >
          {props.title()}
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content class="chat-title-usage-tooltip" data-ui="chat-title-usage-tooltip">
            <Show when={titleClipped()}>
              <strong class="chat-title-usage-tooltip__title" aria-hidden="true">{props.title()}</strong>
            </Show>
            <Show when={usageText()}>
              <span class="chat-title-usage-tooltip__label">
                {t(hasOlderConversationHistory() ? "floating_hud.usage_title_loaded" : "chat.usage_aria")}
              </span>
              <strong class="chat-title-usage-tooltip__value" id="chatTitleUsage">
                {usageText()}
              </strong>
            </Show>
            <span class="chat-title-usage-tooltip__debug-hint">{debugCopyText() || t("chat.debug_copy_hint")}</span>
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
      <span class="chat-title-feedback-a11y" role="status" aria-live="polite" aria-atomic="true">
        {[debugCopyText(), exportStatusText()].filter(Boolean).join(" ")}
      </span>
      <Show when={props.item()}>
        {(item) => (
          <DropdownMenu.Root placement="bottom-start" gutter={6} fitViewport>
            <DropdownMenu.Trigger
              as={Button}
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-chrome="icon-action"
              data-ui="chat-title-more"
              ref={(element) => { searchMenuTrigger = element }}
              title={t("work_ledger.action.more")}
              aria-label={t("work_ledger.action.more")}
            >
              <Icon name="more-horizontal" size="medium" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class="chat-title-menu" data-ui="chat-title-menu">
                <DropdownMenu.Item as="button" type="button" data-ui="chat-title-find" onSelect={() => openConversationSearch(searchMenuTrigger)}>
                  <Icon name="search" size="medium" />
                  <span>{t("chat.search_action")}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Separator />
                <Show when={item().kind === "chat" && item().archived === undefined && props.onForkChat}>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    data-ui="chat-title-fork"
                    disabled={itemActionBusy()}
                    onSelect={() =>
                      void runItemAction("fork", (row) => {
                        if (row.kind === "chat") return props.onForkChat?.(row, "shared")
                      })
                    }
                  >
                    <Icon name="git-fork" size="medium" />
                    <span>{t("fork.action.session")}</span>
                  </DropdownMenu.Item>
                  <Show when={canForkChatInWorktree(item() as WorkLedgerChatRow)}>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      data-ui="chat-title-fork-worktree"
                      disabled={itemActionBusy()}
                      onSelect={() =>
                        void runItemAction("fork-worktree", (row) => {
                          if (row.kind === "chat") return props.onForkChat?.(row, "worktree")
                        })
                      }
                    >
                      <Icon name="git-branch" size="medium" />
                      <span>{t("fork.action.worktree")}</span>
                    </DropdownMenu.Item>
                  </Show>
                  <DropdownMenu.Separator />
                </Show>
                <Show when={item().kind === "chat"}>
                  <For each={["markdown", "json", "bundle"] as const}>
                    {(format) => (
                      <DropdownMenu.Item
                        as="button"
                        type="button"
                        data-ui={format === "json" ? "chat-title-export" : format === "bundle" ? "chat-title-export-bundle" : "chat-title-export-markdown"}
                        title={format === "bundle" ? t("chat.export_bundle_description") : undefined}
                        disabled={exporting()}
                        onSelect={() => void exportConversation(format)}
                      >
                        <Icon name="download" size="medium" />
                        <span>{t(exporting() ? "chat.exporting" : format === "json" ? "chat.export_action" : format === "bundle" ? "chat.export_bundle_action" : "chat.export_markdown_action")}</span>
                      </DropdownMenu.Item>
                    )}
                  </For>
                </Show>
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  data-ui="chat-title-copy-debug"
                  disabled={copyingDebug()}
                  onSelect={() => void copyDebugInfo()}
                >
                  <Icon name="copy" size="medium" />
                  <span>{t(copyingDebug() ? "chat.debug_copying" : "chat.debug_copy_action")}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Separator />
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  data-ui="chat-title-pin"
                  data-pinned={item().pinned ? "true" : "false"}
                  disabled={itemActionBusy() || item().archived !== undefined}
                  onSelect={() => void runItemAction("pin", (row) => props.onPinnedChange(row, !row.pinned))}
                >
                  <Icon name="pin" size="medium" />
                  <span>{item().pinned ? t("work_ledger.action.unpin") : t("work_ledger.action.pin")}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  data-ui="chat-title-rename"
                  disabled={itemActionBusy() || item().archived !== undefined}
                  onSelect={() => void runItemAction("rename", props.onRename)}
                >
                  <Icon name="edit" size="medium" />
                  <span>{workLedgerRenameLabel(item())}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  data-ui="chat-title-archive"
                  disabled={itemActionBusy() || item().archived !== undefined}
                  onSelect={() => void runItemAction("archive", props.onArchive)}
                >
                  <Icon name="archive" size="medium" />
                  <span>{workLedgerArchiveLabel(item())}</span>
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </Show>
      <Show when={debugCopy()}>{(status) => (
        <Badge class="chat-header-action-indicator" size="sm" tone={status().kind === "copied" ? "ok" : status().kind === "failed" ? "bad" : "neutral"}
          title={debugCopyText()} aria-hidden="true">
          <Icon name={status().kind === "copied" ? "check" : status().kind === "failed" ? "cancel" : "copy"} size="compact" />
          <span class="chat-header-action-indicator__label">{status().kind === "copied" ? t("common.copied") : debugCopyText()}</span>
        </Badge>
      )}</Show>
      <Show when={!exportFailure() && exportStatusText()}>{(status) => (
        <Badge class="chat-header-action-indicator" size="sm" tone={exporting() ? "neutral" : "ok"} title={status()} aria-hidden="true">
          <Icon name={exporting() ? "download" : "check"} size="compact" />
          <span class="chat-header-action-indicator__label">{status()}</span>
        </Badge>
      )}</Show>
      <Show when={exportFailure()}>{(failure) => (
        <Popover.Root placement="bottom-start" gutter={6} fitViewport>
          <Popover.Trigger as={Button} type="button" class="chat-header-action-indicator" variant="ghost" size="sm" tone="danger"
            title={t("chat.export_failed_short")} aria-label={t("chat.export_failed_short")}>
            <span class="chat-header-action-indicator__label">{t("chat.export_failed_short")}</span>
            <Icon name="chevron-down" size="compact" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content class="chat-export-diagnostic" aria-label={t("chat.export_failed_short")}>
              <Feedback tone="error" title={t("chat.export_failed")} details={failure().details}>
                {t("chat.export_retry_hint")}
              </Feedback>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}</Show>
      <ConversationSearchDialog open={searchOpen()} onClose={() => setSearchOpen(false)} returnFocusTarget={() => searchReturnFocus} target={() => {
        const row = props.item()
        return row ? {
          kind: row.kind === "task" ? "task" : "session",
          id: row.kind === "task" ? row.id : row.sessionID,
          directory: row.directory,
        } : null
      }} />
    </div>
  )
}

export interface AppProps {
  sidebarToggle: JSX.Element
  leftPanelActions: JSX.Element
  workLedger: JSX.Element
  mailbox: JSX.Element
  primarySurface: () => "conversation" | "mission-board"
  sideChatVisible: boolean
  missionBoard: JSX.Element
  conversation: (container: HTMLDivElement, onFiles: () => void, filesAvailable: () => boolean) => JSX.Element
  composer: (onGoal: () => void, goalHud: () => JSX.Element) => JSX.Element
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
  onStartGoal: (input: ContinuousGoalCreateInput, context: GoalLaunchContext) => Promise<GoalFormRequest | undefined>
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
  const goalReadOnly = () => !props.homeActive && props.conversationItem()?.archived !== undefined
  const [goalFormRequest, setGoalFormRequest] = createSignal<GoalFormRequest>()
  const [startingGoal, setStartingGoal] = createSignal(false)
  async function startGoal(input: ContinuousGoalCreateInput, context: GoalLaunchContext) {
    if (startingGoal()) return
    setStartingGoal(true)
    try {
      setGoalFormRequest(await props.onStartGoal(input, context))
    } finally {
      setStartingGoal(false)
    }
  }
  const renderGoalHud = () => (
    <Show
      when={props.homeActive}
      fallback={
        <ContinuousGoalControl
          presentation="hud"
          readOnly={goalReadOnly()}
          openRequest={goalOpenRequest()}
          ownerLabel={props.conversationTitle()}
          composerDraftKey={props.composerDraftKey}
          hasStagedAttachments={props.hasStagedAttachments}
          createRequest={goalFormRequest()}
          onCreateHandled={() => setGoalFormRequest(undefined)}
          selectionEpoch={boardStore.selectEpoch}
          owner={(() => {
            const item = props.conversationItem()
            return item
              ? {
                  kind: item.kind,
                  id: item.kind === "task" ? item.id : item.sessionID,
                  directory: item.directory,
                }
              : undefined
          })()}
        />
      }
    >
      <ContinuousGoalControl
        presentation="hud"
        home
        openRequest={goalOpenRequest()}
        selectionEpoch={boardStore.selectEpoch}
        composerDraftKey={props.composerDraftKey}
        hasStagedAttachments={props.hasStagedAttachments}
        starting={startingGoal()}
        onStartGoal={startGoal}
      />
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
          <div class="titlebar-right" data-no-drag="true">
            <Show when={!dialogStore.config.open}>
              <ProviderDiscoveryBanner />
            </Show>
            <WindowControls />
          </div>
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
                                      {props.conversation(chatScroll, openProjectFiles, filesAvailable)}
                                    </div>
                                    <div class="chat-home-composition" id="chatHomeComposition">
                                      <div id="solidChatHomePromptMount" />
                                      <div id="solidChatComposer">
                                        <Show when={props.primarySurface() === "conversation"}>
                                          <ProjectMemoryBanner />
                                        </Show>
                                        {props.composer(openGoalForm, renderGoalHud)}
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
          onOpenGoal={props.primarySurface() === "conversation" && (props.homeActive || props.conversationItem()) ? openGoalForm : undefined}
          goalReadOnly={goalReadOnly()}
          onOpenFiles={filesAvailable() ? openProjectFiles : undefined}
          onQuickOpenFile={filesAvailable() ? openQuickOpenDialog : undefined}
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
        <SessionDialogHost />
      </div>
      <div id="interactionDialogHost">
        <InteractionDialogHost deferred={props.sideChatVisible} />
      </div>
      <div id="goalDialogHost">
        <GoalDialogHost />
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
