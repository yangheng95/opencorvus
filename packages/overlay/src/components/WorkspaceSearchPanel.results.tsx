import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { searchMatchKey, workspaceSearchDismissRowLabel } from "../utils/workspace-search-filter"
import {
  highlightLineSegments,
  leadingMatchContextBudget,
  windowHighlightSegments,
  workspaceMatchCount,
} from "../services/workspace-search"
import { fileIconName } from "../utils/file-icon"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { searchHistoryAccessibleLabel, searchHistoryModeBadges } from "./WorkspaceSearchPanel.history"
import type { createWorkspaceSearchModel } from "./workspace-search-model"

export function WorkspaceSearchResults(props: { model: ReturnType<typeof createWorkspaceSearchModel> }) {
  const {
    refs, replaceOpen, searchHistory, loading, replacing, errorSummary,
    errorDetails, regexError, replaceFeedback, formatWarnings, collapsedFiles, currentDirectory, hasQuery, visibleGroups,
    resultsCopy, runSearch, toggleFileGroup, dismissFileGroup, dismissSingleMatch, hasDismissals, restoreDismissed, openMatch, quoteMatch,
    applySearchHistoryEntry, matchNavigation, preview, previewLines, previewError, previewPending, retryPreview,
    executeReplaceForPaths, focusSearchInput,
  } = props.model
  const [resultsContainer, setResultsContainer] = createSignal<HTMLDivElement | undefined>()
  const [availableTextChars, setAvailableTextChars] = createSignal<number | undefined>()

  createEffect(() => {
    const el = resultsContainer()
    void visibleGroups().length
    if (!el) {
      setAvailableTextChars(undefined)
      return
    }
    const measure = () => {
      const width = el.clientWidth
      if (!width) return
      const sampleText = el.querySelector<HTMLElement>(".workspace-search-match__text")
      const sampleLine = el.querySelector<HTMLElement>(".workspace-search-match__line")
      const sampleRow = el.querySelector<HTMLElement>(".workspace-search-match")
      const fontSize = parseFloat(getComputedStyle(sampleText ?? el).fontSize) || 12
      const charPx = Math.max(6, fontSize * 0.64)
      const textWidth = sampleText?.clientWidth ?? 0
      if (textWidth > 0) {
        setAvailableTextChars(Math.max(8, Math.floor(textWidth / charPx)))
        return
      }
      const lineWidth = sampleLine?.offsetWidth ?? Math.round(fontSize * 3)
      const rowPadding = sampleRow
        ? (parseFloat(getComputedStyle(sampleRow).paddingLeft) || 0) +
          (parseFloat(getComputedStyle(sampleRow).paddingRight) || 0) +
          (parseFloat(getComputedStyle(sampleRow).columnGap) || parseFloat(getComputedStyle(sampleRow).gap) || 0)
        : Math.round(fontSize * 2.5)
      setAvailableTextChars(Math.max(8, Math.floor(Math.max(0, width - lineWidth - rowPadding) / charPx)))
    }
    measure()
    queueMicrotask(measure)
    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : undefined
    resizeObserver?.observe(el)
    const scaleObserver =
      typeof MutationObserver !== "undefined" ? new MutationObserver(() => queueMicrotask(measure)) : undefined
    scaleObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] })
    onCleanup(() => {
      resizeObserver?.disconnect()
      scaleObserver?.disconnect()
    })
  })

  return (
    <div class="workspace-search-panel__body">
      <Show when={hasDismissals()}>
        <div class="workspace-search-panel__feedback">
          <Feedback
            actions={
              <Button type="button" variant="outline" size="sm" tone="neutral" disabled={replacing()} onClick={restoreDismissed}>
                {t("workspace_search.restore_hidden")}
              </Button>
            }
          >
            {t("workspace_search.hidden_scope")}
          </Feedback>
        </div>
      </Show>
      <Show when={resultsCopy.failure()}>
        {(failure) => (
          <div class="workspace-search-panel__feedback" data-ui="workspace-search-copy-error">
            <Feedback tone="error" details={failure().details}>
              {failure().message}
            </Feedback>
          </div>
        )}
      </Show>
      <Show when={previewPending() && !previewError()}>
        <p class="empty-hint" role="status" data-ui="workspace-search-preview-pending">
          {t("common.loading")}
        </p>
      </Show>
      <Show when={previewError()}>
        {(feedback) => (
          <div class="workspace-search-panel__feedback" data-ui="workspace-search-preview-error">
            <Feedback
              tone="error"
              details={feedback().details}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  data-ui="workspace-search-preview-retry"
                  aria-disabled={previewPending() || undefined}
                  aria-busy={previewPending() || undefined}
                  onClick={(event) => {
                    if (previewPending()) return
                    const trigger = event.currentTarget
                    const hadFocus = document.activeElement === trigger || trigger.contains(document.activeElement)
                    retryPreview()
                    if (hadFocus) focusSearchInput()
                  }}
                >
                  {t(previewPending() ? "common.retrying" : "common.retry")}
                </Button>
              }
            >
              {feedback().message}
            </Feedback>
          </div>
        )}
      </Show>
      <Show when={replaceFeedback()}>
        {(feedback) => (
          <div class="workspace-search-panel__feedback" data-ui="workspace-search-replace-feedback">
            <Feedback tone={feedback().tone} details={feedback().details}>
              {feedback().message}
            </Feedback>
            <For each={formatWarnings()}>
              {(warning) => (
                <Feedback tone="warning" title={warning.path} details={warning.diagnostic}>
                  {t(warning.key)}
                </Feedback>
              )}
            </For>
          </div>
        )}
      </Show>

      <Show when={regexError()}>
        {(details) => (
          <div class="workspace-search-panel__feedback" data-ui="workspace-search-regex-error">
            <Feedback tone="error" details={details()}>
              {t("workspace_search.invalid_regex")}
            </Feedback>
          </div>
        )}
      </Show>

      <Show when={errorSummary()}>
        <div class="workspace-search-panel__feedback">
          <Feedback
            tone="error"
            details={errorDetails() || undefined}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="workspace-search-retry"
                aria-disabled={loading() || undefined}
                aria-busy={loading() || undefined}
                onClick={(event) => {
                  if (loading()) return
                  const trigger = event.currentTarget
                  const hadFocus = document.activeElement === trigger || trigger.contains(document.activeElement)
                  if (hadFocus) focusSearchInput()
                  void runSearch(true)
                }}
              >
                {t(loading() ? "common.retrying" : "common.retry")}
              </Button>
            }
          >
            {errorSummary()}
          </Feedback>
        </div>
      </Show>

      <Show
        when={hasQuery()}
        fallback={
          <div class="right-dock-panel-empty">
            <span class="right-dock-panel-empty__icon" aria-hidden="true">
              <Icon name="search" size="medium" />
            </span>
            <strong>{t("right_dock.tool.search")}</strong>
            <p>{t("workspace_search.empty_prompt")}</p>
            <p class="right-dock-panel-empty__hint">{t("workspace_search.empty_hint")}</p>
            <Show when={searchHistory().length > 0}>
              <div class="workspace-search-history" data-ui="workspace-search-history">
                <span class="workspace-search-history__label">{t("workspace_search.recent_searches")}</span>
                <div class="workspace-search-history__chips">
                  <For each={searchHistory().slice(0, 8)}>
                    {(entry) => {
                      const badges = searchHistoryModeBadges(entry)
                      const chipLabel = () => searchHistoryAccessibleLabel(entry, t)
                      return (
                        <button
                          type="button"
                          class="workspace-search-history__chip"
                          data-ui="workspace-search-history-chip"
                          data-regex={entry.regex ? "true" : undefined}
                          data-case-sensitive={entry.caseSensitive ? "true" : undefined}
                          data-whole-word={entry.wholeWord ? "true" : undefined}
                          aria-label={chipLabel()}
                          title={chipLabel()}
                          onClick={() => applySearchHistoryEntry(entry, true)}
                        >
                          <span>{entry.pattern}</span>
                          <Show when={badges.length > 0}>
                            <span class="workspace-search-history__modes" aria-hidden="true">
                              {badges.join(" ")}
                            </span>
                          </Show>
                        </button>
                      )
                    }}
                  </For>
                </div>
              </div>
            </Show>
          </div>
        }
      >
        <Show
          when={!loading() && !errorSummary() && !regexError() && visibleGroups().length === 0}
          fallback={
            <div
              ref={(el) => {
                refs.resultsEl = el
                setResultsContainer(el)
              }}
              class="workspace-search-panel__results"
              role="list"
            >
              <For each={visibleGroups()}>
                {(group) => {
                  const collapsed = () => collapsedFiles().has(group.path)
                  return (
                    <div class="workspace-search-group" role="listitem" data-collapsed={String(collapsed())}>
                      <div class="workspace-search-group__header-row">
                        <button
                          type="button"
                          class="workspace-search-group__header"
                          aria-expanded={!collapsed()}
                          onClick={() => toggleFileGroup(group.path)}
                        >
                          <Icon
                            name={collapsed() ? "chevron" : "chevron-down"}
                            size="compact"
                            class="workspace-search-group__chevron"
                          />
                          <Icon name={fileIconName(group.path)} size="compact" />
                          <span class="workspace-search-group__name" title={group.path}>
                            {group.fileName}
                          </span>
                          <Show when={group.directory}>
                            <span class="workspace-search-group__dir" title={group.directory}>
                              {group.directory}
                            </span>
                          </Show>
                          <span class="workspace-search-group__count">
                            {workspaceMatchCount(group).toLocaleString(localeTag())}
                          </span>
                        </button>
                        <div class="workspace-search-group__actions">
                          <Show when={replaceOpen()}>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              tone="accent"
                              class="workspace-search-group__action-btn"
                              data-ui="workspace-search-replace-file"
                              disabled={
                                replacing() ||
                                loading() ||
                                !preview()?.files.some(
                                  (file) => file.path === group.path && file.replacementCount > 0,
                                )
                              }
                              aria-busy={replacing() || undefined}
                              title={t("workspace_search.replace_in_file", { file: group.fileName })}
                              aria-label={t("workspace_search.replace_in_file", { file: group.fileName })}
                              onClick={(event) => {
                                event.stopPropagation()
                                void executeReplaceForPaths([group.path], { singleFilePath: group.path })
                              }}
                            >
                              <Icon name="check" size="compact" />
                            </Button>
                          </Show>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            tone="neutral"
                            class="workspace-search-group__action-btn"
                            data-ui="workspace-search-dismiss-file"
                            title={t("workspace_search.dismiss_file", { file: group.fileName })}
                            aria-label={t("workspace_search.dismiss_file", { file: group.fileName })}
                            onClick={(event) => {
                              event.stopPropagation()
                              if (document.activeElement === event.currentTarget) focusSearchInput()
                              dismissFileGroup(group.path)
                            }}
                          >
                            <Icon name="close" size="compact" />
                          </Button>
                        </div>
                      </div>

                      <Show when={!collapsed()}>
                        <div class="workspace-search-group__matches">
                          <For each={group.matches}>
                            {(match) => {
                              const segments = createMemo(() => {
                                const highlighted = highlightLineSegments(
                                  match.lineText,
                                  match.submatches,
                                  previewLines().get(searchMatchKey(match.path, match.lineNumber, currentDirectory())),
                                )
                                return windowHighlightSegments(
                                  highlighted,
                                  leadingMatchContextBudget(highlighted, availableTextChars()),
                                )
                              })
                              return (
                                <div class="workspace-search-match-row">
                                  <button
                                    type="button"
                                    class="workspace-search-match"
                                    data-ui="workspace-search-match"
                                    title={`${match.path}:${match.lineNumber}`}
                                    aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Home End Escape"
                                    onClick={(event) => openMatch(match, event.altKey)}
                                    onKeyDown={matchNavigation.handleResultKeyDown}
                                  >
                                    <span class="workspace-search-match__line">
                                      {match.lineNumber}
                                    </span>
                                    <code class="workspace-search-match__text">
                                      <For each={segments()}>
                                        {(segment) =>
                                          segment.matched ? (
                                            segment.replacement !== undefined ? (
                                              <>
                                                <del class="workspace-search-match__del">{segment.text}</del>
                                                <Show when={segment.replacement.length > 0}>
                                                  <ins class="workspace-search-match__ins">{segment.replacement}</ins>
                                                </Show>
                                              </>
                                            ) : (
                                              <mark class="workspace-search-match__mark">{segment.text}</mark>
                                            )
                                          ) : (
                                            <span>{segment.text}</span>
                                          )
                                        }
                                      </For>
                                    </code>
                                  </button>
                                  <div class="workspace-search-match__actions">
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      tone="neutral"
                                      class="workspace-search-match__action"
                                      data-ui="workspace-search-match-split"
                                      title={t("right_dock.split.open_to_side_hint")}
                                      aria-label={t("right_dock.split.open_to_side")}
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        openMatch(match, true)
                                      }}
                                    >
                                      <Icon name="panel-right" size="compact" />
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      tone="neutral"
                                      class="workspace-search-match__quote"
                                      data-ui="workspace-search-match-quote"
                                      title={t("workspace_search.quote_in_chat")}
                                      aria-label={t("workspace_search.quote_in_chat")}
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        quoteMatch(match)
                                      }}
                                    >
                                      <Icon name="quotation" size="compact" />
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      tone="neutral"
                                      class="workspace-search-match__action"
                                      data-ui="workspace-search-dismiss-match"
                                      title={workspaceSearchDismissRowLabel(match, t, localeTag())}
                                      aria-label={workspaceSearchDismissRowLabel(match, t, localeTag())}
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        if (document.activeElement === event.currentTarget) focusSearchInput()
                                        dismissSingleMatch(match)
                                      }}
                                    >
                                      <Icon name="close" size="compact" />
                                    </Button>
                                  </div>
                                </div>
                              )
                            }}
                          </For>
                        </div>
                      </Show>
                    </div>
                  )
                }}
              </For>
            </div>
          }
        >
          <Show when={!hasDismissals()}>
            <div class="right-dock-panel-empty">
              <span class="right-dock-panel-empty__icon" aria-hidden="true">
                <Icon name="search" size="medium" />
              </span>
              <strong>{t("workspace_search.no_results_title")}</strong>
              <p>{t("workspace_search.no_results_body")}</p>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  )
}
