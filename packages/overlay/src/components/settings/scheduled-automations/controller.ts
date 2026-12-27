import { batch, createEffect, onCleanup, onMount, untrack } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { formatErrorDetails } from "../../../utils/error-details"
import { automationRecurrenceUpdate, buildAutomationRecurrence } from "../../../services/automation-recurrence"
import {
  AutomationWriteUnconfirmedError, AutomationStatusUnconfirmedError, changeAutomationStatus,
  automationDefinitionSubmission, deleteAutomation, hasPendingAutomationRun, automationErrorName, manualRunFailure,
  reconcilePendingAutomationRun, runAutomationNow, type AutomationTarget, type AutomationRunSession, type AutomationView,
} from "../../../services/automations"
import { createAutomationRefresh } from "../../../services/automation-refresh"
import { resolveAutomationProjectTargets } from "../../../services/automation-project-targets"
import { loadDiscoveredProjects } from "../../../services/workspace"
import { showAppDialog } from "../../../services/app-dialog"
import { loadProviderInfo } from "../../../services/config-load"
import { closeConfigDialog } from "../../../services/config-dialog-control"
import { subscribeWorkLedgerChanges } from "../../../services/sse"
import { t } from "../../../utils/i18n"
import { formatLocalizedSessionTitle } from "../../../utils/session-title"
import { randomUUID } from "../../../utils/random-id"
import {
  type AutomationDeleteOrigin, type AutomationError, type AutomationMutationOwner, type AutomationRefreshRequest, type AutomationSuggestion,
  type ScheduledAutomationsPanelProps, type ScheduledAutomationsController, automationFailure, resolvePostDeleteFocusAutomationID,
} from "./model"
import { createAutomationReads, createManualRunWaits } from "./reads"

const DUE_REFRESH_GRACE_MS = 1_500

export function createScheduledAutomationsController(
  props: ScheduledAutomationsPanelProps,
): ScheduledAutomationsController {
  const reads = createAutomationReads(props)
  const {
    automations, setAutomations, automationsByID, selectedID, setSelectedID, setManualRunRevision, hasUnconfirmedRun,
    runState, loading, mutationOwner, setMutationOwner, activeSurface, saving, busyAction, runningAutomationID,
    error, setError, editOwner, setEditOwner, editing, creating, setCreating, projectRead, setProjectRead,
    projectRefreshRequested, setProjectRefreshRequested, projectsByID, list, projectReadIssue, refs,
    calendarFieldsComplete, snapshot, resetForm, applySuggestion, fields, selected, selectedRunState,
    initialLoadError, feedbackRetryPending, statusNeedsCheck, deletionNeedsRetry, listActionDisabled, clearFilters,
    rememberListFocus, focusAfterRender, showFormError, focusListReturn, timeZoneOptions, showForm, editDirty, formDirty,
    setProviderError, providerRefreshRequested, setProviderRefreshRequested, displayedError, sessionTargetID, sessionTargetTitle, missingOpenedSession, load,
    invalidateListNavigation, retireRunHistory, loadRuns,
  } = reads

  function selectAutomation(id: string): void {
    if (loading() || busyAction()) return
    invalidateListNavigation()
    rememberListFocus()
    setSelectedID(id)
    setCreating(false)
    setEditOwner(null)
    setError(null)
    void loadRuns(id)
    focusAfterRender(() => {
      const back = refs.detailBackButton
      if (selectedID() !== id || showForm() || !back?.isConnected) return
      back.closest(".config-content")?.scrollTo({ top: 0 })
      return back
    })
  }

  function beginCreate(): void {
    if (loading() || busyAction()) return
    invalidateListNavigation()
    rememberListFocus()
    resetForm()
    setSelectedID("")
    setCreating(true)
    setEditOwner(null)
    focusAfterRender(() => refs.formNameInput)
  }

  function beginSuggestion(suggestion: AutomationSuggestion): void {
    if (loading() || busyAction()) return
    invalidateListNavigation()
    rememberListFocus()
    applySuggestion(suggestion)
    setSelectedID("")
    setCreating(true)
    setEditOwner(null)
    focusAfterRender(() => refs.formNameInput)
  }

  function returnToList(returnFocusID?: string): void {
    if (busyAction()) return
    invalidateListNavigation()
    setSelectedID("")
    setCreating(false)
    setEditOwner(null)
    setError(null)
    if (returnFocusID) {
      void load(undefined, { authority: captureApiAuthority(), returnFocusID })
      focusAfterRender(() => refs.listSearchInput)
    } else {
      void load()
      focusListReturn()
    }
  }

  function beginEdit(): void {
    if (busyAction()) return
    const automation = selected()
    if (!automation) return
    invalidateListNavigation()
    const active = document.activeElement
    if (active instanceof HTMLElement) {
      reads.detailReturnFocusElement = active
      reads.detailReturnFocusAction = active.closest('[data-ui="automation-edit"]') ? "edit" : undefined
    } else {
      reads.detailReturnFocusAction = undefined
    }
    resetForm(automation)
    setEditOwner({ definition: automation })
    setCreating(false)
    focusAfterRender(() => refs.formNameInput)
  }

  function applyFormDismiss(destination: "cancel" | "list"): void {
    invalidateListNavigation()
    if (destination === "cancel" && editing() && selectedID()) {
      const returnAction = reads.detailReturnFocusAction
      reads.detailReturnFocusAction = undefined
      setEditOwner(null)
      setError(null)
      focusAfterRender(() =>
        reads.detailReturnFocusElement?.isConnected
          ? reads.detailReturnFocusElement
          : returnAction === "edit" && refs.detailEditButton?.isConnected
            ? refs.detailEditButton
            : refs.detailBackButton,
      )
      return
    }
    reads.detailReturnFocusAction = undefined
    returnToList()
  }

  function cancelForm(destination: "cancel" | "list" = "cancel"): void {
    if (busyAction() || reads.discardConfirmOpen) return
    if (!formDirty()) {
      applyFormDismiss(destination)
      return
    }
    const surface = activeSurface()
    if (!surface) return
    const { authority } = surface
    const edit = editOwner()
    const creatingAtPrompt = creating()
    const selectedAtPrompt = selectedID()
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const ownsForm = () =>
      !reads.disposed &&
      activeSurface() === surface &&
      isApiAuthorityCurrent(authority) &&
      !busyAction() &&
      editOwner() === edit &&
      creating() === creatingAtPrompt &&
      selectedID() === selectedAtPrompt
    reads.discardConfirmOpen = true
    void (async () => {
      let confirmed = false
      try {
        const decision = await showAppDialog({
          title: t("mission_board.unsaved.title"),
          message: t("mission_board.unsaved.message"),
          kind: "warning",
          cancel: true,
          cancelLabel: t("mission_board.unsaved.keep"),
          okLabel: t("mission_board.unsaved.discard"),
          okTone: "danger",
          openingGuard: ownsForm,
          returnFocusTarget: () => (!confirmed && trigger?.isConnected ? trigger : null),
        })
        confirmed = decision.confirmed && ownsForm()
      } finally {
        reads.discardConfirmOpen = false
      }
      if (confirmed && ownsForm()) applyFormDismiss(destination)
    })()
  }

  async function submitForm(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (busyAction()) return
    setError(null)
    const edit = editOwner()
    const current = edit?.definition
    const creatingAtSubmit = creating()
    const form = snapshot(sessionTargetID())
    const draft = JSON.stringify([current?.id, current?.revisionId, form])
    const pending = automationDefinitionSubmission.pending()
    const replay = pending?.draft === draft ? pending.write : undefined
    if (!replay && current && !automations().some((item) => item.id === current.id)) {
      showFormError({ messageKey: "automations.error.edit_target_missing" })
      return
    }
    if (current && !editDirty()) return
    if (!current && !creatingAtSubmit) {
      showFormError({ messageKey: "automations.error.edit_target_missing" })
      return
    }
    if (fields.preset() !== "custom" && !calendarFieldsComplete()) {
      showFormError({ messageKey: "automations.error.calendar_fields_required" })
      return
    }
    if (form.scope === "session" && !form.sessionID) {
      showFormError({ messageKey: "automations.error.session_required" })
      return
    }
    if (form.scope === "project" && form.projectTargets.length === 0) {
      showFormError({ messageKey: "automations.error.project_required" })
      return
    }

    let recurrence: string | undefined
    try {
      recurrence = current
        ? automationRecurrenceUpdate(current.recurrence, form.recurrence)
        : buildAutomationRecurrence(form.recurrence)
    } catch (cause) {
      showFormError(automationFailure(cause, "automations.error.recurrence_invalid"))
      return
    }

    const owner: AutomationMutationOwner = { kind: "save", id: current?.id ?? "new" }
    const surface = activeSurface()
    if (!surface) return
    const { authority } = surface
    const selectedBeforeSave = selectedID()
    const currentSurface = () => !reads.disposed && activeSurface() === surface && isApiAuthorityCurrent(authority)
    const owns = () => currentSurface() && mutationOwner() === owner
    const ownsForm = () => owns() && selectedID() === selectedBeforeSave &&
      editOwner() === edit && creating() === creatingAtSubmit
    setMutationOwner(owner)
    try {
      let write = replay
      if (!write) {
        if (pending) {
          const result = await showAppDialog({
            title: t("automations.replace_title"), message: t("automations.replace_detail"),
            kind: "warning", cancel: true, okLabel: t("automations.replace_action"), openingGuard: ownsForm,
          })
          if (!result.confirmed || !ownsForm()) return
        }
        const projectIds =
          form.scope === "project" ? await resolveAutomationProjectTargets(form.projectTargets) : null
        if (!ownsForm()) return
        const requestID = randomUUID()
        if (edit) {
          const target: AutomationTarget =
            form.scope === "session"
              ? { scope: "session", sessionId: form.sessionID! }
              : projectIds !== null
                ? { scope: "project", projectIds }
                : { scope: "global" }
          write = {
            kind: "edit",
            id: edit.definition.id,
            input: {
              name: form.name,
              target,
              ...(recurrence !== undefined ? { recurrence } : {}),
              executionMode: form.scope === "project" ? form.executionMode : "local",
              prompt: form.prompt,
              expectedRevisionId: edit.definition.revisionId,
              requestID,
              model: form.model ?? null,
              reasoningEffort: form.reasoningEffort || null,
            },
          }
        } else {
          const shared = { name: form.name, prompt: form.prompt, recurrence: recurrence!, requestID }
          const scopedTarget =
            projectIds !== null
              ? { target: { scope: "project" as const, projectIds }, executionMode: form.executionMode }
              : {
                  target:
                    form.scope === "session"
                      ? { scope: "session" as const, sessionId: form.sessionID! }
                      : { scope: "global" as const },
                  executionMode: "local" as const,
                }
          write = {
            kind: "create",
            input: form.model
              ? {
                  ...shared,
                  ...scopedTarget,
                  model: form.model,
                  ...(form.reasoningEffort ? { reasoningEffort: form.reasoningEffort } : {}),
                }
              : { ...shared, ...scopedTarget },
          }
        }
      }
      const preferredID = await automationDefinitionSubmission.submit({ authority, draft, write }, pending)
      if (!ownsForm()) return
      setCreating(false)
      setEditOwner(null)
      const loaded = await load(preferredID, {
        authority,
        current: () => owns() && selectedID() === selectedBeforeSave,
      })
      if (!loaded || !owns() || selected()?.id !== preferredID) return
      const saved = selected()
      const selectedSave = () => currentSurface() && selected() === saved && selectedID() === preferredID && !showForm()
      const stillSaving = () => owns() && selectedSave()
      await loadRuns(preferredID, { current: stillSaving })
      if (!stillSaving()) return
      if (form.scope === "project") {
        await loadProjectChoices({ afterSave: true, current: stillSaving })
        if (!stillSaving()) return
      }
      focusAfterRender(() => selectedSave() && !mutationOwner() ? refs.detailBackButton : undefined)
    } catch (cause) {
      if (!ownsForm()) return
      const missingEditTarget = current && cause instanceof ApiError && cause.status === 404 &&
        cause.path === `/global/automations/${encodeURIComponent(current.id)}`
      const messageKey = cause instanceof AutomationWriteUnconfirmedError
        ? current ? "automations.error.edit_unconfirmed" : "automations.error.creation_unconfirmed"
        : missingEditTarget ? "automations.error.edit_target_missing" : "automations.error.save_failed"
      const failure = automationFailure(cause, messageKey)
      setError(failure)
      focusAfterRender(() => currentSurface() && error() === failure && selectedID() === selectedBeforeSave &&
        !mutationOwner() ? refs.errorFeedbackElement : undefined)
    } finally {
      if (mutationOwner() === owner) setMutationOwner(null)
    }
  }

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

  async function performRun(id: string): Promise<void> {
    if (busyAction() || reads.disposed || !props.active) return
    const runOrigin =
      document.activeElement instanceof HTMLElement && document.activeElement.dataset.ui === "automation-run-now"
        ? document.activeElement
        : undefined
    const wait = waits.start(id)
    const { controller, authority, owner } = wait
    const owns = () => !reads.disposed && waits.current() === wait && isApiAuthorityCurrent(authority)
    setMutationOwner(owner)
    setError(null)
    try {
      await runAutomationNow(id, controller.signal, undefined, async () => {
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
      if (failure === "conflict") {
        setError(automationFailure(cause, "automations.error.run_conflict"))
      } else if (hasPendingAutomationRun(id)) {
        setError({ ...automationFailure(cause, failure === "pending"
          ? "automations.error.run_pending" : "automations.error.run_unconfirmed"), tone: "warning" })
      } else {
        setError(automationFailure(cause, "automations.error.run_failed"))
      }
    } finally {
      waits.finish(wait)
      if (runOrigin && !reads.disposed && props.active && selectedID() === id && !showForm()) {
        focusAfterRender(() => {
          if (reads.disposed || !props.active || selectedID() !== id || showForm()) return
          const active = document.activeElement
          const lostOrStillOrigin =
            !active || active === document.body || active === document.documentElement || active === runOrigin
          if (!lostOrStillOrigin) return
          if (runOrigin.isConnected && !("disabled" in runOrigin && (runOrigin as HTMLButtonElement).disabled)) {
            return runOrigin
          }
          const back = refs.detailBackButton
          if (back?.isConnected && !back.disabled) return back
        })
      }
    }
  }

  async function performStatusChange(current: AutomationView): Promise<void> {
    if (busyAction() || statusNeedsCheck()) return
    const authority = captureApiAuthority()
    const owner: AutomationMutationOwner = { kind: "action", id: current.id, operation: "status" }
    const owns = () => !reads.disposed && mutationOwner() === owner && selectedID() === current.id && isApiAuthorityCurrent(authority)
    setMutationOwner(owner)
    setError(null)
    try {
      const status = current.status === "active" ? "paused" : "active"
      const confirmed = await changeAutomationStatus(current.id, current.revisionId, status, authority)
      if (!owns()) return
      invalidateListNavigation()
      setAutomations((items) => items.map((item) =>
        item.id === current.id && item.revisionId === current.revisionId ? confirmed : item,
      ))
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
      if (mutationOwner() === owner) setMutationOwner(null)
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
    let message = t("automations.delete_confirm", { name: automation.name })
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
    const details = await loadProviderInfo().then(
      (issues) => issues.map((issue) => issue.message),
      (cause) => [formatErrorDetails(cause)],
    )
    if (reads.disposed || generation !== reads.providerGeneration || !isApiAuthorityCurrent(authority)) return
    setProviderError(details.length ? {
      messageKey: "automations.error.provider_setup_failed",
      details: details.join("\n\n"),
      retry: () => void initializeProviders({ returnFocusFromRetry: true }),
    } : null)
    if (!details.length && hadRetryFocus) {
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

  onMount(() => {
    void load()
  })
  onCleanup(() => {
    reads.disposed = true
    unsubscribeScheduledChanges()
    reads.projectLoadSequence += 1
    refresh.dispose()
    reads.listReturnFocusElement = undefined
    reads.detailReturnFocusElement = undefined
    reads.listRequest?.abort()
    reads.runRequest?.abort()
  })

  return {
    refs, loading, saving, busyAction, runningAutomationID, hasUnconfirmedRun, showForm, creating, editDirty, displayedError,
    initialLoadError, feedbackRetryPending, statusNeedsCheck, deletionNeedsRetry, listActionDisabled,
    automationsByID, selectedID, selected, selectedRunState, ...list, clearFilters,
    loadRuns, selectAutomation, beginCreate, beginSuggestion, returnToList, beginEdit, cancelForm,
    submitForm, stopWaiting: waits.stop, performRun, performStatusChange, confirmRemoveAutomation, openRunSession,
    sessionTargetID, sessionTargetTitle, missingOpenedSession, projectRead, projectsByID,
    projectReadIssue, loadProjectChoices, timeZoneOptions, ...fields,
  }
}
