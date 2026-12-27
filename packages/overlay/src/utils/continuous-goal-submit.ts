import type { ContinuousGoal } from "../services/continuous-goal"

export type ContinuousGoalBudgetErrorKey =
  | "continuous_goal.validation.keep_budget"
  | "continuous_goal.validation.budget"
  | "continuous_goal.validation.remaining"

export interface ContinuousGoalSubmitState {
  mode: "details" | "create" | "complete" | "about" | null
  editing?: Pick<ContinuousGoal, "status" | "tokenBudget" | "turnBudget"> & {
    tokensUsed?: number
    turnsAccepted?: number
  }
  objective: string
  tokens: string
  turns: string
  reason: string
  resume: boolean
}

function savedBudgetText(value: number | undefined): string {
  return value === undefined ? "" : String(value)
}

/**
 * Resolves the goal record passed to budget metrics and input locks.
 * Creating a successor goal starts with an unconstrained fresh budget even when
 * an earlier completed goal still exists on the same conversation.
 */
export function goalBudgetEditingTarget<T>(
  mode: ContinuousGoalSubmitState["mode"],
  liveGoal: T | undefined,
): T | undefined {
  return mode === "create" ? undefined : liveGoal
}

/**
 * Resolves Escape inside a Continuous Goal budget field: returns the saved
 * budget string to restore when the input has an unsaved or invalid edit, or
 * null when the field already matches its saved value so Escape can dismiss
 * the enclosing popover/dialog normally.
 */
export function resolveContinuousGoalBudgetEscape(raw: string, previous: number | undefined): string | null {
  const saved = savedBudgetText(previous)
  return raw !== saved ? saved : null
}

/**
 * Consume the captured composer draft on Continuous Goal creation only when
 * no pending composer context (attachments/quotation) exists and the accepted
 * goal objective still represents the captured draft prose.
 */
export function shouldConsumeGoalComposerDraft(input: {
  submittedObjective: string
  capturedDraftText?: string | null
  hasPendingContext: boolean
}): boolean {
  if (input.hasPendingContext) return false
  const submitted = input.submittedObjective.trim()
  const captured = input.capturedDraftText?.trim() ?? ""
  return submitted.length > 0 && submitted === captured
}

/** Parse a positive safe integer budget string; returns undefined for blank or invalid input. */
export function parseContinuousGoalBudget(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed || !/^\d+$/.test(trimmed)) return undefined
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

/** Validate a single token/turn budget input against existing and usage constraints. */
export function validateContinuousGoalBudget(input: {
  raw: string
  previous?: number
  used?: number
  requireAboveUsed?: boolean
}): ContinuousGoalBudgetErrorKey | null {
  const trimmed = input.raw.trim()
  if (!trimmed) {
    return input.previous !== undefined ? "continuous_goal.validation.keep_budget" : null
  }
  const parsed = parseContinuousGoalBudget(trimmed)
  if (parsed === undefined) return "continuous_goal.validation.budget"
  if (input.requireAboveUsed && input.used !== undefined && parsed <= input.used) {
    return "continuous_goal.validation.remaining"
  }
  return null
}

/**
 * Determines whether the Continuous Goal form has actionable, valid input or changes
 * ready to submit.
 */
export function canSubmitContinuousGoal(state: Readonly<ContinuousGoalSubmitState>): boolean {
  if (state.mode === "create") {
    return (
      state.objective.trim().length > 0 &&
      validateContinuousGoalBudget({ raw: state.tokens }) === null &&
      validateContinuousGoalBudget({ raw: state.turns }) === null
    )
  }
  if (state.mode === "complete") {
    return Boolean(state.editing) && state.reason.trim().length > 0
  }
  if (state.mode === "details") {
    const existing = state.editing
    if (!existing || existing.status === "complete") return false
    const willBeActive = state.resume || existing.status === "active"
    if (
      validateContinuousGoalBudget({
        raw: state.tokens,
        previous: existing.tokenBudget,
        used: existing.tokensUsed,
        requireAboveUsed: willBeActive,
      }) !== null
    ) {
      return false
    }
    if (
      validateContinuousGoalBudget({
        raw: state.turns,
        previous: existing.turnBudget,
        used: existing.turnsAccepted,
        requireAboveUsed: willBeActive,
      }) !== null
    ) {
      return false
    }
    if (existing.status === "budget_limited" || state.resume) return true
    return (
      state.tokens.trim() !== savedBudgetText(existing.tokenBudget) ||
      state.turns.trim() !== savedBudgetText(existing.turnBudget)
    )
  }
  return false
}
