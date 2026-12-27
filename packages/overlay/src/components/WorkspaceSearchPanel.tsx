import { isFormSubmitShortcut, isPlainEscapeKey } from "../utils/keyboard"
import { createMemo, For, Show } from "solid-js"
import { searchMatchKey, workspaceSearchDismissRowLabel } from "../utils/workspace-search-filter"
import { highlightLineSegments, windowHighlightSegments, workspaceMatchCount } from "../services/workspace-search"
import { fileIconName } from "../utils/file-icon"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { TextField } from "./ui/TextField"
import { searchHistoryAccessibleLabel, searchHistoryModeBadges } from "./WorkspaceSearchPanel.history"
import { createWorkspaceSearchModel, type WorkspaceSearchPanelProps } from "./workspace-search-model"

export { type WorkspaceSearchPanelProps } from "./workspace-search-model"

export function WorkspaceSearchPanel(props: WorkspaceSearchPanelProps) {
  const {
    refs, query, setQuery, replaceText, setReplaceText, replaceOpen, setReplaceOpen, caseSensitive, setCaseSensitive,
    wholeWord, setWholeWord, regex, setRegex, preserveCase, setPreserveCase, searchHistory, setHistoryCursor,
    folderPath, setFolderPath, includeGlob, setIncludeGlob, excludeGlob, setExcludeGlob, filtersOpen, setFiltersOpen,
    loading, replacing,
    errorSummary, errorDetails, regexError, replaceFeedback, result, collapsedFiles, openEditorsOnly, setOpenEditorsOnly,
    currentDirectory, hasQuery, hasFilters, visibleGroups, resultsCopy, allCollapsed, runSearch, toggleFileGroup,
    dismissFileGroup, dismissSingleMatch, toggleAllGroups, openMatch, quoteMatch, sendVisibleResultsToChat,
    stepSearchHistory, applySearchHistoryEntry, matchNavigation, preview, previewLines, previewError, executeReplaceForPaths,
    replaceAllVisible, summaryText, focusSearchInput,
  } = createWorkspaceSearchModel(props)

  return (
    <section class="workspace-search-panel" data-ui="workspace-search-panel" aria-label={t("right_dock.tool.search")}>
      <Show
        when={currentDirectory()}
        fallback={
          <div class="right-dock-panel-empty">
            <span class="right-dock-panel-empty__icon" aria-hidden="true">
              <Icon name="search" size="medium" />
            </span>
            <strong>{t("right_dock.tool.search")}</strong>
            <p>{t("workspace_search.select_project")}</p>
          </div>
        }
      >
        <header class="workspace-search-panel__header">
          <div class="workspace-search-panel__query-row">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              class="workspace-search-panel__replace-toggle"
              data-ui="workspace-search-replace-toggle"
              aria-expanded={replaceOpen()}
              title={t("workspace_search.toggle_replace")}
              aria-label={t("workspace_search.toggle_replace")}
              onClick={() => setReplaceOpen((value) => !value)}
            >
              <Icon name={replaceOpen() ? "chevron-down" : "chevron"} size="compact" />
            </Button>
            <SearchField
              class="workspace-search-panel__query"
              clearable
              invalid={Boolean(regexError())}
              size="sm"
              spellcheck={false}
              autocomplete="off"
              autocapitalize="off"
              inputRef={(el) => {
                refs.searchInput = el
              }}
              inputDataUI="workspace-search-input"
              clearDataUI="workspace-search-clear"
              ariaKeyShortcuts={visibleGroups().length > 0 ? "ArrowUp ArrowDown" : undefined}
              resultFocusTarget={matchNavigation.resultFocusTarget}
              value={query()}
              placeholder={t("workspace_search.placeholder")}
              onValueChange={(value) => {
                setHistoryCursor(-1)
                setQuery(value)
              }}
              onSubmit={() => void runSearch(true)}
              onKeyDown={(event) => {
                if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === "ArrowUp") {
                  event.preventDefault()
                  stepSearchHistory(1)
                  return
                }
                if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === "ArrowDown") {
                  event.preventDefault()
                  stepSearchHistory(-1)
                }
              }}
            />
            <div class="workspace-search-panel__options" data-ui="workspace-search-options">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="workspace-search-panel__option-btn"
                data-ui="workspace-search-case"
                aria-pressed={caseSensitive()}
                title={t("workspace_search.case_sensitive")}
                aria-label={t("workspace_search.case_sensitive")}
                onClick={() => setCaseSensitive((value) => !value)}
              >
                <span class="workspace-search-panel__option-glyph">Aa</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="workspace-search-panel__option-btn"
                data-ui="workspace-search-whole-word"
                aria-pressed={wholeWord()}
                title={t("workspace_search.whole_word")}
                aria-label={t("workspace_search.whole_word")}
                onClick={() => setWholeWord((value) => !value)}
              >
                <span class="workspace-search-panel__option-glyph">ab</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="workspace-search-panel__option-btn"
                data-ui="workspace-search-regex"
                aria-pressed={regex()}
                title={t("workspace_search.use_regex")}
                aria-label={t("workspace_search.use_regex")}
                onClick={() => setRegex((value) => !value)}
              >
                <span class="workspace-search-panel__option-glyph">.*</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="workspace-search-panel__option-btn"
                data-ui="workspace-search-filter-toggle"
                data-has-filters={hasFilters() ? "true" : undefined}
                aria-pressed={filtersOpen()}
                aria-expanded={filtersOpen()}
                title={t("workspace_search.toggle_files_filter")}
                aria-label={t("workspace_search.toggle_files_filter")}
                onClick={() => setFiltersOpen((value) => !value)}
              >
                <Icon name="runtime-environment" size="compact" />
              </Button>
            </div>
          </div>

          <Show when={replaceOpen()}>
            <div class="workspace-search-panel__replace-row" data-ui="workspace-search-replace-row">
              <TextField.Root size="sm" class="workspace-search-panel__replace-input">
                <TextField.Input
                  data-ui="workspace-search-replace-input"
                  spellcheck={false}
                  autocomplete="off"
                  autocapitalize="off"
                  value={replaceText()}
                  placeholder={t("workspace_search.replace_placeholder")}
                  aria-label={t("workspace_search.replace_placeholder")}
                  disabled={replacing() || loading()}
                  onInput={(event) => setReplaceText(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (isPlainEscapeKey(event)) {
                      event.preventDefault()
                      event.stopPropagation()
                      if (!replacing()) {
                        setReplaceOpen(false)
                        focusSearchInput()
                      }
                      return
                    }
                    if (isFormSubmitShortcut(event, true)) {
                      event.preventDefault()
                      void replaceAllVisible()
                    }
                  }}
                />
              </TextField.Root>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="workspace-search-panel__option-btn"
                data-ui="workspace-search-preserve-case"
                aria-pressed={preserveCase()}
                title={t("workspace_search.preserve_case")}
                aria-label={t("workspace_search.preserve_case")}
                onClick={() => setPreserveCase((value) => !value)}
              >
                <span class="workspace-search-panel__option-glyph">AB</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="accent"
                class="workspace-search-panel__replace-all"
                data-ui="workspace-search-replace-all"
                disabled={
                  replacing() ||
                  loading() ||
                  !preview() ||
                  !visibleGroups().some((group) =>
                    preview()!.files.some((file) => file.path === group.path && file.replacementCount > 0),
                  )
                }
                aria-busy={replacing() || undefined}
                title={t("workspace_search.replace_all")}
                onClick={() => void replaceAllVisible()}
              >
                {replacing() ? t("common.loading") : t("workspace_search.replace_all")}
              </Button>
            </div>
          </Show>

          <Show when={filtersOpen()}>
            <div class="workspace-search-panel__filters" data-ui="workspace-search-filters">
              <Show when={folderPath().trim()}>
                {(scopedFolder) => (
                  <div class="workspace-search-panel__folder-scope" data-ui="workspace-search-folder-scope">
                    <Icon name="folder-open" size="compact" />
                    <span class="workspace-search-panel__folder-scope-path" title={scopedFolder()}>
                      {scopedFolder()}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      tone="neutral"
                      data-ui="workspace-search-folder-scope-clear"
                      title={t("common.clear")}
                      aria-label={t("common.clear")}
                      onClick={() => {
                        setFolderPath("")
                        focusSearchInput()
                      }}
                    >
                      <Icon name="close" size="compact" />
                    </Button>
                  </div>
                )}
              </Show>
              <TextField.Root size="sm" class="workspace-search-panel__glob-input">
                <TextField.Input
                  data-ui="workspace-search-glob"
                  spellcheck={false}
                  autocomplete="off"
                  autocapitalize="off"
                  value={includeGlob()}
                  placeholder={t("workspace_search.include_placeholder")}
                  aria-label={t("workspace_search.include_label")}
                  onInput={(event) => setIncludeGlob(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (isPlainEscapeKey(event)) {
                      event.preventDefault()
                      event.stopPropagation()
                      setFiltersOpen(false)
                      focusSearchInput()
                      return
                    }
                    if (isFormSubmitShortcut(event, false)) {
                      event.preventDefault()
                      void runSearch(true)
                    }
                  }}
                />
              </TextField.Root>
              <TextField.Root size="sm" class="workspace-search-panel__glob-input">
                <TextField.Input
                  data-ui="workspace-search-exclude-glob"
                  spellcheck={false}
                  autocomplete="off"
                  autocapitalize="off"
                  value={excludeGlob()}
                  placeholder={t("workspace_search.exclude_placeholder")}
                  aria-label={t("workspace_search.exclude_label")}
                  onInput={(event) => setExcludeGlob(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (isPlainEscapeKey(event)) {
                      event.preventDefault()
                      event.stopPropagation()
                      setFiltersOpen(false)
                      focusSearchInput()
                      return
                    }
                    if (isFormSubmitShortcut(event, false)) {
                      event.preventDefault()
                      void runSearch(true)
                    }
                  }}
                />
              </TextField.Root>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                class="workspace-search-panel__open-editors-btn"
                data-ui="workspace-search-open-editors"
                aria-pressed={openEditorsOnly()}
                title={t("workspace_search.open_editors_only_hint")}
                onClick={() => setOpenEditorsOnly((value) => !value)}
              >
                <Icon name="file-document" size="compact" />
                <span>{t("workspace_search.open_editors_only")}</span>
              </Button>
            </div>
          </Show>

          <Show when={hasQuery() && !errorSummary() && !regexError()}>
            <div class="workspace-search-panel__meta">
              <span class="workspace-search-panel__summary" role="status" aria-live="polite">
                {loading() ? t("common.loading") : summaryText()}
              </span>
              <Show when={!loading() && result().truncated}>
                <span class="workspace-search-panel__truncated">
                  {t("workspace_search.truncated", { limit: result().totalMatches.toLocaleString(localeTag()) })}
                </span>
              </Show>
              <div class="workspace-search-panel__meta-actions">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="workspace-search-refresh"
                  aria-disabled={loading() || replacing() || undefined}
                  aria-busy={loading() || undefined}
                  title={t("common.refresh")}
                  aria-label={t("common.refresh")}
                  onClick={() => {
                    if (!loading() && !replacing()) void runSearch(true)
                  }}
                >
                  <Icon name={loading() ? "loading" : "refresh"} size="compact" />
                </Button>
                <Show when={visibleGroups().length > 0}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tone={resultsCopy.copied() ? "accent" : "neutral"}
                    data-ui="workspace-search-copy-results"
                    data-copied={resultsCopy.copied() ? "true" : undefined}
                    disabled={resultsCopy.pending()}
                    aria-busy={resultsCopy.pending() || undefined}
                    title={resultsCopy.copied() ? t("common.copied") : t("workspace_search.copy_results")}
                    aria-label={resultsCopy.copied() ? t("common.copied") : t("workspace_search.copy_results")}
                    onClick={() => void resultsCopy.copy()}
                  >
                    <Icon name={resultsCopy.copied() ? "check" : "copy"} size="compact" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tone="neutral"
                    data-ui="workspace-search-send-chat"
                    title={t("workspace_search.send_results_to_chat")}
                    aria-label={t("workspace_search.send_results_to_chat")}
                    onClick={sendVisibleResultsToChat}
                  >
                    <Icon name="quotation" size="compact" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    class="workspace-search-panel__collapse-all"
                    onClick={toggleAllGroups}
                  >
                    {t(allCollapsed() ? "workspace_search.expand_all" : "workspace_search.collapse_all")}
                  </Button>
                </Show>
              </div>
            </div>
          </Show>
        </header>

        <div class="workspace-search-panel__body">
          <Show when={resultsCopy.failure()}>
            {(failure) => (
              <div class="workspace-search-panel__feedback" data-ui="workspace-search-copy-error">
                <Feedback tone="error" details={failure().details}>
                  {failure().message}
                </Feedback>
              </div>
            )}
          </Show>
          <Show when={previewError()}>{feedback => <Feedback tone="error" details={feedback().details}>{feedback().message}</Feedback>}</Show>
          <Show when={replaceFeedback()}>
            {(feedback) => (
              <div class="workspace-search-panel__feedback" data-ui="workspace-search-replace-feedback">
                <Feedback tone={feedback().tone} details={feedback().details}>
                  {feedback().message}
                </Feedback>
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
                    onClick={() => {
                      if (!loading()) void runSearch(true)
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
                                    void executeReplaceForPaths([group.path])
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
                                  const segments = createMemo(() =>
                                    windowHighlightSegments(
                                      highlightLineSegments(
                                        match.lineText, match.submatches,
                                        previewLines().get(searchMatchKey(match.path, match.lineNumber, currentDirectory())),
                                      ),
                                    ),
                                  )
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
              <div class="right-dock-panel-empty">
                <span class="right-dock-panel-empty__icon" aria-hidden="true">
                  <Icon name="search" size="medium" />
                </span>
                <strong>{t("workspace_search.no_results_title")}</strong>
                <p>{t("workspace_search.no_results_body")}</p>
              </div>
            </Show>
          </Show>
        </div>
      </Show>
    </section>
  )
}
