import { Show } from "solid-js"
import { formatErrorDetails } from "../services/diagnostics"
import { localeTag, t } from "../utils/i18n"
import { guardNativeFormEnter, isFormSubmitShortcut } from "../utils/keyboard"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { TextField } from "./ui/TextField"
import { OBJECTIVE_MAX_LENGTH, tones, errorSummary, GoalIntroduction, goalNumber } from "./ContinuousGoalControl.model"
import { type createGoalValidity, CurrentGoalLimits, renderGoalBudgets } from "./ContinuousGoalControl.budgets"
import type { createGoalEditor, ContinuousGoalControlProps } from "./goal-editor"
import { goalBudgetEditingTarget } from "../utils/continuous-goal-submit"

export function createFormRenderer(
  props: ContinuousGoalControlProps,
  editor: ReturnType<typeof createGoalEditor>,
  objectiveValidity: ReturnType<typeof createGoalValidity>,
  reasonValidity: ReturnType<typeof createGoalValidity>,
) {
  const {
    refs, reviewCurrentRevision, isHud, formID, projection, goal, ownerBoundary, ownerCreateBlocked, liveGoal, mode, editing, objective, tokens,
    turns, budgetOptionsOpen, setObjective, setTokens, setTurns, setBudgetOptionsOpen, reason, setReason,
    resume, setResume, busy, validation, setValidation, objectiveError, completionInvalid, notice, currentReason,
    editorConflict, staticDisabled, disabled, submitDisabled, pendingComposerContext, hasForm, open, changeStatus,
    save, error, canReviewCurrentRevision,
  } = editor
  return function renderFormContent() {
    return (
      <Show
        when={hasForm()}
        fallback={<GoalIntroduction readOnly={props.readOnly} />}
      >
        <form
          id={formID}
          class="continuous-goal__form"
          noValidate
          onKeyDown={(event) => {
            guardNativeFormEnter(event)
          }}
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <Show when={props.owner}>
            <p class="continuous-goal__scope">
              {t(props.owner ? `continuous_goal.scope.${props.owner.kind}` : "continuous_goal.scope.new_chat")}
              <Show when={props.owner && props.ownerLabel}>
                <strong class="continuous-goal__scope-owner">{props.ownerLabel}</strong>
              </Show>
            </p>
          </Show>
          <Show when={ownerCreateBlocked() && !error()}>
            <Feedback
              tone="warning"
              title={t("continuous_goal.error.owner_unavailable")}
              data-ui="continuous-goal-owner-closed"
            >
              {t(`continuous_goal.reason.${ownerBoundary()!}`)}
            </Feedback>
          </Show>
          <Show
            when={mode() === "create"}
            fallback={
              <div class="continuous-goal__definition">
                <Show when={!isHud()}>
                  <Badge tone={tones[liveGoal()?.status ?? "paused"]}>
                    {t(`continuous_goal.status.${liveGoal()?.status ?? "paused"}`)}
                  </Badge>
                </Show>
                <p ref={(element) => { refs.detailsObjective = element }} tabIndex={0} aria-label={t("continuous_goal.objective")}>
                  {objective()}
                </p>
                <Show when={currentReason()}>
                  <p class="continuous-goal__evidence">{currentReason()}</p>
                </Show>
                <Show when={liveGoal()?.updatedAt}>
                  <small>
                    {t("continuous_goal.updated", {
                      time: new Intl.DateTimeFormat(localeTag(), { dateStyle: "medium", timeStyle: "short" }).format(
                        liveGoal()!.updatedAt,
                      ),
                    })}
                  </small>
                </Show>
              </div>
            }
          >
            <p class="continuous-goal__create-intro">{t("continuous_goal.create_intro")}</p>
            <Show when={pendingComposerContext()}>
              <p class="continuous-goal__hint">{t("continuous_goal.pending_context_hint")}</p>
            </Show>
            <TextField.Root as="label" variant="multiline" invalid={!!objectiveError()}>
              <TextField.Label>{t("continuous_goal.objective")}</TextField.Label>
              <AutoGrowTextarea
                ref={(element) => { refs.objectiveField = element }}
                data-ui="continuous-goal-objective"
                value={objective()}
                onInvalid={(e) => objectiveValidity(e.currentTarget, "continuous_goal.validation.objective")}
                onInput={(e) => {
                  objectiveValidity(e.currentTarget)
                  setValidation("")
                  setObjective(e.currentTarget.value)
                }}
                onKeyDown={(event) => {
                  if (isFormSubmitShortcut(event, true) && !submitDisabled()) {
                    event.preventDefault()
                    save()
                  }
                }}
                required
                maxLength={OBJECTIVE_MAX_LENGTH}
                rows={3}
                placeholder={t("continuous_goal.objective_placeholder")}
                readOnly={props.readOnly || ownerCreateBlocked() || busy()}
                aria-busy={busy() || undefined}
              />
              <Show when={objectiveError()}>
                {(key) => (
                  <TextField.ErrorMessage role="alert">
                    {t(key(), { limit: goalNumber(OBJECTIVE_MAX_LENGTH) })}
                  </TextField.ErrorMessage>
                )}
              </Show>
            </TextField.Root>
          </Show>
          <Show
            when={mode() === "complete"}
            fallback={renderGoalBudgets({
              editing: () => goalBudgetEditingTarget(mode(), liveGoal()),
              isHud, staticDisabled, disabled, busy, notice, budgetOptionsOpen, setBudgetOptionsOpen,
              tokens, setTokens, turns, setTurns, resume, setResume, setValidation, changeStatus,
              readOnly: () => props.readOnly,
              creating: () => mode() === "create",
              openCompletion: () => open("complete"),
            })}
          >
            <TextField.Root as="label" variant="multiline" invalid={completionInvalid()}>
              <TextField.Label>{t("continuous_goal.evidence")}</TextField.Label>
              <AutoGrowTextarea
                ref={(element) => { refs.completionField = element }}
                data-ui="continuous-goal-completion-reason"
                value={reason()}
                onInvalid={(e) => reasonValidity(e.currentTarget, "continuous_goal.validation.reason")}
                onInput={(e) => {
                  reasonValidity(e.currentTarget)
                  setValidation("")
                  setReason(e.currentTarget.value)
                }}
                onKeyDown={(event) => {
                  if (isFormSubmitShortcut(event, true) && !submitDisabled()) {
                    event.preventDefault()
                    save()
                  }
                }}
                required
                maxLength={4000}
                rows={4}
                readOnly={busy()}
                aria-busy={busy() || undefined}
                placeholder={t("continuous_goal.evidence_placeholder")}
              />
              <Show when={completionInvalid()}>
                <TextField.ErrorMessage role="alert">{t("continuous_goal.validation.reason")}</TextField.ErrorMessage>
              </Show>
              <TextField.Description>{t("continuous_goal.complete_hint")}</TextField.Description>
            </TextField.Root>
          </Show>
          <Show when={validation() && !objectiveError() && !completionInvalid()}>
            <Feedback ref={(element) => { refs.validationFeedback = element }} tabIndex={-1}
              tone="error" title={t("continuous_goal.validation.title")}>
              {t(validation(), { max: goalNumber(Number.MAX_SAFE_INTEGER) })}
            </Feedback>
          </Show>
          <Show when={editorConflict() || error()}>
            <Feedback
              ref={(element) => { refs.errorFeedback = element }}
              tabIndex={-1}
              tone={editorConflict() ? "warning" : "error"}
              title={editorConflict()
                ? t(editorConflict()?.kind === "replaced" ? "continuous_goal.replaced" : "continuous_goal.revised")
                : errorSummary(error())}
              details={editorConflict() ? undefined : formatErrorDetails(error())}
              actions={
                <Show when={(editorConflict() || canReviewCurrentRevision()) && goal()}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    aria-disabled={(busy() || projection.loading) || undefined}
                    aria-busy={(busy() || projection.loading) || undefined}
                    onClick={() => {
                      if (!busy() && !projection.loading) reviewCurrentRevision()
                    }}
                  >
                    {t("continuous_goal.review_current")}
                  </Button>
                </Show>
              }
            >
              {t("continuous_goal.error.review")}
              <Show when={(editorConflict() || canReviewCurrentRevision()) && goal()}>
                {(current) => <CurrentGoalLimits current={current} />}
              </Show>
            </Feedback>
          </Show>
        </form>
      </Show>
    )
  }
}
