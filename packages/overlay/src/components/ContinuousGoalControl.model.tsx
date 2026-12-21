import { For, Show } from "solid-js"
import { ApiError } from "../services/api"
import type { ContinuousGoal } from "../services/continuous-goal"
import type { ComposerDraftRevision } from "../services/composer-draft"
import { localeTag, t } from "../utils/i18n"
import { formatCompactTokens } from "../utils/floating-status-telemetry"
import type { summarizeContinuousGoalHud } from "../utils/continuous-goal-presentation"
import type { BadgeTone } from "./ui/Badge"
import { Disclosure } from "./ui/Disclosure"

export const REFRESH_MS = 5_000
export const OBJECTIVE_MAX_LENGTH = 16_000
export const CREATE_ACTION_LABEL_KEY = "continuous_goal.start"
const guideSteps = ["start", "define", "manage"] as const

export type GoalCreationDraft = {
  scope: string
  objective: string
  revision?: ComposerDraftRevision
  tokens: string
  turns: string
  budgetOptionsOpen: boolean
}

function GoalGuideSteps() {
  return (
    <ol class="continuous-goal__steps">
      <For each={guideSteps}>
        {(step) => (
          <li>
            <strong>{t(`continuous_goal.guide.${step}.title`)}</strong>
            <span>{t(`continuous_goal.guide.${step}.body`, { createLabel: t("continuous_goal.title"), submitLabel: t(CREATE_ACTION_LABEL_KEY), openLabel: t("continuous_goal.open") })}</span>
          </li>
        )}
      </For>
    </ol>
  )
}
export const tones: Record<ContinuousGoal["status"], BadgeTone> = {
  active: "accent",
  paused: "neutral",
  blocked: "warn",
  complete: "ok",
  budget_limited: "warn",
}

export function needsBudgetIncrease(goal: ContinuousGoal): boolean {
  return (
    (goal.tokenBudget !== undefined && goal.tokensUsed >= goal.tokenBudget) ||
    (goal.turnBudget !== undefined && goal.turnsAccepted >= goal.turnBudget)
  )
}

export function errorSummary(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body as { name?: string; data?: { code?: string } } | undefined
    if (body?.name === "ContinuousGoalError" && body.data?.code) return t(`continuous_goal.error.${body.data.code}`)
  }
  return t("continuous_goal.error.request")
}

export function GoalIntroduction(props: { readOnly?: boolean }) {
  return (
    <div class="continuous-goal__intro">
      <p>{t("continuous_goal.about")}</p>
      <Show when={!props.readOnly} fallback={<p>{t("continuous_goal.guide.archived")}</p>}>
        <GoalGuideSteps />
        <Disclosure.Root>
          <Disclosure.Trigger>{t("continuous_goal.guide.shortcuts.title")}</Disclosure.Trigger>
          <Disclosure.Content>
            <p>
              {t("continuous_goal.guide.shortcuts.body", {
                createLabel: t("continuous_goal.title"),
                openLabel: t("continuous_goal.open"),
              })}
            </p>
          </Disclosure.Content>
        </Disclosure.Root>
        <p>{t("continuous_goal.pause_hint")}</p>
      </Show>
    </div>
  )
}

export const goalNumber = (value: number) => new Intl.NumberFormat(localeTag()).format(value)

export function goalHudBudgetText(progress: ReturnType<typeof summarizeContinuousGoalHud>["budgetProgress"]) {
  if (!progress) return null
  return progress.kind === "turns"
    ? t("floating_hud.goal_turns_progress", { used: goalNumber(progress.used), limit: goalNumber(progress.limit) })
    : t("floating_hud.goal_tokens_progress", {
        used: formatCompactTokens(progress.used, localeTag()),
        limit: formatCompactTokens(progress.limit, localeTag()),
      })
}
