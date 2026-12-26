import { createMemo, Show, untrack } from "solid-js"
import { appStore } from "../store/app"
import { formatErrorDetails } from "../services/diagnostics"
import { localeTag, t } from "../utils/i18n"
import { guardNativeFormEnter, isFormSubmitShortcut } from "../utils/keyboard"
import { summarizeContinuousGoalHud } from "../utils/continuous-goal-presentation"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { Popover } from "./ui/Popover"
import { TextField } from "./ui/TextField"
import {
  OBJECTIVE_MAX_LENGTH, CREATE_ACTION_LABEL_KEY, tones, needsBudgetIncrease, errorSummary, GoalIntroduction,
  goalNumber, goalHudBudgetText,
} from "./ContinuousGoalControl.model"
import { createGoalValidity, CurrentGoalLimits, renderGoalBudgets } from "./ContinuousGoalControl.budgets"
import { createGoalEditor, type ContinuousGoalControlProps } from "./goal-editor"
import { goalBudgetEditingTarget } from "../utils/continuous-goal-submit"

/** One HTTP projection and one form lifetime for the exact selected owner. */
export function ContinuousGoalControl(props: ContinuousGoalControlProps) {
  const {
    refs, reviewCurrentRevision, retryProjection, isHud, formID, source, projection, goal, liveGoal, mode, setMode, guideReturn,
    setGuideReturn, editing, objective, tokens, turns, budgetOptionsOpen, setObjective, setTokens, setTurns,
    setBudgetOptionsOpen, reason, setReason, resume, setResume, busy, validation, setValidation, objectiveError,
    completionInvalid, notice, currentReason, initialLoading, editorConflict, staticDisabled, disabled, staticSubmitDisabled, submitDisabled, pendingComposerContext,
    hasForm, open, changeStatus, save, error, saveFailed, canReviewCurrentRevision, clearFailure,
  } = createGoalEditor(props)

  const hudSummary = createMemo(() => {
    const current = goal()
    return current ? summarizeContinuousGoalHud(current) : null
  })
  const hudBudgetText = createMemo(() => goalHudBudgetText(hudSummary()?.budgetProgress))
  const objectiveValidity = createGoalValidity()
  const reasonValidity = createGoalValidity()
  const hudHasError = () => Boolean(projection.error) && !mode()
  const hudLoadError = () => isHud() && !!projection.error && !goal() && mode() === "details"
  const activeHeaderGoal = () => liveGoal()
  const modalTitle = () =>
    t(
      !hasForm()
        ? "continuous_goal.learn"
        : mode() === "complete"
          ? "continuous_goal.complete_title"
          : mode() === "create"
            ? "continuous_goal.create_title"
            : "continuous_goal.details_title",
    )

  function handleHudOpenChange(next: boolean) {
    if (next) {
      if (busy() || initialLoading()) return
      if (projection.error) {
        open("details")
        return
      }
      open(goal() ? "details" : "create")
      return
    }
    if (!busy()) {
      setMode(null)
      setGuideReturn(undefined)
      clearFailure()
    }
  }

  function renderFormContent() {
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
                readOnly={props.readOnly || busy()}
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

  return (
    <Show
      when={isHud()}
      fallback={
        <section
          ref={(element) => { refs.root = element }}
          class="continuous-goal"
          classList={{
            "continuous-goal--compact": props.compact,
            "continuous-goal--complete": goal()?.status === "complete",
            "continuous-goal--idle": !goal() && (!projection.error || !!mode()),
          }}
          aria-label={t("continuous_goal.title")}
          data-ui="continuous-goal-control"
        >
          <Show when={goal()}>
            <div class="continuous-goal__row">
              <Icon name="goals" size="standard" />
              <strong class="continuous-goal__name">{t("continuous_goal.title")}</strong>
              <Show when={goal()}>
                {(current) => (
                  <>
                    <Badge tone={tones[current().status]} size="sm" aria-live="polite">
                      {t(`continuous_goal.status.${current().status}`)}
                    </Badge>
                    <span class="continuous-goal__objective" title={current().objective}>
                      {current().objective}
                    </span>
                    <Show when={current().status !== "complete" && !props.readOnly}>
                      <span class="continuous-goal__usage" title={t("continuous_goal.usage_hint")}>
                        {goalNumber(current().tokensUsed)}
                        {current().tokenBudget === undefined ? "" : ` / ${goalNumber(current().tokenBudget!)}`}{" "}
                        {t("continuous_goal.tokens_short")} · {goalNumber(current().turnsAccepted)}
                        {current().turnBudget === undefined ? "" : ` / ${goalNumber(current().turnBudget!)}`}{" "}
                        {t("continuous_goal.turns_short")}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="neutral"
                        disabled={staticDisabled()}
                        aria-disabled={busy() || undefined}
                        aria-busy={busy() || undefined}
                        onClick={() => {
                          if (!disabled()) changeStatus(current().status === "active" ? "paused" : "active")
                        }}
                      >
                        {t(
                          current().status === "active"
                            ? "continuous_goal.pause"
                            : current().status === "budget_limited" || needsBudgetIncrease(current())
                              ? "continuous_goal.adjust_resume"
                              : "continuous_goal.resume",
                        )}
                      </Button>
                    </Show>
                  </>
                )}
              </Show>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                disabled={busy() || initialLoading() || !!projection.error}
                onClick={() => open("details")}
                data-ui="continuous-goal-settings"
              >
                {t("continuous_goal.details")}
              </Button>
            </div>
          </Show>
          <Show when={goal() && goal()!.status !== "active" && goal()!.status !== "complete" && currentReason()}>
            <p class="continuous-goal__reason">{currentReason()}</p>
          </Show>
          <Show when={notice()}>
            <span class="continuous-goal__notice" role="status">
              {t(notice())}
            </span>
          </Show>
          <Show when={error() && !mode()}>
            <Feedback
              tone="error"
              title={errorSummary(error())}
              details={formatErrorDetails(error())}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  disabled={initialLoading() || !source()}
                  aria-disabled={(busy() || (!saveFailed() && projection.loading)) || undefined}
                  aria-busy={(!saveFailed() && projection.loading) || undefined}
                  onClick={() => {
                    if (busy() || initialLoading() || !source() || (!saveFailed() && projection.loading)) return
                    if (saveFailed()) {
                      open(goal() ? "details" : "create")
                      return
                    }
                    retryProjection()
                  }}
                >
                  {t(saveFailed() ? "continuous_goal.review_goal" : projection.loading ? "common.retrying" : "common.retry")}
                </Button>
              }
            >
              {t(saveFailed() ? "continuous_goal.error.save_inline" : "continuous_goal.error.inline")}
            </Feedback>
          </Show>
          <Dialog
            ref={(element) => { refs.dialog = element }}
            open={mode() !== null}
            title={modalTitle()}
            onClose={() => {
              if (!busy()) {
                setMode(null)
                setGuideReturn(undefined)
              }
            }}
            backdropClose={!busy()}
            class="continuous-goal-dialog"
            formClass="continuous-goal-dialog__frame"
            footer={
              <>
                <Show when={mode() !== "about"}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    class="continuous-goal__footer-guide"
                    aria-disabled={busy() || undefined}
                    onClick={() => {
                      if (!busy()) open("about")
                    }}
                  >
                    {t("continuous_goal.learn")}
                  </Button>
                </Show>
                <Show when={mode() === "about" && guideReturn()}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    class="continuous-goal__footer-guide"
                    aria-disabled={busy() || undefined}
                    onClick={() => {
                      if (!busy()) open(guideReturn()!)
                    }}
                  >
                    {t("continuous_goal.back_to_form")}
                  </Button>
                </Show>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={busy() || undefined}
                  onClick={() => {
                    if (busy()) return
                    setMode(null)
                    setGuideReturn(undefined)
                  }}
                  ref={(element) => { refs.closeControl = element }}
                >
                  {t("common.close")}
                </Button>
                <Show when={!props.readOnly && hasForm() && mode() === "details" && editing()?.status === "complete"}>
                  <Button
                    type="button"
                    variant="solid"
                    size="sm"
                    tone="accent"
                    aria-disabled={busy() || undefined}
                    onClick={() => {
                      if (!busy()) open("create")
                    }}
                  >
                    {t("continuous_goal.new")}
                  </Button>
                </Show>
                <Show when={!props.readOnly && hasForm() && source() && (editing()?.status !== "complete" || mode() === "create")}>
                  <Button type="submit" form={formID} variant="solid" size="sm" tone="accent"
                    data-ui="continuous-goal-submit"
                    disabled={staticSubmitDisabled()}
                    aria-disabled={busy() || undefined}
                    aria-busy={busy() || undefined}>
                    {t(
                      busy()
                        ? "continuous_goal.saving"
                        : mode() === "create"
                          ? CREATE_ACTION_LABEL_KEY
                          : mode() === "complete"
                            ? "continuous_goal.mark_complete"
                            : resume()
                              ? "continuous_goal.save_resume"
                              : editing()?.status === "budget_limited"
                                ? "continuous_goal.save_paused"
                                : "common.save",
                    )}
                  </Button>
                </Show>
              </>
            }
          >
            {renderFormContent()}
          </Dialog>
        </section>
      }
    >
      <Show when={!!props.owner}>
        <span ref={(element) => { refs.root = element }} class="oc-goal-hud" data-ui="continuous-goal-control">
          <Popover.Root
            open={mode() !== null}
            onOpenChange={handleHudOpenChange}
            placement="top-start"
            gutter={8}
            fitViewport
          >
            <Popover.Trigger
              as="button"
              type="button"
              class="oc-stat-pill oc-goal-pill"
              data-ui="floating-status-hud-goal"
              data-has-goal={String(Boolean(goal()))}
              data-tone={hudHasError() ? "bad" : (hudSummary()?.tone ?? "idle")}
              disabled={!appStore.connected && !goal()}
              title={goal()?.objective ?? t("continuous_goal.open")}
              aria-label={
                hudHasError()
                  ? errorSummary(error())
                  : hudSummary()
                    ? t("floating_hud.goal_aria_active", {
                        status: t(hudSummary()!.statusKey),
                        objective: goal()!.objective,
                      })
                    : t("floating_hud.goal_aria_idle")
              }
            >
              <Icon name="goals" size="standard" />
              <span class="oc-stat-pill__label oc-goal-pill__label">
                <Show
                  when={!hudHasError()}
                  fallback={<span class="oc-goal-pill__status">{t("floating_hud.goal_error")}</span>}
                >
                  <Show
                    when={hudSummary()}
                    fallback={<span>{t("floating_hud.goal_idle")}</span>}
                  >
                    {(summary) => (
                      <>
                        <span class="oc-goal-pill__status">{t(summary().statusKey)}</span>
                        <Show when={summary().objectivePreview}>
                          {(preview) => (
                            <>
                              <span class="oc-stat-pill__sep" aria-hidden="true">·</span>
                              <span class="oc-goal-pill__objective">{preview()}</span>
                            </>
                          )}
                        </Show>
                        <Show when={hudBudgetText()}>
                          {(progress) => (
                            <>
                              <span class="oc-stat-pill__sep" aria-hidden="true">·</span>
                              <span class="oc-goal-pill__progress">{progress()}</span>
                            </>
                          )}
                        </Show>
                      </>
                    )}
                  </Show>
                </Show>
              </span>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                ref={(element) => { refs.dialog = element }}
                class="oc-goal-popover"
                data-ui="floating-status-hud-goal-popover"
                onOpenAutoFocus={(event) => {
                  const currentMode = untrack(mode)
                  const target =
                    currentMode === "create"
                      ? refs.objectiveField
                      : currentMode === "complete"
                        ? refs.completionField
                        : currentMode === "details"
                          ? refs.detailsObjective
                          : refs.closeControl
                  if (!target?.isConnected || target.matches(':disabled, [aria-disabled="true"]')) return
                  event.preventDefault()
                  target.focus({ preventScroll: true })
                }}
                onCloseAutoFocus={(event) => {
                  if (untrack(mode) !== null) event.preventDefault()
                }}
              >
                <div class="oc-goal-popover__header">
                  <span class="oc-goal-popover__title">
                    <Icon name="goals" size="standard" />
                    <span>{modalTitle()}</span>
                  </span>
                  <div class="oc-goal-popover__tools">
                    <Show when={(mode() === "details" || mode() === "complete") && activeHeaderGoal()}>
                      {(current) => (
                        <Badge tone={tones[current().status]} size="sm" aria-live="polite">
                          {t(`continuous_goal.status.${current().status}`)}
                        </Badge>
                      )}
                    </Show>
                    <button
                      type="button"
                      class="oc-goal-popover__icon-btn"
                      aria-disabled={busy() || undefined}
                      aria-pressed={mode() === "about"}
                      aria-label={mode() === "about" && guideReturn() ? t("continuous_goal.back_to_form") : t("continuous_goal.learn")}
                      title={mode() === "about" && guideReturn() ? t("continuous_goal.back_to_form") : t("continuous_goal.learn")}
                      onClick={() => {
                        if (!busy()) open(mode() === "about" && guideReturn() ? guideReturn()! : "about")
                      }}
                    >
                      <Icon name="info-circle" size="compact" />
                    </button>
                    <button
                      type="button"
                      class="oc-goal-popover__icon-btn"
                      aria-disabled={busy() || undefined}
                      aria-label={t("common.close")}
                      title={t("common.close")}
                      onClick={() => {
                        if (busy()) return
                        setMode(null)
                        setGuideReturn(undefined)
                      }}
                      ref={(element) => { refs.closeControl = element }}
                    >
                      <Icon name="close" size="compact" />
                    </button>
                  </div>
                </div>
                <div class="oc-goal-popover__body">
                  <Show
                    when={!hudLoadError()}
                    fallback={
                      <Feedback
                        tone="error"
                        title={errorSummary(projection.error)}
                        details={formatErrorDetails(projection.error)}
                        actions={
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            tone="neutral"
                            data-ui="continuous-goal-retry"
                            disabled={initialLoading() || !source()}
                            aria-disabled={(busy() || projection.loading) || undefined}
                            aria-busy={projection.loading || undefined}
                            onClick={() => {
                              if (!busy() && !initialLoading() && !projection.loading && source()) {
                                retryProjection({ reopenHud: true })
                              }
                            }}
                          >
                            {t(projection.loading ? "common.retrying" : "common.retry")}
                          </Button>
                        }
                      >
                        {t("continuous_goal.error.inline")}
                      </Feedback>
                    }
                  >
                    {renderFormContent()}
                  </Show>
                </div>
                <div class="oc-goal-popover__footer">
                  <div class="oc-goal-popover__footer-start">
                    <Show when={mode() === "about" && guideReturn()}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        aria-disabled={busy() || undefined}
                        onClick={() => {
                          if (!busy()) open(guideReturn()!)
                        }}
                      >
                        {t("continuous_goal.back_to_form")}
                      </Button>
                    </Show>
                    <Show when={mode() === "complete"}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        aria-disabled={busy() || undefined}
                        onClick={() => {
                          if (!busy()) open("details")
                        }}
                      >
                        {t("floating_hud.goal_back")}
                      </Button>
                    </Show>
                    <Show when={!props.readOnly && !hudLoadError() && mode() === "details" && editing() && editing()!.status !== "complete"}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        disabled={staticDisabled()}
                        aria-disabled={busy() || undefined}
                        onClick={() => {
                          if (!disabled()) open("complete")
                        }}
                      >
                        {t("continuous_goal.mark_complete")}
                      </Button>
                    </Show>
                  </div>
                  <div class="oc-goal-popover__footer-end">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      aria-disabled={busy() || undefined}
                      onClick={() => {
                        if (busy()) return
                        setMode(null)
                        setGuideReturn(undefined)
                      }}
                    >
                      {t("common.close")}
                    </Button>
                    <Show when={!props.readOnly && !hudLoadError() && hasForm() && mode() === "details" && editing()?.status === "complete"}>
                      <Button
                        type="button"
                        variant="solid"
                        size="sm"
                        tone="accent"
                        aria-disabled={busy() || undefined}
                        onClick={() => {
                          if (!busy()) open("create")
                        }}
                      >
                        {t("continuous_goal.new")}
                      </Button>
                    </Show>
                    <Show when={!props.readOnly && !hudLoadError() && hasForm() && source() && (editing()?.status !== "complete" || mode() === "create")}>
                      <Button type="submit" form={formID} variant="solid" size="sm" tone="accent"
                        data-ui="continuous-goal-submit"
                        disabled={staticSubmitDisabled()}
                        aria-disabled={busy() || undefined}
                        aria-busy={busy() || undefined}>
                        {t(
                          busy()
                            ? "continuous_goal.saving"
                            : mode() === "create"
                              ? CREATE_ACTION_LABEL_KEY
                              : mode() === "complete"
                                ? "continuous_goal.mark_complete"
                                : resume()
                                  ? "continuous_goal.save_resume"
                                  : editing()?.status === "budget_limited"
                                    ? "continuous_goal.save_paused"
                                    : "common.save",
                        )}
                      </Button>
                    </Show>
                  </div>
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </span>
      </Show>
    </Show>
  )
}
