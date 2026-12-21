import { For, Show, batch, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from "solid-js"
import * as Collapsible from "@kobalte/core/collapsible"
import {
  acknowledgeMailboxItem,
  deleteMailboxItem,
  deleteMailboxItems,
  loadMailbox,
  markAllMailboxItemsRead,
  subscribeMailboxChangeNotifications,
  type MailboxAction,
  type MailboxCursor,
  type MailboxItem,
  type MailboxPage,
  type MailboxView,
} from "../services/mailbox"
import { projectMailboxNotifications } from "../services/desktop-notifications"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { showAppDialog } from "../services/app-dialog"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { loadTasks } from "../store/board"
import { appStore } from "../store/app"
import { workLedgerProject } from "../services/work-ledger"
import { useNowTick } from "../services/clock"
import { detailStamp, relativeTime } from "../utils/time"
import { localeTag, t } from "../utils/i18n"
import { projectDirectoryLabel, projectLedgerDisplayName } from "../utils/project-directory"
import { revealRenderedListRow } from "../utils/rendered-list-navigation"
import { Avatar } from "./Avatar"
import { Icon, type IconName } from "./ui/Icon"
import { Badge, type BadgeTone } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Checkbox } from "./ui/Checkbox"
import { Disclosure } from "./ui/Disclosure"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { createMailboxRequestOwner } from "./mailbox-request-owner"

const MAILBOX_PAGE_SIZE = 40
const MAILBOX_VIEW: MailboxView = "active"
const MAILBOX_REFRESH_DEBOUNCE_MILLISECONDS = 120

function itemIcon(item: MailboxItem): IconName {
  if (item.category === "progress") return "status-active"
  if (item.category === "notification") return "notifications"
  return "info-circle"
}

function itemTone(item: MailboxItem): BadgeTone {
  if (item.attention) return "warn"
  if (item.category === "progress") return "accent"
  if (item.category === "notification") return "bad"
  return "muted"
}

function categoryLabel(item: MailboxItem): string {
  return t(`mailbox.category.${item.category}`)
}

function mergeItems(current: MailboxItem[], next: MailboxItem[]): MailboxItem[] {
  const byID = new Map(current.map((item) => [item.id, item]))
  for (const item of next) byID.set(item.id, item)
  return [...byID.values()].sort((left, right) =>
    right.createdAt - left.createdAt || (left.id === right.id ? 0 : left.id < right.id ? 1 : -1),
  )
}

export interface MailboxPanelProps {
  onSelectTask: (taskID: string, directory: string) => Promise<void>
}

interface MailboxProjectGroup {
  directory: string
  name: string
  parent: string
  items: MailboxItem[]
}

export function MailboxPanel(props: MailboxPanelProps) {
  const now = useNowTick()
  const [query, setQuery] = createSignal("")
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [items, setItems] = createSignal<MailboxItem[]>([])
  const [cursor, setCursor] = createSignal<MailboxCursor | null>(null)
  const [counts, setCounts] = createSignal({ unread: 0, active: 0, archived: 0 })
  const [loading, setLoading] = createSignal(true)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [loadedAuthorityRevision, setLoadedAuthorityRevision] = createSignal<number>()
  const [pendingActions, setPendingActions] = createSignal<ReadonlyMap<string, Promise<void>>>(new Map())
  const [markAllReadPending, setMarkAllReadPending] = createSignal(false)
  const [deletePending, setDeletePending] = createSignal(false)
  const [selectedMessageIDs, setSelectedMessageIDs] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [collapsedProjectDirectories, setCollapsedProjectDirectories] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [expandedMessageIDs, setExpandedMessageIDs] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [loadIssue, setLoadIssue] = createSignal<{ operation: "base" | "append"; cause: unknown } | null>(null)
  const requestOwner = createMailboxRequestOwner()
  let unsubscribeMailboxChanges: (() => void) | undefined
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let searchInput: HTMLInputElement | undefined
  let searchToggle: HTMLButtonElement | undefined
  let retryButton: HTMLButtonElement | undefined
  let mailboxBody: HTMLDivElement | undefined
  let continuationFooter: HTMLDivElement | undefined
  let continuationButton: HTMLButtonElement | undefined
  let disposed = false

  const currentAuthority = createMemo(captureApiAuthority)
  const mutations = createMemo(() => {
    const authority = currentAuthority()
    const connected = appStore.connected
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return connected ? { authority, signal: controller.signal } : undefined
  })
  type Mutation = NonNullable<ReturnType<typeof mutations>>
  const ownsMutation = (owner: Mutation) =>
    !disposed && !owner.signal.aborted && isApiAuthorityCurrent(owner.authority) && owner === mutations()

  createEffect(on(mutations, () => {
    setPendingActions(new Map())
    setMarkAllReadPending(false)
    setDeletePending(false)
    setSelectedMessageIDs(new Set<string>())
  }, { defer: true }))

  const currentSearch = createMemo(() => query().trim())
  const hasAcceptedMailbox = () => loadedAuthorityRevision() === currentAuthority().revision
  const activeCountText = createMemo(() =>
    appStore.connected && hasAcceptedMailbox() ? counts().active.toLocaleString(localeTag()) : undefined,
  )
  const inboxLabel = () => {
    const count = activeCountText()
    return count === undefined ? t("mailbox.active") : `${t("mailbox.active")} (${count})`
  }
  const currentRequestScope = () => ({ authority: currentAuthority(), view: MAILBOX_VIEW, search: currentSearch() })
  const retryUnavailable = () => loading() || !appStore.connected
  const baseLoadIssue = () => {
    const issue = loadIssue()
    return issue?.operation === "base" ? issue : undefined
  }
  const continuationUnavailable = () => retryUnavailable() || loadingMore() || !cursor() || !!baseLoadIssue()
  const searchKeyboardHintID = createUniqueId()
  const canBrowseMessages = () => appStore.connected && hasAcceptedMailbox() && items().length > 0
  const canBrowseSearchResults = () => searchOpen() && currentSearch() !== "" && canBrowseMessages()
  const messageNavigation = createSearchResultNavigation(() => {
    if (!canBrowseMessages() || !mailboxBody) return []
    return Array.from(mailboxBody.querySelectorAll<HTMLButtonElement>(
      "details[open][data-project-directory] button.mailbox-item__main:enabled",
    ))
  }, {
    returnToSearch: () => canBrowseSearchResults() ? searchInput : undefined,
    pageViewport: () => mailboxBody,
  })
  const continuationIssue = () => {
    const issue = loadIssue()
    return issue?.operation === "append" ? issue : undefined
  }

  const projectGroups = createMemo<MailboxProjectGroup[]>(() => {
    const grouped = new Map<string, MailboxProjectGroup>()
    for (const item of items()) {
      const current = grouped.get(item.taskDirectory)
      if (current) current.items.push(item)
      else {
        const label = projectDirectoryLabel(item.taskDirectory, t("task.project.unknown"))
        grouped.set(item.taskDirectory, {
          directory: item.taskDirectory,
          name: projectLedgerDisplayName({
            directory: item.taskDirectory,
            customName: workLedgerProject(item.taskDirectory)?.title,
            unknownName: t("task.project.unknown"),
            implicitProjectName: t("work_ledger.implicit_project"),
          }),
          parent: label.parent,
          items: [item],
        })
      }
    }
    return [...grouped.values()]
  })
  const projectDirectories = createMemo(() => projectGroups().map((group) => group.directory))
  const projectGroup = (directory: string) => projectGroups().find((group) => group.directory === directory)!
  const projectOpen = (directory: string) => !collapsedProjectDirectories().has(directory)

  const selectedCount = createMemo(() => selectedMessageIDs().size)
  const visibleMessageIDs = createMemo(() =>
    projectGroups().filter((group) => projectOpen(group.directory)).flatMap((group) => group.items.map((item) => item.id)),
  )
  const allVisibleSelected = createMemo(
    () =>
      visibleMessageIDs().length > 0 && visibleMessageIDs().every((messageID) => selectedMessageIDs().has(messageID)),
  )
  const someVisibleSelected = createMemo(() =>
    visibleMessageIDs().some((messageID) => selectedMessageIDs().has(messageID)),
  )

  function setProjectOpen(directory: string, open: boolean): void {
    setCollapsedProjectDirectories((current) => {
      if (current.has(directory) === !open) return current
      const next = new Set(current)
      if (open) next.delete(directory)
      else next.add(directory)
      return next
    })
  }

  function setMessageSelected(messageID: string, selected: boolean): void {
    setSelectedMessageIDs((current) => {
      const next = new Set(current)
      selected ? next.add(messageID) : next.delete(messageID)
      return next
    })
  }

  function setVisibleMessagesSelected(selected: boolean): void {
    const visible = visibleMessageIDs()
    setSelectedMessageIDs((current) => {
      const next = new Set(current)
      for (const messageID of visible) selected ? next.add(messageID) : next.delete(messageID)
      return next
    })
  }

  function setMessageExpanded(item: MailboxItem, expanded: boolean): void {
    const current = expandedMessageIDs()
    if (current.has(item.id) === expanded) return
    const next = new Set(current)
    if (expanded) next.add(item.id)
    else next.delete(item.id)
    setExpandedMessageIDs(next)
    if (expanded && !item.readAt) void applyAction(item, "read")
  }

  function openSearch(): void {
    setSearchOpen(true)
    queueMicrotask(() => searchInput?.focus())
  }

  function closeSearch(): void {
    setQuery("")
    setSearchOpen(false)
    queueMicrotask(() => searchToggle?.focus())
  }

  function mailboxActionKey(messageID: string, action: MailboxAction): string {
    return `${messageID}\u0000${action}`
  }

  function mailboxActionPending(messageID: string, action: MailboxAction): boolean {
    return pendingActions().has(mailboxActionKey(messageID, action))
  }

  function focusMailboxItem(item: MailboxItem | undefined): void {
    if (item && mailboxBody) {
      const group = mailboxBody.querySelector<HTMLDetailsElement>(
        `details[data-project-directory="${CSS.escape(item.taskDirectory)}"]`,
      )
      if (group) {
        const message = group.open ? group.querySelector<HTMLButtonElement>(
          `[data-message-id="${CSS.escape(item.id)}"] .mailbox-item__main`,
        ) : null
        const target = message ?? group.querySelector<HTMLElement>("summary.mailbox-project-group__header")
        if (target) {
          target.focus()
          return
        }
      }
    }
    const searchEntry = searchOpen() ? searchInput : searchToggle
    searchEntry?.focus()
  }

  async function refresh(append = false): Promise<void> {
    if (!appStore.connected || (append && continuationUnavailable())) return
    const authority = currentAuthority()
    const requestView = MAILBOX_VIEW
    const requestedScope = { authority, view: requestView, search: currentSearch() }
    const previousTail = items().at(-1)
    const previousCursor = cursor()
    let retainedTail: MailboxItem | undefined
    const request = (() => {
      if (append) return requestOwner.join(requestedScope)
      const base = requestOwner.beginBase(requestedScope, () => {
        const sameAuthority = loadedAuthorityRevision() === authority.revision
        batch(() => {
          setItems([])
          setCursor(null)
          if (!sameAuthority) {
            setCounts({ unread: 0, active: 0, archived: 0 })
            setLoadedAuthorityRevision(undefined)
            setExpandedMessageIDs(new Set<string>())
          }
          setLoadIssue(null)
          setLoading(true)
          setLoadingMore(false)
        })
      })
      if (!base.scopeChanged) {
        retainedTail = previousTail
        batch(() => {
          setLoading(true)
          setLoadingMore(false)
        })
      }
      return base.request
    })()
    if (append) setLoadingMore(true)
    try {
      let page: MailboxPage
      let nextCursor = append ? previousCursor : null
      let refreshed: MailboxItem[] = []
      do {
        page = await loadMailbox({
          authority,
          view: requestView,
          search: requestedScope.search,
          limit: MAILBOX_PAGE_SIZE,
          cursor: nextCursor,
          signal: request.signal,
        })
        if (disposed || !request.owns(currentRequestScope())) return
        refreshed = mergeItems(refreshed, page.items)
        nextCursor = page.nextCursor
        const oldest = refreshed.at(-1)
        if (append || !retainedTail || !nextCursor || !oldest || oldest.createdAt < retainedTail.createdAt ||
          (oldest.createdAt === retainedTail.createdAt && oldest.id <= retainedTail.id)) break
      } while (true)
      const committed = request.commit(currentRequestScope(), () => {
        const hadRetryFocus = document.activeElement === retryButton
        const hadContinuationFocus = document.activeElement === continuationButton
        const focusItem = append && hadContinuationFocus
          ? refreshed.find((item) => !items().some((current) => current.id === item.id))
          : undefined
        batch(() => {
          setItems((current) => (append ? mergeItems(current, refreshed) : refreshed))
          setCursor(nextCursor)
          setCounts({ unread: page.unreadCount, active: page.activeCount, archived: page.archivedCount })
          if (!append) setLoadedAuthorityRevision(authority.revision)
          const sameContinuation = !append && nextCursor && previousCursor &&
            nextCursor.id === previousCursor.id && nextCursor.createdAt === previousCursor.createdAt
          setLoadIssue((current) => sameContinuation && current?.operation === "append" ? current : null)
        })
        if (hadRetryFocus && document.activeElement === document.body) {
          (searchOpen() ? searchInput : searchToggle)?.focus()
        }
        if (hadContinuationFocus && (focusItem || !nextCursor)) focusMailboxItem(focusItem ?? previousTail)
      })
      if (!committed) return
      if (!append) {
        const notificationRequest = requestOwner.join(requestedScope)
        void projectMailboxNotifications({
          view: requestView,
          page: requestedScope.search ? undefined : { ...page, items: refreshed, nextCursor },
          signal: notificationRequest.signal,
        }).finally(() => notificationRequest.complete())
      }
    } catch (error) {
      if (disposed) return
      request.commit(currentRequestScope(), () => {
        const viewport = mailboxBody
        const focusedRow = !append && !baseLoadIssue()
          ? document.activeElement?.closest<HTMLElement>("[data-message-id]")
          : undefined
        const rowBounds = focusedRow?.getBoundingClientRect()
        const viewportBounds = viewport?.getBoundingClientRect()
        const wasVisible = rowBounds && viewportBounds && rowBounds.top >= viewportBounds.top &&
          rowBounds.bottom <= viewportBounds.bottom
        setLoadIssue({ operation: append ? "append" : "base", cause: error })
        if (wasVisible && focusedRow && viewport?.contains(focusedRow)) revealRenderedListRow(focusedRow, viewport)
        if (append && document.activeElement === continuationButton) {
          continuationFooter?.scrollIntoView({ block: "nearest" })
        }
      })
    } finally {
      const ownsCurrentScope = !disposed && request.owns(currentRequestScope())
      request.complete()
      if (ownsCurrentScope) append ? setLoadingMore(false) : setLoading(false)
    }
  }

  function scheduleRefresh(authority: ApiAuthority): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      if (disposed || !appStore.connected || !isApiAuthorityCurrent(authority)) return
      void refresh()
    }, MAILBOX_REFRESH_DEBOUNCE_MILLISECONDS)
  }

  function connect(authority: ApiAuthority): void {
    if (disposed) return
    unsubscribeMailboxChanges?.()
    unsubscribeMailboxChanges = subscribeMailboxChangeNotifications({
      onRefresh: () => scheduleRefresh(authority),
      onError(error) {
        console.error("[mailbox] change stream failed", error)
      },
    })
  }

  function applyAction(item: MailboxItem, action: MailboxAction, mutation = mutations()): Promise<void> {
    if (!mutation || !ownsMutation(mutation) || !hasAcceptedMailbox()) return Promise.resolve()
    const key = mailboxActionKey(item.id, action)
    const existing = pendingActions().get(key)
    if (existing) return existing

    const operation = (async () => {
      try {
        await acknowledgeMailboxItem(item.id, action, mutation.authority, mutation.signal)
        if (ownsMutation(mutation)) await refresh()
      } catch (error) {
        if (!ownsMutation(mutation)) return
        reportError({
          id: `mailbox:${action}:${item.id}`,
          title: t("mailbox.action_failed"),
          message: error instanceof Error ? error.message : String(error),
          details: formatErrorDetails(error),
          taskID: item.taskID,
          taskDirectory: item.taskDirectory,
          taskTitle: item.taskTitle,
        })
      }
    })().finally(() => {
      setPendingActions((current) => {
        if (current.get(key) !== operation) return current
        const next = new Map(current)
        next.delete(key)
        return next
      })
    })
    setPendingActions((current) => new Map(current).set(key, operation))
    return operation
  }

  async function markAllAsRead(): Promise<void> {
    const owner = mutations()
    if (!owner || !hasAcceptedMailbox() || counts().unread === 0 || markAllReadPending()) return
    setMarkAllReadPending(true)
    try {
      await markAllMailboxItemsRead(owner.authority, owner.signal)
      if (ownsMutation(owner)) await refresh()
    } catch (error) {
      if (!ownsMutation(owner)) return
      reportError({
        id: "mailbox:read-all",
        title: t("mailbox.action_failed"),
        message: error instanceof Error ? error.message : String(error),
        details: formatErrorDetails(error),
      })
    } finally {
      if (ownsMutation(owner)) setMarkAllReadPending(false)
    }
  }

  async function confirmDeleteMessages(deleteItems: MailboxItem[]): Promise<void> {
    const owner = mutations()
    if (!owner || !hasAcceptedMailbox() || !deleteItems.length || deletePending()) return
    const ids = deleteItems.map((item) => item.id)
    setDeletePending(true)
    try {
      const result = await showAppDialog({
        openingGuard: () => ownsMutation(owner),
        signal: owner.signal,
        title: t("mailbox.delete_title"),
        message: ids.length === 1
          ? t("mailbox.delete_confirm", { subject: deleteItems[0]!.subject })
          : t("mailbox.delete_many_confirm", { count: ids.length }),
        kind: "mailbox-delete",
        okLabel: t("common.delete"),
        okTone: "danger",
        cancel: true,
      })
      if (!result.confirmed || !ownsMutation(owner)) return
      if (ids.length === 1) await deleteMailboxItem(ids[0]!, owner.authority, owner.signal)
      else await deleteMailboxItems(ids, owner.authority, owner.signal)
      if (!ownsMutation(owner)) return
      setSelectedMessageIDs((current) => {
        const next = new Set(current)
        for (const id of ids) next.delete(id)
        return next
      })
      await refresh()
    } catch (error) {
      if (!ownsMutation(owner)) return
      const item = deleteItems.length === 1 ? deleteItems[0] : undefined
      reportError({
        id: `mailbox:delete:${ids.join(",")}`,
        title: t("mailbox.delete_failed"),
        message: error instanceof Error ? error.message : String(error),
        details: formatErrorDetails(error),
        taskID: item?.taskID,
        taskDirectory: item?.taskDirectory,
        taskTitle: item?.taskTitle,
      })
    } finally {
      if (ownsMutation(owner)) setDeletePending(false)
    }
  }

  function deleteSelectedMessages(): void {
    const selected = selectedMessageIDs()
    void confirmDeleteMessages(items().filter((item) => selected.has(item.id)))
  }

  async function openTask(item: MailboxItem, owner: Mutation): Promise<void> {
    await props.onSelectTask(item.taskID, item.taskDirectory)
    if (!item.readAt) await applyAction(item, "read", owner)
    if (ownsMutation(owner)) await loadTasks()
  }

  function runOpenTask(item: MailboxItem): void {
    const owner = mutations()
    if (!owner || !hasAcceptedMailbox()) return
    void openTask(item, owner).catch((error) => {
      if (!ownsMutation(owner)) return
      if (error instanceof DOMException && error.name === "AbortError") return
      reportError({
        id: `mailbox:open-task:${item.id}`,
        title: t("mailbox.open_failed"),
        message: error instanceof Error ? error.message : String(error),
        details: formatErrorDetails(error),
        taskID: item.taskID,
        taskDirectory: item.taskDirectory,
        taskTitle: item.taskTitle,
      })
    })
  }

  createEffect(
    on([() => appStore.connected, currentAuthority, currentSearch], ([connected]) => {
      if (!connected) {
        requestOwner.abortAll()
        setItems([])
        setCursor(null)
        setCounts({ unread: 0, active: 0, archived: 0 })
        setLoadIssue(null)
        setLoadedAuthorityRevision(undefined)
        setExpandedMessageIDs(new Set<string>())
        setLoading(false)
        setLoadingMore(false)
        return
      }
      void refresh()
    }),
  )

  createEffect(
    on(
      query,
      () => {
        setSelectedMessageIDs(new Set<string>())
      },
      { defer: true },
    ),
  )

  createEffect(() => {
    const available = new Set(items().map((item) => item.id))
    setSelectedMessageIDs((current) => {
      const next = new Set([...current].filter((messageID) => available.has(messageID)))
      return next.size === current.size ? current : next
    })
  })

  createEffect(() => {
    const authority = currentAuthority()
    const connected = appStore.connected
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = undefined
    unsubscribeMailboxChanges?.()
    unsubscribeMailboxChanges = undefined
    if (connected) connect(authority)
  })

  onCleanup(() => {
    disposed = true
    requestOwner.abortAll()
    unsubscribeMailboxChanges?.()
    if (refreshTimer) clearTimeout(refreshTimer)
  })

  return (
    <section
      class="mailbox-panel"
      aria-label={t("mailbox.title")}
      data-testid="mailbox-panel"
      data-selection-active={String(selectedCount() > 0)}
    >
      <header class="mailbox-panel__header">
        <div class="mailbox-panel__heading">
          <span
            class="mailbox-panel__inbox"
            title={inboxLabel()}
            aria-label={inboxLabel()}
          >
            <span>{t("mailbox.title")}</span>
            <Show when={activeCountText()}>
              {(count) => (
                <Badge class="mailbox-panel__inbox-count" tone="neutral" size="sm">
                  {count()}
                </Badge>
              )}
            </Show>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            class="mailbox-panel__search-toggle"
            data-ui="mailbox-search-toggle"
            title={searchOpen() ? t("common.close") : t("mailbox.search")}
            aria-label={searchOpen() ? t("common.close") : t("mailbox.search")}
            ref={(element) => {
              searchToggle = element
            }}
            onClick={() => (searchOpen() ? closeSearch() : openSearch())}
          >
            <Icon name={searchOpen() ? "close" : "search"} />
          </Button>
        </div>
        <Show when={searchOpen()}>
          <div class="mailbox-panel__toolbar">
            <div class="mailbox-panel__search-shell">
              <SearchField
                class="mailbox-panel__search"
                value={query()}
                size="sm"
                placeholder={t("mailbox.search")}
                inputRef={(element) => (searchInput = element)}
                ariaDescribedBy={canBrowseSearchResults() ? searchKeyboardHintID : undefined}
                resultFocusTarget={canBrowseSearchResults() ? messageNavigation.resultFocusTarget : undefined}
                onValueChange={setQuery}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return
                  event.preventDefault()
                  closeSearch()
                }}
                dataUI="mailbox-search"
              />
            </div>
          </div>
          <Show when={canBrowseSearchResults()}>
            <p class="mailbox-panel__search-hint" id={searchKeyboardHintID}>
              {t("mailbox.search_page_navigation")}
            </p>
          </Show>
        </Show>
        <Show when={items().length > 0}>
          <div class="mailbox-panel__toolbar">
            <div class="mailbox-panel__selection-summary">
              <Checkbox
                class="mailbox-panel__select-visible"
                data-ui="mailbox-select-visible"
                checked={allVisibleSelected()}
                indeterminate={someVisibleSelected() && !allVisibleSelected()}
                disabled={visibleMessageIDs().length === 0 || loading() || deletePending()}
                aria-label={allVisibleSelected() ? t("mailbox.clear_selection") : t("mailbox.select_visible")}
                onChange={setVisibleMessagesSelected}
              />
              <span class="mailbox-panel__subtitle" data-ui="mailbox-summary">
                {selectedCount() > 0
                  ? t("mailbox.selected_count", { count: selectedCount() })
                  : counts().unread > 0
                    ? t("mailbox.unread_count", { count: counts().unread })
                    : t("mailbox.caught_up")}
              </span>
            </div>
            <div class="mailbox-panel__actions">
              <Show when={selectedCount() > 0}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="danger"
                  data-ui="mailbox-delete-selected"
                  aria-label={t("mailbox.delete_selected", { count: selectedCount() })}
                  title={t("mailbox.delete_selected", { count: selectedCount() })}
                  disabled={deletePending() || loading() || !appStore.connected}
                  onClick={deleteSelectedMessages}
                >
                  <Icon name="delete" size="compact" />
                </Button>
              </Show>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone={counts().unread > 0 ? "accent" : "neutral"}
                data-ui="mailbox-mark-all-read"
                aria-label={t("mailbox.mark_all_read")}
                title={t("mailbox.mark_all_read")}
                disabled={counts().unread === 0 || markAllReadPending() || loading() || !appStore.connected}
                onClick={() => void markAllAsRead()}
              >
                <Icon name="mail-check" />
              </Button>
            </div>
          </div>
        </Show>
      </header>

      <div ref={mailboxBody} class="mailbox-panel__body" aria-busy={appStore.connected && loading()}>
        <Show when={!appStore.connected}>
          <div class="mailbox-panel__empty" role="status">
            <Icon name="notifications" size="large" decorative />
            <div class="mailbox-panel__empty-title">{t("mailbox.connection_wait")}</div>
          </div>
        </Show>
        <Show when={appStore.connected && baseLoadIssue()}>
          {(issue) => (
            <Feedback
              tone="error"
              class="mailbox-panel__load-feedback"
              details={formatErrorDetails(issue().cause)}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  ref={(element) => (retryButton = element)}
                  aria-disabled={retryUnavailable() || undefined}
                  aria-busy={loading() || undefined}
                  onClick={() => {
                    if (!retryUnavailable()) void refresh()
                  }}
                >
                  {t(loading() ? "common.retrying" : "common.retry")}
                </Button>
              }
            >
              {t(canBrowseMessages() ? "mailbox.refresh_failed_with_messages" : "mailbox.load_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={appStore.connected && (!baseLoadIssue() || canBrowseMessages())}>
          <Show
            when={items().length > 0}
            fallback={
              <Show
                when={!loading() && hasAcceptedMailbox()}
                fallback={<div class="mailbox-panel__loading">{t("mailbox.loading")}</div>}
              >
                <div class="mailbox-panel__empty">
                  <Icon name="notifications" size="large" />
                  <Show
                    when={currentSearch()}
                    fallback={
                      <>
                        <div class="mailbox-panel__empty-title">{t("mailbox.empty.active")}</div>
                        <div class="mailbox-panel__empty-body">{t("mailbox.empty.active.body")}</div>
                      </>
                    }
                  >
                    <div class="mailbox-panel__empty-title">{t("mailbox.no_search_results")}</div>
                    <div class="mailbox-panel__empty-body">
                      {t("mailbox.no_search_results_body", { query: query().trim() })}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      onClick={() => {
                        setQuery("")
                        queueMicrotask(() => searchInput?.focus())
                      }}
                    >
                      {t("mailbox.clear_search")}
                    </Button>
                  </Show>
                </div>
              </Show>
            }
          >
            <div class="mailbox-project-groups">
              <For each={projectDirectories()}>
                {(directory) => {
                  const group = createMemo(() => projectGroup(directory))
                  const messageIDs = createMemo(() => group().items.map((item) => item.id))
                  onCleanup(() => setProjectOpen(directory, true))
                  return (
                    <Disclosure.Root
                      class="mailbox-project-group"
                      data-project-directory={directory}
                      open={projectOpen(directory)}
                      onOpenChange={(open) => setProjectOpen(directory, open)}
                    >
                      <Disclosure.Trigger
                        class="mailbox-project-group__header oc-section-heading"
                        title={`${group().name}\n${directory}`}
                        indicatorPosition="end"
                      >
                        <Icon name="folder" size="compact" />
                        <span class="mailbox-project-group__copy">
                          <span class="mailbox-project-group__name">{group().name}</span>
                          <Show when={group().parent}>
                            <span class="mailbox-project-group__parent">{group().parent}</span>
                          </Show>
                        </span>
                        <span class="mailbox-project-group__count">{messageIDs().length}</span>
                      </Disclosure.Trigger>
                      <Disclosure.Content class="mailbox-project-group__content">
                        <div class="mailbox-list" role="list">
                          <For each={messageIDs()}>
                            {(messageID) => {
                              const item = createMemo(
                                () => group().items.find((candidate) => candidate.id === messageID)!,
                              )
                              const expanded = () => expandedMessageIDs().has(messageID)
                              const triggerID = createUniqueId()
                              return (
                                <Collapsible.Root
                                  as="article"
                                  class="mailbox-item"
                                  open={expanded()}
                                  onOpenChange={(open) => setMessageExpanded(item(), open)}
                                  data-unread={String(!item().readAt)}
                                  data-attention={String(item().attention)}
                                  data-category={item().category}
                                  data-message-id={item().id}
                                  data-selected={String(selectedMessageIDs().has(item().id))}
                                  aria-busy={mailboxActionPending(item().id, "read")}
                                  role="listitem"
                                >
                                  <Checkbox
                                    class="mailbox-item__select"
                                    data-ui="mailbox-select-item"
                                    checked={selectedMessageIDs().has(item().id)}
                                    disabled={deletePending()}
                                    aria-label={t("mailbox.select_message", { subject: item().subject })}
                                    onChange={(selected) => setMessageSelected(item().id, selected)}
                                  />
                                  <div class="mailbox-item__identity">
                                    <Avatar role={item().sourceAgentID} class="mailbox-item__avatar" />
                                    <Show when={!item().readAt}>
                                      <span class="mailbox-item__unread" aria-label={t("mailbox.unread")} />
                                    </Show>
                                  </div>
                                  <h3 class="mailbox-item__heading">
                                    <Collapsible.Trigger
                                      as={Button}
                                      id={triggerID}
                                      type="button"
                                      variant="ghost"
                                      size="md"
                                      tone="neutral"
                                      class="mailbox-item__main"
                                      aria-keyshortcuts={canBrowseMessages()
                                        ? canBrowseSearchResults() ? "ArrowUp ArrowDown PageUp PageDown Escape" : "ArrowUp ArrowDown PageUp PageDown"
                                        : undefined}
                                      onKeyDown={messageNavigation.handleResultKeyDown}
                                      aria-label={
                                        expanded()
                                          ? t("mailbox.collapse_message", { subject: item().subject })
                                          : t("mailbox.expand_message", { subject: item().subject })
                                      }
                                    >
                                      <div class="mailbox-item__topline">
                                        <span class="mailbox-item__subject">{item().subject}</span>
                                        <time
                                          class="mailbox-item__time"
                                          datetime={new Date(item().createdAt).toISOString()}
                                          title={detailStamp(item().createdAt)}
                                        >
                                          {relativeTime(item().createdAt, now())}
                                        </time>
                                        <Icon
                                          class="mailbox-item__chevron"
                                          name={expanded() ? "chevron-down" : "chevron"}
                                          size="compact"
                                        />
                                      </div>
                                      <div class="mailbox-item__body">{item().body}</div>
                                      <Show when={item().progress !== undefined}>
                                        <div class="mailbox-item__progress" aria-label={t("mailbox.progress_label")}>
                                          <span
                                            style={{
                                              "--mailbox-progress": `${Math.round((item().progress ?? 0) * 100)}%`,
                                            }}
                                          />
                                        </div>
                                      </Show>
                                      <div class="mailbox-item__meta">
                                        <Badge tone={itemTone(item())} size="sm">
                                          <Icon name={itemIcon(item())} size="compact" />
                                          {categoryLabel(item())}
                                        </Badge>
                                        <span class="mailbox-item__agent">{item().sourceAgentID}</span>
                                        <span class="mailbox-item__task">{item().taskTitle}</span>
                                        <Show when={item().evidenceLocators.length > 0}>
                                          <span class="mailbox-item__evidence">
                                            {t("mailbox.evidence_count", { count: item().evidenceLocators.length })}
                                          </span>
                                        </Show>
                                      </div>
                                    </Collapsible.Trigger>
                                  </h3>
                                  <div class="mailbox-item__actions">
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      tone="neutral"
                                      class="mailbox-item__open-task"
                                      data-ui="mailbox-open-task"
                                      disabled={mailboxActionPending(item().id, "read") || deletePending()}
                                      aria-busy={mailboxActionPending(item().id, "read")}
                                      title={t("mailbox.open_task")}
                                      aria-label={t("mailbox.open_task")}
                                      onClick={() => runOpenTask(item())}
                                    >
                                      <Icon name="nav-forward" />
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      tone="danger"
                                      class="mailbox-item__delete"
                                      data-ui="mailbox-delete"
                                      disabled={deletePending() || mailboxActionPending(item().id, "read")}
                                      aria-busy={mailboxActionPending(item().id, "read")}
                                      title={t("mailbox.delete")}
                                      aria-label={t("mailbox.delete")}
                                      onClick={() => void confirmDeleteMessages([item()])}
                                    >
                                      <Icon name="delete" />
                                    </Button>
                                  </div>
                                  <Collapsible.Content class="mailbox-item__content" role="region" aria-labelledby={triggerID}>
                                    <div class="mailbox-item__body mailbox-item__body--expanded">{item().body}</div>
                                  </Collapsible.Content>
                                </Collapsible.Root>
                              )
                            }}
                          </For>
                        </div>
                      </Disclosure.Content>
                    </Disclosure.Root>
                  )
                }}
              </For>
            </div>
            <Show when={cursor()}>
              <div ref={continuationFooter} class="mailbox-panel__load-more">
                <Show when={continuationIssue()}>
                  {(issue) => (
                    <Feedback tone="error" class="mailbox-panel__load-feedback" details={formatErrorDetails(issue().cause)}>
                      {t("mailbox.load_more_failed")}
                    </Feedback>
                  )}
                </Show>
                <Button
                  ref={continuationButton}
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={continuationUnavailable() || undefined}
                  aria-busy={loadingMore() || undefined}
                  onClick={() => void refresh(true)}
                >
                  {loadingMore()
                    ? t(continuationIssue() ? "common.retrying" : "mailbox.loading")
                    : t(continuationIssue() ? "mailbox.retry_load_more" : "mailbox.load_more")}
                </Button>
              </div>
            </Show>
          </Show>
        </Show>
      </div>
    </section>
  )
}
