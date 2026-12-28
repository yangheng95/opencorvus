import { Feedback } from "../../ui/Feedback"
import { createMemo, Show } from "solid-js"
import { formatErrorDetails } from "../../../utils/error-details"
import { parseAutomationRecurrence } from "../../../services/automation-recurrence"
import { projectTargetKey } from "../../../services/automation-project-targets"
import { t } from "../../../utils/i18n"
import { Button } from "../../ui/Button"
import { Icon } from "../../ui/Icon"
import { createSearchResultNavigation } from "../../ui/SearchField"
import {
  type SelectOption,
  type AutomationError,
  type ScheduledAutomationsController,
  reasoningLabel,
  selectOption,
} from "./model"

export function createAutomationViewModel(controller: ScheduledAutomationsController) {
  const {
    refs, loading, busyAction, runningAutomationID, showForm, initialLoadError, feedbackRetryPending,
    statusNeedsCheck, listActionDisabled, selected, selectedRunState, filteredAutomations, beginCreate, stopWaiting,
    sessionTargetID, missingOpenedSession, projectRead, projectReadIssue, selectedProjectTargets, visibleProjects,
    loadProjectChoices, timeZone, timeZoneOptions, selectedModelOption, reasoningEffort,
  } = controller

  const selectedProjectKeys = createMemo(() => new Set(selectedProjectTargets().map(projectTargetKey)))
  const visibleSelectedProjects = createMemo(() =>
    visibleProjects()
      .filter((option) => selectedProjectKeys().has(option.key))
      .map((option) => option.key),
  )
  const selectedPending = () => Boolean(selected()?.pendingState)
  const selectedRecurrence = createMemo(() => {
    const definition = selected()
    return definition ? parseAutomationRecurrence(definition.recurrence) : undefined
  })
  const detailProjectIDs = createMemo(() => {
    const target = selected()?.target
    return target?.scope === "project" ? target.projectIds : []
  })
  const detailSessionID = createMemo(() => {
    const target = selected()?.target
    return target?.scope === "session" ? target.sessionId : undefined
  })
  const acceptedRunItems = () => selectedRunState()?.items
  const runsByID = createMemo(() => new Map((acceptedRunItems() ?? []).map((run) => [run.id, run])))
  const runIDs = createMemo(() => [...runsByID().keys()])
  const firstRunInProgress = () =>
    (selectedPending() || (Boolean(selected()?.id) && runningAutomationID() === selected()?.id)) &&
    runIDs().length === 0
  const checkingStatus = () => statusNeedsCheck() && loading()
  const canBrowseAutomations = createMemo(() => filteredAutomations().some(({ id }) => !listActionDisabled(id)))
  const searchKeyboardHintID = "automations-search-keyboard-hint"
  const automationNavigation = createSearchResultNavigation(() => {
    if (!canBrowseAutomations() || !refs.listElement?.isConnected) return []
    return Array.from(refs.listElement.querySelectorAll<HTMLButtonElement>("button.automation-list-item:enabled"))
  }, {
    returnToSearch: () => refs.listSearchInput,
    pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
    pageRow: (action) => action.closest<HTMLElement>(".automation-list-row"),
  })
  function feedbackRetryLabel(source: AutomationError["source"]): string {
    if (feedbackRetryPending()) return "common.retrying"
    switch (source) {
      case "status-check": return "automations.check_status"
      case "delete-check": return "automations.review_latest"
      case "delete-retry": return "automations.retry_delete"
      default: return "common.retry"
    }
  }

  const filterOptions = createMemo(() =>
    (["all", "active", "paused"] as const).map((value) => ({
      value,
      label: t(`automations.filter.${value}`),
      disabled: Boolean(busyAction()),
    })),
  )
  const scopeFilterOptions = createMemo(() =>
    (["all", "session", "project", "global"] as const).map((value) => ({
      value,
      label: t(`automations.scope_filter.${value}`),
      disabled: Boolean(busyAction()),
    })),
  )
  const reasoningOptions = createMemo<SelectOption<string>[]>(() => {
    const variants = selectedModelOption()?.variants ?? []
    const stored = reasoningEffort()
    return [
      { value: "", label: t("automations.reasoning_default") },
      ...(stored && !variants.includes(stored)
        ? [{ value: stored, label: `${stored} · ${t("automations.saved_value")}` }]
        : []),
      ...variants.map((value) => ({ value, label: reasoningLabel(value) })),
    ]
  })
  const selectedReasoningOption = createMemo(() => selectOption(reasoningOptions(), reasoningEffort()))
  const selectedTimeZoneOption = createMemo(() => timeZoneOptions().find((option) => option.value === timeZone()) ?? null)
  const validSessionTarget = () => Boolean(sessionTargetID()) && !missingOpenedSession()

  function projectReadFeedback(showLoading: boolean) {
    return (
      <Show when={projectReadIssue()} fallback={
        <Show when={showLoading && projectRead().status === "reading"}>
          <Feedback tone="info" aria-busy="true">
            {t(projectRead().projects?.length ? "automations.project_targets_loading_retained" : "automations.project_targets_loading")}
          </Feedback>
        </Show>
      }>
        {(issue) => (
          <Feedback
            tone="error"
            details={formatErrorDetails(issue().cause)}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                aria-disabled={issue().status === "retrying" || Boolean(busyAction()) || undefined}
                aria-busy={issue().status === "retrying" || undefined}
                onClick={(event) => {
                  if (!busyAction()) void loadProjectChoices({ trigger: event.currentTarget })
                }}
              >
                <Icon name={issue().status === "retrying" ? "loading" : "refresh"} />
                {t(issue().status === "retrying" ? "common.retrying" : "common.retry")}
              </Button>
            }
          >
            {t(issue().afterSave ? "automations.error.project_details_refresh_failed"
              : issue().projects?.length ? "automations.project_targets_load_failed_retained" : "automations.project_targets_load_failed")}
          </Feedback>
        )}
      </Show>
    )
  }

  const renderIntro = () => (
    <div class="automations-page-intro">
      <p>{t("automations.subtitle")}</p>
      <div class="automations-page-actions">
        <Show when={runningAutomationID()}>
          <Button type="button" variant="outline" tone="neutral" size="md" onClick={stopWaiting}>
            {t("automations.stop_waiting")}
          </Button>
        </Show>
        <Show when={!initialLoadError() && !showForm()}>
          <Button
            ref={(element) => {
              refs.createButton = element
            }}
            type="button"
            variant="solid"
            size="md"
            tone="accent"
            data-ui="automation-create"
            disabled={loading() || Boolean(busyAction())}
            onClick={beginCreate}
          >
            <Icon name="plus" />
            {t("automations.new")}
          </Button>
        </Show>
      </div>
    </div>
  )

  return {
    renderIntro, selectedProjectKeys, visibleSelectedProjects, selectedPending, selectedRecurrence, detailProjectIDs,
    detailSessionID, acceptedRunItems, runsByID, runIDs, firstRunInProgress, checkingStatus, canBrowseAutomations, searchKeyboardHintID,
    automationNavigation, feedbackRetryLabel, filterOptions, scopeFilterOptions, reasoningOptions,
    selectedReasoningOption, selectedTimeZoneOption, validSessionTarget, projectReadFeedback,
  }
}
