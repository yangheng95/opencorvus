import { batch, createEffect, createSignal, on, onCleanup } from "solid-js"
import {
  acknowledgeMailboxItem,
  deleteMailboxItem,
  deleteMailboxItems,
  loadMailbox,
  markAllMailboxItemsRead,
  setMailboxUnreadCount,
  subscribeMailboxChangeNotifications,
  type MailboxAction,
  type MailboxItem,
  type MailboxPage,
  type MailboxView,
} from "../services/mailbox"
import { projectMailboxNotifications } from "../services/desktop-notifications"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { showAppDialog } from "../services/app-dialog"
import { isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { isMissingTaskConversation } from "../services/task"
import { loadTasks } from "../store/board"
import { appStore } from "../store/app"
import { localeTag, t } from "../utils/i18n"
import { detailStamp } from "../utils/time"
import { matchesMailboxSearch, resolveMailboxServerSearchQuery } from "../utils/mailbox-presentation"
import { revealRenderedListRow } from "../utils/rendered-list-navigation"
import type { IconName } from "./ui/Icon"
import type { BadgeTone } from "./ui/Badge"
import { createMailboxState } from "./mailbox-state"

const MAILBOX_PAGE_SIZE = 40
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

export function mailboxItemCollisionSuffix(item: MailboxItem, allItems: readonly MailboxItem[]): string {
  const sameSubject = allItems.filter((candidate) => candidate.subject === item.subject)
  if (sameSubject.length <= 1) return ""
  const stamp = detailStamp(item.createdAt)
  const sameStamp = sameSubject.filter((candidate) => detailStamp(candidate.createdAt) === stamp)
  return sameStamp.length > 1 ? `#${item.id.slice(-4)}` : ""
}

export function formatMailboxItemLabel(item: MailboxItem, allItems: readonly MailboxItem[]): string {
  const sameSubject = allItems.filter((candidate) => candidate.subject === item.subject)
  if (sameSubject.length <= 1) return item.subject
  const stamp = detailStamp(item.createdAt)
  const suffix = mailboxItemCollisionSuffix(item, allItems)
  const disambiguator = suffix ? `${stamp} · ${suffix}` : stamp
  return `${item.subject} (${disambiguator})`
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

export function createMailboxModel(props: MailboxPanelProps) {
  let unsubscribeMailboxChanges: (() => void) | undefined
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  const [view, setViewSignal] = createSignal<MailboxView>("active")
  const {
    panel,
    setItems, setCursor, updateCounts, setLoading, setLoadingMore, loadedAuthorityRevision, setLoadedAuthorityRevision,
    pendingActions, setPendingActions, setMarkAllReadPending, setDeletePending, setDeletingMessageIDs,
    setOpeningMessageID, setSelectedMessageIDs, setExpandedMessageIDs, setLoadIssue, requestOwner, currentAuthority,
    mutations, ownsMutation, searchLocale, mailboxProjectName, currentRequestScope, mailboxActionKey, focusMailboxItem,
  } = createMailboxState(view, () => disposed)

  function setView(next: MailboxView): void {
    if (next === view()) return
    batch(() => {
      setViewSignal(next)
      setSelectedMessageIDs(new Set<string>())
      setExpandedMessageIDs(new Set<string>())
      setActionIssue(null)
    })
  }
  const {
    refs, query, searchOpen, items, cursor, counts, markAllReadPending, deletePending, openingMessageID,
    selectedMessageIDs, expandedMessageIDs, currentSearch, hasAcceptedMailbox, baseLoadIssue, continuationUnavailable,
  } = panel
  type Mutation = NonNullable<ReturnType<typeof mutations>>
  type MailboxActionIssue = {
    titleKey: "mailbox.action_failed" | "mailbox.delete_failed" | "mailbox.open_failed"
    cause: unknown
    focusMessageID?: string
    fallbackOrigin?: HTMLButtonElement
    retry?: () => void
  }
  const [actionIssue, setActionIssue] = createSignal<MailboxActionIssue | null>(null)

  function restoreFocusAfterIssueExit(issue: MailboxActionIssue | null, hadIssueFocus: boolean): void {
    if (!hadIssueFocus) return
    const restore = () => {
      if (disposed) return
      const active = document.activeElement
      if (active && active !== document.body && active !== document.documentElement && active.isConnected) return
      if (issue?.focusMessageID) {
        const target = items().find((entry) => entry.id === issue.focusMessageID)
        if (target) {
          focusMailboxItem(target)
          return
        }
      }
      if (issue?.fallbackOrigin?.isConnected && !issue.fallbackOrigin.disabled) {
        issue.fallbackOrigin.focus({ preventScroll: true })
        return
      }
      const firstItem = items()[0]
      if (firstItem) {
        focusMailboxItem(firstItem)
        return
      }
      if (refs.searchInput?.isConnected && !refs.searchInput.disabled) {
        refs.searchInput.focus({ preventScroll: true })
      } else if (refs.searchToggle?.isConnected && !refs.searchToggle.disabled) {
        refs.searchToggle.focus({ preventScroll: true })
      }
    }
    queueMicrotask(restore)
    window.requestAnimationFrame(restore)
  }

  function clearActionIssue(): void {
    const current = actionIssue()
    const active = document.activeElement
    const hadIssueFocus = Boolean(active instanceof Element && active.closest('[data-ui="mailbox-action-error"]'))
    setActionIssue(null)
    restoreFocusAfterIssueExit(current, hadIssueFocus)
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

  async function refresh(append = false): Promise<void> {
    if (!appStore.connected || (append && continuationUnavailable())) return
    const authority = currentAuthority()
    const requestView = view()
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
      const serverSearchQuery = activeSearchQuery ? resolveMailboxServerSearchQuery(activeSearchQuery, t) : ""
      do {
        page = await loadMailbox({
          authority,
          view: requestView,
          search: serverSearchQuery,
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
      if (!append && !requestedScope.search) {
        const notificationRequest = requestOwner.join(requestedScope)
        void projectMailboxNotifications({
          view: requestView,
          page: { ...page, items: refreshed, nextCursor },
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
      const prevIssue = actionIssue()
      const active = document.activeElement
      const hadIssueFocus = Boolean(active instanceof Element && active.closest('[data-ui="mailbox-action-error"]'))
      const hadRowFocus = Boolean(active instanceof Element && refs.mailboxBody?.contains(active))
      const priorIndex = Math.max(0, items().findIndex((entry) => entry.id === item.id))
      try {
        setActionIssue(null)
        await acknowledgeMailboxItem(item.id, action, mutation.authority, mutation.signal)
        if (ownsMutation(mutation)) {
          await refresh()
          if ((action === "archive" || action === "restore") && hadRowFocus) {
            const activeAfter = document.activeElement
            if (!activeAfter || activeAfter === document.body || !activeAfter.isConnected) {
              const remaining = items()
              focusMailboxItem(remaining.length > 0 ? remaining[Math.min(priorIndex, remaining.length - 1)] : undefined)
            }
          } else {
            restoreFocusAfterIssueExit(
              prevIssue ?? { titleKey: "mailbox.action_failed", cause: null, focusMessageID: item.id },
              hadIssueFocus,
            )
          }
        }
      } catch (error) {
        if (!ownsMutation(mutation)) return
        setActionIssue({
          titleKey: "mailbox.action_failed",
          cause: error,
          focusMessageID: item.id,
          retry: () => {
            void applyAction(item, action)
          },
        })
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

  async function markAllAsRead(origin?: HTMLButtonElement): Promise<void> {
    const owner = mutations()
    if (!owner || !hasAcceptedMailbox() || counts().unread === 0 || markAllReadPending()) return
    const button = origin ?? refs.markAllReadButton
    const initiatedFromButton = Boolean(
      origin ||
        (button && (document.activeElement === button || button.contains(document.activeElement))),
    )
    setMarkAllReadPending(true)
    setActionIssue(null)
    try {
      await markAllMailboxItemsRead(owner.authority, owner.signal)
      if (ownsMutation(owner)) await refresh()
      if (ownsMutation(owner) && initiatedFromButton && counts().unread === 0) {
        const restoreFocus = () => {
          if (disposed || !ownsMutation(owner) || counts().unread > 0) return
          const active = document.activeElement
          if (
            active &&
            active !== document.body &&
            active !== document.documentElement &&
            active !== button &&
            active.isConnected
          ) {
            return
          }
          if (refs.searchInput?.isConnected && !refs.searchInput.disabled) {
            refs.searchInput.focus({ preventScroll: true })
          } else if (refs.searchToggle?.isConnected && !refs.searchToggle.disabled) {
            refs.searchToggle.focus({ preventScroll: true })
          }
        }
        queueMicrotask(restoreFocus)
        window.requestAnimationFrame(restoreFocus)
      }
    } catch (error) {
      if (!ownsMutation(owner)) return
      setActionIssue({
        titleKey: "mailbox.action_failed",
        cause: error,
        fallbackOrigin: button,
        retry: () => {
          void markAllAsRead(button)
        },
      })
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

  async function confirmDeleteMessages(deleteItems: MailboxItem[], bulkOrigin?: Element): Promise<void> {
    const owner = mutations()
    if (!owner || !hasAcceptedMailbox() || !deleteItems.length || deletePending()) return
    const ids = deleteItems.map((item) => item.id)
    const idSet = new Set(ids)
    const singleID = ids.length === 1 ? ids[0] : undefined
    const beforeItems = items()
    const priorIndex = Math.max(0, beforeItems.findIndex((item) => idSet.has(item.id)))
    const activeBefore = document.activeElement
    const deleteOrigin =
      activeBefore instanceof HTMLElement
        ? activeBefore
        : bulkOrigin instanceof HTMLElement
          ? bulkOrigin
          : undefined
    const hadMailboxFocus = Boolean(
      activeBefore &&
        (activeBefore === bulkOrigin ||
          refs.mailboxBody?.contains(activeBefore) ||
          refs.searchInput === activeBefore ||
          refs.searchToggle === activeBefore),
    )
    let deleteFailed = false
    setDeletePending(true)
    setDeletingMessageIDs(new Set(ids))
    setActionIssue(null)
    try {
      const result = await showAppDialog({
        openingGuard: () => ownsMutation(owner),
        signal: owner.signal,
        title: t("mailbox.delete_title"),
        message: ids.length === 1
          ? t("mailbox.delete_confirm", { subject: formatMailboxItemLabel(deleteItems[0]!, beforeItems) })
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
          const remaining = items().filter(item => !idSet.has(item.id))
          const target = remaining.length > 0 ? remaining[Math.min(priorIndex, remaining.length - 1)] : undefined
          focusMailboxItem(target)
        }
      }
    } catch (error) {
      if (!ownsMutation(owner)) return
      deleteFailed = true
      const item = deleteItems.length === 1 ? deleteItems[0] : undefined
      setActionIssue({
        titleKey: "mailbox.delete_failed",
        cause: error,
        focusMessageID: item?.id,
        retry: () => {
          void confirmDeleteMessages(deleteItems, bulkOrigin)
        },
      })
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
        if (deleteFailed && hadMailboxFocus) {
          const restoreFailedDeleteFocus = () => {
            if (disposed || !ownsMutation(owner)) return
            const active = document.activeElement
            if (active && active !== document.body && active !== document.documentElement && active.isConnected) return
            const byID = singleID
              ? refs.mailboxBody?.querySelector<HTMLButtonElement>(
                  `[data-ui="mailbox-delete"][data-id="${CSS.escape(singleID)}"]:not(:disabled)`,
                )
              : undefined
            const candidate =
              (byID?.isConnected ? byID : undefined) ??
              (deleteOrigin?.isConnected && !deleteOrigin.matches(":disabled") ? deleteOrigin : undefined) ??
              refs.mailboxBody?.querySelector<HTMLButtonElement>('[data-ui="mailbox-action-retry"]:not(:disabled)') ??
              refs.searchInput ??
              refs.searchToggle
            if (candidate?.isConnected && !candidate.matches(":disabled")) {
              candidate.focus({ preventScroll: true })
            }
          }
          queueMicrotask(restoreFailedDeleteFocus)
          window.requestAnimationFrame(restoreFailedDeleteFocus)
        }
      }
    }
  }

  function deleteSelectedMessages(): void {
    const selected = selectedMessageIDs()
    const origin = document.activeElement?.closest('[data-ui="mailbox-delete-selected"]')
    void confirmDeleteMessages(items().filter((item) => selected.has(item.id)), origin ?? undefined)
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
    setActionIssue(null)
    void openTask(item, owner)
      .catch((error) => {
        if (!ownsMutation(owner)) return
        if (error instanceof DOMException && error.name === "AbortError") return
        const missing = isMissingTaskConversation(error, item.taskID, item.taskDirectory)
        if (missing) void refresh()
        setActionIssue({
          titleKey: "mailbox.open_failed",
          cause: error,
          focusMessageID: item.id,
          retry: missing ? undefined : () => runOpenTask(item),
        })
        reportError({
          id: `mailbox:open-task:${item.id}`,
          title: t("mailbox.open_failed"),
          message: missing ? undefined : error instanceof Error ? error.message : String(error),
          details: formatErrorDetails(error),
          ...(!missing && { taskID: item.taskID, taskDirectory: item.taskDirectory, taskTitle: item.taskTitle }),
        })
      })
      .finally(() => {
        if (ownsMutation(owner) && openingMessageID() === item.id) setOpeningMessageID(null)
      })
  }

  createEffect(
    on([() => appStore.connected, currentAuthority, view, currentSearch, searchLocale], ([connected]) => {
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
    setActionIssue(null)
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
    ...panel, view, setView, actionIssue, clearActionIssue, setMessageExpanded, refresh, applyAction,
    markAllAsRead, confirmDeleteMessages, deleteSelectedMessages, runOpenTask,
  }
}
