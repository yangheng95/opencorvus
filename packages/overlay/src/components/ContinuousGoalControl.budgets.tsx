import { createEffect, createUniqueId, on, Show } from "solid-js"
import type { ContinuousGoal } from "../services/continuous-goal"
import { localeTag, t } from "../utils/i18n"
import { isPlainEscapeKey } from "../utils/keyboard"
import {
  parseContinuousGoalBudget,
  resolveContinuousGoalBudgetEscape,
  validateContinuousGoalBudget,
} from "../utils/continuous-goal-submit"
import { Button } from "./ui/Button"
import { Checkbox } from "./ui/Checkbox"
import { Disclosure } from "./ui/Disclosure"
import { Icon } from "./ui/Icon"
import { TextField } from "./ui/TextField"
import { needsBudgetIncrease, goalNumber } from "./ContinuousGoalControl.model"

export function createGoalValidity() {
  let issue: { field: HTMLInputElement | HTMLTextAreaElement; key: string } | undefined
  const apply = () => {
    if (issue) issue.field.setCustomValidity(t(issue.key, { max: goalNumber(Number.MAX_SAFE_INTEGER) }))
  }
  createEffect(on(localeTag, apply, { defer: true }))
  return (field: HTMLInputElement | HTMLTextAreaElement, key?: string) => {
    issue = key ? { field, key } : undefined
    if (issue) apply()
    else field.setCustomValidity("")
  }
}

const budgetSummaryValue = (input: string) => {
  const value = input.trim()
  if (!value) return t("continuous_goal.unlimited")
  const parsed = parseContinuousGoalBudget(value)
  return parsed !== undefined ? goalNumber(parsed) : value
}

export function CurrentGoalLimits(props: { current: () => ContinuousGoal }) {
  const { current } = props
  return (
    <div class="continuous-goal__current-limits">
      <p>{current().objective}</p>
      <strong>{t("continuous_goal.current_limits")}</strong>
      <dl class="continuous-goal__budgets">
        <div>
          <dt>{t("continuous_goal.token_budget")}</dt>
          <dd>
            {current().tokenBudget === undefined ? t("continuous_goal.unlimited") : goalNumber(current().tokenBudget!)}
          </dd>
        </div>
        <div>
          <dt>{t("continuous_goal.turn_budget")}</dt>
          <dd>
            {current().turnBudget === undefined ? t("continuous_goal.unlimited") : goalNumber(current().turnBudget!)}
          </dd>
        </div>
      </dl>
    </div>
  )
}

export function renderGoalBudgets(form: {
  editing: () => ContinuousGoal | undefined
  isHud: () => boolean
  readOnly: () => boolean
  staticDisabled: () => boolean
  disabled: () => boolean
  busy: () => boolean
  creating: () => boolean
  notice: () => string
  budgetOptionsOpen: () => boolean
  setBudgetOptionsOpen: (value: boolean) => void
  tokens: () => string
  setTokens: (value: string) => void
  turns: () => string
  setTurns: (value: string) => void
  resume: () => boolean
  setResume: (value: boolean) => void
  setValidation: (value: string) => void
  changeStatus: (status: "active" | "paused", options: { keepOpen: boolean }) => void
  openCompletion: () => void
}) {
  const {
    editing, isHud, readOnly, staticDisabled, disabled, busy, creating, notice, budgetOptionsOpen, setBudgetOptionsOpen,
    tokens, setTokens, turns, setTurns, resume, setResume, setValidation, changeStatus, openCompletion,
  } = form
  const tokenValidity = createGoalValidity()
  const turnValidity = createGoalValidity()
  const requireAboveUsed = () => {
    const active = editing()
    if (!active || active.status === "complete") return false
    return resume() || active.status === "active"
  }
  const tokenError = () => {
    const active = editing()
    if (active?.status === "complete") return null
    return validateContinuousGoalBudget({
      raw: tokens(),
      previous: active?.tokenBudget,
      used: active?.tokensUsed,
      requireAboveUsed: requireAboveUsed(),
    })
  }
  const turnError = () => {
    const active = editing()
    if (active?.status === "complete") return null
    return validateContinuousGoalBudget({
      raw: turns(),
      previous: active?.turnBudget,
      used: active?.turnsAccepted,
      requireAboveUsed: requireAboveUsed(),
    })
  }
  const budgetErrorID = createUniqueId()
  const collapsedBudgetErrorKey = () => tokenError() ?? turnError()
  const budgetInvalid = () => Boolean(collapsedBudgetErrorKey())
  return (
    <>
      <Show when={editing()}>
        {(active) => (
          <Show
            when={isHud()}
            fallback={
              <>
                <div class="continuous-goal__totals">
                  <span>
                    {t("continuous_goal.tokens_used", {
                      count: goalNumber(active().tokensUsed),
                    })}
                  </span>
                  <span>
                    {t("continuous_goal.turns_used", {
                      count: goalNumber(active().turnsAccepted),
                    })}
                  </span>
                </div>
                <p class="continuous-goal__hint">{t("continuous_goal.usage_hint")}</p>
              </>
            }
          >
            <div class="oc-goal-popover__status-bar">
              <div class="oc-goal-popover__metrics" title={t("continuous_goal.usage_hint")}>
                <span>
                  {t("continuous_goal.tokens_used", {
                    count: goalNumber(active().tokensUsed),
                  })}
                </span>
                <span>
                  {t("continuous_goal.turns_used", {
                    count: goalNumber(active().turnsAccepted),
                  })}
                </span>
              </div>
              <Show when={(active().status) !== "complete" && !readOnly()}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  disabled={staticDisabled()}
                  aria-disabled={busy() || undefined}
                  aria-busy={busy() || undefined}
                  onClick={() => {
                    if (disabled()) return
                    const current = active()
                    changeStatus(current.status === "active" ? "paused" : "active", { keepOpen: true })
                  }}
                >
                  {t(
                    (active()).status === "active"
                      ? "continuous_goal.pause"
                      : (active()).status === "budget_limited" || needsBudgetIncrease(active())
                        ? "continuous_goal.adjust_resume"
                        : "continuous_goal.resume",
                  )}
                </Button>
              </Show>
            </div>
            <Show when={notice()}>
              <div class="oc-goal-popover__notice" role="status">
                <Icon name="check" size="compact" />
                <span>{t(notice())}</span>
              </div>
            </Show>
          </Show>
        )}
      </Show>
      <Disclosure.Root
        class="continuous-goal__budget-options"
        data-invalid={budgetInvalid() ? "true" : undefined}
        open={budgetOptionsOpen()}
        onOpenChange={setBudgetOptionsOpen}
        size="md"
      >
        <Disclosure.Trigger
          aria-invalid={budgetInvalid() || undefined}
          aria-describedby={!budgetOptionsOpen() && budgetInvalid() ? budgetErrorID : undefined}
        >
          {t("continuous_goal.budget_options")}
          <span
            class="continuous-goal__budget-summary"
            data-invalid={budgetInvalid() ? "true" : undefined}
          >
            {budgetInvalid()
              ? t("continuous_goal.budget_invalid_summary")
              : tokens().trim() || turns().trim()
                ? t("continuous_goal.budget_summary", {
                    tokens: budgetSummaryValue(tokens()),
                    turns: budgetSummaryValue(turns()),
                  })
                : t("continuous_goal.unlimited")}
          </span>
        </Disclosure.Trigger>
        <Disclosure.Content>
          <div class="continuous-goal__budgets">
            <TextField.Root as="label" invalid={Boolean(tokenError())}>
              <TextField.Label>{t("continuous_goal.token_budget")}</TextField.Label>
              <TextField.Input
                type="text"
                inputMode="numeric"
                data-ui="continuous-goal-token-budget"
                spellcheck={false}
                autocomplete="off"
                required={editing()?.tokenBudget !== undefined}
                value={tokens()}
                disabled={readOnly() || editing()?.status === "complete"}
                readOnly={busy()}
                onInvalid={(e) => {
                  setBudgetOptionsOpen(true)
                  tokenValidity(e.currentTarget,
                    e.currentTarget.validity.valueMissing ? "continuous_goal.validation.keep_budget" : "continuous_goal.validation.budget",
                  )
                }}
                onInput={(e) => {
                  tokenValidity(e.currentTarget)
                  setValidation("")
                  setTokens(e.currentTarget.value)
                }}
                onKeyDown={(event) => {
                  if (event.defaultPrevented || !isPlainEscapeKey(event)) return
                  const reverted = resolveContinuousGoalBudgetEscape(tokens(), editing()?.tokenBudget)
                  if (reverted === null) return
                  event.preventDefault()
                  event.stopPropagation()
                  tokenValidity(event.currentTarget)
                  setValidation("")
                  setTokens(reverted)
                }}
                placeholder={t("continuous_goal.unlimited")}
              />
              <Show when={tokenError()}>
                {(key) => (
                  <TextField.ErrorMessage role="alert">
                    {t(key(), { max: goalNumber(Number.MAX_SAFE_INTEGER) })}
                  </TextField.ErrorMessage>
                )}
              </Show>
              <TextField.Description>{t("continuous_goal.token_hint")}</TextField.Description>
            </TextField.Root>
            <TextField.Root as="label" invalid={Boolean(turnError())}>
              <TextField.Label>{t("continuous_goal.turn_budget")}</TextField.Label>
              <TextField.Input
                type="text"
                inputMode="numeric"
                data-ui="continuous-goal-turn-budget"
                spellcheck={false}
                autocomplete="off"
                required={editing()?.turnBudget !== undefined}
                value={turns()}
                disabled={readOnly() || editing()?.status === "complete"}
                readOnly={busy()}
                onInvalid={(e) => {
                  setBudgetOptionsOpen(true)
                  turnValidity(e.currentTarget,
                    e.currentTarget.validity.valueMissing ? "continuous_goal.validation.keep_budget" : "continuous_goal.validation.budget",
                  )
                }}
                onInput={(e) => {
                  turnValidity(e.currentTarget)
                  setValidation("")
                  setTurns(e.currentTarget.value)
                }}
                onKeyDown={(event) => {
                  if (event.defaultPrevented || !isPlainEscapeKey(event)) return
                  const reverted = resolveContinuousGoalBudgetEscape(turns(), editing()?.turnBudget)
                  if (reverted === null) return
                  event.preventDefault()
                  event.stopPropagation()
                  turnValidity(event.currentTarget)
                  setValidation("")
                  setTurns(reverted)
                }}
                placeholder={t("continuous_goal.unlimited")}
              />
              <Show when={turnError()}>
                {(key) => (
                  <TextField.ErrorMessage role="alert">
                    {t(key(), { max: goalNumber(Number.MAX_SAFE_INTEGER) })}
                  </TextField.ErrorMessage>
                )}
              </Show>
              <TextField.Description>{t("continuous_goal.turn_hint")}</TextField.Description>
            </TextField.Root>
          </div>
          <p class="continuous-goal__hint">{t(creating() ? "continuous_goal.create_budget_hint" : "continuous_goal.budget_hint")}</p>
          <Show when={creating()}>
            <p class="continuous-goal__hint">{t("continuous_goal.objective_hint")}</p>
          </Show>
          <p class="continuous-goal__hint">{t("continuous_goal.pause_hint")}</p>
        </Disclosure.Content>
      </Disclosure.Root>
      <Show when={!budgetOptionsOpen() && collapsedBudgetErrorKey()}>
        {(key) => (
          <p id={budgetErrorID} class="continuous-goal__budget-collapsed-error" role="alert">
            {t(key(), { max: goalNumber(Number.MAX_SAFE_INTEGER) })}
          </p>
        )}
      </Show>
      <Show when={!readOnly() && editing() && ["paused", "blocked", "budget_limited"].includes(editing()!.status)}>
        <Checkbox checked={resume()} onChange={setResume} readOnly={busy()}>
          {t("continuous_goal.resume_on_save")}
        </Checkbox>
      </Show>
      <Show when={!isHud() && editing() && editing()!.status !== "complete"}>
        <div class="continuous-goal__secondary" hidden={readOnly()}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            disabled={staticDisabled()}
            aria-disabled={busy() || undefined}
            onClick={() => {
              if (!disabled()) openCompletion()
            }}
          >
            {t("continuous_goal.mark_complete")}
          </Button>
        </div>
      </Show>
    </>
  )
}
