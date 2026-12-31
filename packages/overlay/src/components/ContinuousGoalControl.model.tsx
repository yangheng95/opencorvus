import { Show } from "solid-js"
import { ApiError } from "../services/api"
import type { ContinuousGoal } from "../services/continuous-goal"
import { localeTag, t } from "../utils/i18n"
import {
  formatGoalHudBudgetProgress,
  type summarizeContinuousGoalHud,
} from "../utils/continuous-goal-presentation"
import type { BadgeTone } from "./ui/Badge"
import { Disclosure } from "./ui/Disclosure"
export type { GoalCreationDraft } from "./goal-editor-draft"

export const REFRESH_MS = 5_000
export const OBJECTIVE_MAX_LENGTH = 16_000
export const CREATE_ACTION_LABEL_KEY = "continuous_goal.start"

function GoalGuideSteps(props: { hud: boolean }) {
  return (
    <ol class="continuous-goal__steps">
      <li>
        <strong>{t(props.hud ? "continuous_goal.guide.start.title" : "continuous_goal.guide.side_start.title")}</strong>
        <span>
          {props.hud
            ? t("continuous_goal.guide.start.body", { createLabel: t("continuous_goal.title"), openLabel: t("continuous_goal.open") })
            : t("continuous_goal.guide.side_start.body", { createLabel: t("continuous_goal.title") })}
        </span>
      </li>
      <li>
        <strong>{t("continuous_goal.guide.define.title")}</strong>
        <span>{t("continuous_goal.guide.define.body", { submitLabel: t(CREATE_ACTION_LABEL_KEY) })}</span>
      </li>
      <li>
        <strong>{t("continuous_goal.guide.manage.title")}</strong>
        <span>
          {props.hud
            ? t("continuous_goal.guide.manage.body", { resumeLabel: t("continuous_goal.resume") })
            : t("continuous_goal.guide.side_manage.body", { detailsLabel: t("continuous_goal.details"), resumeLabel: t("continuous_goal.resume") })}
        </span>
      </li>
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

export function GoalIntroduction(props: { hud: boolean; readOnly?: boolean }) {
  return (
    <div class="continuous-goal__intro">
      <p>{t("continuous_goal.about")}</p>
      <Show when={!props.readOnly} fallback={<p>{t("continuous_goal.guide.archived")}</p>}>
        <GoalGuideSteps hud={props.hud} />
        <Disclosure.Root>
          <Disclosure.Trigger>{t("continuous_goal.guide.shortcuts.title")}</Disclosure.Trigger>
          <Disclosure.Content>
            <p>
              {props.hud
                ? t("continuous_goal.guide.shortcuts.body", {
                    createLabel: t("continuous_goal.title"),
                    openLabel: t("continuous_goal.open"),
                  })
                : t("continuous_goal.guide.side_shortcuts.body")}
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
  return formatGoalHudBudgetProgress(progress)
}
