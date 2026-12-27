import { Feedback } from "../../ui/Feedback"
import { createMemo, For, Show } from "solid-js"
import { parseAutomationRecurrence } from "../../../services/automation-recurrence"
import { localeTag, t } from "../../../utils/i18n"
import { formatLocalizedSessionTitle } from "../../../utils/session-title"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Disclosure } from "../../ui/Disclosure"
import { Icon } from "../../ui/Icon"
import { SearchField } from "../../ui/SearchField"
import { SegmentedControl } from "../../ui/SegmentedControl"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow, SettingsSurface } from "../layout"
import { handleInlineFormEscape } from "../inline-form-escape"
import { connectedModelOptions } from "../../../services/llm"
import {
  type ScheduledAutomationsController, automationSuggestions, reasoningLabel, formatTimestamp,
  automationTiming, recurrenceTiming, recurrenceSummary, statusTone, outcomeTone, resolveAutomationModelDisplay,
} from "./model"
import { createAutomationViewModel } from "./automation-view-model"
import { AutomationEditor } from "./AutomationEditor"

function formatRunDuration(startedAt: number, completedAt: number | null): string | undefined {
  if (completedAt === null || !Number.isFinite(completedAt) || completedAt < startedAt) return undefined
  const ms = Math.round(completedAt - startedAt)
  if (ms < 1000) return t("automations.duration_ms", { ms: new Intl.NumberFormat(localeTag()).format(ms) })
  const totalSeconds = ms / 1000
  if (totalSeconds < 60) {
    return t("automations.duration_sec", {
      seconds: new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 1 }).format(totalSeconds),
    })
  }
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = Math.round(totalSeconds % 60)
  return t("automations.duration_min_sec", {
    minutes: new Intl.NumberFormat(localeTag()).format(minutes),
    seconds: new Intl.NumberFormat(localeTag()).format(seconds),
  })
}

function runOriginLabel(origin: string | undefined): string {
  switch (origin) {
    case "manual_api":
      return t("automations.origin.manual_api")
    case "manual_tool":
      return t("automations.origin.manual_tool")
    default:
      return t("automations.origin.scheduled")
  }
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

export function ScheduledAutomationsView(props: { controller: ScheduledAutomationsController }) {
  const controller = props.controller
  const view = createAutomationViewModel(controller)
  const {
    renderIntro, selectedPending, selectedRecurrence, detailProjectIDs, detailSessionID, acceptedRunItems,
    runsByID, runIDs, firstRunInProgress, checkingStatus, canBrowseAutomations, searchKeyboardHintID, automationNavigation,
    feedbackRetryLabel, filterOptions, scopeFilterOptions, projectReadFeedback,
  } = view
  const {
    refs, loading, busyAction, runningAutomationID, hasUnconfirmedRun, showForm, displayedError,
    initialLoadError, feedbackRetryPending, statusNeedsCheck, deletionNeedsRetry, listActionDisabled,
    automationsByID, selectedID, selected, selectedRunState, filteredAutomations, filtersActive, search,
    setSearch, filter, setFilter, scopeFilter, setScopeFilter, clearFilters, targetLabel, runProjectLabel,
    deletionLabel, loadRuns, selectAutomation, beginCreate, beginSuggestion, returnToList, beginEdit,
    performRun, performStatusChange, confirmRemoveAutomation, openRunSession, scope, projectRead,
    projectsByID, projectSearchIncomplete,
  } = controller

  return (
    <SettingsPanel class="scheduled-automations-panel" data-ui="scheduled-automations">
      {renderIntro()}

      <SettingsGroup>
        <SettingsSurface class="automations-layout" data-drill-in={showForm() ? "form" : selected() ? "detail" : undefined}>
          <Show when={displayedError()}>
            {(problem) => (
              <Feedback
                ref={(element) => { refs.errorFeedbackElement = element }}
                tabIndex={-1}
                tone={problem().tone ?? "error"}
                details={problem().details}
                actions={
                  (problem().openProviders || problem().retry) ? (
                    <>
                      <Show when={problem().openProviders}>
                        {(openProviders) => (
                          <Button
                            type="button"
                            variant="outline"
                            size="mini"
                            tone="neutral"
                            data-ui="automation-open-providers"
                            disabled={Boolean(busyAction())}
                            onClick={() => {
                              if (!busyAction()) openProviders()()
                            }}
                          >
                            {t("automations.error.open_providers")}
                          </Button>
                        )}
                      </Show>
                      <Show when={problem().retry}>
                        {(retry) => (
                          <Button
                            type="button"
                            variant={initialLoadError() ? "outline" : "ghost"}
                            size={initialLoadError() ? "sm" : "mini"}
                            tone="neutral"
                            ref={(element) => (refs.errorRetryButton = element)}
                            disabled={!problem().source && Boolean(busyAction())}
                            aria-disabled={Boolean(problem().source) && (feedbackRetryPending() || Boolean(busyAction())) || undefined}
                            aria-busy={feedbackRetryPending() || undefined}
                            onClick={() => {
                              if (!busyAction() && !feedbackRetryPending()) retry()()
                            }}
                          >
                            <Icon name="refresh" />
                            {t(feedbackRetryLabel(problem().source))}
                          </Button>
                        )}
                      </Show>
                    </>
                  ) : undefined
                }
              >
                {t(problem().messageKey, problem().messageParams)}
              </Feedback>
            )}
          </Show>
          <Show when={!showForm() || scope() !== "project"}>{projectReadFeedback(false)}</Show>
          <Show when={!initialLoadError()}>
          <aside ref={(element) => { refs.listElement = element }} class="automations-list" aria-label={t("automations.list")}>
            <SearchField
              clearable
              class="automations-search"
              size="md"
              value={search()}
              inputRef={(element) => (refs.listSearchInput = element)}
              placeholder={t("automations.search_placeholder")}
              ariaDescribedBy={canBrowseAutomations() ? searchKeyboardHintID : undefined}
              ariaKeyShortcuts={canBrowseAutomations() ? "ArrowUp ArrowDown" : undefined}
              onValueChange={setSearch}
              resultFocusTarget={automationNavigation.resultFocusTarget}
              disabled={Boolean(busyAction())}
            />
            <Show when={canBrowseAutomations()}>
              <p id={searchKeyboardHintID} class="automations-muted automations-search-hint">
                {t("automations.search_page_navigation")}
              </p>
            </Show>
            <div class="automations-filters">
              <SegmentedControl
                class="automations-filter"
                options={filterOptions()}
                value={filter()}
                ariaLabel={t("automations.filter_label")}
                onChange={setFilter}
              />
              <SegmentedControl
                class="automations-filter"
                options={scopeFilterOptions()}
                value={scopeFilter()}
                ariaLabel={t("automations.scope_filter_label")}
                onChange={setScopeFilter}
              />
            </div>
            <Show when={!loading()} fallback={<SettingsEmpty>{t("common.loading")}</SettingsEmpty>}>
              <Show
                when={filteredAutomations().length > 0}
                fallback={
                  <SettingsEmpty>
                    <span role="status">
                      {projectSearchIncomplete()
                        ? t(projectRead().status === "failed" ? "automations.project_search_incomplete" : "automations.project_targets_loading")
                        : t(filtersActive() ? "automations.filtered_empty" : "automations.empty")}
                    </span>
                    <Show when={filtersActive()}>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="neutral"
                        disabled={Boolean(busyAction())}
                        onClick={clearFilters}
                      >
                        {t("automations.clear_filters")}
                      </Button>
                    </Show>
                  </SettingsEmpty>
                }
              >
                <div class="automations-rows">
                  <For each={filteredAutomations().map(({ id }) => id)}>
                    {(id) => (
                      <Show when={automationsByID().get(id)}>
                        {(automation) => {
                          const summary = createMemo(() => recurrenceSummary(parseAutomationRecurrence(automation().recurrence)))
                          const actionDisabled = () => listActionDisabled(id)
                          return (
                            <div class="automation-list-row">
                              <SettingsRow
                                as="button"
                                class="automation-list-item"
                                interactive
                                customContent
                                data-automation-id={id}
                                data-status={automation().status}
                                data-selected={String(selectedID() === id)}
                                aria-keyshortcuts={actionDisabled() ? undefined : "ArrowUp ArrowDown PageUp PageDown Escape"}
                                disabled={actionDisabled()}
                                onKeyDown={automationNavigation.handleResultKeyDown}
                                onClick={() => selectAutomation(id)}
                              >
                                <Icon name={automation().status === "active" ? "run" : "scheduled"} />
                                <span class="automation-list-item__copy">
                                  <span class="automation-list-item__top">
                                    <strong title={automation().name}>{automation().name}</strong>
                                    <span title={targetLabel(automation())}>{targetLabel(automation())}</span>
                                  </span>
                                  <span class="automation-list-item__timing">
                                    <span class="automation-list-item__next">
                                      {deletionNeedsRetry(id) ? t("automations.deletion_unconfirmed") : automationTiming(automation(), true)}
                                    </span>
                                    <span class="automation-list-item__rule" title={summary()}>
                                      {summary()}
                                    </span>
                                  </span>
                                </span>
                              </SettingsRow>
                              <Button
                                type="button"
                                class="automation-list-delete"
                                variant="outline"
                                size="mini"
                                tone="danger"
                                title={deletionLabel(automation())}
                                aria-label={deletionLabel(automation())}
                                disabled={actionDisabled() || Boolean(automation().pendingState)}
                                onClick={() => void confirmRemoveAutomation(automation(), "list")}
                              >
                                <Icon name="delete" />
                              </Button>
                            </div>
                          )
                        }}
                      </Show>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
            <Show when={!loading() && !filtersActive()}>
              <section class="automation-suggestions">
                <h2>{t("automations.suggestions")}</h2>
                <For each={automationSuggestions()}>
                  {(suggestion) => (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      class="automation-suggestion oc-action-tile"
                      aria-disabled={loading() || Boolean(busyAction()) || undefined}
                      onClick={() => {
                        if (!loading() && !busyAction()) beginSuggestion(suggestion)
                      }}
                    >
                      <Icon name={suggestion.icon} />
                      <span>
                        <span class="automation-suggestion__title">
                          <strong>{suggestion.name}</strong>
                          <span>{recurrenceTiming(suggestion.preset, suggestion.time, suggestion.weekday)}</span>
                        </span>
                        <span class="automation-suggestion__description">{suggestion.description}</span>
                      </span>
                    </Button>
                  )}
                </For>
              </section>
            </Show>
          </aside>

          <section class="automations-detail">
            <Show when={!loading() || checkingStatus()} fallback={<SettingsEmpty>{t("common.loading")}</SettingsEmpty>}>
              <Show
                when={showForm()}
                fallback={
                  <Show
                    when={selected()}
                    fallback={
                      <div class="automations-welcome">
                      <Icon name="scheduled" />
                      <h3>{t("automations.empty_title")}</h3>
                      <p>{t("automations.empty_body")}</p>
                      <Button
                        type="button"
                        variant="solid"
                        size="md"
                        tone="accent"
                        aria-disabled={loading() || Boolean(busyAction()) || undefined}
                        onClick={() => {
                          if (!loading() && !busyAction()) beginCreate()
                        }}
                      >
                        {t("automations.new")}
                      </Button>
                      </div>
                    }
                  >
                    {(automation) => (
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
                            <h3>{automation().name}</h3>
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
                            type="button"
                            variant="outline"
                            size="sm"
                            tone="neutral"
                            data-ui="automation-run-now"
                            disabled={deletionNeedsRetry(automation().id) ||
                              isAutomationTargetUnavailable(automation()) ||
                              (selectedPending() && !hasUnconfirmedRun(automation().id))}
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

                      <div class="automation-metadata-grid">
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
                        <div>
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
                              <Show when={acceptedRunItems()}>
                                <div>{t("automations.history_last_confirmed")}</div>
                              </Show>
                            </Feedback>
                          )}
                        </Show>
                        <Show when={selectedRunState()?.pending && !selectedRunState()?.error}>
                          <p class="automation-history-empty" role="status">
                            {t(acceptedRunItems() ? "automations.history_refreshing" : "common.loading")}
                          </p>
                        </Show>
                        <Show when={!selectedRunState()}>
                          <p class="automation-history-empty">{t("automations.history_not_loaded")}</p>
                        </Show>
                        <Show when={acceptedRunItems()}>
                          <Show
                            when={runIDs().length > 0}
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
                              <For each={runIDs()}>
                                {(runID) => (
                                  <Show when={runsByID().get(runID)}>
                                    {(run) => {
                                      const occurrenceStart = () =>
                                        typeof run().fireStartedAt === "number" ? run().fireStartedAt! : run().startedAt
                                      const occurrenceLabel = () => formatTimestamp(occurrenceStart())
                                      const targetStartLabel = () => formatTimestamp(run().startedAt)
                                      return (
                                        <div class="automation-run-row">
                                          <Badge
                                            tone={run().disposition === "target_deleted" ? "warn" : outcomeTone(run().outcome)}
                                            size="sm"
                                          >
                                            {run().disposition === "superseded"
                                              ? t("automations.outcome.stopped")
                                              : run().disposition === "target_deleted"
                                                ? t("automations.disposition.target_deleted")
                                                : t(`automations.outcome.${run().outcome}`)}
                                          </Badge>
                                          <Badge tone="neutral" size="sm" data-ui="automation-run-origin">
                                            {runOriginLabel("origin" in run() ? (run() as { origin?: string }).origin : undefined)}
                                          </Badge>
                                          <span>{occurrenceLabel()}</span>
                                          <Show when={targetStartLabel() !== occurrenceLabel()}>
                                            <span class="automation-run-row__duration" data-ui="automation-run-target-start">
                                              {t("automations.target_started", { time: targetStartLabel() })}
                                            </span>
                                          </Show>
                                          <Show when={formatRunDuration(run().startedAt, run().completedAt)}>
                                            {(duration) => (
                                              <span class="automation-run-row__duration" data-ui="automation-run-duration">
                                                {duration()}
                                              </span>
                                            )}
                                          </Show>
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
                                          <Show when={run().error}>
                                            {(rawError) => {
                                              const failure = () => formatAutomationFailure(rawError())
                                              return (
                                                <Feedback
                                                  class="automation-run-row__error-feedback"
                                                  tone="error"
                                                  title={failure().title}
                                                  details={failure().details}
                                                  data-ui="automation-run-error"
                                                data-run-id={runID}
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
                    )}
                  </Show>
                }
              >
                <AutomationEditor controller={controller} view={view} />
              </Show>
            </Show>
          </section>
          </Show>
        </SettingsSurface>
      </SettingsGroup>
    </SettingsPanel>
  )
}
