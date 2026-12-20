import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor } from "solid-js"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { boardStore } from "../store/board"
import { showAppDialog } from "../services/app-dialog"
import { formatErrorDetails } from "../services/diagnostics"
import {
  dirtyOpenFilePathsForDirectory,
  openFileEditor,
  openFilePathsForDirectory,
  requestOpenFileDiskCheck,
} from "../services/file-workbench"
import {
  excludedLinesForFile,
  filterWorkspaceSearchGroups,
  formatWorkspaceSearchResultsForCopy,
  searchMatchKey,
  searchPathKey,
} from "../utils/workspace-search-filter"
import {
  formatFileContextForChat,
  formatWorkspaceSearchResultsForChat,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
import {
  buildWorkspaceSearchGlobParam,
  consumeWorkspaceSearchRequest,
  highlightLineSegments,
  executeWorkspaceReplacePlan,
  prepareWorkspaceReplacePlan,
  workspaceMatchCount,
  searchWorkspaceText,
  workspaceSearchRequest,
  type WorkspaceSearchFileGroup,
  type WorkspaceSearchMatch,
  type WorkspaceSearchResult,
  type WorkspaceReplacePlan,
} from "../services/workspace-search"
import { fileIconName } from "../utils/file-icon"
import { projectDirectoryKey } from "../utils/project-directory"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SearchField } from "./ui/SearchField"
import { TextField } from "./ui/TextField"

export interface WorkspaceSearchPanelProps {
  active: Accessor<boolean>
  directory: Accessor<string>
}

const SEARCH_DEBOUNCE_MS = 180
const SEARCH_RESULT_LIMIT = 200
const SEARCH_HISTORY_STORAGE_KEY = "opencorvus.workspaceSearch.history"
const SEARCH_HISTORY_LIMIT = 15

function readSearchHistory(): string[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(SEARCH_HISTORY_STORAGE_KEY) : null
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, SEARCH_HISTORY_LIMIT)
  } catch {
    return []
  }
}

function writeSearchHistory(entries: readonly string[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SEARCH_HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, SEARCH_HISTORY_LIMIT)))
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

type ReplaceSummaryFeedback = {
  tone: "success" | "warning" | "error"
  message: string
  details?: string
}

export function WorkspaceSearchPanel(props: WorkspaceSearchPanelProps) {
  let searchInputRef: HTMLInputElement | undefined
  let resultsEl: HTMLDivElement | undefined
  let activeController: AbortController | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let searchGeneration = 0
  let disposed = false

  const [query, setQuery] = createSignal("")
  const [replaceText, setReplaceText] = createSignal("")
  const [replaceOpen, setReplaceOpen] = createSignal(false)
  const [caseSensitive, setCaseSensitive] = createSignal(false)
  const [wholeWord, setWholeWord] = createSignal(false)
  const [regex, setRegex] = createSignal(false)
  const [preserveCase, setPreserveCase] = createSignal(false)
  const [searchHistory, setSearchHistory] = createSignal<string[]>(readSearchHistory())
  const [historyCursor, setHistoryCursor] = createSignal(-1)
  const [includeGlob, setIncludeGlob] = createSignal("")
  const [excludeGlob, setExcludeGlob] = createSignal("")
  const [filtersOpen, setFiltersOpen] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [replacing, setReplacing] = createSignal(false)
  const [errorSummary, setErrorSummary] = createSignal("")
  const [errorDetails, setErrorDetails] = createSignal("")
  const [replaceFeedback, setReplaceFeedback] = createSignal<ReplaceSummaryFeedback | null>(null)
  let replacementOperation = 0
  const snapshot = () => ({
    selectionEpoch: boardStore.selectEpoch,
    directory: props.directory().trim(), authority: captureApiAuthority(),
    pattern: query(), caseSensitive: caseSensitive(), wholeWord: wholeWord(), regex: regex(),
    glob: buildWorkspaceSearchGlobParam(includeGlob(), excludeGlob()),
  })
  const [accepted, setAccepted] = createSignal<{ query: ReturnType<typeof snapshot>; result: WorkspaceSearchResult }>()
  const current = createMemo(() => {
    const value = accepted()
    if (value && JSON.stringify(value.query) === JSON.stringify(snapshot())) return value
  })
  const result = () => current()?.result ?? { groups: [], totalMatches: 0, fileCount: 0, truncated: false }
  const [collapsedFiles, setCollapsedFiles] = createSignal<Set<string>>(new Set())
  const [dismissedFiles, setDismissedFiles] = createSignal<Set<string>>(new Set())
  const [dismissedMatchKeys, setDismissedMatchKeys] = createSignal<Set<string>>(new Set())
  const [openEditorsOnly, setOpenEditorsOnly] = createSignal(false)

  const currentDirectory = createMemo(() => props.directory().trim())
  const hasQuery = createMemo(() => query().trim().length > 0)
  const hasFilters = createMemo(() => Boolean(includeGlob().trim() || excludeGlob().trim() || openEditorsOnly()))
  const combinedGlob = createMemo(() => buildWorkspaceSearchGlobParam(includeGlob(), excludeGlob()))

  const visibleGroups = createMemo<WorkspaceSearchFileGroup[]>(() =>
    filterWorkspaceSearchGroups(result().groups, {
      directory: currentDirectory(),
      dismissedFiles: dismissedFiles(),
      dismissedMatchKeys: dismissedMatchKeys(),
      openEditorPaths: openEditorsOnly() ? openFilePathsForDirectory(currentDirectory()) : undefined,
      openEditorsOnly: openEditorsOnly(),
    }),
  )

  const visibleMatchCount = createMemo(() =>
    visibleGroups().reduce((sum, group) => sum + workspaceMatchCount(group), 0),
  )

  const resultsCopy = createClipboardCopy({
    text: () => formatWorkspaceSearchResultsForCopy(visibleGroups()),
    label: () => t("workspace_search.copy_results"),
    diagnosticID: "workspace-search-copy-results",
  })

  const allCollapsed = createMemo(() => {
    const groups = visibleGroups()
    if (groups.length === 0) return false
    const collapsed = collapsedFiles()
    return groups.every((group) => collapsed.has(group.path))
  })

  // Consume external requests (e.g. File Explorer -> "Find in Folder...").
  createEffect(() => {
    const req = workspaceSearchRequest()
    const dir = currentDirectory()
    if (!req || !dir) return
    if (projectDirectoryKey(req.directory) !== projectDirectoryKey(dir)) return
    consumeWorkspaceSearchRequest(req)
    if (req.includeGlob !== undefined) {
      setIncludeGlob(req.includeGlob)
      if (req.includeGlob.trim()) setFiltersOpen(true)
    }
    if (req.excludeGlob !== undefined) {
      setExcludeGlob(req.excludeGlob)
      if (req.excludeGlob.trim()) setFiltersOpen(true)
    }
    if (req.query !== undefined) {
      setQuery(req.query)
    }
    queueMicrotask(() => {
      if (searchInputRef?.isConnected) {
        searchInputRef.focus({ preventScroll: true })
        searchInputRef.select()
      }
    })
  })

  function cancelPending() {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    activeController?.abort()
    activeController = undefined
  }

  async function runSearch(immediate = false, refreshFor?: number): Promise<void> {
    if (refreshFor !== replacementOperation) {
      replacementOperation++
      setReplaceFeedback(null)
    }
    cancelPending()
    const generation = ++searchGeneration
    const request = snapshot()
    const { directory, pattern, authority } = request
    setAccepted(undefined)
    if (!directory || !pattern.trim()) {
      setLoading(false)
      setErrorSummary("")
      setErrorDetails("")
      setAccepted(undefined)
      setDismissedFiles(new Set<string>())
      setDismissedMatchKeys(new Set<string>())
      return
    }

    setLoading(true)
    const execute = async () => {
      if (disposed || generation !== searchGeneration || !isApiAuthorityCurrent(authority)) return
      const controller = new AbortController()
      activeController = controller
      setErrorSummary("")
      setErrorDetails("")
      try {
        const next = await searchWorkspaceText(
          {
            pattern, caseSensitive: request.caseSensitive, wholeWord: request.wholeWord,
            regex: request.regex, glob: request.glob,
            limit: SEARCH_RESULT_LIMIT,
          },
          { directory, authority, signal: controller.signal },
        )
        if (generation !== searchGeneration || !isApiAuthorityCurrent(authority) || controller.signal.aborted) return
        setAccepted({ query: request, result: next })
        setCollapsedFiles(new Set<string>())
        setDismissedFiles(new Set<string>())
        setDismissedMatchKeys(new Set<string>())
        const trimmedTerm = pattern.trim()
        if (trimmedTerm && next.totalMatches > 0) {
          setSearchHistory((current) => {
            const updated = [trimmedTerm, ...current.filter((item) => item !== trimmedTerm)].slice(0, SEARCH_HISTORY_LIMIT)
            writeSearchHistory(updated)
            return updated
          })
          setHistoryCursor(-1)
        }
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
        setAccepted(undefined)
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
      () =>
        [
          currentDirectory(),
          query(),
          caseSensitive(),
          wholeWord(),
          regex(),
          combinedGlob(),
          captureApiAuthority().revision,
          boardStore.selectEpoch,
        ] as const,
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
    disposed = true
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

  function dismissFileGroup(path: string) {
    setDismissedFiles((current) => {
      const next = new Set(current)
      next.add(path)
      return next
    })
  }

  function dismissSingleMatch(match: WorkspaceSearchMatch) {
    const key = searchMatchKey(match.path, match.lineNumber, currentDirectory())
    setDismissedMatchKeys((current) => {
      const next = new Set(current)
      next.add(key)
      return next
    })
  }

  function toggleAllGroups() {
    if (allCollapsed()) {
      setCollapsedFiles(new Set<string>())
      return
    }
    setCollapsedFiles(new Set(visibleGroups().map((group) => group.path)))
  }

  function openMatch(match: WorkspaceSearchMatch, openInSplit = false) {
    const directory = current()?.query.directory
    if (!directory || !visibleGroups().some(group => group.matches.includes(match))) return
    void openFileEditor(
      match.path,
      { directory },
      {
        startLine: match.lineNumber,
        endLine: match.lineNumber,
        startColumn: match.firstColumn,
      },
      openInSplit ? { split: true } : undefined,
    )
  }

  function quoteMatch(match: WorkspaceSearchMatch) {
    if (!visibleGroups().some(group => group.matches.includes(match))) return
    const formatted = formatFileContextForChat({
      path: match.path,
      startLine: match.lineNumber,
      endLine: match.lineNumber,
      selectedText: match.lineText,
    })
    if (formatted) sendContextToChat(formatted)
  }

  function sendVisibleResultsToChat() {
    const groups = visibleGroups()
    if (groups.length === 0) return
    const matches = groups.flatMap((group) =>
      group.matches.map((match) => ({
        path: match.path,
        lineNumber: match.lineNumber,
        lineText: match.lineText,
        matchCount: match.submatches.length,
      })),
    )
    const formatted = formatWorkspaceSearchResultsForChat({
      query: current()!.query.pattern,
      fileCount: groups.length,
      matches,
    })
    if (formatted) sendContextToChat(formatted)
  }

  function stepSearchHistory(direction: -1 | 1) {
    const list = searchHistory()
    if (list.length === 0) return
    const current = historyCursor()
    const next =
      direction > 0
        ? Math.min(list.length - 1, current + 1)
        : Math.max(-1, current - 1)
    setHistoryCursor(next)
    setQuery(next >= 0 ? (list[next] ?? "") : "")
  }

  function focusMatchByOffset(currentButton: HTMLButtonElement | null, delta: -1 | 1 | "first" | "last") {
    const buttons = Array.from(resultsEl?.querySelectorAll<HTMLButtonElement>('[data-ui="workspace-search-match"]') ?? [])
    if (buttons.length === 0) return
    if (delta === "first") {
      buttons[0]?.focus()
      return
    }
    if (delta === "last") {
      buttons[buttons.length - 1]?.focus()
      return
    }
    const index = currentButton ? buttons.indexOf(currentButton) : -1
    if (index < 0) {
      buttons[0]?.focus()
      return
    }
    const next = Math.max(0, Math.min(buttons.length - 1, index + delta))
    buttons[next]?.focus()
  }

  const previewInput = createMemo(() => {
    const accepted = current()
    if (!replaceOpen() || !accepted || !visibleGroups().length) return
    const { directory } = accepted.query
    const dismissed = dismissedMatchKeys()
    return {
      ...accepted.query, replacement: replaceText(), preserveCase: preserveCase(),
      targets: visibleGroups().map(({ path }) => ({ path, excludedLines: excludedLinesForFile(path, dismissed, directory) })),
    }
  })
  const [prepared, setPrepared] = createSignal<{ input: ReturnType<typeof previewInput>; plan: WorkspaceReplacePlan }>()
  const preview = createMemo(() => {
    const value = prepared()
    return value && value.input === previewInput() ? value.plan : undefined
  })
  const previewLines = createMemo(() => {
    type Change = WorkspaceReplacePlan["files"][number]["changes"][number]
    const rows = new Map<string, Change[]>()
    const plan = preview()
    if (plan) {
      for (const file of plan.files) {
        for (const change of file.changes) {
          const key = searchMatchKey(file.path, change.lineNumber, plan.directory)
          const row = rows.get(key)
          if (row) row.push(change)
          else rows.set(key, [change])
        }
      }
    }
    return rows
  })
  createEffect(() => {
    const input = previewInput()
    setPrepared(undefined)
    if (!input) return
    const controller = new AbortController()
    const owns = () => !disposed && !controller.signal.aborted && input === previewInput()
    const timer = setTimeout(async () => {
      try {
        const plan = await prepareWorkspaceReplacePlan(input, owns, controller.signal)
        if (plan && owns()) setPrepared({ input, plan })
      } catch (error) {
        if (owns()) setReplaceFeedback({ tone: "error", message: t("workspace_search.failed"), details: formatErrorDetails(error) })
      }
    }, SEARCH_DEBOUNCE_MS)
    onCleanup(() => { clearTimeout(timer); controller.abort() })
  })

  async function executeReplaceForPaths(paths: readonly string[]) {
    const prepared = preview()
    if (!prepared || replacing() || loading()) return
    const { directory, pattern, authority, replacement } = prepared
    const operation = ++replacementOperation
    const original = JSON.stringify(snapshot())
    const ownsFeedback = () => !disposed && replacementOperation === operation &&
      isApiAuthorityCurrent(authority) && original === JSON.stringify(snapshot())
    const ownsPlan = () => ownsFeedback() && preview() === prepared
    const files = prepared.files.filter(file => paths.includes(file.path))
    const plan = { ...prepared, files, totalReplacements: files.reduce((sum, file) => sum + file.replacementCount, 0) }
    const num = new Intl.NumberFormat(localeTag())
    setReplacing(true)
    setReplaceFeedback(null)
    try {
      if (!ownsPlan()) return
      if (plan.files.length) {
        const dirty = new Set(dirtyOpenFilePathsForDirectory(directory).map((path) => searchPathKey(path, directory)))
        const overlap = plan.files.filter(({ path }) => dirty.has(searchPathKey(path, directory))).length
        const message = t("workspace_search.replace_all_confirm", {
          pattern, replacement,
          matches: num.format(plan.totalReplacements),
          files: num.format(plan.files.length),
        })
        const decision = await showAppDialog({
          kind: "confirm",
          title: t("workspace_search.replace_all_title"),
          message: overlap ? `${message}\n\n${t("workspace_search.replace_dirty_warning", { count: num.format(overlap) })}` : message,
          okLabel: t("workspace_search.replace_all"),
          okTone: "danger",
          cancel: true,
        })
        if (!decision.confirmed) return
      }
      const { outcomes, totalReplacements, remaining } = await executeWorkspaceReplacePlan(plan, ownsPlan)
      if (disposed || !isApiAuthorityCurrent(authority) || currentDirectory() !== directory) return
      const failed = outcomes.filter((item) => item.status !== "replaced")
      const written = outcomes.length - failed.length
      if (written) requestOpenFileDiskCheck()
      if (ownsPlan()) await runSearch(true, operation)
      if (!ownsFeedback()) return
      if (failed.length || remaining) {
        setReplaceFeedback({
          tone: written ? "warning" : "error",
          message: t("workspace_search.replace_partial", {
            replaced: num.format(totalReplacements),
            files: num.format(written),
            failed: num.format(failed.length + remaining),
          }),
          details: failed.map((item) => `${item.path}: ${formatErrorDetails(item.error)}`).join("\n\n") || undefined,
        })
      } else {
        setReplaceFeedback({
          tone: "success",
          message: t("workspace_search.replace_done", {
            count: num.format(totalReplacements),
            files: num.format(written),
          }),
        })
      }
    } catch (error) {
      if (ownsFeedback()) {
        setReplaceFeedback({ tone: "error", message: t("workspace_search.failed"), details: formatErrorDetails(error) })
      }
    } finally {
      setReplacing(false)
    }
  }

  function replaceAllVisible() {
    return executeReplaceForPaths(visibleGroups().map((group) => group.path))
  }

  const summaryText = createMemo(() => {
    const num = new Intl.NumberFormat(localeTag())
    return t("workspace_search.summary", {
      matches: num.format(visibleMatchCount()),
      files: num.format(visibleGroups().length),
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
              size="sm"
              inputRef={(el) => {
                searchInputRef = el
              }}
              inputDataUI="workspace-search-input"
              value={query()}
              placeholder={t("workspace_search.placeholder")}
              onValueChange={(value) => {
                setHistoryCursor(-1)
                setQuery(value)
              }}
              onSubmit={() => void runSearch(true)}
              onKeyDown={(event) => {
                if (event.altKey && event.key === "ArrowUp") {
                  event.preventDefault()
                  stepSearchHistory(1)
                  return
                }
                if (event.altKey && event.key === "ArrowDown") {
                  event.preventDefault()
                  stepSearchHistory(-1)
                  return
                }
                if (event.key === "ArrowDown" && !event.altKey && visibleGroups().length > 0) {
                  event.preventDefault()
                  focusMatchByOffset(null, "first")
                }
              }}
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
              variant={filtersOpen() || hasFilters() ? "outline" : "ghost"}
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

          <Show when={replaceOpen()}>
            <div class="workspace-search-panel__replace-row" data-ui="workspace-search-replace-row">
              <TextField.Root size="sm" class="workspace-search-panel__replace-input">
                <TextField.Input
                  data-ui="workspace-search-replace-input"
                  value={replaceText()}
                  placeholder={t("workspace_search.replace_placeholder")}
                  aria-label={t("workspace_search.replace_placeholder")}
                  disabled={replacing() || loading()}
                  onInput={(event) => setReplaceText(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                      event.preventDefault()
                      void replaceAllVisible()
                    }
                  }}
                />
              </TextField.Root>
              <Button
                type="button"
                variant={preserveCase() ? "outline" : "ghost"}
                size="icon"
                tone={preserveCase() ? "accent" : "neutral"}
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
                disabled={replacing() || loading() || !preview()}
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
              <TextField.Root size="sm" class="workspace-search-panel__glob-input">
                <TextField.Input
                  data-ui="workspace-search-glob"
                  value={includeGlob()}
                  placeholder={t("workspace_search.include_placeholder")}
                  aria-label={t("workspace_search.include_label")}
                  onInput={(event) => setIncludeGlob(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault()
                      void runSearch(true)
                    }
                  }}
                />
              </TextField.Root>
              <TextField.Root size="sm" class="workspace-search-panel__glob-input">
                <TextField.Input
                  data-ui="workspace-search-exclude-glob"
                  value={excludeGlob()}
                  placeholder={t("workspace_search.exclude_placeholder")}
                  aria-label={t("workspace_search.exclude_label")}
                  onInput={(event) => setExcludeGlob(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault()
                      void runSearch(true)
                    }
                  }}
                />
              </TextField.Root>
              <Button
                type="button"
                variant={openEditorsOnly() ? "outline" : "ghost"}
                size="sm"
                tone={openEditorsOnly() ? "accent" : "neutral"}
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

          <Show when={hasQuery() && !errorSummary()}>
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
                  disabled={loading() || replacing()}
                  title={t("common.refresh")}
                  aria-label={t("common.refresh")}
                  onClick={() => void runSearch(true)}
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
          <Show when={replaceFeedback()}>
            {(feedback) => (
              <div class="workspace-search-panel__feedback" data-ui="workspace-search-replace-feedback">
                <Feedback tone={feedback().tone} details={feedback().details}>
                  {feedback().message}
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
                <Show when={searchHistory().length > 0}>
                  <div class="workspace-search-history" data-ui="workspace-search-history">
                    <span class="workspace-search-history__label">{t("workspace_search.recent_searches")}</span>
                    <div class="workspace-search-history__chips">
                      <For each={searchHistory().slice(0, 8)}>
                        {(term) => (
                          <button
                            type="button"
                            class="workspace-search-history__chip"
                            data-ui="workspace-search-history-chip"
                            onClick={() => {
                              setQuery(term)
                              void runSearch(true)
                            }}
                          >
                            {term}
                          </button>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>
              </div>
            }
          >
            <Show
              when={!loading() && !errorSummary() && visibleGroups().length === 0}
              fallback={
                <div
                  ref={(el) => {
                    resultsEl = el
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
                                  disabled={replacing() || loading() || !preview()}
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
                                    highlightLineSegments(
                                      match.lineText, match.submatches,
                                      previewLines().get(searchMatchKey(match.path, match.lineNumber, currentDirectory())),
                                    ),
                                  )
                                  return (
                                    <div class="workspace-search-match-row">
                                      <button
                                        type="button"
                                        class="workspace-search-match"
                                        data-ui="workspace-search-match"
                                        title={`${match.path}:${match.lineNumber}`}
                                        onClick={(event) => openMatch(match, event.altKey)}
                                        onKeyDown={(event) => {
                                          if (event.key === "ArrowDown") {
                                            event.preventDefault()
                                            focusMatchByOffset(event.currentTarget, 1)
                                          } else if (event.key === "ArrowUp") {
                                            event.preventDefault()
                                            focusMatchByOffset(event.currentTarget, -1)
                                          } else if (event.key === "Home") {
                                            event.preventDefault()
                                            focusMatchByOffset(event.currentTarget, "first")
                                          } else if (event.key === "End") {
                                            event.preventDefault()
                                            focusMatchByOffset(event.currentTarget, "last")
                                          }
                                        }}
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
                                        title={t("workspace_search.dismiss_match")}
                                        aria-label={t("workspace_search.dismiss_match")}
                                        onClick={(event) => {
                                          event.stopPropagation()
                                          dismissSingleMatch(match)
                                        }}
                                      >
                                        <Icon name="close" size="compact" />
                                      </Button>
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
