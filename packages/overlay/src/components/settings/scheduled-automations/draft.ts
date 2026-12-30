import { createMemo, createResource, createSignal } from "solid-js"
import { apiJson } from "../../../services/api"
import { appStore } from "../../../store/app"
import { activeSessionID, rootTaskSessionID } from "../../../store/board"
import {
  automationRecurrenceDefaults,
  automationRecurrenceUpdate,
  buildAutomationRecurrence,
  browserTimeZone,
  parseAutomationRecurrence,
  type AutomationRecurrenceInput,
  type AutomationRecurrencePreset,
  type AutomationWeekday,
} from "../../../services/automation-recurrence"
import type { AutomationExecutionMode, AutomationScope, AutomationView } from "../../../services/automations"
import {
  applyVisibleAutomationProjectSelection,
  projectTargetKey,
  type AutomationProjectTarget,
} from "../../../services/automation-project-targets"
import { connectedModelOptions } from "../../../services/llm"
import { t } from "../../../utils/i18n"
import { matchesSearchTerms } from "../../../services/text-search"
import {
  type AutomationError,
  type AutomationModelOption,
  type AutomationProjectOption,
  type AutomationProjectRead,
  projectChoiceLabel,
  projectChoiceDirectory,
  type AutomationSuggestion,
  automationFailure,
} from "./model"

export interface AutomationEditDraftSnapshot {
  name: string
  prompt: string
  scope: AutomationScope
  sessionID: string
  projectTargets: readonly AutomationProjectTarget[]
  executionMode: AutomationExecutionMode
  recurrence: AutomationRecurrenceInput
  model?: { providerID: string; modelID: string }
  reasoningEffort: string
}

export function canonicalAutomationDraft(draft: AutomationEditDraftSnapshot): AutomationEditDraftSnapshot {
  return {
    ...draft,
    sessionID: draft.scope === "session" ? draft.sessionID.trim() : "",
    projectTargets: draft.scope === "project" ? draft.projectTargets : [],
    executionMode: draft.scope === "project" ? draft.executionMode : "local",
  }
}

function sameAutomationProjectTargets(
  savedProjectIDs: readonly string[],
  draftTargets: readonly AutomationProjectTarget[],
): boolean {
  if (savedProjectIDs.length !== draftTargets.length) return false
  const savedKeys = new Set(savedProjectIDs.map((projectID) => projectTargetKey({ kind: "project", projectID })))
  if (savedKeys.size !== draftTargets.length) return false
  return draftTargets.every((target) => savedKeys.has(projectTargetKey(target)))
}

function isAutomationRecurrenceDirty(existing: string, draft: AutomationRecurrenceInput): boolean {
  try {
    return automationRecurrenceUpdate(existing, draft) !== undefined
  } catch {
    const previous = parseAutomationRecurrence(existing)
    if (previous.preset !== draft.preset) return true
    if (draft.preset === "custom") return (draft.customRule?.trim() ?? "") !== previous.customRule
    return (
      previous.startDate !== draft.startDate ||
      previous.time !== draft.time ||
      previous.timeZone !== draft.timeZone ||
      (draft.preset === "weekly" && previous.weekday !== draft.weekday)
    )
  }
}

function isAutomationDraftDirty(
  baseline: AutomationEditDraftSnapshot,
  draft: AutomationEditDraftSnapshot,
): boolean {
  if (draft.name.trim() !== baseline.name.trim()) return true
  if (draft.prompt.trim() !== baseline.prompt.trim()) return true
  if (draft.scope !== baseline.scope) return true
  if (draft.scope === "session" && draft.sessionID.trim() !== baseline.sessionID.trim()) return true
  if (draft.scope === "project") {
    const baselineKeys = new Set(baseline.projectTargets.map(projectTargetKey))
    if (baselineKeys.size !== draft.projectTargets.length) return true
    if (!draft.projectTargets.every((target) => baselineKeys.has(projectTargetKey(target)))) return true
  }
  if (draft.executionMode !== baseline.executionMode) return true
  if ((draft.model?.providerID.trim() ?? "") !== (baseline.model?.providerID.trim() ?? "")) return true
  if ((draft.model?.modelID.trim() ?? "") !== (baseline.model?.modelID.trim() ?? "")) return true
  if (draft.reasoningEffort.trim() !== baseline.reasoningEffort.trim()) return true
  if (draft.recurrence.preset !== baseline.recurrence.preset) return true
  if (draft.recurrence.preset === "custom") {
    return (draft.recurrence.customRule?.trim() ?? "") !== (baseline.recurrence.customRule?.trim() ?? "")
  }
  return (
    draft.recurrence.startDate !== baseline.recurrence.startDate ||
    draft.recurrence.time !== baseline.recurrence.time ||
    draft.recurrence.timeZone !== baseline.recurrence.timeZone ||
    (draft.recurrence.preset === "weekly" && draft.recurrence.weekday !== baseline.recurrence.weekday)
  )
}

export function isAutomationEditDirty(
  definition: Pick<
    AutomationView,
    "name" | "prompt" | "target" | "executionMode" | "recurrence" | "model" | "reasoningEffort"
  >,
  draft: AutomationEditDraftSnapshot,
): boolean {
  if (draft.name.trim() !== definition.name.trim()) return true
  if (draft.prompt.trim() !== definition.prompt.trim()) return true
  if (draft.scope !== definition.target.scope) return true
  if (draft.scope === "session") {
    const savedSessionID = definition.target.scope === "session" ? definition.target.sessionId.trim() : ""
    if (draft.sessionID.trim() !== savedSessionID) return true
  } else if (draft.scope === "project") {
    const savedProjectIDs = definition.target.scope === "project" ? definition.target.projectIds : []
    if (!sameAutomationProjectTargets(savedProjectIDs, draft.projectTargets)) return true
  }
  const mode = definition.target.scope === "project" ? definition.executionMode ?? "local" : "local"
  if (canonicalAutomationDraft(draft).executionMode !== mode) return true
  if ((draft.model?.providerID.trim() ?? "") !== (definition.model?.providerID.trim() ?? "")) return true
  if ((draft.model?.modelID.trim() ?? "") !== (definition.model?.modelID.trim() ?? "")) return true
  if (draft.reasoningEffort.trim() !== (definition.reasoningEffort?.trim() ?? "")) return true
  return isAutomationRecurrenceDirty(definition.recurrence, draft.recurrence)
}

export type AutomationDraftValidationBlocker =
  | "name"
  | "prompt"
  | "session"
  | "projects"
  | "calendarFields"
  | "advancedRule"

export function automationDraftValidationBlockers(input: Readonly<{
  name: string
  prompt: string
  scope: AutomationScope
  sessionTargetID: string
  selectedProjectCount: number
  preset: AutomationRecurrencePreset
  advancedRule: string
  calendarFieldsComplete?: boolean
}>): AutomationDraftValidationBlocker[] {
  const blockers: AutomationDraftValidationBlocker[] = []
  if (!input.name.trim()) blockers.push("name")
  if (!input.prompt.trim()) blockers.push("prompt")
  if (input.scope === "session" && !input.sessionTargetID.trim()) blockers.push("session")
  if (input.scope === "project" && input.selectedProjectCount === 0) blockers.push("projects")
  if (input.preset !== "custom" && input.calendarFieldsComplete === false) blockers.push("calendarFields")
  if (input.preset === "custom" && !input.advancedRule.trim()) blockers.push("advancedRule")
  return blockers
}

export function shouldShowAutomationBlocker(input: Readonly<{
  creating: boolean
  touchedName: boolean
  touchedPrompt: boolean
  touchedAdvancedRule: boolean
  name: string
  prompt: string
  calendarComplete: boolean
  formDirty: boolean
}>): boolean {
  if (!input.creating) return true
  return (
    input.touchedName ||
    input.touchedPrompt ||
    input.touchedAdvancedRule ||
    input.name.length > 0 ||
    input.prompt.length > 0 ||
    !input.calendarComplete ||
    input.formDirty
  )
}

/**
 * Give each validation blocker a single visible owner: when the active blocker
 * is already rendered inline beneath its own field, suppress the duplicate top
 * form summary banner.
 */
export function selectAutomationFormSummaryBlocker(input: Readonly<{
  blockers: readonly AutomationDraftValidationBlocker[]
  inlineShown: ReadonlySet<AutomationDraftValidationBlocker>
  showBlocker: boolean
}>): AutomationDraftValidationBlocker | undefined {
  if (!input.showBlocker) return undefined
  const first = input.blockers[0]
  if (!first || input.inlineShown.has(first)) return undefined
  return first
}

export function canSubmitAutomationDraft(input: Readonly<{
  busy: boolean
  name: string
  prompt: string
  scope: AutomationScope
  sessionTargetID: string
  selectedProjectCount: number
  preset: AutomationRecurrencePreset
  advancedRule: string
  calendarFieldsComplete?: boolean
  dirty?: boolean
}>): boolean {
  if (input.dirty === false || input.busy) return false
  return automationDraftValidationBlockers(input).length === 0
}

export function createAutomationDraft(options: {
  projects: () => NonNullable<AutomationProjectRead["projects"]>
  calendarFieldsComplete: () => boolean
  setError: (error: AutomationError | null) => void
}) {
  const { projects, calendarFieldsComplete, setError } = options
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
  const [createBaseline, setCreateBaseline] = createSignal<AutomationEditDraftSnapshot | null>(null)

  const [globalProviderIDs] = createResource(
    () => scope() === "global",
    async (isGlobal) => {
      if (!isGlobal) return null
      try {
        const cfg = await apiJson<{ provider?: Record<string, unknown> }>("/global/config")
        return new Set(Object.keys(cfg?.provider ?? {}))
      } catch {
        return null
      }
    },
  )

  const scopedConnectedModelOptions = createMemo(() => {
    const all = connectedModelOptions()
    if (scope() !== "global") return all
    const projectProviders = appStore.config?.provider
    const globalSet = globalProviderIDs()
    if (!projectProviders || !globalSet) return all
    return all.filter((option) => !Object.hasOwn(projectProviders, option.providerID) || globalSet.has(option.providerID))
  })

  const modelOptions = createMemo<AutomationModelOption[]>(() => {
    const available = scopedConnectedModelOptions()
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
    setExecutionMode(automation?.target.scope === "project" ? automation.executionMode ?? "local" : "local")
    setPreset(recurrence?.preset ?? "daily")
    setAdvancedRule({ text: recurrence?.customRule ?? "", authored: recurrence?.preset === "custom" })
    setTime(recurrence?.time ?? "09:00")
    setTimeZone(zone)
    setStartDate(calendar.startDate)
    setWeekday(calendar.weekday)
    setProviderID(automation?.model?.providerID ?? "")
    setModelID(automation?.model?.modelID ?? "")
    setReasoningEffort(automation?.reasoningEffort ?? "")
    setCreateBaseline(automation ? null : snapshot(""))
    setError(null)
  }

  function selectScope(nextScope: AutomationScope): void {
    setError(null)
    if (nextScope === "session" && scope() !== "session") {
      setDraftSessionID(activeSessionID() || rootTaskSessionID())
    }
    setScope(nextScope)
    if (nextScope === "global" && providerID() && modelID()) {
      const allowed = scopedConnectedModelOptions().some(
        (option) => option.providerID === providerID() && option.modelID === modelID(),
      )
      if (!allowed) {
        setProviderID("")
        setModelID("")
        setReasoningEffort("")
      }
    }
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

  function selectModel(option: AutomationModelOption | null): void {
    setError(null)
    const next = option ?? modelOptions()[0]
    const changed = next.providerID !== providerID() || next.modelID !== modelID()
    setProviderID(next.providerID)
    setModelID(next.modelID)
    if (changed && !next.variants.includes(reasoningEffort())) setReasoningEffort("")
  }

  function applySuggestion(suggestion: AutomationSuggestion) {
    resetForm()
    setName(suggestion.name)
    setPrompt(suggestion.prompt)
    setPreset(suggestion.preset)
    if (suggestion.weekday) setWeekday(suggestion.weekday)
    setTime(suggestion.time)
    setCreateBaseline(snapshot(""))
  }

  function isCreateDraftDirty(sessionID: string): boolean {
    const baseline = createBaseline()
    if (!baseline) return false
    return isAutomationDraftDirty(baseline, snapshot(sessionID))
  }

  function snapshot(sessionID: string) {
    return canonicalAutomationDraft({
      name: name().trim(),
      prompt: prompt().trim(),
      scope: scope(),
      sessionID,
      projectTargets: [...selectedProjectTargets()],
      executionMode: executionMode(),
      recurrence: recurrenceDraft(),
      model: providerID() && modelID() ? { providerID: providerID().trim(), modelID: modelID().trim() } : undefined,
      reasoningEffort: reasoningEffort().trim(),
    })
  }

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
    draftSessionID, snapshot, resetForm, applySuggestion, isCreateDraftDirty,
    fields: {
      scope, selectScope, projectSearch, setProjectSearch, projectChoices, selectedProjectTargets,
      visibleProjects, applyProjectSelection, name, prompt, executionMode, preset, selectRecurrencePreset,
      time, startDate, weekday, advancedRule, timeZone, timeZoneOpen, setTimeZoneOpen, modelOptions,
      selectedModelOption, selectModel, reasoningEffort, edit,
    },
  }
}
