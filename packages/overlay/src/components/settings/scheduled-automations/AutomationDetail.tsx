import { Feedback } from "../../ui/Feedback"
import { createEffect, createMemo, For, Show } from "solid-js"
import { localeTag, t } from "../../../utils/i18n"
import { formatLocalizedSessionTitle } from "../../../utils/session-title"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Disclosure } from "../../ui/Disclosure"
import { Icon } from "../../ui/Icon"
import { handleInlineFormEscape } from "../inline-form-escape"
import { connectedModelOptions } from "../../../services/llm"
import { shouldShowAutomationTargetStart } from "../../../services/automations"
import {
  type ScheduledAutomationsController, reasoningLabel, formatTimestamp,
  automationTiming, recurrenceSummary, statusTone, automationHistoryRows, historyOutcome, resolveAutomationModelDisplay,
} from "./model"
import type { createAutomationViewModel } from "./automation-view-model"

function formatRunDuration(startedAt: number | null, completedAt: number | null): string | undefined {
  if (startedAt === null || completedAt === null || !Number.isFinite(completedAt) || completedAt < startedAt) return undefined
  const ms = Math.round(completedAt - startedAt)
  if (ms < 1000) return t("automations.duration_ms", { ms: new Intl.NumberFormat(localeTag()).format(ms) })
  const totalSeconds = Math.round(ms / 100) / 10
  if (totalSeconds < 60) {
    return t("automations.duration_sec", {
      seconds: new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 1 }).format(totalSeconds),
    })
  }
  const rounded = Math.round(ms / 1000)
  const minutes = Math.floor(rounded / 60)
  const seconds = rounded % 60
  return t("automations.duration_min_sec", {
    minutes: new Intl.NumberFormat(localeTag()).format(minutes),
    seconds: new Intl.NumberFormat(localeTag()).format(seconds),
  })
}

function isAutomationTargetUnavailable(automation: {
  target: { scope: string }
  targetSession: { id: string } | null
}): boolean {
  return automation.target.scope === "session" && !automation.targetSession
}

function formatAutomationFailure(rawError: string): {
  title?: string
  summary: string
  details: string
} {
  if (rawError.includes("MissingModelConfigError") || /no model configured/i.test(rawError)) {
    return {
      title: t("chat.model_config_failed_title"),
      summary: t("chat.model_config_failed_inline"),
      details: rawError,
    }
  }
  return {
    summary: t("automations.outcome.failed"),
    details: rawError,
  }
}

export function AutomationDetail(props: {
  controller: ScheduledAutomationsController
  view: ReturnType<typeof createAutomationViewModel>
  automation: () => NonNullable<ReturnType<ScheduledAutomationsController["selected"]>>
}) {
  const { automation, controller, view } = props
  const {
    selectedPending, selectedRecurrence, detailProjectIDs, detailSessionID,
    runsByID, firstRunInProgress, checkingStatus,
  } = view
  const {
    refs, busyAction, runningAutomationID, hasUnconfirmedRun, statusNeedsCheck, deletionNeedsRetry,
    selectedRunState, displayName, runProjectLabel, loadRuns, returnToList, beginEdit, performRun,
    performStatusChange, confirmRemoveAutomation, openRunSession, projectsByID,
  } = controller
  const acceptedFires = () => selectedRunState()?.fires
  const history = createMemo(() => automationHistoryRows(acceptedFires() ?? [], runsByID()))
  const historyKeys = createMemo(() => [...history().keys()])
  let runNowButton: HTMLButtonElement | undefined
  let runNowOwnedFocus = false
  const runNowDisabled = () =>
    deletionNeedsRetry(automation().id) ||
    isAutomationTargetUnavailable(automation()) ||
    (selectedPending() && !hasUnconfirmedRun(automation().id))
  createEffect(() => {
    const disabled = runNowDisabled()
    if (!disabled) return
    if (!runNowOwnedFocus && document.activeElement !== runNowButton) return
    runNowOwnedFocus = false
    queueMicrotask(() => {
      const active = document.activeElement
      if (active && active !== document.body && active !== document.documentElement && active !== runNowButton) {
        return
      }
      const target = refs.detailBackButton
      if (target?.isConnected && !target.disabled) {
        target.focus({ preventScroll: true })
      }
    })
  })
  return (
    <div
      class="automation-detail-view"
      data-ui="automation-detail-view"
      onKeyDown={(event) =>
        handleInlineFormEscape(
          event,
          () => returnToList(automation().id),
          Boolean(busyAction()) || checkingStatus(),
        )
      }
    >
    <div class="settings-detail-toolbar automation-detail-toolbar">
      <Button
        ref={(element) => { refs.detailBackButton = element }}
        type="button"
        class="automation-back"
        variant="outline"
        size="sm"
        tone="neutral"
        aria-disabled={Boolean(busyAction()) || checkingStatus() || undefined}
        aria-busy={checkingStatus() || undefined}
        onClick={() => {
          if (!busyAction() && !checkingStatus()) returnToList(automation().id)
        }}
      >
        <Icon name="nav-back" />
        {t("automations.back")}
      </Button>
    </div>
    <header class="automation-detail-header">
      <div>
        <div class="automation-detail-heading">
          <h3>{displayName(automation())}</h3>
          <Badge tone={statusNeedsCheck() || deletionNeedsRetry(automation().id) ? "neutral" : statusTone(automation().status)}>
            {t(deletionNeedsRetry(automation().id) ? "automations.deletion_unconfirmed"
              : statusNeedsCheck() ? "automations.status.unconfirmed" : `automations.status.${automation().status}`)}
          </Badge>
          <Show when={!statusNeedsCheck() && !deletionNeedsRetry(automation().id) && isAutomationTargetUnavailable(automation())}>
            <Badge tone="warn" data-ui="automation-target-unavailable">
              {t("automations.session_target_unavailable")}
            </Badge>
          </Show>
        </div>
        <Show when={selectedRecurrence()}>{(parsed) => <p>{recurrenceSummary(parsed())}</p>}</Show>
      </div>
      <div class="automation-detail-actions">
        <Button
          ref={(element) => { runNowButton = element }}
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          data-ui="automation-run-now"
          disabled={runNowDisabled()}
          onFocus={() => { runNowOwnedFocus = true }}
          onBlur={(event) => {
            if (event.relatedTarget && event.relatedTarget !== document.body) {
              runNowOwnedFocus = false
            }
          }}
          aria-disabled={Boolean(busyAction()) || checkingStatus() || undefined}
          aria-busy={runningAutomationID() === automation().id || undefined}
          title={isAutomationTargetUnavailable(automation())
            ? t("automations.session_target_unavailable")
            : hasUnconfirmedRun(automation().id) ? t("automations.retry_run_hint") : undefined}
          onClick={() => {
            if (!busyAction() && !checkingStatus() && !isAutomationTargetUnavailable(automation())) {
              void performRun(automation().id)
            }
          }}
        >
          <Icon name={runningAutomationID() === automation().id ? "loading" : "run"} />
          {t(runningAutomationID() === automation().id ? "automations.running" : hasUnconfirmedRun(automation().id)
            ? "automations.retry_run" : "automations.run_now")}
        </Button>
        <Button
          ref={(element) => { props.controller.refs.detailEditButton = element }}
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          data-ui="automation-edit"
          disabled={selectedPending() || deletionNeedsRetry(automation().id)}
          aria-disabled={Boolean(busyAction()) || checkingStatus() || undefined}
          onClick={() => {
            if (!busyAction() && !checkingStatus()) beginEdit()
          }}
        >
          <Icon name="edit" />
          {t("common.edit")}
        </Button>
        <Button
          ref={(element) => { props.controller.refs.detailStatusButton = element }}
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          data-ui="automation-status"
          disabled={selectedPending() || statusNeedsCheck() || deletionNeedsRetry(automation().id)}
          aria-disabled={Boolean(busyAction()) || undefined}
          aria-busy={busyAction() === automation().id || undefined}
          onClick={() => {
            if (!busyAction()) void performStatusChange(automation())
          }}
        >
          {automation().status === "active" ? t("automations.pause") : t("automations.resume")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          tone="danger"
          disabled={selectedPending() || deletionNeedsRetry(automation().id)}
          aria-disabled={Boolean(busyAction()) || checkingStatus() || undefined}
          onClick={() => {
            if (!busyAction() && !checkingStatus()) void confirmRemoveAutomation(automation(), "detail")
          }}
        >
          <Icon name="delete" />
          {t("automations.delete")}
        </Button>
      </div>
    </header>

    <div class="automation-metadata-grid" data-scope={automation().target.scope}>
      <div>
        <span>{t("automations.scope")}</span>
        <strong>{t(`automations.scope.${automation().target.scope}`)}</strong>
      </div>
      <Show when={automation().target.scope === "project"}>
        <div>
          <span>{t("automations.execution")}</span>
          <strong>{t(`automations.execution.${automation().executionMode}`)}</strong>
        </div>
      </Show>
      <div>
        <span>{t(selectedPending() ? "automations.current_run" : "automations.next")}</span>
        <strong class="automation-detail-next-run">{statusNeedsCheck() || deletionNeedsRetry(automation().id)
          ? t("automations.status.unconfirmed") : automationTiming(automation())}</strong>
      </div>
      <div>
        <span>{t("automations.last")}</span>
        <strong class="automation-detail-last-run">{!automation().lastRun && hasUnconfirmedRun(automation().id)
          ? t("automations.last_run_unconfirmed") : formatTimestamp(automation().lastRun)}</strong>
      </div>
      <div class="automation-metadata-cell--model">
        <span>{t("automations.model")}</span>
        {(() => {
          const modelDisplay = createMemo(() =>
            resolveAutomationModelDisplay(
              automation().model,
              automation().target.scope,
              connectedModelOptions(),
            ),
          )
          return (
            <>
              <strong
                class="automation-detail-model"
                title={modelDisplay().secondary ?? modelDisplay().primary}
              >
                {modelDisplay().primary}
              </strong>
              <Show when={modelDisplay().secondary}>
                {(modelKey) => <span class="automation-detail-model-id">{modelKey()}</span>}
              </Show>
            </>
          )
        })()}
      </div>
      <div>
        <span>{t("automations.reasoning")}</span>
        <strong>{reasoningLabel(automation().reasoningEffort ?? "")}</strong>
      </div>
      <div>
        <span>{t("automations.failures")}</span>
        <strong>{automation().failureCount.toLocaleString(localeTag())}</strong>
      </div>
    </div>

    <Show when={selectedRecurrence()?.preset === "custom"}>
      <Disclosure.Root variant="surface">
        <Disclosure.Trigger>{t("automations.recurrence.rule_details")}</Disclosure.Trigger>
        <Disclosure.Content>
          <pre class="automation-recurrence-rule">{automation().recurrence}</pre>
        </Disclosure.Content>
      </Disclosure.Root>
    </Show>

    <Show when={detailProjectIDs().length > 0}>
      <section class="automation-target-summary">
        <h4>{t("automations.project_targets")}</h4>
        <ul class="automation-target-summary-list">
          <For each={detailProjectIDs()}>
            {(id) => {
              const project = () => projectsByID().get(id)
              return (
                <li>
                  <strong>{project()?.name ?? id}</strong>
                  <Show when={project()}>{(value) => <small>{value().directory}</small>}</Show>
                </li>
              )
            }}
          </For>
        </ul>
      </section>
    </Show>

    <Show when={detailSessionID()}>
      {(sessionId) => (
        <section class="automation-target-summary">
          <h4>{t("automations.linked_conversation")}</h4>
          <ul class="automation-target-summary-list">
            <li>
              <strong>
                {automation().targetSession?.title
                  ? formatLocalizedSessionTitle(automation().targetSession!.title)
                  : t("automations.session_target_unavailable")}
              </strong>
              <small>{t("automations.session_target_exact", { session: sessionId() })}</small>
              <Show when={automation().targetSession}>{(session) => <small>{session().directory}</small>}</Show>
            </li>
          </ul>
        </section>
      )}
    </Show>

    <section class="automation-prompt">
      <h4>{t("automations.prompt")}</h4>
      <p>{automation().prompt}</p>
      <Show when={automation().lastError}>
        {(rawError) => {
          const failure = () => formatAutomationFailure(rawError())
          return (
            <Feedback
              tone="error"
              title={failure().title}
              details={failure().details}
              data-ui="automation-last-error"
            >
              {failure().summary}
            </Feedback>
          )
        }}
      </Show>
    </section>

    <section class="automation-history">
      <div class="automation-section-heading">
        <h4>{t("automations.history")}</h4>
        <Button
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          aria-disabled={Boolean(busyAction()) || selectedRunState()?.pending || undefined}
          aria-busy={selectedRunState()?.pending || undefined}
          onClick={() => {
            if (!busyAction() && !selectedRunState()?.pending) {
              void loadRuns(automation().id, { skipPending: true, refreshSummary: true })
            }
          }}
        >
          <Icon name="refresh" />
          {t(selectedRunState()?.error
            ? (selectedRunState()?.pending ? "common.retrying" : "common.retry")
            : "common.refresh")}
        </Button>
      </div>
      <Show when={selectedRunState()?.error}>
        {(problem) => (
          <Feedback tone="error" details={problem().details}>
            <div>{t(problem().messageKey)}</div>
            <Show when={acceptedFires()}>
              <div>{t("automations.history_last_confirmed")}</div>
            </Show>
          </Feedback>
        )}
      </Show>
      <Show when={selectedRunState()?.pending && !selectedRunState()?.error}>
        <p class="automation-history-empty" role="status">
          {t(acceptedFires() ? "automations.history_refreshing" : "common.loading")}
        </p>
      </Show>
      <Show when={!selectedRunState()}>
        <p class="automation-history-empty">{t("automations.history_not_loaded")}</p>
      </Show>
      <Show when={acceptedFires()}>
        <Show
          when={historyKeys().length > 0}
          fallback={
            <p
              class="automation-history-empty"
              role={firstRunInProgress() ? "status" : undefined}
            >
              {t(
                firstRunInProgress()
                  ? "automations.history_first_run_pending"
                  : "automations.history_empty",
              )}
            </p>
          }
        >
          <div class="automation-run-list">
            <For each={historyKeys()}>
              {(key) => (
                <Show when={history().get(key)}>
                  {(row) => {
                    const fire = () => row().fire
                    const target = () => row().target
                    const heading = () => !target() || fire().runs.length === 1
                    const outcome = createMemo(() => historyOutcome(row()))
                    const targetStart = () => {
                      const member = target()
                      if (
                        member &&
                        shouldShowAutomationTargetStart({
                          heading: heading(),
                          fireStartedAt: fire().startedAt,
                          targetStartedAt: member.startedAt,
                          formatTimestamp: (value) => formatTimestamp(value, "medium"),
                        })
                      ) {
                        return member.startedAt
                      }
                    }
                    const occurrenceLabel = () => formatTimestamp(fire().startedAt, targetStart() ? "medium" : "short")
                    const duration = () => {
                      const receipt = target() ?? fire()
                      return formatRunDuration(receipt.startedAt, receipt.completedAt)
                    }
                    const error = () => fire().runs.length === 0 ? fire().error : target()?.error
                    return (
                      <div class="automation-run-row" data-fire-id={fire().fireId} data-run-id={target()?.id}>
                        <Badge tone={outcome().tone} size="sm">{outcome().label}</Badge>
                        <Show when={heading()}>
                          <Badge tone="neutral" size="sm" data-ui="automation-run-origin">
                            {t(`automations.origin.${fire().origin}`)}
                          </Badge>
                          <span>{occurrenceLabel()}</span>
                          <Show when={fire().retryAt !== null}>
                            <span class="automation-run-row__duration">
                              {t("automations.retry_at", { value: formatTimestamp(fire().retryAt, "medium") })}
                            </span>
                          </Show>
                        </Show>
                        <Show when={targetStart()}>
                          {(start) => (
                            <span class="automation-run-row__duration" data-ui="automation-run-target-start">
                              {t("automations.target_started", { time: formatTimestamp(start(), "medium") })}
                            </span>
                          )}
                        </Show>
                        <Show when={duration()}>
                          {(value) => (
                            <span class="automation-run-row__duration" data-ui="automation-run-duration">
                              {value()}
                            </span>
                          )}
                        </Show>
                        <Show when={row().run}>
                          {(run) => (
                            <Show
                              when={run().session}
                              fallback={<span class="automation-run-row__project">{runProjectLabel(run()) ?? "—"}</span>}
                            >
                              {(session) => (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="mini"
                                  tone="neutral"
                                  data-ui="automation-open-session"
                                  aria-label={[
                                    session().title || session().id,
                                    runProjectLabel(run()),
                                    occurrenceLabel(),
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                  aria-disabled={(Boolean(busyAction()) && runningAutomationID() !== automation().id) || undefined}
                                  onClick={() => {
                                    if (!busyAction() || runningAutomationID() === automation().id) {
                                      void openRunSession(session())
                                    }
                                  }}
                                >
                                  <Icon name="message" />
                                  <span class="automation-run-row__session-label">
                                    <span>{session().title || session().id}</span>
                                    <Show when={runProjectLabel(run())}>
                                      {(label) => <span class="automation-run-row__project">{label()}</span>}
                                    </Show>
                                  </span>
                                </Button>
                              )}
                            </Show>
                          )}
                        </Show>
                        <Show when={error()}>
                          {(rawError) => {
                            const failure = () => formatAutomationFailure(rawError())
                            return (
                              <Feedback
                                class="automation-run-row__error-feedback"
                                tone="error"
                                title={failure().title}
                                details={failure().details}
                                data-ui="automation-run-error"
                                data-run-id={target()?.id}
                              >
                                {failure().summary}
                              </Feedback>
                            )
                          }}
                        </Show>
                      </div>
                    )
                  }}
                </Show>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </section>
    </div>
  )
}
