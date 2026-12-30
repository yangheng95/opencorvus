import type { ContinuousGoal } from "../services/continuous-goal"
import { localeTag, t, tc } from "./i18n"
import { formatCompactTokens } from "./floating-status-telemetry"

const systemReasons = new Set([
  "owner_unavailable",
  "owner_cancelled",
  "owner_archived",
  "mission_closed",
  "token_budget",
  "turn_budget",
  "model_not_configured",
  "model_unavailable",
  "user_paused",
  "user_resumed",
  "budget_updated",
  "budget_updated_and_resumed",
])

type ContinuousGoalHudTone = "neutral" | "accent" | "warn" | "good"

type ContinuousGoalBudgetProgress =
  | { kind: "turns"; used: number; limit: number }
  | { kind: "tokens"; used: number; limit: number }

export interface ContinuousGoalHudSummary {
  tone: ContinuousGoalHudTone
  statusKey: `continuous_goal.status.${ContinuousGoal["status"]}`
  objectivePreview: string
  budgetProgress: ContinuousGoalBudgetProgress | null
}

const HUD_OBJECTIVE_MAX_UNITS = 24

function visualUnits(char: string): number {
  const code = char.codePointAt(0) ?? 0
  // Treat CJK, fullwidth forms, and wide symbols as 2 visual columns so zh-CN and en-US pills balance cleanly.
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code >= 0x1f300
  ) {
    return 2
  }
  return 1
}

function continuousGoalHudTone(status: ContinuousGoal["status"]): ContinuousGoalHudTone {
  switch (status) {
    case "active":
      return "accent"
    case "blocked":
    case "budget_limited":
      return "warn"
    case "complete":
      return "good"
    case "paused":
      return "neutral"
  }
}

function compactGoalObjectivePreview(objective: string, maxUnits = HUD_OBJECTIVE_MAX_UNITS): string {
  const normalized = objective.replace(/\s+/g, " ").trim()
  if (!normalized) return ""
  const chars = Array.from(normalized)
  let totalUnits = 0
  for (const ch of chars) totalUnits += visualUnits(ch)
  if (totalUnits <= maxUnits) return normalized
  const budget = Math.max(2, maxUnits - 1)
  let used = 0
  let out = ""
  for (const ch of chars) {
    const w = visualUnits(ch)
    if (used + w > budget) break
    out += ch
    used += w
  }
  return `${out.trimEnd()}…`
}

export function summarizeContinuousGoalHud(
  goal: Pick<ContinuousGoal, "status" | "objective" | "tokensUsed" | "tokenBudget" | "turnsAccepted" | "turnBudget"> & {
    reason?: ContinuousGoal["reason"]
  },
): ContinuousGoalHudSummary {
  let budgetProgress: ContinuousGoalBudgetProgress | null = null
  if (goal.status !== "complete") {
    const hasTurnBudget = goal.turnBudget !== undefined && goal.turnBudget > 0
    const hasTokenBudget = goal.tokenBudget !== undefined && goal.tokenBudget > 0
    const turnReached = hasTurnBudget && goal.turnsAccepted >= goal.turnBudget!
    const tokenReached = hasTokenBudget && goal.tokensUsed >= goal.tokenBudget!
    if (hasTokenBudget && (goal.reason === "token_budget" || (tokenReached && !turnReached))) {
      budgetProgress = { kind: "tokens", used: goal.tokensUsed, limit: goal.tokenBudget! }
    } else if (hasTurnBudget && (goal.reason === "turn_budget" || turnReached)) {
      budgetProgress = { kind: "turns", used: goal.turnsAccepted, limit: goal.turnBudget! }
    } else if (hasTurnBudget) {
      budgetProgress = { kind: "turns", used: goal.turnsAccepted, limit: goal.turnBudget! }
    } else if (hasTokenBudget) {
      budgetProgress = { kind: "tokens", used: goal.tokensUsed, limit: goal.tokenBudget! }
    }
  }
  return {
    tone: continuousGoalHudTone(goal.status),
    statusKey: `continuous_goal.status.${goal.status}`,
    objectivePreview: compactGoalObjectivePreview(goal.objective),
    budgetProgress,
  }
}

export function formatGoalHudBudgetProgress(
  progress: ContinuousGoalBudgetProgress | null | undefined,
): string | null {
  if (!progress) return null
  const locale = localeTag()
  return progress.kind === "turns"
    ? tc("floating_hud.goal_turns_progress", progress.limit, {
        used: new Intl.NumberFormat(locale).format(progress.used),
        limit: new Intl.NumberFormat(locale).format(progress.limit),
      })
    : tc("floating_hud.goal_tokens_progress", progress.limit, {
        used: formatCompactTokens(progress.used, locale),
        limit: formatCompactTokens(progress.limit, locale),
      })
}

const PROVIDER_REQUEST_REJECTED_PREFIX = "provider_request_rejected:"

/** Completed reasons are authored evidence, including text matching a code. */
export function continuousGoalReasonLabel(status: string | undefined, reason: string | undefined): string | undefined {
  if (!reason) return reason
  if (status === "complete") return reason
  if (systemReasons.has(reason)) return t(`continuous_goal.reason.${reason}`)
  if (reason.startsWith(PROVIDER_REQUEST_REJECTED_PREFIX)) {
    const detail = reason.slice(PROVIDER_REQUEST_REJECTED_PREFIX.length).trim()
    const summary = t("provider.test.failed")
    return detail ? `${summary}: ${detail}` : summary
  }
  return reason
}
