import type { SessionDeleteResult } from "@opencorvus-ai/sdk"
import { Feedback } from "../ui/Feedback"
import { For, Show, batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { ApiAuthorityChangedError, ApiError, captureApiAuthority, isApiAuthorityCurrent, mergeAbortSignals, type ApiAuthority } from "../../services/api"
import {
  WORK_LEDGER_SEARCH_DELAY_MS, archiveDeletionChanged, normalizeWorkLedgerSearch,
  requireCurrentArchiveDeletionTarget, type WorkLedgerCursor, type WorkLedgerItemRow,
} from "../../services/work-ledger"
import { archiveRowKey } from "../../services/archive-row-key"
import { shouldAutoRetryArchiveOnReconnect } from "../../services/archive-state"
import { showAppDialog } from "../../services/app-dialog"
import { isUncertainMutationReceipt } from "../../services/mutation-receipt"
import { restoreArchivedWork } from "../../services/restore-archived-work"
import { refreshWorkLedgerViews } from "../../app/composer-runtime"
import { deleteMission } from "../../services/mission"
import { deleteTask, selectTask } from "../../services/task"
import { captureArchiveSelection, deleteConversationSession } from "../../services/conversation-session"
import { beginWorkspaceSelection } from "../../services/workspace"
import { subscribeWorkLedgerChanges, type WorkLedgerStreamEvent } from "../../services/sse"
import { formatErrorDetails, reportSuccess, reportWarning, runPostCommitUiEffect } from "../../services/diagnostics"
import { appStore } from "../../store/app"
import { t } from "../../utils/i18n"
import { revealRenderedListRow } from "../../utils/rendered-list-navigation"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { createSearchResultNavigation, SearchField } from "../ui/SearchField"
import { SettingsPanel } from "./layout"
import { ArchiveResults } from "./ArchivePanel.results"
import {
  ARCHIVE_ROW_SELECTOR, ARCHIVE_OPEN_ACTION_SELECTOR, ARCHIVE_CHANGE_SOURCES, type ArchiveRead,
  type ArchiveReadPhase, type ArchiveFailure, type UnconfirmedDeletion, archiveFailureSummary,
  ArchiveFailureFeedback, archiveProjectContext, archiveDisplayTitle, reportArchiveError, createArchiveRows,
  archivedAt, kindLabel, archiveProjectName,
} from "./ArchivePanel.rows"

type ArchiveCommit = { action: "restore" | "delete"; title: string; receipt?: SessionDeleteResult }

function commitFeedback({ action, title, receipt }: ArchiveCommit) {
  const deletedCleanly =
    !receipt || receipt.status === "physically_deleted" || receipt.status === "tombstoned"
  return {
    title:
      action === "restore"
        ? t("archive.restore_succeeded")
        : deletedCleanly
          ? t("archive.delete_succeeded")
          : t("archive.delete_unconfirmed"),
    message: title,
    details: receipt && JSON.stringify(receipt, null, 2),
    tone: deletedCleanly ? ("success" as const) : ("warning" as const),
  }
}

export default function ArchivePanel(props: { onOpenItem: (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => Promise<void> }) {
  const [search, setSearch] = createSignal("")
  const query = createMemo(() => normalizeWorkLedgerSearch(search()))
  const [rows, setRows] = createSignal<WorkLedgerItemRow[]>([])
  const [nextCursor, setNextCursor] = createSignal<WorkLedgerCursor | null>(null)
  const applyPage = (page: { rows: WorkLedgerItemRow[]; nextCursor: WorkLedgerCursor | null }, append = false) => {
    batch(() => {
      setRows((current) => append ? [...current, ...page.rows] : page.rows)
      setNextCursor(page.nextCursor)
    })
  }
  const [readPhase, setReadPhase] = createSignal<ArchiveReadPhase>()
  const loading = () => readPhase() !== undefined
  const [busyID, setBusyID] = createSignal("")
  const [failure, setFailure] = createSignal<ArchiveFailure>()
  const [unconfirmedDeletions, setUnconfirmedDeletions] = createSignal(new Map<string, UnconfirmedDeletion>())
  const [committedAction, setCommittedAction] = createSignal<ArchiveCommit>()
  const feedback = createMemo(() => {
    const result = committedAction()
    return result && commitFeedback(result)
  })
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
  const handleArchiveRowKeyDown = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      searchInput?.isConnected &&
      !searchInput.disabled
    ) {
      event.preventDefault()
      event.stopPropagation()
      searchInput.focus()
      return
    }
    archiveNavigation.handleResultKeyDown(event)
  }

  const recordFailure = (id: string, operation: ArchiveFailure["operation"], cause: unknown) => {
    const failure = { operation, cause }
    setFailure(failure)
    reportArchiveError(id, archiveFailureSummary(failure), cause)
  }

  const { readPages, findArchiveRow, focusedArchiveAction, focusAfterAction } =
    createArchiveRows(ownsRequest, rows, () => panelElement, () => headingElement)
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
      applyPage(result, append)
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
    const deletion = action === "delete" ? {
      expectedArchivedAt: pending?.expectedArchivedAt ?? archivedAt(row),
      requestID: pending?.requestID ?? crypto.randomUUID(),
    } : undefined
    const retirePending = () => setUnconfirmedDeletions(current => {
      const next = new Map(current)
      next.delete(rowKey)
      return next
    })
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
    let receipt: SessionDeleteResult | undefined
    try {
      if (pending) {
        const recheck = new AbortController()
        controller = recheck
        await requireCurrentArchiveDeletionTarget(pending.row, { authority, signal: recheck.signal })
        if (!ownsAction()) return
        controller = undefined
      }
      const missionSelection =
        action === "delete" && row.kind === "mission"
          ? captureArchiveSelection({
              kind: "mission",
              missionID: row.missionID,
              sessionID: row.sessionID,
              taskIDs: row.tasks.map((task) => task.id),
              directory: row.directory,
              authority,
            })
          : undefined
      if (action === "restore") {
        await restoreArchivedWork(row, authority)
      } else if (row.kind === "mission") {
        await deleteMission(
          { missionID: row.missionID, directory: row.directory, authority, ...deletion },
          {
            surface: "overlay.archive_panel",
            reason: "Operator deleted the archived Mission from Archive",
          },
        )
        if (missionSelection?.cleanupEpoch() !== undefined) {
          void selectTask("", { selectionEpoch: beginWorkspaceSelection(), authority }).catch((error) =>
            reportArchiveError(`settings:archive:delete-selection:${row.missionID}`, t("archive.delete_succeeded"), error),
          )
        }
      } else if (row.kind === "chat") {
        receipt = await deleteConversationSession({
          sessionID: row.sessionID,
          directory: row.directory,
          experience: row.experience,
          ...deletion,
          authority,
        })
      } else {
        await deleteTask(
          { taskID: row.id, directory: row.directory, authority, ...deletion },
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
      const changed = deletion && (archiveDeletionChanged(cause) || (cause instanceof ApiError && cause.status === 404))
      if (changed) {
        retirePending()
        refreshRequested = true
      }
      const uncertain = deletion && !changed && (pending || isUncertainMutationReceipt(cause))
      if (uncertain) {
        const diagnostic = pending ? new AggregateError([pending.cause, cause], "Archive deletion retry failed") : cause
        setUnconfirmedDeletions((current) => new Map(current).set(rowKey, { row, authority, ...deletion, cause: diagnostic }))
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

    const displayTitle = archiveDisplayTitle(row, rows())
    runPostCommitUiEffect(
      {
        id: `settings:archive:${action}:projection:${row.kind}:${row.id}`,
        title: "Archive row reconciliation after committed mutation",
      },
      () => {
        if (pending) retirePending()
        setCommittedAction({ action, title: displayTitle, receipt })
        setRows((current) => current.filter((item) => archiveRowKey(item) !== rowKey))
        if (row.kind === "chat") {
          refreshWorkLedgerViews({
            sessionID: row.sessionID,
            conversationExperience: row.experience,
            forkSourceSessionID: row.fork?.sourceSessionID,
          })
        } else {
          refreshWorkLedgerViews()
        }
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
      applyPage(result)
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
          () => {
            const { tone, ...result } = commitFeedback({ action, title: displayTitle, receipt })
            const report = tone === "warning" ? reportWarning : reportSuccess
            report({ id: `settings:archive:${action}:${row.kind}:${row.id}`, ...result })
          },
        )
      }
      focusAfterAction(rowKey, previousIndex, previousFocus, committed, ownsAction)
    }
  }

  const confirmRowDeletion = async (target: WorkLedgerItemRow, trigger: HTMLButtonElement) => {
    const row = { ...target }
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
        if (!archiveDeletionChanged(cause)) throw cause
        refreshRequested = true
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
    const rowKey = archiveRowKey(row)
    const resolveCancelFocusTarget = (): HTMLElement | null => {
      if (!ownsRequest(generation, authority) || busyID() || loading() || deletionUnconfirmed(row)) {
        return searchInput?.isConnected ? searchInput : null
      }
      if (trigger.isConnected && !trigger.disabled) return trigger
      const rowElement = Array.from(panelElement?.querySelectorAll<HTMLElement>("[data-archive-row-key]") ?? [])
        .find((element) => element.dataset.archiveRowKey === rowKey)
      const currentDelete = rowElement?.querySelector<HTMLButtonElement>('[data-archive-action="delete"]:not(:disabled)')
      if (currentDelete?.isConnected) return currentDelete
      return searchInput?.isConnected ? searchInput : null
    }
    const confirmTitle = archiveDisplayTitle(row, rows())
    const childTaskScope =
      row.kind === "mission" && row.taskStats.total > 0
        ? `${t("mission_board.child_tasks")}: ${t(
            row.taskStats.total === 1 ? "mission_board.task_progress_one" : "mission_board.task_progress",
            { inactive: row.taskStats.inactive, total: row.taskStats.total },
          )}`
        : undefined
    const savedRequest =
      row.kind === "mission" && row.pendingPromptText?.trim()
        ? `${t("mission.conversation.saved_request")} · ${row.pendingPromptText.replace(/\s+/g, " ").trim().slice(0, 140)}`
        : ""
    const message = [
      row.kind === "mission"
        ? t("mission_board.delete.confirm", { title: confirmTitle })
        : t("archive.delete_confirm", { title: confirmTitle }),
      "",
      `${kindLabel(row)} · ${archiveProjectName(row)}`,
      ...(childTaskScope ? [childTaskScope] : []),
      ...(savedRequest ? [savedRequest] : []),
      ...(row.directory ? [row.directory] : []),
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
        returnFocusTarget: resolveCancelFocusTarget,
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
      applyPage({ rows: [], nextCursor: null })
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
  createEffect(on(
    () => appStore.connectionStatus,
    (nextStatus, previousStatus) => {
      if (!shouldAutoRetryArchiveOnReconnect({
        previousStatus,
        nextStatus,
        failureOperation: failure()?.operation,
      })) return
      refreshRequested = true
      scheduleArchiveRefresh()
    },
  ))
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
      <Show when={feedback()}>
        {(result) => (
          <div class="archive-feedback-sticky">
            <Feedback tone={result().tone} title={result().title} details={result().details}>
              {result().message}
            </Feedback>
          </div>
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
                  title: archiveDisplayTitle(entry().row),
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
      <ArchiveResults rows={rows} query={query} loading={loading} busyID={busyID} panelFailure={panelFailure}
        canBrowseRows={canBrowseRows} canOpenRow={canOpenRow} deletionUnconfirmed={deletionUnconfirmed}
        retryRead={retryRead} headingRef={(element) => { headingElement = element }}
        onKeyDown={handleArchiveRowKeyDown}
        onOpenItem={(row, trigger) => props.onOpenItem(row, trigger)}
        onRestore={(row, trigger) => void runRowAction(row, "restore", { trigger })}
        onDelete={confirmRowDeletion}
      />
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
