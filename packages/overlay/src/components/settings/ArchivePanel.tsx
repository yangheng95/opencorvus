import { Feedback } from "../ui/Feedback"
import { For, Show, batch, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js"
import {
  ApiAuthorityChangedError,
  captureApiAuthority,
  isApiAuthorityCurrent,
  mergeAbortSignals,
  type ApiAuthority,
} from "../../services/api"
import {
  WORK_LEDGER_SEARCH_DELAY_MS,
  ArchiveDeletionTargetChangedError,
  loadArchivedWorkLedger,
  normalizeWorkLedgerSearch,
  requireCurrentArchiveDeletionTarget,
  workLedgerProject,
  type WorkLedgerCursor,
  type WorkLedgerItemRow,
} from "../../services/work-ledger"
import { archiveRowKey } from "../../services/archive-row-key"
import { ArchiveStateUnconfirmedError } from "../../services/archive-state"
import { showAppDialog } from "../../services/app-dialog"
import { isUncertainMutationReceipt } from "../../services/mutation-receipt"
import { restoreArchivedWork } from "../../services/restore-archived-work"
import { deleteMission } from "../../services/mission"
import { deleteTask } from "../../services/task"
import { deleteConversationSession } from "../../services/conversation-session"
import { subscribeWorkLedgerChanges, type WorkLedgerStreamEvent } from "../../services/sse"
import { conversationExperienceIcon, conversationExperienceLabel } from "../../services/conversation-experience"
import { formatErrorDetails, reportError, reportSuccess, runPostCommitUiEffect } from "../../services/diagnostics"
import { formatErrorSummary } from "../../utils/error-details"
import { detailStamp } from "../../utils/time"
import { localeTag, t } from "../../utils/i18n"
import { projectLedgerDisplayName } from "../../utils/project-directory"
import { revealRenderedListRow } from "../../utils/rendered-list-navigation"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Icon, type IconName } from "../ui/Icon"
import { createSearchResultNavigation, SearchField } from "../ui/SearchField"
import { SettingsDetailSection, SettingsEmpty, SettingsPanel, SettingsRow } from "./layout"

const ARCHIVE_PAGE_SIZE = 100
const ARCHIVE_ROW_SELECTOR = "[data-archive-row-key]"
const ARCHIVE_OPEN_ACTION_SELECTOR = 'button[data-archive-action="open"]:enabled'
const ARCHIVE_CHANGE_SOURCES = new Set(["session.deleted", "task.updated", "task.archived", "task.deleted", "project.updated"])

type ArchiveRead = "initial" | "append" | "refresh"
type ArchiveReadPhase = ArchiveRead | "background"

type ArchiveFailure = {
  operation: ArchiveRead | "restore" | "delete"
  cause: unknown
}

type UnconfirmedDeletion = { row: WorkLedgerItemRow; authority: ApiAuthority; cause: unknown }

function archiveFailureSummary({ operation, cause }: ArchiveFailure): string {
  if (cause instanceof ArchiveStateUnconfirmedError) return t("archive.restore_unconfirmed")
  if (cause instanceof ArchiveDeletionTargetChangedError) return t("archive.delete_confirmation_changed")
  if (operation === "restore") return t("archive.restore_failed")
  if (operation === "delete") return t("archive.delete_failed")
  if (operation === "refresh") return t("archive.refresh_failed")
  return t("archive.load_failed")
}

function ArchiveFailureFeedback(props: { failure: ArchiveFailure; actions?: JSX.Element }) {
  return (
    <Feedback tone="error" details={formatErrorDetails(props.failure.cause)} actions={props.actions}>
      {archiveFailureSummary(props.failure)}
    </Feedback>
  )
}

function kindIcon(row: WorkLedgerItemRow): IconName {
  if (row.kind === "mission") return "mission"
  if (row.kind === "chat") return conversationExperienceIcon(row.experience)
  return "tasks"
}

function kindLabel(row: WorkLedgerItemRow): string {
  if (row.kind === "mission") return t("work_ledger.kind.mission")
  if (row.kind === "chat") return conversationExperienceLabel(row.experience)
  return t("work_ledger.kind.task")
}

function archiveProjectName(row: WorkLedgerItemRow): string {
  return projectLedgerDisplayName({
    directory: row.directory,
    customName: workLedgerProject(row.directory)?.title,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project"),
  })
}

function archiveProjectContext(row: WorkLedgerItemRow): string {
  const name = archiveProjectName(row)
  return row.directory
    ? t("archive.action_project_directory", { project: name, directory: row.directory })
    : name
}

function archiveActionText(key: "archive.open_item" | "archive.restore" | "archive.delete_permanently", row: WorkLedgerItemRow): string {
  return t(key, { title: row.title || row.id, project: archiveProjectContext(row) })
}

function archivedAt(row: WorkLedgerItemRow): number {
  if (typeof row.archived !== "number") {
    throw new Error(`Archived ${row.kind} row is missing its archive timestamp: ${row.id}`)
  }
  return row.archived
}

export default function ArchivePanel(props: { onOpenItem: (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => Promise<void> }) {
  const [search, setSearch] = createSignal("")
  const query = createMemo(() => normalizeWorkLedgerSearch(search()))
  const [rows, setRows] = createSignal<WorkLedgerItemRow[]>([])
  const [nextCursor, setNextCursor] = createSignal<WorkLedgerCursor | null>(null)
  const [readPhase, setReadPhase] = createSignal<ArchiveReadPhase>()
  const loading = () => readPhase() !== undefined
  const [busyID, setBusyID] = createSignal("")
  const [failure, setFailure] = createSignal<ArchiveFailure>()
  const [unconfirmedDeletions, setUnconfirmedDeletions] = createSignal(new Map<string, UnconfirmedDeletion>())
  const [committedAction, setCommittedAction] = createSignal<{ action: "restore" | "delete"; title: string }>()
  let requestGeneration = 0
  let controller: AbortController | undefined
  let panelElement: HTMLDivElement | undefined
  let searchInput: HTMLInputElement | undefined
  let headingElement: HTMLSpanElement | undefined
  let continuationElement: HTMLDivElement | undefined
  let continuationButton: HTMLButtonElement | undefined
  let deletionConfirmation: { lifetime: AbortController; observe: (event: WorkLedgerStreamEvent) => void } | undefined
  let refreshRequested = false
  let refreshTimer: ReturnType<typeof setTimeout> | undefined

  const ownsRequest = (generation: number, authority: ApiAuthority) =>
    generation === requestGeneration && isApiAuthorityCurrent(authority)

  const continuationFailure = () => {
    const current = failure()
    return current?.operation === "append" ? current : undefined
  }
  const panelFailure = () => {
    const current = failure()
    return current?.operation === "append" ? undefined : current
  }
  const hasRefreshFailure = createMemo(() => panelFailure()?.operation === "refresh")
  const deletionUnconfirmed = (row: WorkLedgerItemRow) => unconfirmedDeletions().has(archiveRowKey(row))
  const canOpenRow = (row: WorkLedgerItemRow) =>
    !busyID() && (!loading() || readPhase() === "background") && !deletionUnconfirmed(row)
  const canBrowseRows = () => rows().some(canOpenRow)
  const archiveViewport = () => panelElement?.closest<HTMLElement>(".config-content") ?? undefined

  const archiveNavigation = createSearchResultNavigation(() => {
    if (!canBrowseRows() || !panelElement) return []
    return Array.from(panelElement.querySelectorAll<HTMLButtonElement>(ARCHIVE_OPEN_ACTION_SELECTOR))
  }, {
    returnToSearch: () => searchInput,
    pageViewport: archiveViewport,
    pageRow: (action) => action.closest<HTMLElement>(ARCHIVE_ROW_SELECTOR),
  })

  const reportArchiveError = (id: string, title: string, cause: unknown) => {
    reportError({
      id,
      title,
      message: formatErrorSummary(cause),
      details: formatErrorDetails(cause),
    })
  }

  const recordFailure = (id: string, operation: ArchiveFailure["operation"], cause: unknown) => {
    const failure = { operation, cause }
    setFailure(failure)
    reportArchiveError(id, archiveFailureSummary(failure), cause)
  }

  const readPages = async (input: {
    cursor: WorkLedgerCursor | null
    retainedTail?: WorkLedgerItemRow
    search: string
    signal: AbortSignal
    generation: number
    authority: ApiAuthority
  }) => {
    let cursor = input.cursor
    const refreshed: WorkLedgerItemRow[] = []
    do {
      const page = await loadArchivedWorkLedger({
        search: input.search,
        limit: ARCHIVE_PAGE_SIZE,
        cursor,
        signal: input.signal,
        authority: input.authority,
      })
      if (!ownsRequest(input.generation, input.authority)) return
      refreshed.push(...page.rows)
      cursor = page.nextCursor
      const tail = input.retainedTail
      // Follow the public pinned/updated/kind:id cursor through the accepted read window.
      const beforeTail = cursor && tail && (
        Number(cursor.pinned) > Number(tail.pinned) ||
        (cursor.pinned === tail.pinned && (
          cursor.updated > tail.updated ||
          (cursor.updated === tail.updated && cursor.rowKey > `${tail.kind}:${tail.id}`)
        ))
      )
      if (!beforeTail) return { rows: refreshed, nextCursor: cursor }
    } while (true)
  }

  const findArchiveRow = (rowKey: string) =>
    Array.from(panelElement?.querySelectorAll<HTMLElement>(ARCHIVE_ROW_SELECTOR) ?? [])
      .find((element) => element.dataset.archiveRowKey === rowKey)

  const focusedArchiveAction = () => {
    const button = document.activeElement
    if (!(button instanceof HTMLButtonElement) || !panelElement?.contains(button)) return
    const rowKey = button.closest<HTMLElement>(ARCHIVE_ROW_SELECTOR)?.dataset.archiveRowKey
    const action = button.dataset.archiveAction
    if (rowKey && action) return { button, rowKey, action }
  }

  const focusAfterAction = (
    rowKey: string,
    previousIndex: number,
    previousFocus: HTMLElement | null,
    committed: boolean,
    ownsAction: () => boolean,
    failureFocus?: () => HTMLElement | undefined,
  ) => {
    queueMicrotask(() => {
      if (!ownsAction()) return
      const active = document.activeElement
      if (active !== previousFocus && active !== document.body) return
      if (!committed) {
        const target = failureFocus?.() ?? previousFocus
        if (target?.isConnected) {
          target.focus({ preventScroll: true })
          return
        }
      }
      const currentRows = rows()
      const nextRow = currentRows[Math.min(previousIndex, Math.max(0, currentRows.length - 1))]
      const nextRowElement = findArchiveRow(nextRow ? archiveRowKey(nextRow) : rowKey)
      const nextAction = nextRowElement?.querySelector<HTMLElement>(
        '[data-archive-action="restore"]:not([disabled]), [data-archive-action="delete"]:not([disabled])',
      )
      const destination = nextAction ?? headingElement
      if (destination?.isConnected) destination.focus({ preventScroll: true })
    })
  }

  const load = async (operation: ArchiveRead, retryTrigger?: HTMLButtonElement) => {
    if (loading() || busyID()) return
    const append = operation === "append"
    const refresh = operation === "refresh"
    const cursor = append ? nextCursor() : null
    if (append && !cursor) return
    const retainedTail = refresh ? rows().at(-1) : undefined
    controller?.abort()
    const requestController = new AbortController()
    controller = requestController
    const generation = ++requestGeneration
    const authority = captureApiAuthority()
    const hadContinuationFocus = append && continuationButton === document.activeElement
    const hadRetryFocus = retryTrigger === document.activeElement
    const background = refresh && !retryTrigger
    let rowFocus = background ? focusedArchiveAction() : undefined
    // Open stays available. Only mutation buttons can lose focus when the read starts.
    if (rowFocus?.action === "open") rowFocus = undefined
    const priorOperation = failure()?.operation
    const preserveActionFailure = background && (priorOperation === "restore" || priorOperation === "delete")
    let focusRow: WorkLedgerItemRow | undefined
    setReadPhase(background ? "background" : operation)
    if (append) setFailure(undefined)
    try {
      const result = await readPages({
        search: query(),
        cursor,
        retainedTail,
        signal: requestController.signal,
        generation,
        authority,
      })
      if (!result || !ownsRequest(generation, authority)) return
      const nextFocus = hadContinuationFocus && continuationButton === document.activeElement
        ? result.rows[0] ?? (!result.nextCursor ? rows().at(-1) : undefined)
        : undefined
      if (hadRetryFocus && retryTrigger === document.activeElement && headingElement?.isConnected) {
        headingElement.focus({ preventScroll: true })
      }
      if (background) rowFocus = focusedArchiveAction() ?? rowFocus
      setRows((current) => (append ? [...current, ...result.rows] : result.rows))
      setNextCursor(result.nextCursor)
      focusRow = nextFocus
      if (!append && !preserveActionFailure) setFailure(undefined)
    } catch (cause) {
      if (
        requestController.signal.aborted ||
        !ownsRequest(generation, authority) ||
        cause instanceof ApiAuthorityChangedError
      )
        return
      if (preserveActionFailure) {
        reportArchiveError("settings:archive:load", archiveFailureSummary({ operation, cause }), cause)
      } else {
        recordFailure("settings:archive:load", operation, cause)
      }
    } finally {
      if (ownsRequest(generation, authority)) {
        if (controller === requestController) controller = undefined
        setReadPhase(undefined)
        if (focusRow) {
          const row = findArchiveRow(archiveRowKey(focusRow))
          const action = row?.querySelector<HTMLButtonElement>(ARCHIVE_OPEN_ACTION_SELECTOR)
          const viewport = archiveViewport()
          if (row && action?.isConnected && viewport) {
            action.focus({ preventScroll: true })
            revealRenderedListRow(row, viewport)
          }
        } else if (append && continuationFailure() && continuationElement?.contains(document.activeElement)) {
          continuationElement.scrollIntoView({ block: "nearest" })
        }
        if (rowFocus) {
          const { button, rowKey, action } = rowFocus
          queueMicrotask(() => {
            if (!ownsRequest(generation, authority) ||
              (document.activeElement !== button && document.activeElement !== document.body)) return
            const row = findArchiveRow(rowKey)
            const target = row?.querySelector<HTMLButtonElement>(`[data-archive-action="${action}"]:enabled`)
            const destination = target ?? searchInput
            if (destination?.isConnected) destination.focus({ preventScroll: true })
            const viewport = archiveViewport()
            if (row && target?.isConnected && viewport) revealRenderedListRow(row, viewport)
          })
        }
      }
    }
  }

  function clearArchiveRefresh() {
    clearTimeout(refreshTimer)
    refreshTimer = undefined
    refreshRequested = false
  }

  function scheduleArchiveRefresh() {
    if (!refreshRequested || refreshTimer !== undefined || loading() || busyID() || deletionConfirmation) return
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      if (loading() || busyID() || deletionConfirmation) return
      refreshRequested = false
      void load("refresh")
    }, WORK_LEDGER_SEARCH_DELAY_MS)
  }

  const retryRead = () => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      tone="neutral"
      aria-disabled={loading() || !!busyID() || undefined}
      aria-busy={loading() || undefined}
      onClick={(event) => {
        const operation = panelFailure()?.operation
        if (operation === "initial" || operation === "refresh") void load(operation, event.currentTarget)
      }}
    >
      <Icon name="refresh" />{loading() ? t("common.loading") : t("common.retry")}
    </Button>
  )

  const retryDeletion = (rowKey: string) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      tone="neutral"
      data-archive-delete-retry={rowKey}
      aria-disabled={loading() || !!busyID() || undefined}
      aria-busy={busyID() === rowKey || undefined}
      onClick={(event) => {
        const pending = unconfirmedDeletions().get(rowKey)
        if (pending) void runRowAction(pending.row, "delete", { authority: pending.authority, trigger: event.currentTarget })
      }}
    >
      <Icon name="refresh" />{busyID() === rowKey ? t("common.retrying") : t("archive.retry_delete")}
    </Button>
  )

  const runRowAction = async (
    row: WorkLedgerItemRow,
    action: "restore" | "delete",
    { authority = captureApiAuthority(), trigger }: { authority?: ApiAuthority; trigger?: HTMLButtonElement } = {},
  ) => {
    if (busyID() || loading() || deletionConfirmation || !isApiAuthorityCurrent(authority)) return
    const rowKey = archiveRowKey(row)
    const pending = unconfirmedDeletions().get(rowKey)
    const previousIndex = Math.max(
      0,
      rows().findIndex((item) => archiveRowKey(item) === rowKey),
    )
    const previousFocus = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    const retainedTail = rows().filter((item) => archiveRowKey(item) !== rowKey).at(-1)
    controller?.abort()
    controller = undefined
    const generation = ++requestGeneration
    const ownsAction = () => ownsRequest(generation, authority)
    setBusyID(rowKey)
    setFailure(undefined)
    setCommittedAction(undefined)
    let committed = false
    try {
      if (action === "restore") {
        await restoreArchivedWork(row, authority)
      } else if (row.kind === "mission") {
        await deleteMission(
          { missionID: row.missionID, directory: row.directory, authority },
          {
            surface: "overlay.archive_panel",
            reason: "Operator deleted the archived Mission from Archive",
          },
        )
      } else if (row.kind === "chat") {
        await deleteConversationSession({
          sessionID: row.sessionID,
          directory: row.directory,
          experience: row.experience,
          authority,
        })
      } else {
        await deleteTask(
          { taskID: row.id, directory: row.directory, authority },
          {
            surface: "overlay.archive_panel",
            reason: "Operator deleted the archived task from Archive",
          },
        )
      }
      if (!ownsAction()) return
      committed = true
    } catch (cause) {
      if (!ownsAction() || cause instanceof ApiAuthorityChangedError) return
      const id = `settings:archive:${action}:${row.kind}:${row.id}`
      const uncertain = action === "delete" && (pending || isUncertainMutationReceipt(cause))
      if (uncertain) {
        const diagnostic = pending ? new AggregateError([pending.cause, cause], "Archive deletion retry failed") : cause
        setUnconfirmedDeletions((current) => new Map(current).set(rowKey, { row, authority, cause: diagnostic }))
        reportArchiveError(id, t("archive.delete_unconfirmed"), diagnostic)
      } else {
        recordFailure(id, action, cause)
      }
      setBusyID("")
      const retryButton = uncertain ? () => Array.from(panelElement?.querySelectorAll<HTMLButtonElement>("[data-archive-delete-retry]") ?? [])
        .find((element) => element.dataset.archiveDeleteRetry === rowKey) : undefined
      focusAfterAction(rowKey, previousIndex, previousFocus, false, ownsAction, retryButton)
      return
    }

    runPostCommitUiEffect(
      {
        id: `settings:archive:${action}:projection:${row.kind}:${row.id}`,
        title: "Archive row reconciliation after committed mutation",
      },
      () => {
        if (pending) {
          setUnconfirmedDeletions((current) => {
            const next = new Map(current)
            next.delete(rowKey)
            return next
          })
        }
        setCommittedAction({ action, title: row.title || row.id })
        setRows((current) => current.filter((item) => archiveRowKey(item) !== rowKey))
      },
    )

    const requestController = new AbortController()
    controller = requestController
    setReadPhase("refresh")
    try {
      const result = await readPages({
        search: query(),
        cursor: null,
        retainedTail,
        signal: requestController.signal,
        generation,
        authority,
      })
      if (!result || !ownsAction()) return
      setRows(result.rows)
      setNextCursor(result.nextCursor)
    } catch (cause) {
      if (requestController.signal.aborted || !ownsAction() || cause instanceof ApiAuthorityChangedError) return
      recordFailure(`settings:archive:${action}:refresh:${row.kind}:${row.id}`, "refresh", cause)
    } finally {
      if (!ownsAction()) return
      if (controller === requestController) controller = undefined
      setReadPhase(undefined)
      setBusyID("")
      if (committed) {
        runPostCommitUiEffect(
          {
            id: `settings:archive:${action}:notification:${row.kind}:${row.id}`,
            title: "Archive action committed",
          },
          () =>
            reportSuccess({
              id: `settings:archive:${action}:${row.kind}:${row.id}`,
              title: action === "restore" ? t("archive.restore_succeeded") : t("archive.delete_succeeded"),
              message: row.title || row.id,
            }),
        )
      }
      focusAfterAction(rowKey, previousIndex, previousFocus, committed, ownsAction)
    }
  }

  const confirmRowDeletion = async (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => {
    if (deletionConfirmation || loading() || busyID() || deletionUnconfirmed(row)) return
    const authority = captureApiAuthority()
    const generation = requestGeneration
    const lifetime = new AbortController()
    let recheck: AbortController | undefined
    const ownsConfirmation = () => ownsRequest(generation, authority) && !busyID() && !loading() &&
      trigger.isConnected && !deletionUnconfirmed(row) && !lifetime.signal.aborted
    const failureID = `settings:archive:delete:${row.kind}:${row.id}`
    const verify = async (signal: AbortSignal) => {
      if (!ownsConfirmation() || signal.aborted) return
      try {
        await requireCurrentArchiveDeletionTarget(row, { authority, signal })
      } catch (cause) {
        if (!ownsConfirmation() || signal.aborted) return
        if (!(cause instanceof ArchiveDeletionTargetChangedError)) throw cause
        recordFailure(failureID, "delete", cause)
        lifetime.abort()
      }
    }
    deletionConfirmation = {
      lifetime,
      observe(event) {
        if (event.type !== "work-ledger.connected" &&
          !(event.type === "work-ledger.changed" &&
            (row.kind === "task" ? event.taskID === row.id : event.sessionID === row.sessionID))) return
        recheck?.abort()
        recheck = new AbortController()
        const signal = mergeAbortSignals(lifetime.signal, recheck.signal)
        void verify(signal).catch((cause) => {
          if (ownsConfirmation() && !signal.aborted) reportArchiveError(failureID, t("archive.load_failed"), cause)
        })
      },
    }
    const message = [
      t("archive.delete_confirm", { title: row.title || row.id }),
      "",
      `${kindLabel(row)} · ${archiveProjectName(row)}`,
      row.directory,
    ].join("\n")
    let confirmed = false
    try {
      const result = await showAppDialog({
        title: t("archive.delete_confirm_title"),
        message,
        kind: "warning",
        cancel: true,
        okTone: "danger",
        okLabel: t("archive.delete_confirm_title"),
        signal: lifetime.signal,
        cancelWhileSubmitting: true,
        openingGuard: ownsConfirmation,
        returnFocusTarget: () => ownsConfirmation() ? trigger : searchInput ?? null,
        onConfirm: (_value, signal) => verify(signal ? mergeAbortSignals(lifetime.signal, signal) : lifetime.signal),
        confirmErrorSummary: () => t("archive.delete_confirmation_check_failed"),
      })
      confirmed = result.confirmed && ownsConfirmation()
    } catch (cause) {
      if (ownsConfirmation()) recordFailure(failureID, "delete", cause)
    } finally {
      recheck?.abort()
      lifetime.abort()
      deletionConfirmation = undefined
    }
    if (confirmed) {
      await runRowAction(row, "delete", { authority, trigger })
    }
    scheduleArchiveRefresh()
  }

  createEffect(on(
    [() => captureApiAuthority().revision, query],
    ([revision, term], previous) => {
      // Retire the previous result and cursor as soon as the effective query changes.
      deletionConfirmation?.lifetime.abort()
      clearArchiveRefresh()
      requestGeneration += 1
      controller?.abort()
      controller = undefined
      setRows([])
      setNextCursor(null)
      setBusyID("")
      setFailure(undefined)
      setCommittedAction(undefined)
      const sameAuthority = revision === previous?.[0]
      if (!sameAuthority) setUnconfirmedDeletions(new Map())
      const readFirstPage = () => batch(() => {
        setReadPhase(undefined)
        void load("initial")
      })
      if (sameAuthority && term) {
        setReadPhase("initial")
        const timer = setTimeout(readFirstPage, WORK_LEDGER_SEARCH_DELAY_MS)
        onCleanup(() => clearTimeout(timer))
      } else {
        readFirstPage()
      }
    },
  ))
  createEffect(on([loading, busyID], scheduleArchiveRefresh))
  const unsubscribe = subscribeWorkLedgerChanges((event) => {
    const affectsArchive = event.type === "work-ledger.changed" && (event.sourceType === "session.updated"
      ? event.archiveUpdated || event.sessionArchived
      : ARCHIVE_CHANGE_SOURCES.has(event.sourceType))
    if (event.type !== "work-ledger.connected" && !affectsArchive) return
    refreshRequested = true
    deletionConfirmation?.observe(event)
    scheduleArchiveRefresh()
  })
  onCleanup(() => {
    unsubscribe()
    deletionConfirmation?.lifetime.abort()
    clearArchiveRefresh()
    requestGeneration += 1
    controller?.abort()
  })

  return (
    <SettingsPanel ref={panelElement} data-ui="archive-panel" aria-busy={loading() || !!busyID() ? "true" : undefined}>
      <Show when={committedAction()}>
        {(result) => (
          <Feedback
            tone="success"
            title={result().action === "restore" ? t("archive.restore_succeeded") : t("archive.delete_succeeded")}
          >
            {result().title}
          </Feedback>
        )}
      </Show>
      <For each={Array.from(unconfirmedDeletions().keys())}>
        {(rowKey) => (
          <Show when={unconfirmedDeletions().get(rowKey)}>
            {(entry) => (
              <Feedback
                tone="warning"
                title={t("archive.delete_unconfirmed")}
                details={formatErrorDetails(entry().cause)}
                actions={retryDeletion(rowKey)}
              >
                {t("archive.delete_target", {
                  title: entry().row.title || entry().row.id,
                  kind: kindLabel(entry().row),
                  project: archiveProjectContext(entry().row),
                })}
              </Feedback>
            )}
          </Show>
        )}
      </For>
      <Show when={rows().length > 0 && panelFailure()}>
        {(current) => (
          <ArchiveFailureFeedback
            failure={current()}
            actions={hasRefreshFailure() ? retryRead() : undefined}
          />
        )}
      </Show>
      <SearchField
        clearable
        inputRef={(element) => (searchInput = element)}
        value={search()}
        placeholder={t("archive.search_placeholder")}
        ariaDescribedBy={canBrowseRows() ? "archive-search-keyboard-hint" : undefined}
        onValueChange={setSearch}
        resultFocusTarget={archiveNavigation.resultFocusTarget}
        disabled={!!busyID()}
      />
      <SettingsDetailSection
        title={
          <span ref={headingElement} tabIndex={-1} data-ui="archive-heading-focus">
            {t("archive.heading")}
          </span>
        }
        description={
          <>
            {t("archive.description")}
            <Show when={canBrowseRows()}>
              <div id="archive-search-keyboard-hint">{t("archive.search_page_navigation")}</div>
            </Show>
          </>
        }
        actions={
          <Show when={rows().length > 0 || (!loading() && !panelFailure())}>
            <Badge tone={rows().length > 0 ? "accent" : "neutral"}>{rows().length.toLocaleString(localeTag())}</Badge>
          </Show>
        }
      >
        <Show when={rows().length > 0} fallback={
          <Show when={panelFailure()} fallback={
            <SettingsEmpty>
              {loading() ? t("common.loading") : query() ? t("archive.no_results") : t("archive.empty")}
            </SettingsEmpty>
          }>
            {(current) => (
              <ArchiveFailureFeedback
                failure={current()}
                actions={retryRead()}
              />
            )}
          </Show>
        }>
          <For each={rows()}>
            {(row) => (
              <SettingsRow
                class="archive-row"
                align="center"
                data-ui="archive-row"
                data-kind={row.kind}
                data-experience={row.kind === "chat" ? row.experience : undefined}
                data-row-id={row.id}
                data-archive-row-key={archiveRowKey(row)}
                nativeTitle={row.title || row.id}
                title={
                  <span class="archive-row-title">
                    <span class="archive-row-title__icon" aria-hidden="true">
                      <Icon name={kindIcon(row)} size="medium" />
                    </span>
                    <span class="archive-row-title__text">{row.title || row.id}</span>
                  </span>
                }
                desc={row.kind === "mission" && row.pendingPromptText ? (
                  <span class="archive-row-request">
                    {t("mission.conversation.saved_request")} · <bdi>{row.pendingPromptText}</bdi>
                  </span>
                ) : undefined}
                meta={
                  <>
                    <span class="archive-row-kind">{kindLabel(row)}</span>
                    <span class="archive-row-project">{archiveProjectName(row)}</span>
                    <span>{t("archive.archived_at", { time: detailStamp(archivedAt(row)) })}</span>
                    <Show when={deletionUnconfirmed(row)}>
                      <span>{t("archive.delete_unconfirmed")}</span>
                    </Show>
                    <span class="archive-row-directory">{row.directory}</span>
                  </>
                }
                actions={
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      aria-label={archiveActionText("archive.open_item", row)}
                      aria-keyshortcuts={canOpenRow(row) ? "ArrowUp ArrowDown PageUp PageDown Escape" : undefined}
                      data-archive-action="open"
                      disabled={!canOpenRow(row)}
                      onKeyDown={archiveNavigation.handleResultKeyDown}
                      onClick={(event) => void props.onOpenItem(row, event.currentTarget)}
                    >
                      {t("archive.open")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      tone="neutral"
                      data-chrome="icon-action"
                      data-ui="archive-restore"
                      data-archive-action="restore"
                      title={archiveActionText("archive.restore", row)}
                      aria-label={archiveActionText("archive.restore", row)}
                      disabled={!!busyID() || loading() || deletionUnconfirmed(row)}
                      onClick={(event) => void runRowAction(row, "restore", { trigger: event.currentTarget })}
                    >
                      <Icon name="archive-restore" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      tone="danger"
                      data-ui="archive-delete"
                      data-archive-action="delete"
                      disabled={!!busyID() || loading() || deletionUnconfirmed(row)}
                      title={archiveActionText("archive.delete_permanently", row)}
                      aria-label={archiveActionText("archive.delete_permanently", row)}
                      onClick={(event) => void confirmRowDeletion(row, event.currentTarget)}
                    >
                      <Icon name="delete" />
                    </Button>
                  </>
                }
              />
            )}
          </For>
        </Show>
      </SettingsDetailSection>
      <Show when={nextCursor()}>
        <div ref={continuationElement} class="dialog-actions compact archive-page-footer">
          <Show when={continuationFailure()}>
            {(current) => <ArchiveFailureFeedback failure={current()} />}
          </Show>
          <Button
            ref={continuationButton}
            type="button"
            variant="outline"
            size="md"
            tone="neutral"
            data-ui="archive-load-more"
            aria-disabled={loading() || !!busyID() || undefined}
            aria-busy={readPhase() === "append" || undefined}
            onClick={() => void load("append")}
          >
            {loading() ? t("common.loading") : t("work_ledger.load_more")}
          </Button>
        </div>
      </Show>
    </SettingsPanel>
  )
}
