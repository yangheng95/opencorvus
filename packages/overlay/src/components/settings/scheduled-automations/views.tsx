import { Feedback } from "../../ui/Feedback"
import { createMemo, For, Show } from "solid-js"
import {
  matchesAutomationTimeZone,
  parseAutomationRecurrence,
  type AutomationWeekday,
} from "../../../services/automation-recurrence"
import { localeTag, t } from "../../../utils/i18n"
import { guardNativeFormEnter, isFormSubmitShortcut, isPlainEscapeKey } from "../../../utils/keyboard"
import { matchesSearchTerms } from "../../../services/text-search"
import { AutoGrowTextarea } from "../../ui/AutoGrowTextarea"
import { Badge } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Disclosure } from "../../ui/Disclosure"
import { Icon } from "../../ui/Icon"
import { ListboxItem, ListboxRoot } from "../../ui/Listbox"
import { ComboboxControl } from "../../ui/ComboboxControl"
import { SearchField } from "../../ui/SearchField"
import { SegmentedControl } from "../../ui/SegmentedControl"
import { SelectControl } from "../../ui/SelectControl"
import { TextField } from "../../ui/TextField"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow, SettingsSurface } from "../layout"
import { handleInlineFormEscape } from "../inline-form-escape"
import { ScheduledCalendarField } from "../ScheduledCalendarField"
import {
  type AutomationModelOption, type AutomationProjectOption, projectChoiceLabel, projectChoiceDirectory,
  type ScheduledAutomationsController, automationSuggestions, scopeOptions, executionOptions, recurrenceOptions,
  reasoningLabel, selectOption, formatTimestamp, automationTiming, recurrenceTiming, recurrenceSummary, statusTone,
  outcomeTone, modelOptionLabel,
} from "./model"
import { createAutomationViewModel } from "./automation-view-model"
import { canSubmitAutomationDraft } from "./draft"

export function ScheduledAutomationsView(props: { controller: ScheduledAutomationsController }) {
  const controller = props.controller
  const {
    renderIntro, selectedProjectKeys, visibleSelectedProjects, selectedPending, selectedRecurrence, detailProjectIDs,
    detailSessionID, acceptedRunItems, runsByID, runIDs, checkingStatus, canBrowseAutomations, searchKeyboardHintID,
    automationNavigation, feedbackRetryLabel, filterOptions, scopeFilterOptions, reasoningOptions,
    selectedReasoningOption, selectedTimeZoneOption, validSessionTarget, projectReadFeedback,
  } = createAutomationViewModel(controller)
  const {
    refs, loading, saving, busyAction, runningAutomationID, hasUnconfirmedRun, showForm, creating, editDirty, displayedError,
    initialLoadError, feedbackRetryPending, statusNeedsCheck, deletionNeedsRetry, listActionDisabled,
    automationsByID, selectedID, selected, selectedRunState, filteredAutomations, filtersActive, search, setSearch,
    filter, setFilter, scopeFilter, setScopeFilter, clearFilters, targetLabel, runProjectLabel, deletionLabel,
    loadRuns, selectAutomation, beginCreate, beginSuggestion, returnToList, beginEdit, cancelForm, submitForm,
    performRun, performStatusChange, confirmRemoveAutomation, openRunSession, scope, selectScope, sessionTargetID,
    sessionTargetTitle, missingOpenedSession, projectRead, projectsByID, projectSearchIncomplete, projectSearch,
    setProjectSearch, projectChoices, selectedProjectTargets, visibleProjects, applyProjectSelection, name, prompt,
    executionMode, preset, selectRecurrencePreset, time, startDate, weekday, advancedRule, timeZone, timeZoneOpen,
    setTimeZoneOpen, timeZoneOptions, modelOptions, selectedModelOption, selectModel, reasoningEffort, edit,
  } = controller
  let projectListElement: HTMLUListElement | undefined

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
                }
              >
                {t(problem().messageKey)}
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
                                onClick={() => void confirmRemoveAutomation(automation())}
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
                      disabled={loading() || Boolean(busyAction())}
                      onClick={() => beginSuggestion(suggestion)}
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
                        disabled={loading() || Boolean(busyAction())}
                        onClick={beginCreate}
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
                          disabled={Boolean(busyAction()) || checkingStatus()}
                          onClick={() => returnToList(automation().id)}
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
                            disabled={Boolean(busyAction()) || checkingStatus() || deletionNeedsRetry(automation().id) ||
                              (selectedPending() && !hasUnconfirmedRun(automation().id))}
                            aria-busy={runningAutomationID() === automation().id || undefined}
                            title={hasUnconfirmedRun(automation().id) ? t("automations.retry_run_hint") : undefined}
                            onClick={() => void performRun(automation().id)}
                          >
                            <Icon name={runningAutomationID() === automation().id ? "loading" : "run"} />
                            {t(runningAutomationID() === automation().id ? "automations.running" : hasUnconfirmedRun(automation().id)
                              ? "automations.retry_run" : "automations.run_now")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            tone="neutral"
                            data-ui="automation-edit"
                            disabled={Boolean(busyAction()) || selectedPending() || checkingStatus() || deletionNeedsRetry(automation().id)}
                            onClick={beginEdit}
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
                            disabled={Boolean(busyAction()) || selectedPending() || statusNeedsCheck() || deletionNeedsRetry(automation().id)}
                            onClick={() => void performStatusChange(automation())}
                          >
                            {automation().status === "active" ? t("automations.pause") : t("automations.resume")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            tone="danger"
                            disabled={Boolean(busyAction()) || selectedPending() || checkingStatus() || deletionNeedsRetry(automation().id)}
                            onClick={() => void confirmRemoveAutomation(automation())}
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
                          <strong class="automation-detail-model">
                            {automation().model
                              ? `${automation().model!.providerID}/${automation().model!.modelID}`
                              : t(
                                  automation().target.scope === "global"
                                    ? "automations.model_global_default"
                                    : "automations.model_default",
                                )}
                          </strong>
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
                                <strong>{automation().targetSession?.title || t("automations.session_target_unavailable")}</strong>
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
                          <Feedback tone="error">{automation().lastError}</Feedback>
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
                            fallback={<p class="automation-history-empty">{t("automations.history_empty")}</p>}
                          >
                            <div class="automation-run-list">
                              <For each={runIDs()}>
                                {(runID) => (
                                  <Show when={runsByID().get(runID)}>
                                    {(run) => (
                                      <div class="automation-run-row">
                                        <Badge tone={outcomeTone(run().outcome)} size="sm">
                                          {run().disposition === "superseded"
                                            ? t("automations.outcome.stopped")
                                            : t(`automations.outcome.${run().outcome}`)}
                                        </Badge>
                                        <span>{formatTimestamp(run().startedAt)}</span>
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
                                              disabled={Boolean(busyAction()) && runningAutomationID() !== automation().id}
                                              onClick={() => void openRunSession(session())}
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
                                          <span class="automation-run-row__error">{run().error}</span>
                                        </Show>
                                      </div>
                                    )}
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
                <form
                  class="automation-form"
                  data-ui="automation-form"
                  noValidate
                  onKeyDown={(event) => {
                    if (guardNativeFormEnter(event)) return
                    handleInlineFormEscape(event, cancelForm, Boolean(busyAction()))
                  }}
                  onSubmit={(event) => void submitForm(event)}
                >
                <Button
                  type="button"
                  class="automation-back"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  disabled={Boolean(busyAction())}
                  onClick={() => returnToList()}
                >
                  <Icon name="nav-back" />
                  {t("automations.back")}
                </Button>
                <div class="automation-form-heading">
                  <div>
                    <h3>{creating() ? t("automations.create_title") : t("automations.edit_title")}</h3>
                    <p>{t("automations.form_help")}</p>
                  </div>
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      disabled={Boolean(busyAction())}
                      onClick={cancelForm}
                    >
                      {t("common.cancel")}
                    </Button>
                    <Button
                      type="submit"
                      variant="solid"
                      size="md"
                      tone="accent"
                      data-ui="automation-form-save"
                      aria-busy={saving() || undefined}
                      disabled={
                        !canSubmitAutomationDraft({
                          busy: Boolean(busyAction()),
                          name: name(),
                          prompt: prompt(),
                          scope: scope(),
                          sessionTargetID: sessionTargetID(),
                          selectedProjectCount: selectedProjectTargets().length,
                          preset: preset(),
                          advancedRule: advancedRule().text,
                          dirty: creating() || editDirty(),
                        })
                      }
                    >
                      {saving() ? t("common.saving") : t("common.save")}
                    </Button>
                  </div>
                </div>

                <fieldset class="automation-form-grid" disabled={Boolean(busyAction())}>
                  <TextField.Root as="label" class="automation-field-wide">
                    <TextField.Label>{t("automations.name")}</TextField.Label>
                    <TextField.Input
                      ref={(element) => { refs.formNameInput = element }}
                      data-ui="automation-name"
                      autocomplete="off"
                      value={name()}
                      required
                      onInput={(event) => edit.name(event.currentTarget.value)}
                    />
                  </TextField.Root>

                  <TextField.Root>
                    <TextField.Label>{t("automations.scope")}</TextField.Label>
                    <SelectControl
                      options={scopeOptions()}
                      value={selectOption(scopeOptions(), scope())}
                      onChange={(option) => option && selectScope(option.value)}
                      optionValue="value"
                      optionTextValue="label"
                      disallowEmptySelection
                      triggerDataUI="automation-scope"
                      ariaLabel={t("automations.scope")}
                      renderValue={(option) => <span>{option?.label}</span>}
                      renderOptionLabel={(option) => option.label}
                    />
                    <TextField.Description>{t(`automations.scope.${scope()}_help`)}</TextField.Description>
                  </TextField.Root>

                  <Show when={scope() === "session"}>
                    <div
                      class="automation-session-target automation-field-wide"
                      data-valid={String(validSessionTarget())}
                    >
                      <Icon name={validSessionTarget() ? "check" : "info-circle"} />
                      <div>
                        <strong>{sessionTargetTitle() || t(missingOpenedSession()
                          ? "automations.session_target_unavailable" : "automations.session_target")}</strong>
                        <span>
                          {sessionTargetID()
                            ? t("automations.session_target_exact", { session: sessionTargetID() })
                            : t("automations.session_target_missing")}
                        </span>
                      </div>
                    </div>
                  </Show>

                  <Show when={scope() === "project"}>
                    <div class="automation-project-targets automation-field-wide">
                      <strong>{t("automations.project_targets")}</strong>
                      <SearchField
                        clearable
                        value={projectSearch()}
                        inputRef={(element) => (refs.projectSearchInput = element)}
                        inputDataUI="automation-project-search-input"
                        clearDataUI="automation-project-search-clear"
                        ariaKeyShortcuts={visibleProjects().length > 0 ? "ArrowUp ArrowDown" : undefined}
                        placeholder={t("automations.project_search")}
                        onValueChange={setProjectSearch}
                        disabled={Boolean(busyAction())}
                        onKeyDown={(event) => {
                          if (
                            (event.key !== "ArrowDown" && event.key !== "ArrowUp") ||
                            event.altKey ||
                            event.ctrlKey ||
                            event.metaKey ||
                            event.shiftKey
                          ) {
                            return
                          }
                          const options = projectListElement?.isConnected
                            ? projectListElement.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])')
                            : undefined
                          const target = event.key === "ArrowDown" ? options?.[0] : options?.[options.length - 1]
                          if (!target) return
                          event.preventDefault()
                          target.focus()
                        }}
                      />
                      {projectReadFeedback(true)}
                      <Show when={projectRead().projects !== undefined}>
                        <span class="automations-muted" role="status" aria-live="polite">
                          {t("automations.project_results", {
                            visible: visibleProjects().length.toLocaleString(localeTag()),
                            total: projectChoices().length.toLocaleString(localeTag()),
                            selected: selectedProjectTargets().length.toLocaleString(localeTag()),
                          })}
                        </span>
                      </Show>
                      <Show when={visibleProjects().length > 0} fallback={
                        <Show when={projectRead().status === "ready"}>
                          <span class="automations-muted">{t(projectChoices().length > 0 ? "automations.project_search_empty" : "automations.project_targets_empty")}</span>
                        </Show>
                      }>
                      <ListboxRoot<AutomationProjectOption>
                        ref={projectListElement}
                        class="automation-project-target-list"
                        density="rich"
                        aria-label={t("automations.project_targets")}
                        options={visibleProjects()}
                        optionValue={(option) => option.key}
                        optionTextValue={projectChoiceLabel}
                        value={visibleSelectedProjects()}
                        selectionMode="multiple"
                        selectionBehavior="toggle"
                        onKeyDown={(event) => {
                          if (event.defaultPrevented || !isPlainEscapeKey(event)) return
                          const searchInput = refs.projectSearchInput
                          if (!searchInput?.isConnected || searchInput.disabled) return
                          event.preventDefault()
                          event.stopPropagation()
                          searchInput.focus()
                        }}
                        onChange={applyProjectSelection}
                        renderItem={(node) => {
                          const option = node.rawValue
                          return (
                            <ListboxItem
                              item={node}
                              class="automation-project-target"
                              data-selected={String(selectedProjectKeys().has(option.key))}
                            >
                              <span class="automation-project-target__selection" aria-hidden="true">
                                <Show when={selectedProjectKeys().has(option.key)}>
                                  <Icon name="check" size="compact" />
                                </Show>
                              </span>
                              <span>
                                <strong>{projectChoiceLabel(option)}</strong>
                                <Show when={projectChoiceDirectory(option)}>{(directory) => <small title={directory()}>{directory()}</small>}</Show>
                              </span>
                            </ListboxItem>
                          )
                        }}
                      />
                      </Show>
                    </div>
                    <TextField.Root>
                      <TextField.Label>{t("automations.execution")}</TextField.Label>
                      <SelectControl
                        options={executionOptions()}
                        value={selectOption(executionOptions(), executionMode())}
                        onChange={(option) => {
                          if (!option) return
                          edit.executionMode(option.value)
                        }}
                        optionValue="value"
                        optionTextValue="label"
                        disallowEmptySelection
                        triggerDataUI="automation-execution"
                        ariaLabel={t("automations.execution")}
                        renderValue={(option) => <span>{option?.label}</span>}
                        renderOptionLabel={(option) => option.label}
                      />
                    </TextField.Root>
                  </Show>

                  <TextField.Root>
                    <TextField.Label>{t("automations.recurrence")}</TextField.Label>
                    <SelectControl
                      options={recurrenceOptions()}
                      value={selectOption(recurrenceOptions(), preset())}
                      onChange={(option) => option && selectRecurrencePreset(option.value)}
                      optionValue="value"
                      optionTextValue="label"
                      disallowEmptySelection
                      triggerDataUI="automation-recurrence"
                      ariaLabel={t("automations.recurrence")}
                      renderValue={(option) => <span>{option?.label}</span>}
                      renderOptionLabel={(option) => option.label}
                    />
                  </TextField.Root>

                  <Show when={preset() !== "custom"}>
                    <div class="automation-calendar-fields automation-field-wide">
                      <ScheduledCalendarField
                        kind="date"
                        value={startDate()}
                        timeZone={timeZone()}
                        disabled={Boolean(busyAction())}
                        onChange={edit.startDate}
                        registerValidation={(check) => { refs.isStartDateComplete = check }}
                      />
                      <Show when={preset() === "weekly"}>
                        <TextField.Root>
                          <TextField.Label>{t("automations.weekday")}</TextField.Label>
                          <SelectControl
                            options={(["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as AutomationWeekday[]).map(
                              (value) => ({ value, label: t(`automations.weekday.${value}`) }),
                            )}
                            value={{ value: weekday(), label: t(`automations.weekday.${weekday()}`) }}
                            onChange={(option) => {
                              if (option) {
                                edit.weekday(option.value)
                              }
                            }}
                            optionValue="value"
                            optionTextValue="label"
                            disallowEmptySelection
                            ariaLabel={t("automations.weekday")}
                            renderValue={(option) => option?.label}
                            renderOptionLabel={(option) => option.label}
                          />
                        </TextField.Root>
                      </Show>
                      <ScheduledCalendarField
                        kind="time"
                        value={time()}
                        timeZone={timeZone()}
                        disabled={Boolean(busyAction())}
                        onChange={edit.time}
                        registerValidation={(check) => { refs.isTimeComplete = check }}
                      />
                      <TextField.Root class={preset() === "weekly" ? undefined : "automation-field-wide"}>
                        <TextField.Label>{t("automations.time_zone")}</TextField.Label>
                        <ComboboxControl
                          presentation="popup"
                          options={timeZoneOptions()}
                          value={selectedTimeZoneOption()}
                          onChange={(option) => {
                            if (!option) return
                            edit.timeZone(option.value)
                          }}
                          open={timeZoneOpen()}
                          onOpenChange={setTimeZoneOpen}
                          optionValue="value"
                          optionTextValue="label"
                          optionLabel="label"
                          placeholder={t("automations.time_zone_help")}
                          defaultFilter={matchesAutomationTimeZone}
                          allowsEmptyCollection
                          emptyContent={t("automations.time_zone_empty")}
                          disallowEmptySelection
                          closeOnSelection
                          inputID="automation-time-zone"
                          listboxID="automation-time-zone-options"
                          inputDataUI="automation-time-zone"
                          ariaLabel={t("automations.time_zone")}
                          renderOptionLabel={(option) => option.label}
                        />
                        <TextField.Description>{t("automations.time_zone_help")}</TextField.Description>
                      </TextField.Root>
                    </div>
                  </Show>

                  <Show when={preset() === "custom"}>
                    <TextField.Root as="label" class="automation-field-wide">
                      <TextField.Label>{t("automations.advanced_rule")}</TextField.Label>
                      <AutoGrowTextarea
                        class="automation-advanced-rule-input"
                        rows={4}
                        maxLines={8}
                        spellcheck={false}
                        autocomplete="off"
                        autocapitalize="off"
                        value={advancedRule().text}
                        data-ui="automation-advanced-rule"
                        required
                        placeholder={"DTSTART;TZID=Asia/Singapore:20260727T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"}
                        onInput={(event) => {
                          edit.advancedRule({ text: event.currentTarget.value, authored: true })
                        }}
                      />
                      <TextField.Description>{t("automations.advanced_help")}</TextField.Description>
                    </TextField.Root>
                  </Show>

                  <TextField.Root>
                    <TextField.Label>{t("automations.model")}</TextField.Label>
                    <ComboboxControl<AutomationModelOption>
                      presentation="popup"
                      options={modelOptions()}
                      value={selectedModelOption()}
                      onChange={(option) => {
                        if (option) selectModel(option)
                      }}
                      optionValue={(option) => `model:${option.value}`}
                      optionTextValue={modelOptionLabel}
                      optionLabel={modelOptionLabel}
                      placeholder={t("model_selector.search_placeholder")}
                      defaultFilter={(option, query) =>
                        matchesSearchTerms(query, [
                          modelOptionLabel(option),
                          option.value,
                          option.providerID,
                          option.providerLabel,
                          option.modelID,
                          option.modelLabel,
                        ])
                      }
                      allowsEmptyCollection
                      disallowEmptySelection
                      closeOnSelection
                      emptyContent={t("model_selector.no_matches")}
                      inputDataUI="automation-model"
                      ariaLabel={t("automations.model")}
                      renderOptionLabel={modelOptionLabel}
                    />
                    <TextField.Description>
                      {selectedModelOption().retained
                        ? t("automations.model_retained_help")
                        : t(scope() === "global" ? "automations.model_global_help" : "automations.model_help")}
                    </TextField.Description>
                  </TextField.Root>
                  <TextField.Root>
                    <TextField.Label>{t("automations.reasoning")}</TextField.Label>
                    <SelectControl
                      options={reasoningOptions()}
                      value={selectedReasoningOption()}
                      onChange={(option) => {
                        edit.reasoningEffort(option?.value ?? "")
                      }}
                      optionValue={(option) => `reasoning:${option.value}`}
                      optionTextValue="label"
                      disallowEmptySelection
                      disabled={selectedModelOption().defaultModel || reasoningOptions().length === 1}
                      triggerDataUI="automation-reasoning"
                      ariaLabel={t("automations.reasoning")}
                      renderValue={(option) => <span>{option?.label}</span>}
                      renderOptionLabel={(option) => option.label}
                    />
                    <TextField.Description>
                      {reasoningEffort() && !selectedModelOption().variants.includes(reasoningEffort())
                        ? t("automations.reasoning_retained_help")
                        : selectedModelOption().retained
                          ? t("automations.reasoning_catalog_help")
                          : selectedModelOption().defaultModel
                            ? t(
                                scope() === "global"
                                  ? "automations.reasoning_global_default_help"
                                  : "automations.reasoning_default_help",
                              )
                            : selectedModelOption().variants.length === 0
                              ? t("automations.reasoning_unavailable")
                              : t("automations.reasoning_help")}
                    </TextField.Description>
                  </TextField.Root>

                  <TextField.Root as="label" class="automation-field-wide">
                    <TextField.Label>{t("automations.prompt")}</TextField.Label>
                    <AutoGrowTextarea
                      rows={6}
                      maxLines={12}
                      value={prompt()}
                      data-ui="automation-prompt"
                      required
                      placeholder={t("automations.prompt_placeholder")}
                      onInput={(event) => edit.prompt(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (!isFormSubmitShortcut(event, true)) return
                        if (
                          !canSubmitAutomationDraft({
                            busy: Boolean(busyAction()),
                            name: name(),
                            prompt: prompt(),
                            scope: scope(),
                            sessionTargetID: sessionTargetID(),
                            selectedProjectCount: selectedProjectTargets().length,
                            preset: preset(),
                            advancedRule: advancedRule().text,
                            dirty: creating() || editDirty(),
                          })
                        ) {
                          return
                        }
                        event.preventDefault()
                        event.currentTarget.form?.requestSubmit()
                      }}
                    />
                  </TextField.Root>
                </fieldset>
                </form>
              </Show>
            </Show>
          </section>
          </Show>
        </SettingsSurface>
      </SettingsGroup>
    </SettingsPanel>
  )
}
