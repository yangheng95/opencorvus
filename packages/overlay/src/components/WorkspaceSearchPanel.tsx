import { isFormSubmitShortcut, isPlainEscapeKey } from "../utils/keyboard"
import { Show } from "solid-js"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { TextField } from "./ui/TextField"
import { createWorkspaceSearchModel, type WorkspaceSearchPanelProps } from "./workspace-search-model"
import { WorkspaceSearchResults } from "./WorkspaceSearchPanel.results"

export { type WorkspaceSearchPanelProps } from "./workspace-search-model"

export function WorkspaceSearchPanel(props: WorkspaceSearchPanelProps) {
  const model = createWorkspaceSearchModel(props)
  const {
    refs, query, setQuery, replaceText, setReplaceText, replaceOpen, setReplaceOpen, caseSensitive,
    setCaseSensitive, wholeWord, setWholeWord, regex, setRegex, preserveCase, setPreserveCase, setHistoryCursor,
    folderPath, setFolderPath, includeGlob, setIncludeGlob, excludeGlob, setExcludeGlob, filtersOpen,
    setFiltersOpen, loading, replacing, errorSummary, regexError, result, openEditorsOnly, setOpenEditorsOnly,
    currentDirectory, hasQuery, hasFilters, visibleGroups, resultsCopy, allCollapsed, runSearch, toggleAllGroups,
    sendVisibleResultsToChat, stepSearchHistory, matchNavigation, preview, previewPending, replaceAllVisible, summaryText,
    focusSearchInput,
  } = model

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
                  previewPending() ||
                  !preview() ||
                  !visibleGroups().some((group) =>
                    preview()!.files.some((file) => file.path === group.path && file.replacementCount > 0),
                  )
                }
                aria-busy={replacing() || previewPending() || undefined}
                title={t("workspace_search.replace_all")}
                onClick={() => void replaceAllVisible()}
              >
                {replacing() || previewPending() ? t("common.loading") : t("workspace_search.replace_all")}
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

        <WorkspaceSearchResults model={model} />
      </Show>
    </section>
  )
}
