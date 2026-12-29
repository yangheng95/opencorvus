import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup } from "solid-js"
import { setMailboxUnreadCount, type MailboxAction, type MailboxCursor, type MailboxItem, type MailboxView } from "../services/mailbox"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { appStore } from "../store/app"
import { workLedgerProject } from "../services/work-ledger"
import { useNowTick } from "../services/clock"
import { localeTag, t } from "../utils/i18n"
import { matchesMailboxSearch } from "../utils/mailbox-presentation"
import { projectDirectoryLabel, projectLedgerDisplayName } from "../utils/project-directory"
import { createSearchResultNavigation } from "./ui/SearchField"
import { createMailboxRequestOwner } from "./mailbox-request-owner"

interface MailboxProjectGroup {
  directory: string
  name: string
  parent: string
  items: MailboxItem[]
}

export function createMailboxState(view: () => MailboxView, disposed: () => boolean) {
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
  const refs: {
    searchInput?: HTMLInputElement
    searchToggle?: HTMLButtonElement
    markAllReadButton?: HTMLButtonElement
    retryButton?: HTMLButtonElement
    mailboxBody?: HTMLDivElement
    continuationFooter?: HTMLDivElement
    continuationButton?: HTMLButtonElement
  } = {}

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
    !disposed() && !owner.signal.aborted && isApiAuthorityCurrent(owner.authority) && owner === mutations()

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
      implicitProjectName: t("work_ledger.implicit_project_row"),
    })
  const hasAcceptedMailbox = () => loadedAuthorityRevision() === currentAuthority().revision
  const activeCountText = createMemo(() =>
    appStore.connected && hasAcceptedMailbox() ? counts().active.toLocaleString(localeTag()) : undefined,
  )
  const archivedCountText = createMemo(() =>
    appStore.connected && hasAcceptedMailbox() ? counts().archived.toLocaleString(localeTag()) : undefined,
  )
  const inboxLabel = () => {
    const count = activeCountText()
    return count === undefined ? t("mailbox.active") : `${t("mailbox.active")} (${count})`
  }
  const currentRequestScope = () => ({
    authority: currentAuthority(),
    view: view(),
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

  function openSearch(): void {
    setSearchOpen(true)
    queueMicrotask(() => {
      if (!disposed() && searchOpen() && refs.searchInput?.isConnected) refs.searchInput.focus()
    })
  }

  function closeSearch(): void {
    setQuery("")
    setSearchOpen(false)
    queueMicrotask(() => {
      if (!disposed() && !searchOpen() && refs.searchToggle?.isConnected) refs.searchToggle.focus()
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

  return {
    setItems, setCursor, updateCounts, setLoading, setLoadingMore, loadedAuthorityRevision, setLoadedAuthorityRevision,
    pendingActions, setPendingActions, setMarkAllReadPending, setDeletePending, setDeletingMessageIDs,
    setOpeningMessageID, setSelectedMessageIDs, setExpandedMessageIDs, setLoadIssue, requestOwner, currentAuthority,
    mutations, ownsMutation, searchLocale, mailboxProjectName, currentRequestScope, mailboxActionKey, focusMailboxItem,
    panel: {
      refs, now, query, setQuery, searchOpen, items, cursor, counts, loading, loadingMore, markAllReadPending,
      deletePending, deletingMessageIDs, openingMessageID, selectedMessageIDs, expandedMessageIDs, currentSearch,
      hasAcceptedMailbox, activeCountText, archivedCountText,
      inboxLabel, retryUnavailable, baseLoadIssue, continuationUnavailable, searchKeyboardHintID, canBrowseMessages,
      canBrowseSearchResults, messageNavigation, continuationIssue, projectDirectories, projectGroup, projectOpen,
      selectedCount, visibleMessageIDs, allVisibleSelected, someVisibleSelected, setProjectOpen, setMessageSelected,
      setVisibleMessagesSelected, openSearch, closeSearch, mailboxActionPending,
    },
  }
}
