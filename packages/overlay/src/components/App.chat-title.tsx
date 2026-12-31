import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { Icon } from "./ui/Icon"
import { canForkChatInWorktree, type SessionForkIsolation } from "../services/session-fork"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { ApiAuthorityChangedError, captureApiAuthority, getServerUrl, isApiAuthorityCurrent } from "../services/api"
import { showAppDialog } from "../services/app-dialog"
import { hasOlderConversationHistory } from "../services/conversation"
import { downloadBlob } from "../services/file-download"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Popover } from "./ui/Popover"
import { Tooltip } from "./ui/Tooltip"
import { getLocale, localeTag, t } from "../utils/i18n"
import { conversationExport, type ConversationExportFormat } from "../services/conversation-export"
import { loadConversationSessionExport } from "../services/conversation-snapshot"
import { ConversationSearchDialog } from "./ConversationSearchDialog"
import { shouldHandleConversationFindShortcut } from "../utils/conversation-find-scope"
import { useHotkey } from "../solid/hotkey"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { debugCopyFailureMessage } from "../utils/debug-info"
import { formatUsageStrip } from "../utils/format-usage"
import { currentSessionUsageReading, resolveChatTitleUsage } from "../services/usage"
import { boardStore, rootTaskSessionID } from "../store/board"
import { cardTreeStore } from "../store/card-tree"
import { pendingConversationFork } from "../store/conversation-fork"
import {
  workLedgerActionFailureText,
  workLedgerArchiveLabel,
  workLedgerRenameLabel,
  type WorkLedgerChatRow,
  type WorkLedgerItemRow,
} from "../services/work-ledger"
import type { DisambiguatedTitleParts } from "../utils/task-display-title"

type ChatExportState =
  | { kind: "confirming" | "reading"; controller: AbortController }
  | { kind: "downloaded" }
  | { kind: "failed"; details: string }

type DebugCopyResult = { kind: "copied" } | { kind: "failed"; cause: unknown }
type DebugCopyState = { kind: "copying" } | DebugCopyResult
export type CopyConversationDebug = (ownsAction: () => boolean) => Promise<void>

export function ChatViewTitle(props: {
  active: boolean
  title: () => string
  titleParts?: () => DisambiguatedTitleParts | undefined
  item: () => WorkLedgerItemRow | null
  onCopyDebug: CopyConversationDebug
  onPinnedChange: (row: WorkLedgerItemRow, pinned: boolean) => void | Promise<void>
  onRename: (row: WorkLedgerItemRow) => void | Promise<void>
  onArchive: (row: WorkLedgerItemRow) => void | Promise<void>
  onForkChat?: (row: WorkLedgerChatRow, isolation: SessionForkIsolation) => void | Promise<void>
}) {
  const activeUsageSessionID = createMemo(() => {
    const source = boardStore.selectedSource
    if (source?.kind === "session") return source.id
    if (source?.kind === "task") return rootTaskSessionID() || boardStore.board?.task?.sessionID
    return undefined
  })
  const titleUsage = createMemo(() =>
    resolveChatTitleUsage({
      authoritativeSummary: currentSessionUsageReading(activeUsageSessionID()),
      cardAggregate: cardTreeStore.usageAggregate,
      hasOlderHistory: hasOlderConversationHistory(),
    }),
  )
  const usageText = createMemo(() =>
    formatUsageStrip(titleUsage().usage, localeTag(), t("usage.table_tokens")),
  )
  const [exportState, setExportState] = createSignal<ChatExportState>()
  const exporting = () => exportState()?.kind === "reading" || exportState()?.kind === "confirming"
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
  const standaloneConversation = createMemo(() => {
    const source = boardStore.selectedSource
    const item = props.item()
    return (
      item?.kind === "chat" &&
      source?.kind === "session" &&
      source.id === item.sessionID &&
      Boolean(source.standalone)
    )
  })
  const forkPendingForCurrent = createMemo(() => {
    const pending = pendingConversationFork()
    const item = props.item()
    return item?.kind === "chat" && pending?.sessionID === item.sessionID ? pending : null
  })
  const forkStatusText = createMemo(() => {
    const pending = forkPendingForCurrent()
    if (!pending) return ""
    return t(pending.isolation === "worktree" ? "fork.status.creating_worktree" : "fork.status.forking")
  })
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
    if (current && "controller" in current) current.controller.abort()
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
    when: () => props.active && !!props.item() && (searchOpen() || !hasBlockingModalLayer()),
    run: (event) => {
      if (event.defaultPrevented) return
      const conversationEl = document.getElementById("conversationWorkspace")
      const conversationVisible = Boolean(conversationEl && conversationEl.getClientRects().length > 0)
      if (!shouldHandleConversationFindShortcut(event.target, document.activeElement, { conversationVisible })) return
      event.preventDefault()
      if (searchOpen()) {
        const input = document.getElementById("conversationSearchInput")
        if (input instanceof HTMLElement && input.isConnected) input.focus()
      } else openConversationSearch()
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
        returnFocusTarget: () => (ownsAction() && searchMenuTrigger?.isConnected ? searchMenuTrigger : null),
      }).catch((cause) => {
        if (ownsAction()) reportError({ title: t("common.error"), details: formatErrorDetails(cause) })
      })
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

  function exportLabel(format: ConversationExportFormat | "bundle") {
    return t(format === "json" ? "chat.export_action" : format === "bundle" ? "chat.export_bundle_action" : "chat.export_markdown_action")
  }

  async function exportConversation(format: ConversationExportFormat | "bundle"): Promise<void> {
    const row = props.item()
    if (row?.kind !== "chat" || exporting()) return
    const authority = captureApiAuthority()
    const serverUrl = getServerUrl()
    const epoch = boardStore.selectEpoch
    const controller = new AbortController()
    let request: ChatExportState = { kind: "confirming", controller }
    const ownsSource = () => {
      const current = props.item()
      return !disposed && !controller.signal.aborted && isApiAuthorityCurrent(authority) &&
        boardStore.selectEpoch === epoch && current?.kind === "chat" &&
        current.sessionID === row.sessionID && current.directory === row.directory
    }
    const ownsExport = () => exportState() === request && ownsSource()
    clearExportFeedbackTimer()
    setExportState(request)
    try {
      const decision = await showAppDialog({
        title: exportLabel(format),
        message: t("chat.export.disclosure"),
        okLabel: t("chat.export.confirm"),
        cancel: true,
        cancelLabel: t("common.cancel"),
        signal: controller.signal,
        openingGuard: ownsExport,
        // The dialog can restore focus after cancellation has retired the export request.
        returnFocusTarget: () => (props.active && ownsSource() && searchMenuTrigger?.isConnected ? searchMenuTrigger : null),
      })
      if (!decision.confirmed || !ownsExport()) return
      request = { kind: "reading", controller }
      setExportState(request)
      const exported = await loadConversationSessionExport(row.sessionID, row.directory, { authority, signal: controller.signal })
      if (!ownsExport()) return
      const options = {
        sessionID: row.sessionID, locale: getLocale(), labels: {
          sessionID: t("chat.export.session_id"), messageID: t("chat.export.message_id"),
          created: t("chat.export.created"), updated: t("chat.export.updated"),
          lastSettledAt: t("chat.export.last_settled_at"),
          sessionData: t("chat.export.session_data"), messageData: t("chat.export.message_data"),
          structuredResponse: t("chat.structured_response"),
          empty: t("chat.export.empty"), stopped: t("card.cancelled_reason_title"), failed: t("card.response_failed_title"), toolFailure: t("tool.failure_summary"),
          toolSkipped: t("tool.repeat_skipped"),
        },
      }
      const file = format === "bundle"
        ? await (await import("../services/conversation-export-bundle")).exportConversationBundle(exported, options, {
          authority, signal: controller.signal,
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
          if (open && titleElement) {
            const baseEl = titleElement.querySelector<HTMLElement>(".chat-title__base")
            setTitleClipped(
              titleElement.scrollWidth > titleElement.clientWidth ||
                Boolean(baseEl && baseEl.scrollWidth > baseEl.clientWidth),
            )
          }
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
          <span class="chat-title__base">{props.titleParts?.()?.base ?? props.title()}</span>
          <Show when={props.titleParts?.()?.suffix}>
            {(suffix) => (
              <>
                {" "}
                <span class="chat-title__suffix">{suffix()}</span>
              </>
            )}
          </Show>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content class="chat-title-usage-tooltip" data-ui="chat-title-usage-tooltip">
            <Show when={titleClipped()}>
              <strong class="chat-title-usage-tooltip__title" aria-hidden="true">{props.title()}</strong>
            </Show>
            <Show when={usageText()}>
              <span class="chat-title-usage-tooltip__label">
                {t(titleUsage().labelKey)}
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
        {[forkStatusText(), debugCopyText(), exportStatusText()].filter(Boolean).join(" ")}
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
                    disabled={itemActionBusy() || Boolean(forkPendingForCurrent())}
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
                      disabled={itemActionBusy() || Boolean(forkPendingForCurrent())}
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
                        <span>{exporting() ? t("chat.exporting") : exportLabel(format)}</span>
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
                <Show when={!standaloneConversation()}>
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
                </Show>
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
      <Show when={forkPendingForCurrent()}>
        <Badge
          class="chat-header-action-indicator"
          data-ui="chat-fork-indicator"
          size="sm"
          tone="accent"
          title={forkStatusText()}
          aria-hidden="true"
        >
          <Icon name="loading" size="compact" />
          <span class="chat-header-action-indicator__label">{forkStatusText()}</span>
        </Badge>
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
      <ConversationSearchDialog
        open={searchOpen()}
        onClose={() => setSearchOpen(false)}
        returnFocusTarget={() =>
          searchReturnFocus?.isConnected
            ? searchReturnFocus
            : (searchMenuTrigger?.isConnected ? searchMenuTrigger : null)
        }
        target={() => {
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
