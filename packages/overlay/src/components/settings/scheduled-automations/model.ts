import { reasoningEffortLabel } from "../../../services/reasoning-effort"
import type { Accessor, Setter } from "solid-js"
import type { ApiAuthority } from "../../../services/api"
import { formatErrorDetails } from "../../../utils/error-details"
import type {
  AutomationRecurrencePreset,
  AutomationWeekday,
  ParsedAutomationRecurrence,
  AutomationTimeZoneOption,
} from "../../../services/automation-recurrence"
import {
  automationErrorName,
  type AutomationExecutionMode,
  type AutomationFireView,
  type AutomationScope,
  type AutomationRunSession,
  type AutomationRunView,
  type AutomationView,
} from "../../../services/automations"
import type { AutomationProjectTarget } from "../../../services/automation-project-targets"
import type { DiscoveredProject } from "../../../services/workspace"
import type { ConnectedModelOption } from "../../../services/llm"
import type { ProviderLoadIssue } from "../../../store/app"
import { localeTag, t } from "../../../utils/i18n"
import type { DisambiguatedTitleParts } from "../../../utils/task-display-title"
import { projectLedgerDisplayName } from "../../../utils/project-directory"
import type { BadgeTone } from "../../ui/Badge"

export type SelectOption<T extends string> = { value: T; label: string }
export type AutomationError = {
  messageKey: string
  messageParams?: Record<string, string>
  details?: string
  retry?: () => void
  openProviders?: () => void
  source?: "list-load" | "status-check" | "delete-check" | "delete-retry"
  automationID?: string
  tone?: "warning"
}

/**
 * Separate catalog-wide provider load failures (or degraded states with zero
 * usable models) from per-provider warnings emitted alongside an otherwise
 * usable model catalog (`resource === "provider"` with at least one model).
 */
export function classifyAutomationProviderLoad(
  input:
    | { ok: true; issues: readonly ProviderLoadIssue[]; availableModelCount?: number }
    | { ok: false; cause: unknown },
): Pick<AutomationError, "messageKey" | "messageParams" | "details" | "tone"> | null {
  if ("cause" in input) {
    return {
      messageKey: "automations.error.provider_setup_failed",
      details: formatErrorDetails(input.cause),
    }
  }
  if (input.issues.length === 0) return null
  const details = input.issues.map((issue) => issue.message).join("\n\n")
  const hasCatalogFailure = input.issues.some(
    (issue) => issue.resource !== "provider" || issue.phase === "catalog.read",
  )
  const hasUsableModels = input.availableModelCount === undefined || input.availableModelCount > 0
  if (hasCatalogFailure || !hasUsableModels) {
    return {
      messageKey: "automations.error.provider_setup_failed",
      details,
    }
  }
  const providerNames = Array.from(
    new Set(
      input.issues
        .map((issue) => issue.providerID?.trim())
        .filter((name): name is string => Boolean(name)),
    ),
  ).sort((left, right) => left.localeCompare(right))
  if (providerNames.length > 0) {
    return {
      messageKey: "automations.error.provider_partial_warning_named",
      messageParams: { providers: providerNames.join(", ") },
      details,
      tone: "warning",
    }
  }
  return {
    messageKey: "automations.error.provider_partial_warning",
    details,
    tone: "warning",
  }
}
export type AutomationModelOption = ConnectedModelOption & { defaultModel?: boolean; retained?: boolean }
export type AutomationFilter = "all" | "active" | "paused"
export type AutomationScopeFilter = "all" | AutomationScope

export type AutomationProjectOption = { key: string; target: AutomationProjectTarget; project?: DiscoveredProject }
export type AutomationProjectRead =
  | { status: "reading"; projects?: DiscoveredProject[] }
  | { status: "ready"; projects: DiscoveredProject[] }
  | { status: "failed" | "retrying"; projects?: DiscoveredProject[]; cause: unknown; afterSave: boolean }

export function projectChoiceLabel(option: AutomationProjectOption): string {
  return option.project ? projectOptionLabel(option.project)
    : option.target.kind === "project" ? option.target.projectID : option.target.directory
}

export function projectChoiceDirectory(option: AutomationProjectOption): string | undefined {
  return option.project?.directory ?? (option.target.kind === "directory" ? option.target.directory : undefined)
}
export type AutomationMutationOwner =
  | { kind: "save"; id: string }
  | { kind: "action"; id: string; operation: "run" | "status" | "delete" }
export type AutomationDeleteOrigin = "list" | "detail"

/** Choose the surviving row to focus after deleting an automation: next surviving row,
 *  else previous surviving row, else the first remaining row, else undefined when empty. */
export function resolvePostDeleteFocusAutomationID(
  visibleIDsBeforeDelete: readonly string[],
  deletedID: string,
  remainingVisibleIDs: readonly string[],
): string | undefined {
  if (remainingVisibleIDs.length === 0) return undefined
  const remaining = new Set(remainingVisibleIDs)
  const deletedIndex = visibleIDsBeforeDelete.indexOf(deletedID)
  if (deletedIndex >= 0) {
    for (let index = deletedIndex + 1; index < visibleIDsBeforeDelete.length; index++) {
      const candidate = visibleIDsBeforeDelete[index]!
      if (remaining.has(candidate)) return candidate
    }
    for (let index = deletedIndex - 1; index >= 0; index--) {
      const candidate = visibleIDsBeforeDelete[index]!
      if (remaining.has(candidate)) return candidate
    }
  }
  return remainingVisibleIDs[0]
}
export type AutomationRunState = {
  automationID: string
  authority: ApiAuthority
  pending: boolean
  fires?: AutomationFireView[]
  items?: AutomationRunView[]
  error?: AutomationError
}

type AutomationHistoryRow = {
  fire: AutomationFireView
  target?: AutomationFireView["runs"][number]
  run?: AutomationRunView
}

export function automationHistoryRows(
  fires: readonly AutomationFireView[],
  runsByID: ReadonlyMap<string, AutomationRunView>,
) {
  const rows = new Map<string, AutomationHistoryRow>()
  for (const fire of fires) {
    // A pristine future schedule is not an execution. A failed attempt with no targets is.
    if (fire.state === "scheduled") continue
    // Keep single-target history compact. Multi-target fires get one aggregate heading.
    if (fire.runs.length !== 1) rows.set(`fire:${fire.fireId}`, { fire })
    for (const target of fire.runs) {
      // Membership and outcomes come from the Fire. Enrich only its own target with Session details.
      const receipt = runsByID.get(target.id)
      const run = receipt?.fireId === fire.fireId && receipt.automationId === fire.automationId &&
        (!receipt.session || receipt.session.id === target.sessionId) ? receipt : undefined
      rows.set(`run:${target.id}`, { fire, target, run })
    }
  }
  return rows
}

export type { AutomationRefreshRequest } from "../../../services/automation-refresh"

type BasicAutomationRecurrence = Exclude<AutomationRecurrencePreset, "custom">

export interface AutomationSuggestion {
  icon: "notifications" | "file-document" | "inspect"
  name: string
  description: string
  preset: BasicAutomationRecurrence
  weekday?: AutomationWeekday
  time: string
  prompt: string
}

export interface ScheduledAutomationsPanelProps {
  active: boolean
  registerAuthor: (retain: Accessor<boolean>) => () => void
  onOpenSession: (session: AutomationRunSession) => void | Promise<void>
}

export interface ScheduledAutomationsController {
  refs: {
    listElement?: HTMLElement
    listSearchInput?: HTMLInputElement
    createButton?: HTMLButtonElement
    detailBackButton?: HTMLButtonElement
    detailEditButton?: HTMLButtonElement
    detailStatusButton?: HTMLButtonElement
    formNameInput?: HTMLInputElement
    projectSearchInput?: HTMLInputElement
    isStartDateComplete?: () => boolean
    isTimeComplete?: () => boolean
    errorFeedbackElement?: HTMLDivElement
    errorRetryButton?: HTMLButtonElement
  }
  loading: Accessor<boolean>
  saving: Accessor<boolean>
  busyAction: Accessor<string>
  runningAutomationID: Accessor<string>
  hasUnconfirmedRun: (id: string) => boolean
  showForm: Accessor<boolean>
  creating: Accessor<boolean>
  editDirty: Accessor<boolean>
  formDirty: Accessor<boolean>
  displayedError: Accessor<AutomationError | null>
  initialLoadError: Accessor<AutomationError | null>
  feedbackRetryPending: Accessor<boolean>
  statusNeedsCheck: Accessor<boolean>
  deletionNeedsRetry: (id: string) => boolean
  listActionDisabled: (id: string) => boolean

  automationsByID: Accessor<ReadonlyMap<string, AutomationView>>
  selectedID: Accessor<string>
  selected: Accessor<AutomationView | null>
  selectedRunState: Accessor<AutomationRunState | undefined>
  filteredAutomations: Accessor<AutomationView[]>
  filtersActive: Accessor<boolean>
  search: Accessor<string>
  setSearch: Setter<string>
  filter: Accessor<AutomationFilter>
  setFilter: Setter<AutomationFilter>
  scopeFilter: Accessor<AutomationScopeFilter>
  setScopeFilter: Setter<AutomationScopeFilter>
  clearFilters: () => void
  displayName: (automation: AutomationView) => string
  displayNameParts: (automation: AutomationView) => DisambiguatedTitleParts
  targetLabel: (automation: AutomationView) => string
  runProjectLabel: (run: AutomationRunView) => string | undefined
  deletionLabel: (automation: AutomationView) => string
  loadRuns: (id: string, options?: { skipPending?: boolean; refreshSummary?: boolean }) => Promise<void>
  selectAutomation: (id: string) => void
  beginCreate: () => void
  beginSuggestion: (suggestion: AutomationSuggestion) => void
  returnToList: (returnFocusID?: string) => void
  beginEdit: () => void
  cancelForm: (destination?: "cancel" | "list") => void
  submitForm: (event: SubmitEvent) => Promise<void>
  stopWaiting: () => void
  performRun: (current: AutomationView) => Promise<void>
  performStatusChange: (current: AutomationView) => Promise<void>
  confirmRemoveAutomation: (automation: AutomationView, origin?: AutomationDeleteOrigin) => Promise<void>
  openRunSession: (session: AutomationRunSession) => Promise<void>

  scope: Accessor<AutomationScope>
  selectScope: (scope: AutomationScope) => void
  sessionTargetID: Accessor<string>
  sessionTargetTitle: Accessor<string | undefined>
  missingOpenedSession: Accessor<boolean>
  projectRead: Accessor<AutomationProjectRead>
  projectsByID: Accessor<ReadonlyMap<string, { name: string; directory: string }>>
  projectReadIssue: Accessor<Extract<AutomationProjectRead, { cause: unknown }> | undefined>
  projectSearchIncomplete: Accessor<boolean>
  projectSearch: Accessor<string>
  setProjectSearch: Setter<string>
  projectChoices: Accessor<AutomationProjectOption[]>
  selectedProjectTargets: Accessor<AutomationProjectTarget[]>
  visibleProjects: Accessor<AutomationProjectOption[]>
  applyProjectSelection: (keys: Set<string>) => void
  loadProjectChoices: (options?: { trigger?: HTMLButtonElement }) => Promise<void>

  name: Accessor<string>
  prompt: Accessor<string>
  executionMode: Accessor<AutomationExecutionMode>
  preset: Accessor<AutomationRecurrencePreset>
  selectRecurrencePreset: (preset: AutomationRecurrencePreset) => void
  time: Accessor<string>
  startDate: Accessor<string>
  weekday: Accessor<AutomationWeekday>
  advancedRule: Accessor<{ text: string; authored: boolean }>
  timeZone: Accessor<string>
  timeZoneOpen: Accessor<boolean>
  setTimeZoneOpen: Setter<boolean>
  timeZoneOptions: Accessor<AutomationTimeZoneOption[]>
  modelOptions: Accessor<AutomationModelOption[]>
  selectedModelOption: Accessor<AutomationModelOption>
  selectModel: (option: AutomationModelOption | null) => void
  reasoningEffort: Accessor<string>
  edit: {
    name: (value: string) => void
    prompt: (value: string) => void
    executionMode: (value: AutomationExecutionMode) => void
    time: (value: string) => void
    timeZone: (value: string) => void
    startDate: (value: string) => void
    weekday: (value: AutomationWeekday) => void
    advancedRule: (value: { text: string; authored: boolean }) => void
    reasoningEffort: (value: string) => void
  }
}

export function automationSuggestions(): AutomationSuggestion[] {
  return [
    {
      icon: "notifications",
      name: t("automations.suggestion.daily_brief.name"),
      description: t("automations.suggestion.daily_brief.description"),
      preset: "weekdays",
      time: "08:00",
      prompt: t("automations.suggestion.daily_brief.prompt"),
    },
    {
      icon: "file-document",
      name: t("automations.suggestion.weekly_review.name"),
      description: t("automations.suggestion.weekly_review.description"),
      preset: "weekly",
      weekday: "FR",
      time: "16:00",
      prompt: t("automations.suggestion.weekly_review.prompt"),
    },
    {
      icon: "inspect",
      name: t("automations.suggestion.follow_up.name"),
      description: t("automations.suggestion.follow_up.description"),
      preset: "weekdays",
      time: "09:00",
      prompt: t("automations.suggestion.follow_up.prompt"),
    },
  ]
}

export function scopeOptions(): SelectOption<AutomationScope>[] {
  return [
    { value: "session", label: t("automations.scope.session") },
    { value: "project", label: t("automations.scope.project") },
    { value: "global", label: t("automations.scope.global") },
  ]
}

export function executionOptions(): SelectOption<AutomationExecutionMode>[] {
  return [
    { value: "local", label: t("automations.execution.local") },
    { value: "worktree", label: t("automations.execution.worktree") },
  ]
}

export function recurrenceOptions(): SelectOption<AutomationRecurrencePreset>[] {
  return [
    { value: "daily", label: t("automations.recurrence.daily") },
    { value: "weekdays", label: t("automations.recurrence.weekdays") },
    { value: "weekly", label: t("automations.recurrence.weekly") },
    { value: "custom", label: t("automations.recurrence.custom") },
  ]
}

export function reasoningLabel(value: string): string {
  return reasoningEffortLabel(value, { defaultLabel: t("automations.reasoning_default") })
}

export function projectOptionLabel(project: DiscoveredProject): string {
  return projectLedgerDisplayName({
    directory: project.directory,
    customName: project.name,
    unknownName: t("task.project.unknown"),
    implicitProjectName: t("work_ledger.implicit_project_row"),
  })
}

export function selectOption<T extends string>(options: SelectOption<T>[], value: T): SelectOption<T> {
  return options.find((option) => option.value === value) ?? options[0]
}

export function formatTimestamp(value: number | null, timeStyle: "short" | "medium" = "short"): string {
  if (!value) return t("automations.never")
  const formatter = new Intl.DateTimeFormat(localeTag(), {
    dateStyle: "medium",
    timeStyle,
  })
  return t("automations.timestamp_with_zone", {
    value: formatter.format(new Date(value)),
    timeZone: formatter.resolvedOptions().timeZone,
  })
}

export function automationTiming({ nextRun, pendingState, status }: AutomationView, summary = false): string {
  const paused = status === "paused"
  if (pendingState) {
    const current = pendingState === "retry_wait" && nextRun !== null
      ? t("automations.retry_at", { value: formatTimestamp(nextRun, "medium") })
      : t(`automations.outcome.${pendingState}`)
    return summary && paused ? t("automations.paused_with_run", { value: current }) : current
  }
  if (paused) return t("automations.automatic_paused")
  if (nextRun === null) return t("automations.no_upcoming_runs")
  const value = formatTimestamp(nextRun, nextRun % 60_000 !== 0 ? "medium" : "short")
  return summary ? t("automations.next_run", { value }) : value
}

export function recurrenceTiming(preset: BasicAutomationRecurrence, clock: string, weekday?: AutomationWeekday): string {
  const schedule =
    preset === "weekly"
      ? `${t("automations.recurrence.weekly")} (${t(`automations.weekday.${weekday}`)})`
      : t(`automations.recurrence.${preset}`)
  const [hour, minute] = clock.split(":").map(Number)
  // Format the rule's wall clock as a local-language clock, without converting its zone.
  const time = new Intl.DateTimeFormat(localeTag(), { hour: "numeric", minute: "2-digit", timeZone: "UTC" })
    .format(Date.UTC(2000, 0, 1, hour, minute))
  return t("automations.recurrence.timing", { schedule, time })
}

export function recurrenceSummary(parsed: ParsedAutomationRecurrence): string {
  if (parsed.preset === "custom") return t("automations.recurrence.advanced_summary")
  const timing = recurrenceTiming(parsed.preset, parsed.time, parsed.weekday)
  return t("automations.recurrence.summary", { timing, timeZone: parsed.timeZone })
}

export function statusTone(status: AutomationView["status"]): BadgeTone {
  return status === "active" ? "ok" : "neutral"
}

export function outcomeTone(outcome: AutomationFireView["state"]): BadgeTone {
  if (outcome === "succeeded") return "ok"
  if (outcome === "failed") return "bad"
  if (outcome === "partial") return "warn"
  if (outcome === "disposition") return "neutral"
  return "accent"
}

export function historyOutcome({ fire, target }: AutomationHistoryRow): { tone: BadgeTone; label: string } {
  switch (target?.disposition) {
    case "superseded":
      return { tone: "neutral", label: t("automations.outcome.stopped") }
    case "target_deleted":
      return { tone: "warn", label: t("automations.disposition.target_deleted") }
    case "target_archived":
      return { tone: "warn", label: t("space.badge.archived") }
  }
  const state = target ? target.outcome : fire.state
  const label = state === "partial" ? t("memory.rollout_outcome.partial")
    : state === "scheduled" ? t("automations.origin.scheduled") : t(`automations.outcome.${state}`)
  return { tone: outcomeTone(state), label }
}

export function automationFailure(error: unknown, operationKey: string): AutomationError {
  const name = automationErrorName(error)
  let messageKey = operationKey
  switch (name) {
    case "AutomationRevisionConflictError":
      messageKey = "automations.error.revision_conflict"
      break
    case "AutomationCreationConflictError":
      messageKey = "automations.error.creation_conflict"
      break
    case "AutomationCreationUnavailableError":
      messageKey = "automations.error.creation_unavailable"
      break
    case "AutomationUpdateConflictError":
      messageKey = "automations.error.edit_request_conflict"
      break
    case "AutomationUpdateUnavailableError":
      messageKey = "automations.error.edit_request_unavailable"
      break
    case "InvalidAutomationRecurrenceError":
      messageKey = "automations.error.recurrence_invalid"
      break
    case "WorktreeNotGitError":
      messageKey = "tool.worktree_not_git"
      break
  }
  return { messageKey, details: formatErrorDetails(error) }
}

export const modelOptionLabel = (option: AutomationModelOption): string =>
  option.defaultModel
    ? option.modelLabel
    : option.retained
      ? `${option.modelLabel} · ${t("automations.saved_value")}`
      : `${option.providerLabel} · ${option.modelLabel}`

/**
 * Resolve a saved automation's model pair through the same option projection as
 * the editor so details and editing stay consistent across connected and
 * retained models.
 */
export function resolveAutomationModelDisplay(
  model: AutomationView["model"] | undefined,
  scope: AutomationScope,
  available: readonly ConnectedModelOption[],
): { primary: string; secondary?: string } {
  if (!model) {
    return {
      primary: t(scope === "global" ? "automations.model_global_default" : "automations.model_default"),
    }
  }
  const key = `${model.providerID}/${model.modelID}`
  const matched = available.find(
    (option) => option.providerID === model.providerID && option.modelID === model.modelID,
  )
  if (matched) {
    const primary = modelOptionLabel(matched)
    return { primary, secondary: primary !== key ? key : undefined }
  }
  return {
    primary: modelOptionLabel({
      value: key,
      providerID: model.providerID,
      providerLabel: model.providerID,
      modelID: model.modelID,
      modelLabel: key,
      variants: [],
      retained: true,
    }),
  }
}
