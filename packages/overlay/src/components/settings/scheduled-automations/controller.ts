import { batch, createEffect, onCleanup, onMount, untrack } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { formatErrorDetails } from "../../../utils/error-details"
import {
  AutomationWriteUnconfirmedError, AutomationStatusUnconfirmedError, changeAutomationStatus,
  deleteAutomation, hasPendingAutomationRun, automationErrorName, manualRunFailure,
  reconcilePendingAutomationRun, runAutomationNow, type AutomationRunSession, type AutomationView,
} from "../../../services/automations"
import { createAutomationRefresh } from "../../../services/automation-refresh"
import { loadDiscoveredProjects } from "../../../services/workspace"
import { showAppDialog } from "../../../services/app-dialog"
import { loadProviderInfo } from "../../../services/config-load"
import { connectedModelOptions } from "../../../services/llm"
import { closeConfigDialog, openConfigDialog } from "../../../services/config-dialog-control"
import { setUnsavedExitGuardState } from "../../../services/unsaved-exit-guard"
import { subscribeWorkLedgerChanges } from "../../../services/sse"
import { t } from "../../../utils/i18n"
import { formatLocalizedSessionTitle } from "../../../utils/session-title"
import { randomUUID } from "../../../utils/random-id"
import {
  type AutomationDeleteOrigin, type AutomationError, type AutomationMutationOwner,
  type AutomationRefreshRequest, type ScheduledAutomationsPanelProps, type ScheduledAutomationsController,
  automationFailure, classifyAutomationProviderLoad, resolvePostDeleteFocusAutomationID,
} from "./model"
import { createAutomationReads, createManualRunWaits } from "./reads"
import { createAutomationFormActions } from "./form-actions"

const DUE_REFRESH_GRACE_MS = 1_500

/**
 * Status PATCH endpoints return a revision receipt without joining the fire
 * history table. Merge the confirmed status/definition fields into the
 * currently displayed automation while preserving its confirmed run summary
 * until the full definition reload settles.
 */
export function mergeAutomationStatusReceipt(
  previous: AutomationView,
  confirmed: AutomationView,
): AutomationView {
  if (confirmed.lastRun != null || previous.lastRun == null) return confirmed
  return {
    ...confirmed,
    lastRun: previous.lastRun,
    failureCount: previous.failureCount,
    lastError: previous.lastError,
  }
}

export function createScheduledAutomationsController(
  props: ScheduledAutomationsPanelProps,
): ScheduledAutomationsController {
  const reads = createAutomationReads(props)
  const {
    automations, setAutomations, automationsByID, selectedID, setSelectedID, setManualRunRevision,
    hasUnconfirmedRun, runState, loading, mutationOwner, setMutationOwner, activeSurface, saving, busyAction,
    runningAutomationID, error, setError, creating, projectRead, setProjectRead, projectRefreshRequested,
    setProjectRefreshRequested, projectsByID, list, projectReadIssue, refs, fields, selected,
    selectedRunState, initialLoadError, feedbackRetryPending, statusNeedsCheck, deletionNeedsRetry,
    listActionDisabled, clearFilters, rememberListFocus, focusAfterRender, focusListReturn, timeZoneOptions,
    showForm, editDirty, setProviderError, providerRefreshRequested, setProviderRefreshRequested,
    displayedError, sessionTargetID, sessionTargetTitle, missingOpenedSession, load,
    invalidateListNavigation, retireRunHistory, loadRuns,
  } = reads
  const { selectAutomation, beginCreate, beginSuggestion, returnToList, beginEdit, cancelForm, submitForm } =
    createAutomationFormActions(reads, loadProjectChoices)

  const waits = createManualRunWaits(() => props.active, (owner) => {
    if (mutationOwner() !== owner) return
    batch(() => {
      setManualRunRevision((value) => value + 1)
      setMutationOwner(null)
    })
  })
  createEffect(() => {
    const authority = captureApiAuthority()
    if (!props.active) return
    const id = selectedID()
    if (!id || showForm() || busyAction() || !hasUnconfirmedRun(id)) return
    untrack(() => {
      const reconciled = reconcilePendingAutomationRun(id)
      if (!reconciled) return
      setManualRunRevision((value) => value + 1)
      const currentError = error()
      if (
        currentError?.messageKey === "automations.error.run_unconfirmed" ||
        currentError?.messageKey === "automations.error.run_pending"
      ) {
        setError(null)
      }
      void load(id, { background: true, authority })
      void loadRuns(id)
    })
  })

  async function performRun(current: AutomationView): Promise<void> {
    const { id } = current
    const surface = activeSurface()
    if (busyAction() || reads.disposed || !surface) return
    const runOrigin =
      document.activeElement instanceof HTMLElement && document.activeElement.dataset.ui === "automation-run-now"
        ? document.activeElement
        : undefined
    const wait = waits.start(id)
    const { controller, authority, owner } = wait
    const owns = () => !reads.disposed && activeSurface() === surface && waits.current() === wait &&
      isApiAuthorityCurrent(authority)
    setMutationOwner(owner)
    setError(null)
    try {
      await runAutomationNow(current, controller.signal, undefined, async () => {
        const result = await showAppDialog({
          title: t("automations.recover_title"), message: t("automations.recover_detail"),
          cancel: true, kind: "warning", signal: controller.signal,
        })
        return result.confirmed && owns()
      })
      if (!owns()) return
      await load(id, { background: true, authority })
      if (owns()) await loadRuns(id)
    } catch (cause) {
      if (!owns()) return
      if (cause instanceof DOMException && cause.name === "AbortError") return
      const failure = manualRunFailure(cause)
      if (automationErrorName(cause) === "AutomationRevisionConflictError") {
        await load(id, { background: true, authority })
        if (owns()) setError({
          messageKey: "automations.error.run_revision_conflict", details: formatErrorDetails(cause), tone: "warning",
        })
      } else if (failure === "conflict") {
        setError(automationFailure(cause, "automations.error.run_conflict"))
      } else if (hasPendingAutomationRun(id)) {
        setError({ ...automationFailure(cause, failure === "pending"
          ? "automations.error.run_pending" : "automations.error.run_unconfirmed"), tone: "warning" })
      } else {
        setError(automationFailure(cause, "automations.error.run_failed"))
      }
    } finally {
      const canRestore = owns() && mutationOwner() === owner && selectedID() === id && !showForm()
      const ownsFocus = () => {
        const active = document.activeElement
        return !active || active === document.body || active === document.documentElement || active === runOrigin
      }
      const restore = runOrigin && canRestore && ownsFocus()
      waits.finish(wait)
      if (restore) {
        focusAfterRender(() => {
          if (reads.disposed || activeSurface() !== surface || !isApiAuthorityCurrent(authority) ||
              !waits.isLatest(wait) || busyAction() || selectedID() !== id || showForm() || !ownsFocus()) return
          const eligible = (element?: HTMLElement) => element?.isConnected &&
            !element.matches(':disabled, [aria-disabled="true"]') &&
            !element.closest('[hidden], [inert], [aria-hidden="true"]') && element.getClientRects().length > 0
          if (eligible(runOrigin)) return runOrigin
          if (eligible(refs.detailBackButton)) return refs.detailBackButton
        })
      }
    }
  }

  async function performStatusChange(current: AutomationView): Promise<void> {
    if (busyAction() || statusNeedsCheck()) return
    const authority = captureApiAuthority()
    const statusOrigin =
      document.activeElement instanceof HTMLElement && document.activeElement === refs.detailStatusButton
        ? document.activeElement
        : undefined
    const owner: AutomationMutationOwner = { kind: "action", id: current.id, operation: "status" }
    const owns = () => !reads.disposed && mutationOwner() === owner && selectedID() === current.id && isApiAuthorityCurrent(authority)
    setMutationOwner(owner)
    setError(null)
    let succeeded = false
    try {
      const status = current.status === "active" ? "paused" : "active"
      const confirmed = await changeAutomationStatus(current.id, current.revisionId, status, authority)
      if (!owns()) return
      succeeded = true
      invalidateListNavigation()
      setAutomations((items) => items.map((item) =>
        item.id === current.id && item.revisionId === current.revisionId
          ? mergeAutomationStatusReceipt(item, confirmed)
          : item,
      ))
      void load(current.id, { background: true, authority })
    } catch (cause) {
      if (!owns()) return
      const revisionConflict = cause instanceof ApiError && cause.status === 409 &&
        automationErrorName(cause) === "AutomationRevisionConflictError"
      if (!revisionConflict && !(cause instanceof AutomationStatusUnconfirmedError)) {
        setError(automationFailure(cause, "automations.error.status_failed"))
        return
      }
      const problem: AutomationError = {
        messageKey: revisionConflict ? "automations.error.status_revision_conflict" : "automations.error.status_unconfirmed",
        details: formatErrorDetails(cause),
        source: "status-check",
        tone: "warning",
        retry: () => {
          if (!reads.disposed && selectedID() === current.id && isApiAuthorityCurrent(authority)) {
            void load(current.id, { confirmation: problem, authority })
          }
        },
      }
      setError(problem)
      focusAfterRender(() => document.activeElement === document.body ? refs.errorRetryButton : undefined)
    } finally {
      const ownsFocus = () => {
        const active = document.activeElement
        return (
          !active ||
          active === document.body ||
          active === document.documentElement ||
          active === statusOrigin ||
          active === refs.detailStatusButton
        )
      }
      const restore = succeeded && Boolean(statusOrigin) && owns() && !showForm() && ownsFocus()
      if (mutationOwner() === owner) setMutationOwner(null)
      if (restore) {
        focusAfterRender(() => {
          if (
            reads.disposed ||
            !isApiAuthorityCurrent(authority) ||
            busyAction() ||
            selectedID() !== current.id ||
            showForm() ||
            !ownsFocus()
          ) {
            return undefined
          }
          const target = refs.detailStatusButton
          if (
            target?.isConnected &&
            !target.matches(':disabled, [aria-disabled="true"]') &&
            !target.closest('[hidden], [inert], [aria-hidden="true"]') &&
            target.getClientRects().length > 0
          ) {
            return target
          }
          return undefined
        })
      }
    }
  }

  async function confirmRemoveAutomation(
    automation: AutomationView,
    origin: AutomationDeleteOrigin = "list",
  ): Promise<void> {
    if (reads.deleteConfirmOpen || busyAction() || loading()) return
    const authority = captureApiAuthority()
    const owns = () => !reads.disposed && props.active && !busyAction() && isApiAuthorityCurrent(authority)
    const visibleRowIDs = list.filteredAutomations().map((item) => item.id)
    let message = t("automations.delete_confirm", { name: list.displayName(automation) })
    if (automation.target.scope === "project") {
      const targets = automation.target.projectIds.map((id) => {
        const project = projectsByID().get(id)
        return project ? `${project.name}\n${project.directory}` : id
      })
      message = `${message}\n\n${t("automations.project_targets")}\n${targets.join("\n\n")}`
    } else if (automation.target.scope === "session") {
      const { sessionId } = automation.target
      const { targetSession } = automation
      const targetLines = [
        t("automations.linked_conversation"),
        targetSession?.title
          ? formatLocalizedSessionTitle(targetSession.title)
          : t("automations.session_target_unavailable"),
        t("automations.session_target_exact", { session: sessionId }),
        targetSession?.directory,
      ].filter(Boolean)
      message = `${message}\n\n${targetLines.join("\n")}`
    }
    reads.deleteConfirmOpen = true
    let confirmed = false
    try {
      const decision = await showAppDialog({
        title: t("automations.delete"),
        message,
        kind: "warning",
        cancel: true,
        okTone: "danger",
        okLabel: t("automations.delete"),
        openingGuard: owns,
      })
      confirmed = decision.confirmed && owns()
    } catch (cause) {
      if (owns()) setError(automationFailure(cause, "automations.error.delete_failed"))
    } finally {
      reads.deleteConfirmOpen = false
    }
    if (confirmed && owns()) {
      await removeAutomation(automation, randomUUID(), authority, undefined, { origin, visibleRowIDs })
    }
  }

  async function removeAutomation(
    automation: AutomationView,
    requestID: string,
    authority: ApiAuthority,
    previous?: AutomationError,
    deleteFocus?: { origin: AutomationDeleteOrigin; visibleRowIDs: string[] },
  ): Promise<void> {
    if (busyAction() || reads.disposed || !isApiAuthorityCurrent(authority)) return
    const { id } = automation
    const removingSelected = selectedID() === id
    const active = document.activeElement
    const removingFocusedRow = active instanceof HTMLElement && Boolean(active.closest(".automation-list-row"))
    const removingFromRetry = active === refs.errorRetryButton
    const shouldRestoreListFocus = removingSelected || Boolean(deleteFocus) || removingFocusedRow || removingFromRetry
    const visibleRowIDs = deleteFocus?.visibleRowIDs ?? list.filteredAutomations().map((item) => item.id)
    if (removingFocusedRow) rememberListFocus()
    const owner: AutomationMutationOwner = { kind: "action", id, operation: "delete" }
    const owns = () => !reads.disposed && mutationOwner() === owner && isApiAuthorityCurrent(authority)
    setMutationOwner(owner)
    if (!previous) setError(null)
    let postDeleteFocus: { restore: boolean; preferredID?: string } | undefined
    try {
      await deleteAutomation(automation, requestID, authority)
      if (!owns()) return
      batch(() => {
        setAutomations((items) => items.filter((item) => item.id !== id))
        if (removingSelected) setSelectedID("")
      })
      await load(undefined, { authority })
      if (owns() && shouldRestoreListFocus) {
        const currentActive = document.activeElement
        const activeRowID = currentActive instanceof HTMLElement
          ? currentActive.closest(".automation-list-row")?.querySelector<HTMLElement>(".automation-list-item")?.dataset.automationId
          : undefined
        const userMovedFocusElsewhere =
          currentActive instanceof HTMLElement &&
          currentActive !== document.body &&
          currentActive !== refs.errorRetryButton &&
          activeRowID !== id &&
          !currentActive.closest(".automation-detail-view")
        if (!userMovedFocusElsewhere) {
          postDeleteFocus = {
            restore: true,
            preferredID: resolvePostDeleteFocusAutomationID(
              visibleRowIDs,
              id,
              list.filteredAutomations().map((item) => item.id),
            ),
          }
        }
      }
    } catch (cause) {
      if (!owns()) return
      const details = [previous?.details, formatErrorDetails(cause)].filter(Boolean).join("\n\n")
      const name = automationErrorName(cause)
      if (cause instanceof AutomationWriteUnconfirmedError) {
        const problem: AutomationError = {
          messageKey: "automations.error.delete_unconfirmed", details, source: "delete-retry", automationID: id, tone: "warning",
          retry: () => void removeAutomation(automation, requestID, authority, error() ?? undefined, deleteFocus),
        }
        setError(problem)
        focusAfterRender(() => refs.errorRetryButton)
      } else if (name === "AutomationRevisionConflictError" || name === "NotFoundError") {
        const problem: AutomationError = {
          messageKey: name === "NotFoundError" ? "automations.error.delete_unavailable" : "automations.error.delete_revision_conflict",
          details, source: "delete-check", tone: "warning",
          retry: () => {
            if (!reads.disposed && isApiAuthorityCurrent(authority)) {
              void load(removingSelected ? id : undefined, { confirmation: error() ?? problem, authority })
            }
          },
        }
        setError(problem)
        focusAfterRender(() => refs.errorRetryButton)
      } else {
        setError({ ...automationFailure(cause, "automations.error.delete_failed"), details })
      }
    } finally {
      if (mutationOwner() === owner) setMutationOwner(null)
    }
    if (postDeleteFocus?.restore && !reads.disposed && props.active && isApiAuthorityCurrent(authority)) {
      focusListReturn(postDeleteFocus.preferredID)
    }
  }

  async function loadProjectChoices(options: { afterSave?: boolean; trigger?: HTMLButtonElement; current?: () => boolean } = {}): Promise<void> {
    const previous = projectRead()
    if (options.trigger && previous.status !== "failed") return
    setProjectRefreshRequested(false)
    const issue = projectReadIssue()
    const afterSave = options.afterSave || issue?.afterSave || false
    reads.projectRequest?.abort()
    const request = reads.projectRequest = new AbortController()
    const sequence = ++reads.projectLoadSequence
    const authority = captureApiAuthority()
    const owns = () => !reads.disposed && sequence === reads.projectLoadSequence && isApiAuthorityCurrent(authority) &&
      (!options.current || options.current())
    setProjectRead(issue
      ? { ...issue, status: "retrying", afterSave }
      : { status: "reading", projects: previous.projects })
    try {
      const discovery = await loadDiscoveredProjects(authority, request.signal)
      if (!owns()) return
      const returnFocus = options.trigger?.isConnected && document.activeElement === options.trigger
      setProjectRead({ status: "ready", projects: discovery.projects })
      if (returnFocus) focusAfterRender(() => {
        if (document.activeElement !== document.body) return
        if (showForm() && fields.scope() === "project") return refs.projectSearchInput
        return selected() && !showForm() ? refs.detailBackButton : refs.listSearchInput
      })
    } catch (cause) {
      if (owns()) setProjectRead({ status: "failed", projects: previous.projects, cause, afterSave })
    } finally {
      if (reads.projectRequest === request) reads.projectRequest = undefined
      if (options.current && !reads.disposed && sequence === reads.projectLoadSequence && !options.current()) {
        setProjectRead(previous)
        setProjectRefreshRequested(true)
      }
    }
  }

  async function initializeProviders(options: { returnFocusFromRetry?: boolean } = {}): Promise<void> {
    setProviderRefreshRequested(false)
    const generation = ++reads.providerGeneration
    const authority = captureApiAuthority()
    const hadRetryFocus = Boolean(options.returnFocusFromRetry && document.activeElement === refs.errorRetryButton)
    const result = await loadProviderInfo().then(
      (issues) => ({ ok: true as const, issues, availableModelCount: connectedModelOptions().length }),
      (cause) => ({ ok: false as const, cause }),
    )
    if (reads.disposed || generation !== reads.providerGeneration || !isApiAuthorityCurrent(authority)) return
    const classified = classifyAutomationProviderLoad(result)
    setProviderError(classified ? {
      ...classified,
      retry: () => void initializeProviders({ returnFocusFromRetry: true }),
      openProviders: () => void openConfigDialog("providers"),
    } : null)
    if (!classified && hadRetryFocus) {
      focusAfterRender(() => {
        if (document.activeElement !== document.body) return
        if (showForm()) return refs.formNameInput
        return selected() ? refs.detailBackButton : refs.listSearchInput
      })
    }
  }

  async function openRunSession(session: AutomationRunSession): Promise<void> {
    if (reads.openingSession || reads.disposed) return
    const authority = captureApiAuthority()
    reads.openingSession = true
    try {
      await props.onOpenSession(session)
      if (!reads.disposed && props.active && isApiAuthorityCurrent(authority)) closeConfigDialog()
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return
      if (!reads.disposed && isApiAuthorityCurrent(authority)) {
        setError(automationFailure(cause, "automations.error.session_open_failed"))
      }
    } finally {
      reads.openingSession = false
    }
  }

  const refresh = createAutomationRefresh(async (request) => {
    const preferredID = selectedID()
    const authority = captureApiAuthority()
    if (!await load(preferredID, { background: true, authority })) return false
    const refreshHistory = request.kind === "reconnect" || request.kind === "due" ||
      (request.kind === "execution" && request.automationID === preferredID)
    if (refreshHistory && preferredID && selectedID() === preferredID && isApiAuthorityCurrent(authority)) {
      await loadRuns(preferredID, { skipPending: request.kind === "due" })
    }
    return true
  })

  createEffect(() => {
    const state = runState()
    if (state && (state.automationID !== selectedID() || !isApiAuthorityCurrent(state.authority))) retireRunHistory()
  })

  createEffect(() => {
    if (!props.active) fields.setTimeZoneOpen(false)
  })

  const invalidate: (request: AutomationRefreshRequest) => void = refresh.invalidate
  const unsubscribeScheduledChanges = subscribeWorkLedgerChanges((event) => {
    if (event.type === "work-ledger.connected") {
      invalidate({ kind: "reconnect" })
      setProjectRefreshRequested(true)
      setProviderRefreshRequested(true)
      return
    }
    if (event.type !== "work-ledger.changed") return
    const executionChanged = event.sourceType === "automation.execution.changed"
    if (executionChanged || event.sourceType === "automation.definition.changed" ||
      (event.titleChanged && automations().some(({ target }) => target.scope === "session" && target.sessionId === event.sessionID))) {
      const automationID = event.automationID
      invalidate(executionChanged && automationID && automationID === selectedID()
        ? { kind: "execution", automationID } : { kind: "definition" })
    }
    if (event.sourceType === "project.updated") {
      setProjectRefreshRequested(true)
    }
  })
  createEffect(() => {
    if (!props.active || !projectRefreshRequested() || busyAction()) return
    const status = projectRead().status
    if (status === "reading" || status === "retrying") return
    untrack(() => void loadProjectChoices())
  })

  createEffect(() => {
    const manual = Boolean(runningAutomationID())
    const enabled = props.active && !loading() && (!busyAction() || manual) && !showForm()
    const running = manual || automations().some(item => item.pendingState === "running")
    const next = Math.min(...automations()
      .filter(item => item.status === "active" || item.pendingState === "retry_wait")
      .map(item => item.nextRun ?? Infinity))
    refresh.update(enabled, running ? 0 : Number.isFinite(next) ? next + DUE_REFRESH_GRACE_MS : undefined)
  })

  createEffect(() => {
    if (!props.active || !providerRefreshRequested()) return
    untrack(() => void initializeProviders())
  })

  createEffect(() => {
    captureApiAuthority()
    onCleanup(() => {
      reads.projectRequest?.abort()
      reads.projectLoadSequence++
    })
    untrack(() => {
      void loadProjectChoices()
      void initializeProviders()
    })
  })

  createEffect(() => {
    setUnsavedExitGuardState("settings:scheduled-automations", showForm() && reads.formDirty())
  })

  onMount(() => {
    void load()
  })
  onCleanup(() => {
    setUnsavedExitGuardState("settings:scheduled-automations", false)
    reads.disposed = true
    unsubscribeScheduledChanges()
    reads.projectLoadSequence += 1
    refresh.dispose()
    reads.listReturnFocusElement = undefined
    reads.detailReturnFocusElement = undefined
    reads.invalidateListNavigation()
    reads.runRequest?.abort()
  })

  return {
    refs, loading, saving, busyAction, runningAutomationID, hasUnconfirmedRun, showForm, creating, editDirty,
    formDirty: reads.formDirty, displayedError,
    initialLoadError, feedbackRetryPending, statusNeedsCheck, deletionNeedsRetry, listActionDisabled,
    automationsByID, selectedID, selected, selectedRunState, ...list, clearFilters,
    loadRuns, selectAutomation, beginCreate, beginSuggestion, returnToList, beginEdit, cancelForm,
    submitForm, stopWaiting: waits.stop, performRun, performStatusChange, confirmRemoveAutomation, openRunSession,
    sessionTargetID, sessionTargetTitle, missingOpenedSession, projectRead, projectsByID,
    projectReadIssue, loadProjectChoices, timeZoneOptions, ...fields,
  }
}
