import type { HabitGuardConfig, HabitGuardMode, HabitGuardReview } from "@opencorvus-ai/sdk"
import { isPlainObject } from "./tool-payload-format"

export type { HabitGuardConfig, HabitGuardMode, HabitGuardReview }

type Category = HabitGuardReview["category"]
type Source = HabitGuardReview["habitSources"][number]

export function normalizeHabitGuardConfig(raw?: Partial<HabitGuardConfig> | null): {
  mode: HabitGuardMode
  max_interceptions: 1 | 2 | 3
  model?: string
} {
  const mode = raw?.mode
  const limit = raw?.max_interceptions
  const count = Number.isFinite(limit) ? Math.round(limit) : 2
  return {
    mode: mode === "advisory" || mode === "off" ? mode : "intercept",
    max_interceptions: count <= 1 ? 1 : count >= 3 ? 3 : 2,
    ...(typeof raw?.model === "string" && raw.model.trim() ? { model: raw.model } : {}),
  }
}

export function habitGuardReadiness(input: {
  mode: HabitGuardMode
  memory?: { enabled?: boolean; auto_inject?: boolean; global_enabled?: boolean }
  global: boolean
  project: boolean
  workspace: boolean
}) {
  if (input.mode === "off") return "off"
  if (input.memory?.enabled === false || input.memory?.auto_inject === false) return "disabled"
  if (input.project || input.workspace || (input.global && input.memory?.global_enabled !== false)) return "active"
  return input.global ? "disabled" : "empty"
}

function isCategory(value: unknown): value is Category {
  return value === "habit_violation" || value === "unverified_completion" ||
    value === "incomplete_request" || value === "scope_violation"
}

function isSource(value: unknown): value is Source {
  return value === "global_memory" || value === "global_note" || value === "project_memory" || value === "workspace_memory"
}

function reviewText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && value.trim().length > 0
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

export function parseHabitGuardReview(raw: unknown): HabitGuardReview | undefined {
  if (!isPlainObject(raw)) return
  const { verdict, category, violatedHabit, summary, evidence, actionableFix, habitSources,
    attempt, maxAttempts, modelID, providerID, reviewedAt } = raw
  if (
    (verdict !== "intercepted" && verdict !== "advisory" && verdict !== "exhausted") ||
    !isCategory(category) ||
    !reviewText(violatedHabit, 400) || !reviewText(summary, 600) ||
    !reviewText(evidence, 1200) || !reviewText(actionableFix, 800) ||
    !Array.isArray(habitSources) || !habitSources.length || !habitSources.every(isSource) ||
    !positiveInteger(attempt) || !positiveInteger(maxAttempts) ||
    (modelID !== undefined && typeof modelID !== "string") ||
    (providerID !== undefined && typeof providerID !== "string") ||
    typeof reviewedAt !== "number" || !Number.isSafeInteger(reviewedAt) || reviewedAt < 0 ||
    !Number.isFinite(new Date(reviewedAt).getTime())
  ) return
  return {
    verdict, category, violatedHabit, summary, evidence, actionableFix,
    habitSources: [...habitSources], attempt, maxAttempts, reviewedAt,
    ...(typeof modelID === "string" ? { modelID } : {}),
    ...(typeof providerID === "string" ? { providerID } : {}),
  }
}

export function extractUserHabitGuardReview(info: {
  role?: unknown
  author?: unknown
  extra?: unknown
}): HabitGuardReview | undefined {
  if (info.role !== "user" || info.author !== "hook" || !isPlainObject(info.extra)) return
  const review = parseHabitGuardReview(info.extra.habit_guard)
  if (review?.verdict === "intercepted") return review
}

export function extractAssistantHabitGuardReview(info: {
  role?: unknown
  habitGuard?: unknown
}): HabitGuardReview | undefined {
  if (info.role !== "assistant") return
  const review = parseHabitGuardReview(info.habitGuard)
  if (review?.verdict === "advisory" || review?.verdict === "exhausted") return review
}

export function habitGuardCategoryKey(category: Category) {
  return `habit_guard.category.${category}`
}

export function habitGuardSourceKey(source: Source) {
  return `habit_guard.source.${source}`
}

export function habitGuardVerdictTitle(
  review: HabitGuardReview,
  t: (key: string, vars?: Record<string, number>) => string,
): string {
  switch (review.verdict) {
    case "intercepted":
      return t("habit_guard.intercepted", { attempt: review.attempt, max: review.maxAttempts })
    case "advisory":
      return t("habit_guard.advisory")
    case "exhausted":
      return review.attempt === 1
        ? t("habit_guard.exhausted_once")
        : t("habit_guard.exhausted", { count: review.attempt })
  }
}
