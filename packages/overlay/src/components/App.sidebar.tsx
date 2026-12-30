import { Show, createSignal, onCleanup, type JSX } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import { COMMAND_PALETTE_SHORTCUT } from "../solid/hotkey"
import { appStore } from "../store/app"
import { mailboxToggleAccessibleLabel, mailboxUnreadCount } from "../services/mailbox"
import { ConnectionBadge } from "./ConnectionBadge"
import { SidebarVersionLabel } from "./SidebarVersionLabel"
import { SidebarUpdateButton } from "./SidebarUpdateButton"
import { TitlebarBrand } from "./titlebar/TitlebarBrand"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"

const MAILBOX_HOVER_OPEN_DELAY_MILLISECONDS = 180

export interface AppSidebarProps {
  leftPanelActions: JSX.Element
  workLedger: JSX.Element
  mailbox: JSX.Element
}

export function AppSidebar(props: AppSidebarProps) {
  let mailboxHoverOpenTimer: number | undefined
  let mailboxHoverCloseTimer: number | undefined
  const [mailboxHoverPreview, setMailboxHoverPreview] = createSignal(false)
  const [mailboxPinned, setMailboxPinned] = createSignal(false)
  const mailboxVisible = () => mailboxPinned() || mailboxHoverPreview()
  const unreadMailboxCount = () => (appStore.connected ? mailboxUnreadCount() : 0)
  const mailboxButtonLabel = () => {
    const unread = unreadMailboxCount()
    return mailboxToggleAccessibleLabel(
      t("mailbox.title"),
      unread,
      t("mailbox.inbox_unread_count", { count: unread.toLocaleString(localeTag()) }),
    )
  }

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
            title={`${t("cmdk.placeholder")} (${COMMAND_PALETTE_SHORTCUT.display})`}
            aria-label={t("cmdk.placeholder")}
            aria-keyshortcuts="Control+K Meta+K"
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
            data-unread={unreadMailboxCount() > 0 ? "true" : undefined}
            title={mailboxButtonLabel()}
            aria-label={mailboxButtonLabel()}
            aria-controls="leftPanelMailbox"
            aria-expanded={mailboxVisible()}
            onMouseEnter={scheduleMailboxHoverPreview}
            onMouseLeave={cancelMailboxHoverOpen}
            onClick={toggleMailbox}
          >
            <Icon name="mailbox" size="medium" />
            <Show when={unreadMailboxCount() > 0}>
              <span
                class="workspace-command-mailbox__unread-dot"
                data-ui="mailbox-unread-dot"
                aria-hidden="true"
              />
            </Show>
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
  )
}
