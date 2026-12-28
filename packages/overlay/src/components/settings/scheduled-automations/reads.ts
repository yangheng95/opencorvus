import { batch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { formatErrorDetails } from "../../../utils/error-details"
import { t } from "../../../utils/i18n"
import { automationTimeZoneOptions, parseAutomationRecurrence } from "../../../services/automation-recurrence"
import {
  hasPendingAutomationRun, manualRunSettlementRevision, listAutomationFires, listAutomationRuns, listAutomations,
  type AutomationView,
} from "../../../services/automations"
import { workLedgerSessionExecution } from "../../../services/work-ledger"
import { formatLocalizedSessionTitle } from "../../../utils/session-title"
import {
  type AutomationError, type AutomationProjectRead, type AutomationMutationOwner, type AutomationRunState,
  type ScheduledAutomationsPanelProps, type ScheduledAutomationsController, projectOptionLabel, automationFailure,
} from "./model"
import { createAutomationDraft, isAutomationEditDirty } from "./draft"
import { createAutomationListProjection } from "./list-projection"

type ManualRunWait = {
  readonly owner: { readonly kind: "action"; readonly operation: "run"; readonly id: string }
  readonly authority: ApiAuthority
  readonly sequence: number
  readonly controller: AbortController
}

export function createManualRunWaits(active: () => boolean, release: (owner: ManualRunWait["owner"]) => void) {
  let sequence = 0
  const [current, setCurrent] = createSignal<ManualRunWait>()
  function finish(wait: ManualRunWait, abort = false) {
    if (current() !== wait) return
    setCurrent(undefined)
    if (abort) wait.controller.abort()
    release(wait.owner)
  }
  function stop() {
    const wait = current()
    if (wait) finish(wait, true)
  }
  function start(id: string) {
    stop()
    const wait: ManualRunWait = {
      sequence: ++sequence,
      owner: { kind: "action", operation: "run", id },
      authority: captureApiAuthority(),
      controller: new AbortController(),
    }
    setCurrent(wait)
    return wait
  }
  // Selection and receipt reconciliation can rerun while a retry owns the panel.
  createEffect(() => {
    const wait = current()
    if (wait && (!active() || !isApiAuthorityCurrent(wait.authority))) untrack(() => finish(wait, true))
  })
  onCleanup(stop)
  return { start, current, finish, stop, isLatest: (wait: ManualRunWait) => wait.sequence === sequence && !wait.controller.signal.aborted }
}

export function createAutomationReads(
  props: ScheduledAutomationsPanelProps,
) {
  const [automations, setAutomations] = createSignal<AutomationView[]>([])
  const automationsByID = createMemo(() => new Map(automations().map((automation) => [automation.id, automation])))
  const [selectedID, setSelectedID] = createSignal("")
  const [manualRunRevision, setManualRunRevision] = createSignal(0)
  const hasUnconfirmedRun = (id: string) => {
    manualRunRevision()
    manualRunSettlementRevision()
    return hasPendingAutomationRun(id)
  }
  const [runState, setRunState] = createSignal<AutomationRunState>()
  const [loading, setLoading] = createSignal(false)
  const [mutationOwner, setMutationOwner] = createSignal<AutomationMutationOwner | null>(null)
  const activeSurface = createMemo(() => props.active ? { authority: captureApiAuthority() } : undefined)
  const saving = createMemo(() => mutationOwner()?.kind === "save")
  const busyAction = createMemo(() => mutationOwner()?.id ?? "")
  const runningAutomationID = createMemo(() => {
    const owner = mutationOwner()
    return owner?.kind === "action" && owner.operation === "run" ? owner.id : ""
  })
  const [error, setError] = createSignal<AutomationError | null>(null)
  const [editOwner, setEditOwner] = createSignal<{ definition: AutomationView } | null>(null)
  const editing = () => editOwner() !== null
  const [creating, setCreating] = createSignal(false)
  const [projectRead, setProjectRead] = createSignal<AutomationProjectRead>({ status: "reading" })
  const [projectRefreshRequested, setProjectRefreshRequested] = createSignal(false)
  const projects = () => projectRead().projects ?? []
  const projectsByID = createMemo(() => {
    const entries = new Map<string, { name: string; directory: string }>()
    for (const project of projects()) {
      if (project.id && !entries.has(project.id)) {
        entries.set(project.id, { name: projectOptionLabel(project), directory: project.directory })
      }
    }
    return entries
  })
  const list = createAutomationListProjection(automations, projectsByID, projectRead)
  const { setSearch, setFilter, setScopeFilter } = list
  const projectReadIssue = createMemo(() => {
    const state = projectRead()
    return state.status === "failed" || state.status === "retrying" ? state : undefined
  })

  let listRequest: { controller: AbortController; pending?: Promise<boolean>; authority: ApiAuthority } | undefined
  let runRequest: AbortController | undefined
  let projectRequest: AbortController | undefined
  let listReturnFocusElement: HTMLElement | undefined
  let listReturnFocusAction: "create" | undefined
  let detailReturnFocusElement: HTMLElement | undefined
  let detailReturnFocusAction: "edit" | undefined
  const refs: ScheduledAutomationsController["refs"] = {}
  const calendarFieldsComplete = () => refs.isStartDateComplete?.() && refs.isTimeComplete?.()
  const { draftSessionID, snapshot, resetForm, applySuggestion, isCreateDraftDirty, fields } = createAutomationDraft({
    projects, calendarFieldsComplete, setError,
  })
  let projectLoadSequence = 0
  let disposed = false
  let deleteConfirmOpen = false
  let discardConfirmOpen = false
  let openingSession = false
  const selected = createMemo(() => automationsByID().get(selectedID()) ?? null)
  const selectedRunState = createMemo(() => {
    const state = runState()
    return state && state.automationID === selectedID() && isApiAuthorityCurrent(state.authority)
      ? state
      : undefined
  })
  const initialLoadError = createMemo(() => {
    const problem = error()
    return automations().length === 0 && problem?.source === "list-load" ? problem : null
  })
  const feedbackRetryPending = () => error()?.source === "delete-retry" ? Boolean(busyAction()) : error()?.source !== undefined && loading()
  const statusNeedsCheck = () => error()?.source === "status-check"
  function deletionNeedsRetry(id: string): boolean {
    const problem = error()
    return problem?.source === "delete-retry" && problem.automationID === id
  }
  const listActionDisabled = (id: string) => loading() || Boolean(busyAction()) || deletionNeedsRetry(id)

  function clearFilters(): void {
    if (busyAction()) return
    setSearch("")
    setFilter("all")
    setScopeFilter("all")
    focusAfterRender(() => refs.listSearchInput)
  }
  function rememberListFocus(action?: "create"): void {
    const active = document.activeElement
    if (action === "create" || (active instanceof HTMLElement && active.closest('[data-ui="automation-create"]'))) {
      listReturnFocusAction = "create"
      listReturnFocusElement = active instanceof HTMLElement ? active : undefined
      return
    }
    listReturnFocusAction = undefined
    if (active instanceof HTMLElement && refs.listElement?.contains(active)) listReturnFocusElement = active
  }
  function focusAfterRender(resolveTarget: () => HTMLElement | undefined): void {
    queueMicrotask(() => {
      if (disposed || !props.active) return
      const target = resolveTarget()
      if (target?.isConnected) target.focus()
    })
  }
  function showFormError(problem: AutomationError): void {
    setError(problem)
    focusAfterRender(() => refs.errorFeedbackElement)
  }
  function focusListReturn(preferredID?: string): void {
    const returnAction = listReturnFocusAction
    listReturnFocusAction = undefined
    focusAfterRender(() => {
      if (preferredID && refs.listElement) {
        const rows = refs.listElement.querySelectorAll<HTMLElement>(".automation-list-item:not(:disabled)")
        for (const row of rows) {
          if (row.dataset.automationId === preferredID && row.isConnected) return row
        }
      }
      if (listReturnFocusElement?.isConnected && !listReturnFocusElement.matches(":disabled")) {
        return listReturnFocusElement
      }
      if (returnAction === "create" && refs.createButton?.isConnected && !refs.createButton.disabled) {
        return refs.createButton
      }
      return (
        refs.listElement?.querySelector<HTMLElement>(".automation-list-item:not(:disabled)") ??
        (refs.listSearchInput?.isConnected && !refs.listSearchInput.disabled ? refs.listSearchInput : undefined) ??
        refs.listElement?.querySelector<HTMLElement>("input:not(:disabled), button:not(:disabled)") ??
        undefined
      )
    })
  }

  const timeZoneOptions = createMemo(() => {
    const definition = editOwner()?.definition
    const savedTimeZone = definition ? parseAutomationRecurrence(definition.recurrence).timeZone : undefined
    return automationTimeZoneOptions(savedTimeZone)
  })
  const showForm = createMemo(() => editing() || creating())
  const editDirty = createMemo(() => {
    const current = editOwner()?.definition
    return current ? isAutomationEditDirty(current, snapshot(sessionTargetID())) : true
  })
  const formDirty = createMemo(() => {
    if (editOwner()) return editDirty()
    return creating() ? isCreateDraftDirty(sessionTargetID()) : false
  })
  const [providerError, setProviderError] = createSignal<AutomationError | null>(null)
  const [providerRefreshRequested, setProviderRefreshRequested] = createSignal(false)
  let providerGeneration = 0
  const displayedError = createMemo((): AutomationError | null => {
    const reported = error()
    if (reported) return reported
    const id = selected()?.id
    return id && !showForm() && runningAutomationID() !== id && hasUnconfirmedRun(id)
      ? { messageKey: "automations.error.run_unconfirmed", tone: "warning" }
      : providerError()
  })
  const sessionTargetID = createMemo(() => {
    const target = editOwner()?.definition.target
    if (target?.scope === "session") return target.sessionId
    return draftSessionID()
  })
  const openedSessionTarget = createMemo(() => {
    const opened = editOwner()?.definition
    if (opened?.target.scope !== "session" || opened.target.sessionId !== sessionTargetID()) return undefined
    const current = automationsByID().get(opened.id)
    return current?.target.scope === "session" && current.target.sessionId === opened.target.sessionId ? current : opened
  })
  const sessionTargetTitle = createMemo(() => {
    const opened = openedSessionTarget()
    const raw = opened ? opened.targetSession?.title : workLedgerSessionExecution(sessionTargetID())?.title
    return raw ? formatLocalizedSessionTitle(raw) : raw
  })
  const missingOpenedSession = () => openedSessionTarget()?.targetSession === null

  function load(
    preferredID?: string,
    options: {
      current?: () => boolean
      background?: boolean
      confirmation?: AutomationError
      authority?: ApiAuthority
      returnFocusID?: string
    } = {},
  ): Promise<boolean> {
    const authority = options.authority ?? captureApiAuthority()
    if (options.background && listRequest?.pending && listRequest.authority.revision === authority.revision)
      return listRequest.pending
    listRequest?.controller.abort()
    const request = new AbortController()
    const owner: NonNullable<typeof listRequest> = { controller: request, authority }
    listRequest = owner
    owner.pending = readList()
    return owner.pending

    async function readList(): Promise<boolean> {
      const { background, confirmation, returnFocusID, current } = options
      const owns = () => !disposed && !request.signal.aborted && isApiAuthorityCurrent(authority) &&
        (!current || current())
      const focusInput = returnFocusID ? refs.listSearchInput : undefined
      const focus = focusInput ? new AbortController() : undefined
      if (focusInput && focus) {
        const release = () => focus.abort()
        request.signal.addEventListener("abort", release, { signal: focus.signal })
        for (const event of ["keydown", "pointerdown", "input", "blur"]) {
          focusInput.addEventListener(event, release, { signal: focus.signal })
        }
      }
      if (!background) {
        setLoading(true)
        if (!confirmation && error()?.source !== "list-load") setError(null)
      }
      try {
        const items = await listAutomations(request.signal, authority)
        if (!owns()) return false
        if (background) {
          batch(() => {
            setAutomations(items)
            if (selectedID() && !selected()) setSelectedID("")
            if (error()?.source === "list-load") setError(null)
          })
        } else {
          const hadRetryFocus = Boolean(confirmation || initialLoadError()) && document.activeElement === refs.errorRetryButton
          const nextID = preferredID && items.some((item) => item.id === preferredID) ? preferredID : ""
          batch(() => {
            setAutomations(items)
            setSelectedID(nextID)
            if (confirmation || error()?.source === "list-load") setError(null)
          })
          if (hadRetryFocus) {
            focusAfterRender(() => document.activeElement === document.body
              ? (nextID ? refs.detailBackButton : refs.listSearchInput) : undefined)
          }
        }
        return true
      } catch (cause) {
        if (owns()) {
          if (confirmation) {
            setError({ ...confirmation, details: [confirmation.details, formatErrorDetails(cause)].filter(Boolean).join("\n\n") })
          } else if (!background || !error()?.source || error()?.source === "list-load") {
            setError({
              ...automationFailure(cause, "automations.error.list_load_failed"),
              retry: () => void load(preferredID, { authority }),
              source: "list-load",
            })
          }
        }
        return false
      } finally {
        if (listRequest === owner) {
          owner.pending = undefined
          setLoading(false)
        }
        if (returnFocusID && focus && !focus.signal.aborted) {
          focusAfterRender(() => {
            if (!owns() || document.activeElement !== focusInput) return
            return refs.listElement?.querySelector<HTMLButtonElement>(
              `button.automation-list-item[data-automation-id="${CSS.escape(returnFocusID)}"]:enabled`,
            ) ?? undefined
          })
        }
        focus?.abort()
      }
    }
  }

  function invalidateListNavigation(): void {
    listRequest?.controller.abort()
    listRequest = undefined
    setLoading(false)
  }

  function retireRunHistory(): void {
    runRequest?.abort()
    runRequest = undefined
    setRunState(undefined)
  }

  async function loadRuns(automationID: string, options: { skipPending?: boolean; refreshSummary?: boolean; current?: () => boolean } = {}): Promise<void> {
    if (disposed || !automationID || selectedID() !== automationID) return
    const current = selectedRunState()
    if (options.skipPending && current?.pending) return
    runRequest?.abort()
    const request = new AbortController()
    runRequest = request
    const authority = captureApiAuthority()
    const owns = () => !disposed && runRequest === request && !request.signal.aborted &&
      selectedID() === automationID && isApiAuthorityCurrent(authority) && (!options.current || options.current())
    const previous = { automationID, authority, fires: current?.fires, items: current?.items }
    const messageKey = previous.fires ? "automations.error.history_refresh_failed" : "automations.error.history_load_failed"
    setRunState({ ...previous, pending: true, error: current?.error })
    try {
      const [fires, items] = await Promise.all([
        listAutomationFires(automationID, request.signal, authority),
        listAutomationRuns(automationID, request.signal, authority),
        options.refreshSummary ? load(automationID, { background: true, authority }) : undefined,
      ])
      if (!owns()) return
      if (
        !Array.isArray(fires) || !Array.isArray(items) ||
        fires.some(fire => fire?.automationId !== automationID || !fire.fireId || !Array.isArray(fire.runs)) ||
        items.some(run => run?.automationId !== automationID || !run.fireId || !run.id)
      ) throw new TypeError(`${t(messageKey)} (automationId, fireId, runs)`)
      setRunState({ automationID, authority, pending: false, fires, items })
    } catch (cause) {
      if (owns()) {
        setRunState({ ...previous, pending: false, error: automationFailure(cause, messageKey) })
      }
    } finally {
      if (runRequest === request) {
        if (!owns()) setRunState(undefined)
        runRequest = undefined
      }
      // A rejected member of the pair may still have a sibling read in flight.
      request.abort()
    }
  }

  return {
    automations, setAutomations, automationsByID, selectedID, setSelectedID, setManualRunRevision, hasUnconfirmedRun,
    runState, loading, mutationOwner, setMutationOwner, activeSurface, saving, busyAction, runningAutomationID,
    error, setError, editOwner, setEditOwner, editing, creating, setCreating, projectRead, setProjectRead,
    projectRefreshRequested, setProjectRefreshRequested, projectsByID, list, projectReadIssue, refs,
    calendarFieldsComplete, snapshot, resetForm, applySuggestion, fields, selected, selectedRunState,
    initialLoadError, feedbackRetryPending, statusNeedsCheck, deletionNeedsRetry, listActionDisabled, clearFilters,
    rememberListFocus, focusAfterRender, showFormError, focusListReturn, timeZoneOptions, showForm, editDirty, formDirty,
    setProviderError, providerRefreshRequested, setProviderRefreshRequested, displayedError, sessionTargetID, sessionTargetTitle, missingOpenedSession, load,
    invalidateListNavigation, retireRunHistory, loadRuns,
    get runRequest() { return runRequest },
    get projectRequest() { return projectRequest },
    set projectRequest(value: typeof projectRequest) { projectRequest = value },
    get listReturnFocusElement() { return listReturnFocusElement },
    set listReturnFocusElement(value: typeof listReturnFocusElement) { listReturnFocusElement = value },
    get detailReturnFocusElement() { return detailReturnFocusElement },
    set detailReturnFocusElement(value: typeof detailReturnFocusElement) { detailReturnFocusElement = value },
    get detailReturnFocusAction() { return detailReturnFocusAction },
    set detailReturnFocusAction(value: typeof detailReturnFocusAction) { detailReturnFocusAction = value },
    get projectLoadSequence() { return projectLoadSequence },
    set projectLoadSequence(value: typeof projectLoadSequence) { projectLoadSequence = value },
    get disposed() { return disposed },
    set disposed(value: typeof disposed) { disposed = value },
    get deleteConfirmOpen() { return deleteConfirmOpen },
    set deleteConfirmOpen(value: typeof deleteConfirmOpen) { deleteConfirmOpen = value },
    get discardConfirmOpen() { return discardConfirmOpen },
    set discardConfirmOpen(value: typeof discardConfirmOpen) { discardConfirmOpen = value },
    get openingSession() { return openingSession },
    set openingSession(value: typeof openingSession) { openingSession = value },
    get providerGeneration() { return providerGeneration },
    set providerGeneration(value: typeof providerGeneration) { providerGeneration = value },
  }
}
