import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor } from "solid-js"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { formatErrorDetails } from "../services/diagnostics"
import { openFileEditor } from "../services/file-workbench"
import {
  highlightLineSegments,
  searchWorkspaceText,
  type WorkspaceSearchMatch,
  type WorkspaceSearchResult,
} from "../services/workspace-search"
import { fileIconName } from "../utils/file-icon"
import { localeTag, t } from "../utils/i18n"
import { extToLang } from "../utils/markdown"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { TextField } from "./ui/TextField"

export interface WorkspaceSearchPanelProps {
  active: Accessor<boolean>
  directory: Accessor<string>
  onQuoteInChat?: (text: string) => void
}

const SEARCH_DEBOUNCE_MS = 180
const SEARCH_RESULT_LIMIT = 200

export function WorkspaceSearchPanel(props: WorkspaceSearchPanelProps) {
  let searchInputRef: HTMLInputElement | undefined
  let activeController: AbortController | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let searchGeneration = 0

  const [query, setQuery] = createSignal("")
  const [caseSensitive, setCaseSensitive] = createSignal(false)
  const [wholeWord, setWholeWord] = createSignal(false)
  const [regex, setRegex] = createSignal(false)
  const [globFilter, setGlobFilter] = createSignal("")
  const [filtersOpen, setFiltersOpen] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [errorSummary, setErrorSummary] = createSignal("")
  const [errorDetails, setErrorDetails] = createSignal("")
  const [result, setResult] = createSignal<WorkspaceSearchResult>({
    groups: [],
    totalMatches: 0,
    fileCount: 0,
    truncated: false,
  })
  const [collapsedFiles, setCollapsedFiles] = createSignal<Set<string>>(new Set())

  const currentDirectory = createMemo(() => props.directory().trim())
  const hasQuery = createMemo(() => query().trim().length > 0)
  const allCollapsed = createMemo(() => {
    const groups = result().groups
    if (groups.length === 0) return false
    const collapsed = collapsedFiles()
    return groups.every((group) => collapsed.has(group.path))
  })

  function cancelPending() {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    activeController?.abort()
    activeController = undefined
  }

  async function runSearch(immediate = false): Promise<void> {
    cancelPending()
    const directory = currentDirectory()
    const pattern = query()
    if (!directory || !pattern.trim()) {
      setLoading(false)
      setErrorSummary("")
      setErrorDetails("")
      setResult({ groups: [], totalMatches: 0, fileCount: 0, truncated: false })
      return
    }

    const execute = async () => {
      const generation = ++searchGeneration
      const authority = captureApiAuthority()
      const controller = new AbortController()
      activeController = controller
      setLoading(true)
      setErrorSummary("")
      setErrorDetails("")
      try {
        const next = await searchWorkspaceText(
          {
            pattern,
            caseSensitive: caseSensitive(),
            wholeWord: wholeWord(),
            regex: regex(),
            glob: globFilter(),
            limit: SEARCH_RESULT_LIMIT,
          },
          { directory, authority, signal: controller.signal },
        )
        if (generation !== searchGeneration || !isApiAuthorityCurrent(authority) || controller.signal.aborted) return
        setResult(next)
        setCollapsedFiles(new Set<string>())
      } catch (error) {
        if (
          generation !== searchGeneration ||
          controller.signal.aborted ||
          error instanceof ApiAuthorityChangedError ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return
        }
        setErrorSummary(t("workspace_search.failed"))
        setErrorDetails(formatErrorDetails(error))
        setResult({ groups: [], totalMatches: 0, fileCount: 0, truncated: false })
      } finally {
        if (generation === searchGeneration) {
          setLoading(false)
          if (activeController === controller) activeController = undefined
        }
      }
    }

    if (immediate) {
      await execute()
      return
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      void execute()
    }, SEARCH_DEBOUNCE_MS)
  }

  createEffect(
    on(
      () => [currentDirectory(), query(), caseSensitive(), wholeWord(), regex(), globFilter(), captureApiAuthority().revision] as const,
      () => {
        void runSearch(false)
      },
    ),
  )

  createEffect(() => {
    if (props.active()) {
      queueMicrotask(() => {
        if (searchInputRef?.isConnected && searchInputRef.getClientRects().length > 0) {
          searchInputRef.focus({ preventScroll: true })
        }
      })
    }
  })

  onCleanup(() => {
    cancelPending()
  })

  function toggleFileGroup(path: string) {
    setCollapsedFiles((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  function toggleAllGroups() {
    if (allCollapsed()) {
      setCollapsedFiles(new Set<string>())
      return
    }
    setCollapsedFiles(new Set(result().groups.map((group) => group.path)))
  }

  function openMatch(match: WorkspaceSearchMatch) {
    const directory = currentDirectory()
    if (!directory) return
    void openFileEditor(
      match.path,
      { directory },
      {
        startLine: match.lineNumber,
        endLine: match.lineNumber,
        startColumn: match.firstColumn,
      },
    )
  }

  function quoteMatch(match: WorkspaceSearchMatch) {
    if (!props.onQuoteInChat) return
    const lang = extToLang(match.path) || ""
    props.onQuoteInChat(`\`${match.path}:${match.lineNumber}\`\n\`\`\`${lang}\n${match.lineText}\n\`\`\``)
  }

  const summaryText = createMemo(() => {
    const current = result()
    const num = new Intl.NumberFormat(localeTag())
    return t("workspace_search.summary", {
      matches: num.format(current.totalMatches),
      files: num.format(current.fileCount),
    })
  })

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
            <SearchField
              class="workspace-search-panel__query"
              clearable
              size="sm"
              inputRef={(el) => {
                searchInputRef = el
              }}
              inputDataUI="workspace-search-input"
              value={query()}
              placeholder={t("workspace_search.placeholder")}
              onValueChange={setQuery}
              onSubmit={() => void runSearch(true)}
            />
            <Button
              type="button"
              variant={caseSensitive() ? "solid" : "ghost"}
              size="icon"
              tone={caseSensitive() ? "accent" : "neutral"}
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
              variant={wholeWord() ? "solid" : "ghost"}
              size="icon"
              tone={wholeWord() ? "accent" : "neutral"}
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
              variant={regex() ? "solid" : "ghost"}
              size="icon"
              tone={regex() ? "accent" : "neutral"}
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
              variant={filtersOpen() || Boolean(globFilter().trim()) ? "outline" : "ghost"}
              size="icon"
              tone="neutral"
              data-ui="workspace-search-filter-toggle"
              aria-pressed={filtersOpen()}
              title={t("workspace_search.toggle_files_filter")}
              aria-label={t("workspace_search.toggle_files_filter")}
              onClick={() => setFiltersOpen((value) => !value)}
            >
              <Icon name="runtime-environment" size="compact" />
            </Button>
          </div>

          <Show when={filtersOpen()}>
            <div class="workspace-search-panel__glob-row">
              <TextField.Root size="sm" class="workspace-search-panel__glob-input">
                <TextField.Input
                  data-ui="workspace-search-glob"
                  value={globFilter()}
                  placeholder={t("workspace_search.glob_placeholder")}
                  aria-label={t("workspace_search.glob_label")}
                  onInput={(event) => setGlobFilter(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault()
                      void runSearch(true)
                    }
                  }}
                />
              </TextField.Root>
            </div>
          </Show>

          <Show when={hasQuery() && !errorSummary()}>
            <div class="workspace-search-panel__meta">
              <span class="workspace-search-panel__summary" role="status" aria-live="polite">
                {loading() ? t("common.loading") : summaryText()}
              </span>
              <Show when={!loading() && result().truncated}>
                <span class="workspace-search-panel__truncated">
                  {t("workspace_search.truncated", { limit: SEARCH_RESULT_LIMIT })}
                </span>
              </Show>
              <Show when={result().groups.length > 0}>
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
          </Show>
        </header>

        <div class="workspace-search-panel__body">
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
                    onClick={() => void runSearch(true)}
                  >
                    {t("common.retry")}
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
              </div>
            }
          >
            <Show
              when={!loading() && !errorSummary() && result().groups.length === 0}
              fallback={
                <div class="workspace-search-panel__results" role="list">
                  <For each={result().groups}>
                    {(group) => {
                      const collapsed = () => collapsedFiles().has(group.path)
                      return (
                        <div class="workspace-search-group" role="listitem" data-collapsed={String(collapsed())}>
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
                              {group.matches.length.toLocaleString(localeTag())}
                            </span>
                          </button>

                          <Show when={!collapsed()}>
                            <div class="workspace-search-group__matches">
                              <For each={group.matches}>
                                {(match) => {
                                  const segments = createMemo(() =>
                                    highlightLineSegments(match.lineText, match.submatches),
                                  )
                                  return (
                                    <div class="workspace-search-match-row" data-ui="workspace-search-match-row">
                                      <button
                                        type="button"
                                        class="workspace-search-match"
                                        data-ui="workspace-search-match"
                                        title={`${match.path}:${match.lineNumber}`}
                                        onClick={() => openMatch(match)}
                                      >
                                        <span class="workspace-search-match__line">
                                          {match.lineNumber}
                                        </span>
                                        <code class="workspace-search-match__text">
                                          <For each={segments()}>
                                            {(segment) =>
                                              segment.matched ? (
                                                <mark class="workspace-search-match__mark">{segment.text}</mark>
                                              ) : (
                                                <span>{segment.text}</span>
                                              )
                                            }
                                          </For>
                                        </code>
                                      </button>
                                      <Show when={props.onQuoteInChat}>
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon"
                                          tone="neutral"
                                          class="workspace-search-match__quote"
                                          data-ui="workspace-search-match-quote"
                                          title={t("workspace_search.quote_in_chat")}
                                          aria-label={t("workspace_search.quote_in_chat")}
                                          onClick={(event: MouseEvent) => {
                                            event.stopPropagation()
                                            quoteMatch(match)
                                          }}
                                        >
                                          <Icon name="quotation" size="compact" />
                                        </Button>
                                      </Show>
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
