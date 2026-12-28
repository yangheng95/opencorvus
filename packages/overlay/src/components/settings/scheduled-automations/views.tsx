import { Feedback } from "../../ui/Feedback"
import { createMemo, For, Show } from "solid-js"
import { parseAutomationRecurrence } from "../../../services/automation-recurrence"
import { t } from "../../../utils/i18n"
import { AutomationDetail } from "./AutomationDetail"
import { Button } from "../../ui/Button"
import { Icon } from "../../ui/Icon"
import { SearchField } from "../../ui/SearchField"
import { SegmentedControl } from "../../ui/SegmentedControl"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow, SettingsSurface } from "../layout"
import {
  type ScheduledAutomationsController, automationSuggestions, automationTiming, recurrenceTiming, recurrenceSummary,
} from "./model"
import { createAutomationViewModel } from "./automation-view-model"
import { AutomationEditor } from "./AutomationEditor"

export function ScheduledAutomationsView(props: { controller: ScheduledAutomationsController }) {
  const controller = props.controller
  const view = createAutomationViewModel(controller)
  const {
    renderIntro, checkingStatus, canBrowseAutomations, searchKeyboardHintID, automationNavigation,
    feedbackRetryLabel, filterOptions, scopeFilterOptions, projectReadFeedback,
  } = view
  const {
    refs, loading, busyAction, showForm, displayedError, initialLoadError, feedbackRetryPending,
    deletionNeedsRetry, listActionDisabled, automationsByID, selectedID, selected, filteredAutomations,
    filtersActive, search, setSearch, filter, setFilter, scopeFilter, setScopeFilter, clearFilters, displayName, targetLabel,
    deletionLabel, selectAutomation, beginCreate, beginSuggestion, confirmRemoveAutomation, scope, projectRead, projectSearchIncomplete,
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
                                    <strong title={displayName(automation())}>
                                      <span class="automation-list-item__title-base">
                                        {props.controller.displayNameParts(automation()).base}
                                      </span>
                                      <Show when={props.controller.displayNameParts(automation()).suffix}>
                                        {(suffix) => (
                                          <>
                                            {" "}
                                            <span class="automation-list-item__title-suffix">{suffix()}</span>
                                          </>
                                        )}
                                      </Show>
                                    </strong>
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
                    {(automation) => <AutomationDetail controller={controller} view={view} automation={automation} />}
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
