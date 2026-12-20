import { batch, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js"
import { activeSessionID, rootTaskSessionID } from "../../../store/board"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../../services/api"
import { formatErrorDetails } from "../../../utils/error-details"
import {
  automationTimeZoneOptions,
  automationRecurrenceDefaults,
  automationRecurrenceUpdate,
  buildAutomationRecurrence,
  browserTimeZone,
  parseAutomationRecurrence,
  type AutomationRecurrencePreset,
  type AutomationWeekday,
} from "../../../services/automation-recurrence"
import {
  AutomationWriteUnconfirmedError,
  AutomationStatusUnconfirmedError,
  changeAutomationStatus,
  createAutomation,
  deleteAutomation,
  editAutomation,
  hasPendingAutomationRun,
  listAutomationRuns,
  listAutomations,
  automationErrorName,
  manualRunFailure,
  runAutomationNow,
  type AutomationExecutionMode,
  type AutomationScope,
  type AutomationTarget,
  type AutomationRunSession,
  type AutomationRunView,
  type AutomationView,
} from "../../../services/automations"
import {
  applyVisibleAutomationProjectSelection,
  projectTargetKey,
  resolveAutomationProjectTargets,
  type AutomationProjectTarget,
} from "../../../services/automation-project-targets"
import { loadDiscoveredProjects } from "../../../services/workspace"
import { showAppDialog } from "../../../services/app-dialog"
import { loadProviderInfo } from "../../../services/config-load"
import { connectedModelOptions } from "../../../services/llm"
import { closeConfigDialog } from "../../../services/config-dialog-control"
import { workLedgerSessionExecution } from "../../../services/work-ledger"
import { subscribeWorkLedgerChanges } from "../../../services/sse"
import { localeTag, t } from "../../../utils/i18n"
import { randomUUID } from "../../../utils/random-id"
import { projectDirectoryHints } from "../../../utils/project-directory"
import { matchesSearchTerms } from "../../../services/text-search"
import {
  type AutomationError,
  type AutomationModelOption,
  type AutomationFilter,
  type AutomationScopeFilter,
  type AutomationProjectOption,
  type AutomationProjectRead,
  projectChoiceLabel,
  projectChoiceDirectory,
  type AutomationMutationOwner,
  type AutomationRunState,
  type AutomationRefreshRequest,
  type AutomationSuggestion,
  type ScheduledAutomationsPanelProps,
  type ScheduledAutomationsController,
  projectOptionLabel,
  recurrenceSummary,
  automationFailure,
} from "./model"

const DUE_REFRESH_GRACE_MS = 1_500
const DUE_REFRESH_RETRY_MS = 1_000
const MAX_BROWSER_TIMER_DELAY_MS = 2_147_483_647

export function createScheduledAutomationsController(
  props: ScheduledAutomationsPanelProps,
): ScheduledAutomationsController {
  const [automations, setAutomations] = createSignal<AutomationView[]>([])
  const automationsByID = createMemo(() => new Map(automations().map((automation) => [automation.id, automation])))
  const [requestedRefresh, setRequestedRefresh] = createSignal<AutomationRefreshRequest>()
  const [selectedID, setSelectedID] = createSignal("")
  const [manualRunRevision, setManualRunRevision] = createSignal(0)
  const hasUnconfirmedRun = (id: string) => {
    manualRunRevision()
    return hasPendingAutomationRun(id)
  }
  const [runState, setRunState] = createSignal<AutomationRunState>()
  const [loading, setLoading] = createSignal(false)
  const [mutationOwner, setMutationOwner] = createSignal<AutomationMutationOwner | null>(null)
  const saving = createMemo(() => mutationOwner()?.kind === "save")
  const busyAction = createMemo(() => mutationOwner()?.id ?? "")
  const runningAutomationID = createMemo(() => {
    const owner = mutationOwner()
    return owner?.kind === "action" && owner.operation === "run" ? owner.id : ""
  })
  const [error, setError] = createSignal<AutomationError | null>(null)
  const [editOwner, setEditOwner] = createSignal<{ definition: AutomationView; requestID: string } | null>(null)
  const editing = () => editOwner() !== null
  const [creationRequestID, setCreationRequestID] = createSignal<string>()
  const creating = () => creationRequestID() !== undefined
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
  const projectHints = createMemo(() => projectDirectoryHints([...projectsByID().values()]))
  const projectListFormat = createMemo(() => new Intl.ListFormat(localeTag(), { style: "short" }))
  const projectReadIssue = createMemo(() => {
    const state = projectRead()
    return state.status === "failed" || state.status === "retrying" ? state : undefined
  })
  const [search, setSearch] = createSignal("")
  const [filter, setFilter] = createSignal<AutomationFilter>("all")
  const [scopeFilter, setScopeFilter] = createSignal<AutomationScopeFilter>("all")

  const [name, setName] = createSignal("")
  const [prompt, setPrompt] = createSignal("")
  const [scope, setScope] = createSignal<AutomationScope>("global")
  const [draftSessionID, setDraftSessionID] = createSignal("")
  const [selectedProjectTargets, setSelectedProjectTargets] = createSignal<AutomationProjectTarget[]>([])
  const [projectSearch, setProjectSearch] = createSignal("")
  const projectChoices = createMemo(() => {
    const options = new Map<string, AutomationProjectOption>()
    for (const project of projects()) {
      const target: AutomationProjectTarget = project.id
        ? { kind: "project", projectID: project.id }
        : { kind: "directory", directory: project.directory }
      const key = projectTargetKey(target)
      if (!options.has(key)) options.set(key, { key, target, project })
    }
    for (const target of selectedProjectTargets()) {
      const key = projectTargetKey(target)
      if (!options.has(key)) options.set(key, { key, target })
    }
    return [...options.values()]
  })
  const visibleProjects = createMemo(
    () => projectChoices().filter((option) =>
      matchesSearchTerms(projectSearch(), [projectChoiceLabel(option), option.project?.name, projectChoiceDirectory(option),
        option.target.kind === "project" ? option.target.projectID : option.target.directory]),
    ),
    undefined,
    {
      // A selection change alone must not replace the Listbox's focused option.
      equals: (previous, current) => previous.length === current.length && previous.every((option, index) => {
        const next = current[index]
        return option.key === next.key && option.project === next.project &&
          projectChoiceDirectory(option) === projectChoiceDirectory(next)
      }),
    },
  )
  const [executionMode, setExecutionMode] = createSignal<AutomationExecutionMode>("local")
  const [preset, setPreset] = createSignal<AutomationRecurrencePreset>("daily")
  const [time, setTime] = createSignal("09:00")
  const [timeZone, setTimeZone] = createSignal(browserTimeZone())
  const initialCalendar = automationRecurrenceDefaults(timeZone())
  const [startDate, setStartDate] = createSignal(initialCalendar.startDate)
  const [weekday, setWeekday] = createSignal<AutomationWeekday>(initialCalendar.weekday)
  const [advancedRule, setAdvancedRule] = createSignal({ text: "", authored: false })
  const [providerID, setProviderID] = createSignal("")
  const [modelID, setModelID] = createSignal("")
  const [reasoningEffort, setReasoningEffort] = createSignal("")
  const [timeZoneOpen, setTimeZoneOpen] = createSignal(false)

  let listRequest: AbortController | undefined
  let runRequest: AbortController | undefined
  let dueRefreshTimer: ReturnType<typeof setTimeout> | undefined
  let listReturnFocusElement: HTMLElement | undefined
  let detailReturnFocusElement: HTMLElement | undefined
  const refs: ScheduledAutomationsController["refs"] = {}
  const calendarFieldsComplete = () => refs.isStartDateComplete?.() && refs.isTimeComplete?.()
  let projectLoadSequence = 0
  let disposed = false
  const selected = createMemo(() => automationsByID().get(selectedID()) ?? null)
  const selectedRunState = createMemo(() => {
    const state = runState()
    return state && state.automationID === selectedID() && isApiAuthorityCurrent(state.authority)
      ? state
      : undefined
  })
  const scopedAutomations = createMemo(() => automations().filter((automation) =>
    (filter() === "all" || automation.status === filter()) &&
    (scopeFilter() === "all" || automation.target.scope === scopeFilter()),
  ))
  const searchQuery = () => search().trim()
  const projectSearchIncomplete = () => Boolean(searchQuery()) && projectRead().status !== "ready" &&
    scopedAutomations().some(({ target }) => target.scope === "project")
  const sessionTitles = createMemo(() => {
    const owners = new Map<string, Set<string>>()
    for (const { targetSession } of automations()) {
      if (!targetSession) continue
      const matches = owners.get(targetSession.title) ?? new Set<string>()
      matches.add(targetSession.id)
      owners.set(targetSession.title, matches)
    }
    return owners
  })
  const filteredAutomations = createMemo(() => {
    const query = searchQuery()
    if (!query) return scopedAutomations()
    return scopedAutomations().filter(({ name, prompt, recurrence, target, targetSession }) => {
      const parsed = parseAutomationRecurrence(recurrence)
      const wallTime = parsed.preset === "custom" ? undefined : parsed.time
      const fields = [name, prompt, recurrenceSummary(parsed), recurrence, wallTime]
      if (target.scope === "session") {
        fields.push(target.sessionId, targetSession?.title, targetSession?.directory)
      } else if (target.scope === "project") {
        for (const id of target.projectIds) {
          const project = projectsByID().get(id)
          fields.push(id, project?.name, project?.directory)
        }
      }
      return matchesSearchTerms(query, fields)
    })
  })
  function projectTargetLabel(id: string): string {
    const project = projectsByID().get(id)
    if (!project) return id
    const hint = projectHints().get(project.directory)
    return hint ? t("automations.project_target_with_hint", { name: project.name, directory: hint }) : project.name
  }

  function targetLabel({ target, targetSession }: AutomationView): string {
    if (target.scope === "session") {
      if (!targetSession) return t("automations.session_target_with_id", {
        name: t("automations.session_target_unavailable"), session: target.sessionId,
      })
      const { title } = targetSession
      if (!title.trim()) return t("automations.session_target_exact", { session: target.sessionId })
      return (sessionTitles().get(title)?.size ?? 0) > 1
        ? t("automations.session_target_with_id", { name: title, session: target.sessionId }) : title
    }
    if (target.scope === "global") return t("automations.scope.global")
    return projectListFormat().format(target.projectIds.map(projectTargetLabel))
  }

  function runProjectLabel(run: AutomationRunView): string | undefined {
    return run.targetScope === "project" && run.targetProjectId
      ? projectTargetLabel(run.targetProjectId)
      : undefined
  }
  function deletionLabel(automation: AutomationView): string {
    return automation.target.scope === "global"
      ? t("automations.delete_named", { name: automation.name })
      : t("automations.delete_named_in_target", { name: automation.name, target: targetLabel(automation) })
  }
  const filtersActive = createMemo(() => Boolean(searchQuery()) || filter() !== "all" || scopeFilter() !== "all")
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
  function rememberListFocus(): void {
    const active = document.activeElement
    if (active instanceof HTMLElement && refs.listElement?.contains(active)) listReturnFocusElement = active
  }
  function focusAfterRender(resolveTarget: () => HTMLElement | undefined): void {
    queueMicrotask(() => {
      if (!props.active) return
      const target = resolveTarget()
      if (target?.isConnected) target.focus()
    })
  }
  function showFormError(problem: AutomationError): void {
    setError(problem)
    focusAfterRender(() => refs.errorFeedbackElement)
  }
  function focusListReturn(): void {
    focusAfterRender(() => {
      if (listReturnFocusElement?.isConnected) return listReturnFocusElement
      return refs.listElement?.querySelector<HTMLElement>(".automation-list-item:not(:disabled), input:not(:disabled)")
    })
  }
  const modelOptions = createMemo<AutomationModelOption[]>(() => {
    const available = connectedModelOptions()
    const storedProvider = providerID()
    const storedModel = modelID()
    const retained =
      storedProvider &&
      storedModel &&
      !available.some((option) => option.providerID === storedProvider && option.modelID === storedModel)
        ? [
            {
              value: `${storedProvider}/${storedModel}`,
              providerID: storedProvider,
              providerLabel: storedProvider,
              modelID: storedModel,
              modelLabel: `${storedProvider}/${storedModel}`,
              variants: [],
              retained: true,
            },
          ]
        : []
    return [
      {
        value: "",
        providerID: "",
        providerLabel: "",
        modelID: "",
        modelLabel: t(scope() === "global" ? "automations.model_global_default" : "automations.model_default"),
        variants: [],
        defaultModel: true,
      },
      ...retained,
      ...available,
    ]
  })
  const selectedModelOption = createMemo(
    () =>
      modelOptions().find((option) => option.providerID === providerID() && option.modelID === modelID()) ??
      modelOptions()[0],
  )
  const timeZoneOptions = createMemo(() => {
    const definition = editOwner()?.definition
    const savedTimeZone = definition ? parseAutomationRecurrence(definition.recurrence).timeZone : undefined
    return automationTimeZoneOptions(savedTimeZone)
  })
  const showForm = createMemo(() => editing() || creating())
  const [providerError, setProviderError] = createSignal<AutomationError | null>(null)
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
    return opened ? opened.targetSession?.title : workLedgerSessionExecution(sessionTargetID())?.title
  })
  const missingOpenedSession = () => openedSessionTarget()?.targetSession === null
  function resetForm(automation?: AutomationView): void {
    const recurrence = automation ? parseAutomationRecurrence(automation.recurrence) : null
    const zone = recurrence?.timeZone ?? browserTimeZone()
    const calendar = recurrence ?? automationRecurrenceDefaults(zone)
    setName(automation?.name ?? "")
    setProjectSearch("")
    setPrompt(automation?.prompt ?? "")
    setScope(automation?.target.scope ?? "global")
    setDraftSessionID("")
    setSelectedProjectTargets(
      automation?.target.scope === "project"
        ? automation.target.projectIds.map<AutomationProjectTarget>((projectID) => ({ kind: "project", projectID })) : [],
    )
    setExecutionMode(automation?.target.scope === "session" ? "local" : (automation?.executionMode ?? "local"))
    setPreset(recurrence?.preset ?? "daily")
    setAdvancedRule({ text: recurrence?.customRule ?? "", authored: recurrence?.preset === "custom" })
    setTime(recurrence?.time ?? "09:00")
    setTimeZone(zone)
    setStartDate(calendar.startDate)
    setWeekday(calendar.weekday)
    setProviderID(automation?.model?.providerID ?? "")
    setModelID(automation?.model?.modelID ?? "")
    setReasoningEffort(automation?.reasoningEffort ?? "")
    setError(null)
  }

  async function load(
    preferredID?: string,
    { background, confirmation, authority, returnFocusID }: {
      background?: boolean
      confirmation?: AutomationError
      authority?: ApiAuthority
      returnFocusID?: string
    } = {},
  ): Promise<void> {
    listRequest?.abort()
    const request = new AbortController()
    listRequest = request
    const owns = () => !request.signal.aborted && (!authority || isApiAuthorityCurrent(authority))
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
      if (!owns()) return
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
          setLoading(false)
        })
        if (hadRetryFocus) {
          focusAfterRender(() => document.activeElement === document.body
            ? (nextID ? refs.detailBackButton : refs.listSearchInput) : undefined)
        }
      }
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
    } finally {
      if (!request.signal.aborted && !background) setLoading(false)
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

  function invalidateListNavigation(): void {
    listRequest?.abort()
    listRequest = undefined
    setLoading(false)
  }

  function retireRunHistory(): void {
    runRequest?.abort()
    runRequest = undefined
    setRunState(undefined)
  }

  async function loadRuns(automationID: string, options: { skipPending?: boolean; refreshSummary?: boolean } = {}): Promise<void> {
    if (disposed || !automationID || selectedID() !== automationID) return
    const current = selectedRunState()
    if (options.skipPending && current?.pending) return
    runRequest?.abort()
    const request = new AbortController()
    runRequest = request
    const authority = captureApiAuthority()
    const owns = () => !disposed && runRequest === request && !request.signal.aborted &&
      selectedID() === automationID && isApiAuthorityCurrent(authority)
    const items = current?.items
    setRunState({ automationID, authority, pending: true, items, error: current?.error })
    try {
      const [history] = await Promise.all([
        listAutomationRuns(automationID, request.signal),
        options.refreshSummary ? load(automationID, { background: true, authority }) : undefined,
      ])
      if (owns()) setRunState({ automationID, authority, pending: false, items: history })
    } catch (cause) {
      if (owns()) {
        const messageKey = items ? "automations.error.history_refresh_failed" : "automations.error.history_load_failed"
        setRunState({ automationID, authority, pending: false, items, error: automationFailure(cause, messageKey) })
      }
    } finally {
      if (runRequest === request) runRequest = undefined
    }
  }

  function selectAutomation(id: string): void {
    if (loading() || busyAction()) return
    invalidateListNavigation()
    rememberListFocus()
    setSelectedID(id)
    setCreationRequestID(undefined)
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
    setCreationRequestID(randomUUID())
    setEditOwner(null)
    focusAfterRender(() => refs.formNameInput)
  }

  function beginSuggestion(suggestion: AutomationSuggestion): void {
    if (loading() || busyAction()) return
    invalidateListNavigation()
    rememberListFocus()
    resetForm()
    setName(suggestion.name)
    setPrompt(suggestion.prompt)
    setPreset(suggestion.preset)
    if (suggestion.weekday) setWeekday(suggestion.weekday)
    setTime(suggestion.time)
    setSelectedID("")
    setCreationRequestID(randomUUID())
    setEditOwner(null)
    focusAfterRender(() => refs.formNameInput)
  }

  function returnToList(returnFocusID?: string): void {
    if (busyAction()) return
    invalidateListNavigation()
    setSelectedID("")
    setCreationRequestID(undefined)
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

  function selectScope(nextScope: AutomationScope): void {
    setError(null)
    if (nextScope === "session" && scope() !== "session") {
      setDraftSessionID(activeSessionID() || rootTaskSessionID())
    }
    setScope(nextScope)
    if (nextScope === "session") setExecutionMode("local")
  }

  function recurrenceDraft() {
    return {
      preset: preset(),
      startDate: startDate(),
      weekday: weekday(),
      time: time(),
      timeZone: timeZone().trim(),
      customRule: advancedRule().text,
    }
  }

  function selectRecurrencePreset(next: AutomationRecurrencePreset): void {
    setError(null)
    if (next === "custom" && preset() !== "custom" && !advancedRule().authored) {
      let text = ""
      try {
        if (calendarFieldsComplete()) text = buildAutomationRecurrence(recurrenceDraft())
      } catch (cause) {
        setError(automationFailure(cause, "automations.error.recurrence_invalid"))
      }
      setAdvancedRule({ text, authored: false })
    }
    setPreset(next)
  }

  function applyProjectSelection(next: Set<string>): void {
    setError(null)
    const visible = visibleProjects().map((option) => option.target)
    setSelectedProjectTargets((current) => applyVisibleAutomationProjectSelection(current, visible, next))
  }

  function beginEdit(): void {
    if (busyAction()) return
    const automation = selected()
    if (!automation) return
    invalidateListNavigation()
    const active = document.activeElement
    if (active instanceof HTMLElement) detailReturnFocusElement = active
    resetForm(automation)
    setEditOwner({ definition: automation, requestID: randomUUID() })
    setCreationRequestID(undefined)
    focusAfterRender(() => refs.formNameInput)
  }

  function cancelForm(): void {
    if (busyAction()) return
    invalidateListNavigation()
    if (editing() && selectedID()) {
      setEditOwner(null)
      setError(null)
      focusAfterRender(() => (detailReturnFocusElement?.isConnected ? detailReturnFocusElement : refs.detailBackButton))
      return
    }
    returnToList()
  }

  function selectModel(option: AutomationModelOption | null): void {
    setError(null)
    const next = option ?? modelOptions()[0]
    const changed = next.providerID !== providerID() || next.modelID !== modelID()
    setProviderID(next.providerID)
    setModelID(next.modelID)
    if (changed && !next.variants.includes(reasoningEffort())) setReasoningEffort("")
  }

  async function submitForm(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (busyAction()) return
    setError(null)
    const edit = editOwner()
    const current = edit?.definition
    const requestID = creationRequestID()
    if (current && !automations().some((item) => item.id === current.id)) {
      showFormError({ messageKey: "automations.error.edit_target_missing" })
      return
    }
    if (!current && !requestID) {
      showFormError({ messageKey: "automations.error.edit_target_missing" })
      return
    }
    if (preset() !== "custom" && !calendarFieldsComplete()) {
      showFormError({ messageKey: "automations.error.calendar_fields_required" })
      return
    }
    const form = {
      name: name().trim(),
      prompt: prompt().trim(),
      scope: scope(),
      sessionID: sessionTargetID(),
      projectTargets: [...selectedProjectTargets()],
      executionMode: executionMode(),
      recurrence: recurrenceDraft(),
      model: providerID() && modelID() ? { providerID: providerID().trim(), modelID: modelID().trim() } : undefined,
      reasoningEffort: reasoningEffort().trim(),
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
    const authority = captureApiAuthority()
    const owns = () => !disposed && mutationOwner() === owner && isApiAuthorityCurrent(authority)
    setMutationOwner(owner)
    try {
      const target: AutomationTarget =
        form.scope === "session"
          ? { scope: "session", sessionId: form.sessionID! }
          : form.scope === "project"
            ? {
                scope: "project",
                projectIds: await resolveAutomationProjectTargets(form.projectTargets),
              }
            : { scope: "global" }
      if (!owns()) return
      const base = {
        name: form.name,
        target,
        ...(recurrence !== undefined ? { recurrence } : {}),
        executionMode: form.scope === "session" ? ("local" as const) : form.executionMode,
        prompt: form.prompt,
        ...(form.model ? { model: form.model } : {}),
        ...(form.reasoningEffort ? { reasoningEffort: form.reasoningEffort } : {}),
      }
      let preferredID: string
      if (edit) {
        await editAutomation(edit.definition.id, {
          ...base,
          expectedRevisionId: edit.definition.revisionId,
          requestID: edit.requestID,
          model: form.model ?? null,
          reasoningEffort: form.reasoningEffort || null,
        }, authority)
        preferredID = edit.definition.id
      } else {
        const created = await createAutomation({ ...base, recurrence: recurrence!, requestID }, authority)
        preferredID = created.id
      }
      if (!owns()) return
      setCreationRequestID(undefined)
      setEditOwner(null)
      await load(preferredID)
      await loadRuns(preferredID)
      if (form.scope === "project") await loadProjectChoices({ afterSave: true })
      focusAfterRender(() => refs.detailBackButton)
    } catch (cause) {
      if (!owns()) return
      const missingEditTarget = current && cause instanceof ApiError && cause.status === 404 &&
        cause.path === `/global/automations/${encodeURIComponent(current.id)}`
      const messageKey = cause instanceof AutomationWriteUnconfirmedError
        ? current ? "automations.error.edit_unconfirmed" : "automations.error.creation_unconfirmed"
        : missingEditTarget ? "automations.error.edit_target_missing" : "automations.error.save_failed"
      showFormError(automationFailure(cause, messageKey))
    } finally {
      if (mutationOwner() === owner) setMutationOwner(null)
    }
  }

  let runWait: AbortController | undefined
  function stopWaiting() {
    runWait?.abort()
    runWait = undefined
    if (runningAutomationID()) {
      setManualRunRevision((value) => value + 1)
      setMutationOwner(null)
    }
  }
  createEffect(() => {
    captureApiAuthority()
    if (!props.active) untrack(stopWaiting)
    onCleanup(() => untrack(stopWaiting))
  })

  async function performRun(id: string): Promise<void> {
    if (busyAction()) return
    const authority = captureApiAuthority()
    const controller = runWait = new AbortController()
    const owner: AutomationMutationOwner = { kind: "action", id, operation: "run" }
    setMutationOwner(owner)
    setError(null)
    try {
      await runAutomationNow(id, controller.signal)
      if (runWait !== controller || !isApiAuthorityCurrent(authority)) return
      await load(id)
      if (runWait === controller && isApiAuthorityCurrent(authority)) await loadRuns(id)
    } catch (cause) {
      if (runWait !== controller || !isApiAuthorityCurrent(authority)) return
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
      if (runWait === controller) runWait = undefined
      setManualRunRevision((value) => value + 1)
      if (mutationOwner() === owner) setMutationOwner(null)
    }
  }

  async function performStatusChange(current: AutomationView): Promise<void> {
    if (busyAction() || statusNeedsCheck()) return
    const authority = captureApiAuthority()
    const owner: AutomationMutationOwner = { kind: "action", id: current.id, operation: "status" }
    const owns = () => !disposed && mutationOwner() === owner && selectedID() === current.id && isApiAuthorityCurrent(authority)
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
          if (!disposed && selectedID() === current.id && isApiAuthorityCurrent(authority)) {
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

  async function confirmRemoveAutomation(automation: AutomationView): Promise<void> {
    const authority = captureApiAuthority()
    const owns = () => !disposed && props.active && !busyAction() && isApiAuthorityCurrent(authority)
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
        targetSession?.title || t("automations.session_target_unavailable"),
        t("automations.session_target_exact", { session: sessionId }),
        targetSession?.directory,
      ].filter(Boolean)
      message = `${message}\n\n${targetLines.join("\n")}`
    }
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
      if (decision.confirmed && owns()) await removeAutomation(automation, randomUUID(), authority)
    } catch (cause) {
      if (owns()) setError(automationFailure(cause, "automations.error.delete_failed"))
    }
  }

  async function removeAutomation(
    automation: AutomationView,
    requestID: string,
    authority: ApiAuthority,
    previous?: AutomationError,
  ): Promise<void> {
    if (busyAction() || disposed || !isApiAuthorityCurrent(authority)) return
    const { id } = automation
    const removingSelected = selectedID() === id
    const active = document.activeElement
    const removingFocusedRow = active instanceof HTMLElement && Boolean(active.closest(".automation-list-row"))
    const removingFromRetry = active === refs.errorRetryButton
    if (removingFocusedRow) rememberListFocus()
    const owner: AutomationMutationOwner = { kind: "action", id, operation: "delete" }
    const owns = () => !disposed && mutationOwner() === owner && isApiAuthorityCurrent(authority)
    setMutationOwner(owner)
    if (!previous) setError(null)
    try {
      await deleteAutomation(automation, requestID, authority)
      if (!owns()) return
      batch(() => {
        setAutomations((items) => items.filter((item) => item.id !== id))
        if (removingSelected) setSelectedID("")
      })
      await load(undefined, { authority })
      if (owns() && (removingSelected || removingFocusedRow || removingFromRetry)) focusListReturn()
    } catch (cause) {
      if (!owns()) return
      const details = [previous?.details, formatErrorDetails(cause)].filter(Boolean).join("\n\n")
      const name = automationErrorName(cause)
      if (cause instanceof AutomationWriteUnconfirmedError) {
        const problem: AutomationError = {
          messageKey: "automations.error.delete_unconfirmed", details, source: "delete-retry", automationID: id, tone: "warning",
          retry: () => void removeAutomation(automation, requestID, authority, error() ?? undefined),
        }
        setError(problem)
        focusAfterRender(() => refs.errorRetryButton)
      } else if (name === "AutomationRevisionConflictError" || name === "NotFoundError") {
        const problem: AutomationError = {
          messageKey: name === "NotFoundError" ? "automations.error.delete_unavailable" : "automations.error.delete_revision_conflict",
          details, source: "delete-check", tone: "warning",
          retry: () => {
            if (!disposed && isApiAuthorityCurrent(authority)) {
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
  }

  async function loadProjectChoices(options: { afterSave?: boolean; trigger?: HTMLButtonElement } = {}): Promise<void> {
    const previous = projectRead()
    if (options.trigger && previous.status !== "failed") return
    setProjectRefreshRequested(false)
    const issue = projectReadIssue()
    const afterSave = options.afterSave || issue?.afterSave || false
    const sequence = ++projectLoadSequence
    const authority = captureApiAuthority()
    const owns = () => !disposed && sequence === projectLoadSequence && isApiAuthorityCurrent(authority)
    setProjectRead(issue
      ? { ...issue, status: "retrying", afterSave }
      : { status: "reading", projects: previous.projects })
    try {
      const discovery = await loadDiscoveredProjects(authority)
      if (!owns()) return
      const returnFocus = options.trigger?.isConnected && document.activeElement === options.trigger
      setProjectRead({ status: "ready", projects: discovery.projects })
      if (returnFocus) focusAfterRender(() => {
        if (document.activeElement !== document.body) return
        if (showForm() && scope() === "project") return refs.projectSearchInput
        return selected() && !showForm() ? refs.detailBackButton : refs.listSearchInput
      })
    } catch (cause) {
      if (owns()) setProjectRead({ status: "failed", projects: previous.projects, cause, afterSave })
    }
  }

  async function initializeProviders(): Promise<void> {
    const generation = ++providerGeneration
    const authority = captureApiAuthority()
    const details = await loadProviderInfo().then(
      (issues) => issues.map((issue) => issue.message),
      (cause) => [formatErrorDetails(cause)],
    )
    if (disposed || generation !== providerGeneration || !isApiAuthorityCurrent(authority)) return
    setProviderError(details.length ? {
      messageKey: "automations.error.provider_setup_failed",
      details: details.join("\n\n"),
      retry: () => void initializeProviders(),
    } : null)
  }

  async function openRunSession(session: AutomationRunSession): Promise<void> {
    try {
      await props.onOpenSession(session)
      closeConfigDialog()
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return
      setError(automationFailure(cause, "automations.error.session_open_failed"))
    }
  }

  async function refreshScheduledAutomations(request: AutomationRefreshRequest | { kind: "due" }): Promise<void> {
    const preferredID = selectedID()
    const authority = captureApiAuthority()
    await load(preferredID, { background: true, authority })
    const refreshHistory = request.kind === "reconnect" || request.kind === "due" ||
      (request.kind === "execution" && request.automationID === preferredID)
    if (refreshHistory && preferredID && selectedID() === preferredID && isApiAuthorityCurrent(authority)) {
      await loadRuns(preferredID, { skipPending: request.kind === "due" })
    }
  }

  createEffect(() => {
    const state = runState()
    if (state && (state.automationID !== selectedID() || !isApiAuthorityCurrent(state.authority))) retireRunHistory()
  })

  createEffect(() => {
    if (!props.active) setTimeZoneOpen(false)
  })

  const unsubscribeScheduledChanges = subscribeWorkLedgerChanges((event) => {
    if (event.type === "work-ledger.connected") {
      setRequestedRefresh({ kind: "reconnect" })
      setProjectRefreshRequested(true)
      return
    }
    if (event.type !== "work-ledger.changed") return
    const executionChanged = event.sourceType === "automation.execution.changed"
    if (executionChanged || event.sourceType === "automation.definition.changed" ||
      (event.titleChanged && automations().some(({ target }) => target.scope === "session" && target.sessionId === event.sessionID))) {
      const automationID = event.automationID
      setRequestedRefresh((current) => {
        if (current?.kind === "reconnect") return current
        if (executionChanged && automationID && automationID === selectedID()) return { kind: "execution", automationID }
        return current ?? { kind: "definition" }
      })
    }
    if (event.sourceType === "project.updated") {
      setProjectRefreshRequested(true)
    }
  })
  createEffect(() => {
    const request = requestedRefresh()
    if (!props.active || !request || loading() || busyAction()) return
    setRequestedRefresh(undefined)
    untrack(() => void refreshScheduledAutomations(request))
  })
  createEffect(() => {
    if (!props.active || !projectRefreshRequested() || busyAction()) return
    const status = projectRead().status
    if (status === "reading" || status === "retrying") return
    untrack(() => void loadProjectChoices())
  })

  createEffect(() => {
    if (dueRefreshTimer) clearTimeout(dueRefreshTimer)
    dueRefreshTimer = undefined
    if (!props.active) return
    const dueTimes = automations()
      .filter((automation) => automation.status === "active" || automation.pendingState === "retry_wait")
      .map((automation) => automation.nextRun)
      .filter((instant): instant is number => instant !== null)
    const manualRunPending = Boolean(runningAutomationID())
    const running = manualRunPending || automations().some((item) => item.pendingState === "running")
    if ((!dueTimes.length && !running) || loading() || saving() ||
      (busyAction() && !manualRunPending) || showForm()) return
    const nextRun = Math.min(...dueTimes)
    const now = Date.now()
    const delay = !running && nextRun > now
      ? nextRun - now + DUE_REFRESH_GRACE_MS : DUE_REFRESH_RETRY_MS
    dueRefreshTimer = setTimeout(
      () => {
        dueRefreshTimer = undefined
        void refreshScheduledAutomations({ kind: "due" })
      },
      Math.min(delay, MAX_BROWSER_TIMER_DELAY_MS),
    )
  })

  onMount(() => {
    void load()
    void loadProjectChoices()
    void initializeProviders()
  })
  onCleanup(() => {
    disposed = true
    unsubscribeScheduledChanges()
    projectLoadSequence += 1
    if (dueRefreshTimer) clearTimeout(dueRefreshTimer)
    listRequest?.abort()
    runRequest?.abort()
  })

  const editField = <T>(set: (value: T) => void) => (value: T) => {
    setError(null)
    set(value)
  }
  const edit = {
    name: editField(setName),
    prompt: editField(setPrompt),
    executionMode: editField(setExecutionMode),
    time: editField(setTime),
    timeZone: editField(setTimeZone),
    startDate: editField(setStartDate),
    weekday: editField(setWeekday),
    advancedRule: editField(setAdvancedRule),
    reasoningEffort: editField(setReasoningEffort),
  }

  return {
    refs, loading, saving, busyAction, runningAutomationID, hasUnconfirmedRun, showForm, creating, displayedError,
    initialLoadError, feedbackRetryPending, statusNeedsCheck, deletionNeedsRetry, listActionDisabled,
    automationsByID, selectedID, selected, selectedRunState, filteredAutomations, filtersActive, search,
    setSearch, filter, setFilter, scopeFilter, setScopeFilter, clearFilters, targetLabel, runProjectLabel,
    deletionLabel, loadRuns, selectAutomation, beginCreate, beginSuggestion, returnToList, beginEdit, cancelForm,
    submitForm, stopWaiting, performRun, performStatusChange, confirmRemoveAutomation, openRunSession, scope,
    selectScope, sessionTargetID, sessionTargetTitle, missingOpenedSession, projectRead, projectsByID,
    projectReadIssue, projectSearchIncomplete, projectSearch, setProjectSearch, projectChoices,
    selectedProjectTargets, visibleProjects, applyProjectSelection, loadProjectChoices, name, prompt,
    executionMode, preset, selectRecurrencePreset, time, startDate, weekday, advancedRule, timeZone, timeZoneOpen,
    setTimeZoneOpen, timeZoneOptions, modelOptions, selectedModelOption, selectModel, reasoningEffort, edit,
  }
}
