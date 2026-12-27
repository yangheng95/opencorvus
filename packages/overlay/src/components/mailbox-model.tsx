import { batch, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from "solid-js"
import {
  acknowledgeMailboxItem,
  deleteMailboxItem,
  deleteMailboxItems,
  loadMailbox,
  markAllMailboxItemsRead,
  setMailboxUnreadCount,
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
import { localeTag, t } from "../utils/i18n"
import { matchesMailboxSearch } from "../utils/mailbox-presentation"
import { projectDirectoryLabel, projectLedgerDisplayName } from "../utils/project-directory"
import { revealRenderedListRow } from "../utils/rendered-list-navigation"
import type { IconName } from "./ui/Icon"
import type { BadgeTone } from "./ui/Badge"
import { createSearchResultNavigation } from "./ui/SearchField"
import { createMailboxRequestOwner } from "./mailbox-request-owner"

const MAILBOX_PAGE_SIZE = 40
const MAILBOX_VIEW: MailboxView = "active"
const MAILBOX_REFRESH_DEBOUNCE_MILLISECONDS = 120

export function itemIcon(item: MailboxItem): IconName {
  if (item.category === "progress") return "status-active"
  if (item.category === "notification") return "notifications"
  return "info-circle"
}

export function itemTone(item: MailboxItem): BadgeTone {
  if (item.attention) return "warn"
  if (item.category === "progress") return "accent"
  if (item.category === "notification") return "bad"
  return "muted"
}

export function categoryLabel(item: MailboxItem): string {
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

export function createMailboxModel(props: MailboxPanelProps) {
  const now = useNowTick()
  const [query, setQuery] = createSignal("")
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [items, setItems] = createSignal<MailboxItem[]>([])
  const [cursor, setCursor] = createSignal<MailboxCursor | null>(null)
  const [counts, setCounts] = createSignal({ unread: 0, active: 0, archived: 0 })
  function updateCounts(next: { unread: number; active: number; archived: number }): void {
    setCounts(next)
    setMailboxUnreadCount(next.unread)
  }
  const [loading, setLoading] = createSignal(true)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [loadedAuthorityRevision, setLoadedAuthorityRevision] = createSignal<number>()
  const [pendingActions, setPendingActions] = createSignal<ReadonlyMap<string, Promise<void>>>(new Map())
  const [markAllReadPending, setMarkAllReadPending] = createSignal(false)
  const [deletePending, setDeletePending] = createSignal(false)
  const [deletingMessageIDs, setDeletingMessageIDs] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [openingMessageID, setOpeningMessageID] = createSignal<string | null>(null)
  const [selectedMessageIDs, setSelectedMessageIDs] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [collapsedProjectDirectories, setCollapsedProjectDirectories] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [expandedMessageIDs, setExpandedMessageIDs] = createSignal<ReadonlySet<string>>(new Set<string>())
  const [loadIssue, setLoadIssue] = createSignal<{ operation: "base" | "append"; cause: unknown } | null>(null)
  const requestOwner = createMailboxRequestOwner()
  let unsubscribeMailboxChanges: (() => void) | undefined
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  const refs: {
    searchInput?: HTMLInputElement
    searchToggle?: HTMLButtonElement
    markAllReadButton?: HTMLButtonElement
    retryButton?: HTMLButtonElement
    mailboxBody?: HTMLDivElement
    continuationFooter?: HTMLDivElement
    continuationButton?: HTMLButtonElement
  } = {}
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
    setDeletingMessageIDs(new Set<string>())
    setOpeningMessageID(null)
    setSelectedMessageIDs(new Set<string>())
  }, { defer: true }))

  const currentSearch = createMemo(() => query().trim())
  const searchLocale = createMemo(() => (currentSearch() ? localeTag() : ""))
  const mailboxProjectName = (directory: string) =>
    projectLedgerDisplayName({
      directory,
      customName: workLedgerProject(directory)?.title,
      unknownName: t("task.project.unknown"),
      implicitProjectName: t("work_ledger.implicit_project"),
    })
  const hasAcceptedMailbox = () => loadedAuthorityRevision() === currentAuthority().revision
  const activeCountText = createMemo(() =>
    appStore.connected && hasAcceptedMailbox() ? counts().active.toLocaleString(localeTag()) : undefined,
  )
  const inboxLabel = () => {
    const count = activeCountText()
    return count === undefined ? t("mailbox.active") : `${t("mailbox.active")} (${count})`
  }
  const currentRequestScope = () => ({
    authority: currentAuthority(),
    view: MAILBOX_VIEW,
    search: currentSearch() ? `${searchLocale()}\u0000${currentSearch()}` : "",
  })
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
    if (!canBrowseMessages() || !refs.mailboxBody) return []
    return Array.from(refs.mailboxBody.querySelectorAll<HTMLButtonElement>(
      "details[open][data-project-directory] button.mailbox-item__main:enabled",
    ))
  }, {
    returnToSearch: () => canBrowseSearchResults() ? refs.searchInput : undefined,
    pageViewport: () => refs.mailboxBody,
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
          name: mailboxProjectName(item.taskDirectory),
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
    queueMicrotask(() => {
      if (!disposed && searchOpen() && refs.searchInput?.isConnected) refs.searchInput.focus()
    })
  }

  function closeSearch(): void {
    setQuery("")
    setSearchOpen(false)
    queueMicrotask(() => {
      if (!disposed && !searchOpen() && refs.searchToggle?.isConnected) refs.searchToggle.focus()
    })
  }

  function mailboxActionKey(messageID: string, action: MailboxAction): string {
    return `${messageID}\u0000${action}`
  }

  function mailboxActionPending(messageID: string, action: MailboxAction): boolean {
    return pendingActions().has(mailboxActionKey(messageID, action))
  }

  function focusMailboxItem(item: MailboxItem | undefined): void {
    if (item && refs.mailboxBody) {
      const group = refs.mailboxBody.querySelector<HTMLDetailsElement>(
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
    const searchEntry = searchOpen() ? refs.searchInput : refs.searchToggle
    searchEntry?.focus()
  }

  async function refresh(append = false): Promise<void> {
    if (!appStore.connected || (append && continuationUnavailable())) return
    const authority = currentAuthority()
    const requestView = MAILBOX_VIEW
    const activeSearchQuery = currentSearch()
    const requestedScope = {
      authority,
      view: requestView,
      search: activeSearchQuery ? `${searchLocale()}\u0000${activeSearchQuery}` : "",
    }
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
            updateCounts({ unread: 0, active: 0, archived: 0 })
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
          search: "",
          limit: MAILBOX_PAGE_SIZE,
          cursor: nextCursor,
          signal: request.signal,
        })
        if (disposed || !request.owns(currentRequestScope())) return
        const pageItems = activeSearchQuery
          ? page.items.filter((item) =>
              matchesMailboxSearch(item, activeSearchQuery, {
                translate: t,
                projectName: mailboxProjectName(item.taskDirectory),
              }),
            )
          : page.items
        refreshed = mergeItems(refreshed, pageItems)
        nextCursor = page.nextCursor
        if (!nextCursor) break
        if (activeSearchQuery) {
          if (append) {
            if (refreshed.length >= MAILBOX_PAGE_SIZE) break
          } else {
            const oldestRaw = page.items.at(-1)
            const coveredRetained =
              !retainedTail ||
              !oldestRaw ||
              oldestRaw.createdAt < retainedTail.createdAt ||
              (oldestRaw.createdAt === retainedTail.createdAt && oldestRaw.id <= retainedTail.id)
            if (coveredRetained && refreshed.length >= MAILBOX_PAGE_SIZE) break
          }
          continue
        }
        const oldest = refreshed.at(-1)
        if (append || !retainedTail || !oldest || oldest.createdAt < retainedTail.createdAt ||
          (oldest.createdAt === retainedTail.createdAt && oldest.id <= retainedTail.id)) break
      } while (true)
      const committed = request.commit(currentRequestScope(), () => {
        const hadRetryFocus = document.activeElement === refs.retryButton
        const hadContinuationFocus = document.activeElement === refs.continuationButton
        const focusItem = append && hadContinuationFocus
          ? refreshed.find((item) => !items().some((current) => current.id === item.id))
          : undefined
        batch(() => {
          setItems((current) => (append ? mergeItems(current, refreshed) : refreshed))
          setCursor(nextCursor)
          updateCounts({ unread: page.unreadCount, active: page.activeCount, archived: page.archivedCount })
          if (!append) setLoadedAuthorityRevision(authority.revision)
          const sameContinuation = !append && nextCursor && previousCursor &&
            nextCursor.id === previousCursor.id && nextCursor.createdAt === previousCursor.createdAt
          setLoadIssue((current) => sameContinuation && current?.operation === "append" ? current : null)
        })
        if (hadRetryFocus && document.activeElement === document.body) {
          (searchOpen() ? refs.searchInput : refs.searchToggle)?.focus()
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
        const viewport = refs.mailboxBody
        const focusedRow = !append && !baseLoadIssue()
          ? document.activeElement?.closest<HTMLElement>("[data-message-id]")
          : undefined
        const rowBounds = focusedRow?.getBoundingClientRect()
        const viewportBounds = viewport?.getBoundingClientRect()
        const wasVisible = rowBounds && viewportBounds && rowBounds.top >= viewportBounds.top &&
          rowBounds.bottom <= viewportBounds.bottom
        setLoadIssue({ operation: append ? "append" : "base", cause: error })
        if (wasVisible && focusedRow && viewport?.contains(focusedRow)) revealRenderedListRow(focusedRow, viewport)
        if (append && document.activeElement === refs.continuationButton) {
          refs.continuationFooter?.scrollIntoView({ block: "nearest" })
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
    const button = refs.markAllReadButton
    const initiatedFromButton = Boolean(button && document.activeElement === button)
    setMarkAllReadPending(true)
    try {
      await markAllMailboxItemsRead(owner.authority, owner.signal)
      if (ownsMutation(owner)) await refresh()
      if (ownsMutation(owner) && initiatedFromButton && counts().unread === 0) {
        queueMicrotask(() => {
          const active = document.activeElement
          if (active && active !== document.body && active !== button) return
          if (refs.searchInput?.isConnected) {
            refs.searchInput.focus({ preventScroll: true })
          } else if (refs.searchToggle?.isConnected) {
            refs.searchToggle.focus({ preventScroll: true })
          }
        })
      }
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
    const idSet = new Set(ids)
    const beforeItems = items()
    const priorIndex = Math.max(0, beforeItems.findIndex((item) => idSet.has(item.id)))
    const activeBefore = document.activeElement
    const hadMailboxFocus = Boolean(
      activeBefore &&
        (refs.mailboxBody?.contains(activeBefore) ||
          refs.searchInput === activeBefore ||
          refs.searchToggle === activeBefore),
    )
    setDeletePending(true)
    setDeletingMessageIDs(new Set(ids))
    try {
      const result = await showAppDialog({
        openingGuard: () => ownsMutation(owner),
        signal: owner.signal,
        title: t("mailbox.delete_title"),
        message: ids.length === 1
          ? t("mailbox.delete_confirm", { subject: deleteItems[0]!.subject })
          : t("mailbox.delete_many_confirm", { count: ids.length.toLocaleString(localeTag()) }),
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
      if (ownsMutation(owner) && hadMailboxFocus) {
        const activeAfter = document.activeElement
        if (!activeAfter || activeAfter === document.body || !activeAfter.isConnected) {
          const remaining = items()
          const target = remaining.length > 0 ? remaining[Math.min(priorIndex, remaining.length - 1)] : undefined
          focusMailboxItem(target)
        }
      }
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
      if (ownsMutation(owner)) {
        setDeletePending(false)
        setDeletingMessageIDs(new Set<string>())
      }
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
    if (!owner || !hasAcceptedMailbox() || openingMessageID() !== null || deletePending()) return
    setOpeningMessageID(item.id)
    void openTask(item, owner)
      .catch((error) => {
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
      .finally(() => {
        if (ownsMutation(owner) && openingMessageID() === item.id) setOpeningMessageID(null)
      })
  }

  createEffect(
    on([() => appStore.connected, currentAuthority, currentSearch, searchLocale], ([connected]) => {
      if (!connected) {
        requestOwner.abortAll()
        setItems([])
        setCursor(null)
        updateCounts({ unread: 0, active: 0, archived: 0 })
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
    setMailboxUnreadCount(0)
  })

  return {
    refs, now, query, setQuery, searchOpen, items, cursor, counts, loading, loadingMore, markAllReadPending,
    deletePending, deletingMessageIDs, openingMessageID, selectedMessageIDs, expandedMessageIDs, currentSearch,
    hasAcceptedMailbox, activeCountText,
    inboxLabel, retryUnavailable, baseLoadIssue, continuationUnavailable, searchKeyboardHintID, canBrowseMessages,
    canBrowseSearchResults, messageNavigation, continuationIssue, projectDirectories, projectGroup, projectOpen,
    selectedCount, visibleMessageIDs, allVisibleSelected, someVisibleSelected, setProjectOpen, setMessageSelected,
    setVisibleMessagesSelected, setMessageExpanded, openSearch, closeSearch, mailboxActionPending, refresh,
    markAllAsRead, confirmDeleteMessages, deleteSelectedMessages, runOpenTask,
  }
}
