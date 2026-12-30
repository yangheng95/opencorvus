import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { type ProjectRolloutListItem } from "../../../services/project-memory"
import { matchesSearchTerms } from "../../../services/text-search"
import { formatErrorDetails } from "../../../utils/error-details"
import { localeTag, t, tc } from "../../../utils/i18n"
import { projectDirectoryLabel, projectNameWithDirectoryHint } from "../../../utils/project-directory"
import { MemoryPanel } from "../../MemoryPanel"
import { ArmedConfirmButton } from "../../ui/ArmedConfirmButton"
import { Badge, type BadgeTone } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { ComboboxControl } from "../../ui/ComboboxControl"
import { Icon } from "../../ui/Icon"
import { SearchField } from "../../ui/SearchField"
import { SettingsEmpty, SettingsGroup } from "../layout"
import { createProjectMemorySection, type ProjectMemorySectionProps, type MemoryProjectOption, projectName } from "./ProjectMemorySection.controller"

function rolloutOutcomeTone(outcome: ProjectRolloutListItem["outcome"]): BadgeTone {
  switch (outcome) {
    case "completed":
      return "ok"
    case "partial":
      return "accent"
    case "failed":
      return "bad"
    case "uncertain":
      return "warn"
  }
}

function rolloutOutcomeLabel(outcome: ProjectRolloutListItem["outcome"]): string {
  switch (outcome) {
    case "completed":
      return t("memory.rollout_outcome.completed")
    case "partial":
      return t("memory.rollout_outcome.partial")
    case "failed":
      return t("memory.rollout_outcome.failed")
    case "uncertain":
      return t("memory.rollout_outcome.uncertain")
  }
}

export function ProjectMemorySection(props: ProjectMemorySectionProps) {
  const controller = createProjectMemorySection(props)
  const {
    number, directoryDescriptionID, projects, projectOptions, projectHints, setSelectedProjectKey,
    selectedProject, selectedDirectory, refreshProjects, loadingProjects, memoryPanelActive,
    projectLoadError, documentState, organizingProject, projectOrganizeError, documentValue,
    documentFailure, rolloutSearchInput, setRolloutSearchInput, submittedRolloutQuery,
    setSubmittedRolloutQuery, loadingRollouts, rolloutListError, setRolloutRefreshToken,
    expandedRolloutID, rolloutDetails, deletingRollouts, rollouts, canBrowseRollouts,
    canEnterRollouts, rolloutNavigation, handleOrganizeProject, loadRolloutDetail,
    toggleRolloutExpanded, handleDeleteRollout, pickerPlaceholder,
  } = controller

  return (
    <>
      <SettingsGroup
        title={t("memory.project_picker_label")}
        description={t("memory.project_picker_description")}
        aria-label={t("memory.project_picker_label")}
        tabIndex={-1}
        ref={controller.projectGroup}
        contentInset
      >
        <div class="memory-project-picker">
          <div class="memory-project-control">
            <ComboboxControl<MemoryProjectOption>
              presentation="popup"
              options={projectOptions()}
              value={selectedProject()}
              onChange={(project) => { if (project) setSelectedProjectKey(project.key) }}
              optionValue="key"
              optionTextValue={(project) =>
                `${projectNameWithDirectoryHint(projectName(project), projectHints().get(project.directory))} ${project.directory}`
              }
              optionLabel={(project) => projectNameWithDirectoryHint(projectName(project), projectHints().get(project.directory))}
              placeholder={pickerPlaceholder()}
              defaultFilter={(project, query) => matchesSearchTerms(query.replaceAll("\\", "/"), [
                projectName(project),
                projectHints().get(project.directory) ?? "",
                project.directory.replaceAll("\\", "/"),
              ])}
              allowsEmptyCollection
              closeOnSelection
              disallowEmptySelection
              emptyContent={t("project_picker.no_matches")}
              disabled={projects().length === 0}
              inputDataUI="memory-project-picker"
              inputRef={(element) => { controller.projectInput = element }}
              inputTitle={selectedDirectory() ?? pickerPlaceholder()}
              ariaLabel={t("memory.project_picker_label")}
              ariaDescribedBy={selectedProject() ? directoryDescriptionID : undefined}
              renderOptionLabel={(project) => (
                <>
                  {projectName(project)}
                  <Show when={projectHints().get(project.directory)}>
                    {(hint) => <small class="memory-project-option-hint"><bdi>{hint()}</bdi></small>}
                  </Show>
                </>
              )}
              renderOptionDescription={(project) =>
                projectHints().has(project.directory)
                  ? undefined
                  : projectDirectoryLabel(project.directory, t("task.project.unknown")).parent || undefined
              }
              optionDescriptionClass="memory-project-option-hint"
              optionData={(project) => ({ "data-project-directory": project.directory })}
            />
          </div>
          <Show when={selectedProject()}>
            {(project) => <div class="memory-project-directory" id={directoryDescriptionID}>{project().directory}</div>}
          </Show>
          <Show when={projectLoadError()}>
            {(failure) => (
              <Feedback
                tone="error"
                details={formatErrorDetails(failure().cause)}
                actions={(
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    aria-disabled={loadingProjects() || undefined}
                    aria-busy={loadingProjects() || undefined}
                    onClick={(event) => {
                      if (loadingProjects()) return
                      controller.retryTrigger = event.currentTarget
                      refreshProjects()
                    }}
                  >
                    <Icon name="refresh" />{loadingProjects() ? t("common.retrying") : t("common.retry")}
                  </Button>
                )}
              >
                {t(failure().operation === "refresh" ? "memory.project_picker_refresh_failed" : "memory.project_picker_load_failed")}
              </Feedback>
            )}
          </Show>
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t("memory.project_document")}
        description={t("memory.project_document_description")}
        aria-label={t("memory.project_document")}
        class="memory-project-document"
        tabIndex={-1}
        ref={controller.documentGroup}
        actions={(
          <Show when={selectedProject()}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="project-memory-organize"
              disabled={documentState()?.status === "loading"}
              aria-disabled={organizingProject() || undefined}
              aria-busy={organizingProject() || undefined}
              onClick={() => void handleOrganizeProject()}
            >
              <Icon name="refresh" />
              {t(organizingProject() ? "memory.banner_organizing" : "memory.banner_organize")}
            </Button>
          </Show>
        )}
        contentInset
      >
        <Show when={documentState()?.status === "loading"}><Feedback>{t("common.loading")}</Feedback></Show>
        <Show when={documentFailure()}>
          {(failure) => (
            <Feedback
              tone="error"
              details={formatErrorDetails(failure().cause)}
              actions={(
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={failure().status === "retrying" || undefined}
                  aria-busy={failure().status === "retrying" || undefined}
                  onClick={(event) => controller.retryDocument?.(event.currentTarget)}
                >
                  <Icon name="refresh" />{t(failure().status === "retrying" ? "common.retrying" : "common.retry")}
                </Button>
              )}
            >
              {t("memory.project_document_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={projectOrganizeError()}>
          {(cause) => (
            <Feedback tone="error" details={formatErrorDetails(cause())}>
              {t("memory.banner_organize_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={documentValue()}>
          {(value) => (
            <>
              <Show when={value().content || value().rolloutCount > 0 || value().revision > 0}>
                <div class="memory-project-meta">
                  <span>{t("memory.project_revision", { value: number(value().revision) })}</span>
                  <span>{tc("memory.project_tokens", value().tokenCount, { value: number(value().tokenCount) })}</span>
                  <span>{tc("memory.project_rollout_count", value().rolloutCount ?? 0, { value: number(value().rolloutCount ?? 0) })}</span>
                  <Show when={value().timeUpdated > 0}>
                    <span>{t("memory.updated", { value: new Date(value().timeUpdated).toLocaleString(localeTag()) })}</span>
                  </Show>
                </div>
              </Show>
              <Show when={value().pendingCount > 0}>
                <Feedback>{tc("memory.project_pending", value().pendingCount, { value: number(value().pendingCount) })}</Feedback>
              </Show>
              <Show when={value().content} fallback={<SettingsEmpty>{t("memory.project_document_empty")}</SettingsEmpty>}>
                <pre class="memory-project-content" tabIndex={0} aria-label={t("memory.project_document")}>
                  {value().content}
                </pre>
              </Show>
            </>
          )}
        </Show>
        <Show when={!selectedProject() && loadingProjects()}>
          <SettingsEmpty>{t("common.loading")}</SettingsEmpty>
        </Show>
        <Show when={!selectedProject() && !loadingProjects()}>
          <SettingsEmpty>{t("memory.none_unselected")}</SettingsEmpty>
        </Show>
      </SettingsGroup>

      <SettingsGroup
        title={t("memory.rollouts_title")}
        description={t("memory.rollouts_description")}
        aria-label={t("memory.rollouts_title")}
        contentInset
      >
        <Show
          when={selectedProject()}
          fallback={<SettingsEmpty>{t("memory.none_unselected")}</SettingsEmpty>}
        >
          <div class="memory-rollouts-panel">
            <div class="knowledge-toolbar">
              <SearchField
                clearable
                class="memory-search"
                value={rolloutSearchInput()}
                placeholder={t("memory.rollouts_search_placeholder")}
                ariaLabel={t("memory.rollouts_search_placeholder")}
                ariaKeyShortcuts={canEnterRollouts() ? "ArrowUp ArrowDown" : undefined}
                clearLabel={t("common.clear")}
                submitLabel={t("common.search")}
                disabled={!selectedDirectory()}
                readOnly={loadingRollouts()}
                inputRef={(element) => { controller.rolloutSearchField = element }}
                resultFocusTarget={(edge) => (canEnterRollouts() ? rolloutNavigation.resultFocusTarget(edge) : undefined)}
                inputDataUI="rollout-search-input"
                clearDataUI="rollout-search-clear"
                submitDataUI="rollout-search-submit"
                onValueChange={(next) => {
                  setRolloutSearchInput(next)
                  if (!next.trim() && submittedRolloutQuery()) {
                    setSubmittedRolloutQuery("")
                  }
                }}
                onClear={() => {
                  setRolloutSearchInput("")
                  setSubmittedRolloutQuery("")
                }}
                onSubmit={() => setSubmittedRolloutQuery(rolloutSearchInput().trim())}
              />
            </div>

            <Show when={loadingRollouts() && rollouts().length === 0}>
              <Feedback>{t("common.loading")}</Feedback>
            </Show>

            <Show when={rolloutListError()}>
              {(cause) => (
                <Feedback
                  tone="error"
                  details={formatErrorDetails(cause())}
                  actions={(
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      data-ui="rollout-list-retry"
                      aria-disabled={loadingRollouts() || undefined}
                      aria-busy={loadingRollouts() || undefined}
                      onClick={() => {
                        if (!loadingRollouts()) setRolloutRefreshToken((v) => v + 1)
                      }}
                    >
                      <Icon name="refresh" />{t(loadingRollouts() ? "common.retrying" : "common.retry")}
                    </Button>
                  )}
                >
                  {t("memory.rollouts_load_failed")}
                </Feedback>
              )}
            </Show>

            <div class="knowledge-list" data-ui="rollout-summary-list" ref={controller.rolloutListElement}>
              <Show
                when={rollouts().length > 0}
                fallback={(
                  <Show when={!loadingRollouts() && !rolloutListError()}>
                    <SettingsEmpty>
                      {submittedRolloutQuery()
                        ? t("memory.rollouts_no_results", { query: submittedRolloutQuery() })
                        : t("memory.rollouts_empty")}
                    </SettingsEmpty>
                  </Show>
                )}
              >
                <Show when={submittedRolloutQuery()}>
                  {(q) => (
                    <p class="knowledge-results-query" role="status">
                      {t("memory.results_for", { query: q() })}
                    </p>
                  )}
                </Show>
                <For each={rollouts()}>
                  {(item) => {
                    const expanded = () => expandedRolloutID() === item.sessionID
                    const detailState = () => rolloutDetails()[item.sessionID]
                    const detailFailure = () => {
                      const state = detailState()
                      return state?.status === "error" || state?.status === "retrying" ? state : undefined
                    }
                    const detail = () => {
                      const state = detailState()
                      return state?.status === "ready" ? state.detail : undefined
                    }
                    const detailId = () => `rollout-detail-${item.sessionID.replace(/[^A-Za-z0-9_-]/g, "-")}`
                    let rolloutContentRef: HTMLPreElement | undefined

                    return (
                      <div
                        class="knowledge-item"
                        data-id={item.sessionID}
                        data-expanded={expanded() ? "true" : "false"}
                      >
                        <div class="knowledge-item-row">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            tone="neutral"
                            class="knowledge-item-main"
                            data-chrome="row-action"
                            data-ui="rollout-row-main"
                            aria-expanded={expanded()}
                            aria-controls={expanded() ? detailId() : undefined}
                            aria-keyshortcuts={canBrowseRollouts() ? "ArrowUp ArrowDown PageUp PageDown Escape" : undefined}
                            onKeyDown={rolloutNavigation.handleResultKeyDown}
                            onClick={() => toggleRolloutExpanded(item.sessionID)}
                          >
                            <span class="knowledge-item-title">{item.title}</span>
                            <span class="knowledge-item-meta-row">
                              <Badge tone={rolloutOutcomeTone(item.outcome)} size="sm">
                                {rolloutOutcomeLabel(item.outcome)}
                              </Badge>
                              <span class="memory-rollout-citation">{item.citation}</span>
                              <span class="knowledge-item-meta">
                                {t("memory.rollouts_usage_count", { value: number(item.usageCount) })}
                                {" · "}
                                {tc("memory.project_tokens", item.tokenCount, { value: number(item.tokenCount) })}
                                {" · "}
                                {new Date(item.sourceUpdatedAt).toLocaleDateString(localeTag())}
                              </span>
                            </span>
                            <span class="memory-rollout-handoff">{item.handoffSummary}</span>
                            <Show when={item.excerpt && item.excerpt !== item.handoffSummary}>
                              <span class="knowledge-item-meta knowledge-item-excerpt">{item.excerpt}</span>
                            </Show>
                          </Button>
                          <ArmedConfirmButton
                            type="button"
                            variant="outline"
                            size="icon"
                            tone="danger"
                            data-chrome="icon-action"
                            data-action="delete-memory"
                            data-ui="delete-rollout"
                            data-id={item.sessionID}
                            label={t("memory.delete_button_title", { title: item.title })}
                            armedDescription={t("memory.delete_confirm", { title: item.title })}
                            disabled={deletingRollouts().has(item.sessionID)}
                            onConfirm={() => void handleDeleteRollout(item.sessionID)}
                            confirmChildren={<Icon name="check" size="compact" />}
                          >
                            <Icon name="delete" />
                          </ArmedConfirmButton>
                        </div>

                        <Show when={expanded()}>
                          <div id={detailId()} class="memory-inline-detail">
                            <Show when={detailState()?.status === "loading"}>
                              <div class="loading-hint">{t("common.loading")}</div>
                            </Show>
                            <Show when={detailFailure()}>
                              {(errState) => (
                                <Feedback
                                  tone="error"
                                  details={formatErrorDetails(errState().cause)}
                                  actions={(
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      tone="neutral"
                                      data-ui="rollout-detail-retry"
                                      aria-disabled={errState().status === "retrying" || undefined}
                                      aria-busy={errState().status === "retrying" || undefined}
                                      onClick={(event) => {
                                        if (errState().status === "retrying") return
                                        void loadRolloutDetail(item.sessionID, {
                                          trigger: event.currentTarget,
                                          focusContent: () => {
                                            if (rolloutContentRef?.isConnected) rolloutContentRef.focus()
                                          },
                                        })
                                      }}
                                    >
                                      <Icon name="refresh" />
                                      {t(errState().status === "retrying" ? "common.retrying" : "common.retry")}
                                    </Button>
                                  )}
                                >
                                  {t("memory.rollouts_detail_failed")}
                                </Feedback>
                              )}
                            </Show>
                            <Show when={detail()}>
                              {(d) => (
                                <>
                                  <Show when={d().pointers.length > 0}>
                                    <div class="memory-rollout-chip-group">
                                      <span class="memory-rollout-chip-label">{t("memory.rollouts_pointers_label")}:</span>
                                      <For each={d().pointers}>
                                        {(pointer) => <span class="memory-rollout-chip">{pointer}</span>}
                                      </For>
                                    </div>
                                  </Show>
                                  <Show when={d().keywords.length > 0}>
                                    <div class="memory-rollout-chip-group">
                                      <span class="memory-rollout-chip-label">{t("memory.rollouts_keywords_label")}:</span>
                                      <For each={d().keywords}>
                                        {(keyword) => <span class="memory-rollout-chip">{keyword}</span>}
                                      </For>
                                    </div>
                                  </Show>
                                  <pre
                                    ref={(element) => {
                                      rolloutContentRef = element
                                    }}
                                    class="memory-detail-content"
                                    role="region"
                                    aria-label={t("memory.original_content_label", { title: d().title })}
                                    tabIndex={0}
                                  >
                                    {d().content || t("memory.empty_value")}
                                  </pre>
                                </>
                              )}
                            </Show>
                          </div>
                        </Show>
                      </div>
                    )
                  }}
                </For>
              </Show>
            </div>
          </div>
        </Show>
      </SettingsGroup>

      <SettingsGroup
        title={t("memory.saved_context")}
        description={t("memory.saved_context_description")}
        contentInset
      >
        <MemoryPanel directory={selectedDirectory} active={memoryPanelActive()} />
      </SettingsGroup>
    </>
  )
}
