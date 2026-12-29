import { batch, createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { boardStore } from "../store/board"
import { showAppDialog } from "../services/app-dialog"
import { formatErrorDetails } from "../services/diagnostics"
import {
  dirtyOpenFilePathsForDirectory,
  fileWorkbenchRevision,
  openFileEditor,
  openFilePathsForDirectory,
  requestOpenFileDiskCheck,
  workspaceFileChangeRevision,
} from "../services/file-workbench"
import {
  filterWorkspaceSearchGroups,
  formatWorkspaceSearchResultsForCopy,
  searchMatchKey,
  searchPathKey,
  validateWorkspaceSearchRegex,
} from "../utils/workspace-search-filter"
import {
  formatFileContextForChat,
  formatWorkspaceSearchResultsForChat,
  sendContextToChat,
} from "../services/right-dock-chat-bridge"
import {
  buildWorkspaceSearchGlobParam, consumeWorkspaceSearchRequest, ownsWorkspaceSearchRequest, workspaceHistoryKey,
  executeWorkspaceReplacePlan, workspaceMatchCount, searchWorkspaceText, workspaceSearchRequest,
  type WorkspaceSearchFileGroup, type WorkspaceSearchMatch, type WorkspaceSearchResult,
} from "../services/workspace-search"
import { localeTag, t, tc } from "../utils/i18n"
import { createClipboardCopy } from "./ui/clipboard-copy"
import { createSearchResultNavigation } from "./ui/SearchField"
import {
  readSearchHistory,
  recordSearchHistoryEntry,
  writeSearchHistory,
  type WorkspaceSearchHistoryEntry,
} from "./WorkspaceSearchPanel.history"
import { SEARCH_DEBOUNCE_MS, type ReplaceSummaryFeedback } from "./WorkspaceSearchPanel.model"
import { createReplacementPreview } from "./WorkspaceSearchPanel.preview"

export interface WorkspaceSearchPanelProps {
  active: Accessor<boolean>
  directory: Accessor<string>
}

const SEARCH_RESULT_LIMIT = 200

type ReplaceOutcomes = Awaited<ReturnType<typeof executeWorkspaceReplacePlan>>["outcomes"]

type ReplaceFeedbackState =
  | { kind: "done"; pattern: string; count: number; files: number; outcomes: ReplaceOutcomes }
  | {
      kind: "partial"
      tone: "warning" | "error"
      pattern: string
      replaced: number
      files: number
      failed: number
      outcomes: ReplaceOutcomes
    }
  | { kind: "error"; pattern: string; details?: string }

export function createWorkspaceSearchModel(props: WorkspaceSearchPanelProps) {
  const refs: {
    searchInput?: HTMLInputElement
    resultsEl?: HTMLDivElement
  } = {}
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
  const [searchHistory, setSearchHistory] = createSignal<WorkspaceSearchHistoryEntry[]>([])
  const [historyCursor, setHistoryCursor] = createSignal(-1)
  let historyDraftBeforeStep: WorkspaceSearchHistoryEntry | null = null
  const [folderPath, setFolderPath] = createSignal("")
  const [includeGlob, setIncludeGlob] = createSignal("")
  const [excludeGlob, setExcludeGlob] = createSignal("")
  const [filtersOpen, setFiltersOpen] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [replacing, setReplacing] = createSignal(false)
  const [hasSearchError, setHasSearchError] = createSignal(false)
  const [errorDetails, setErrorDetails] = createSignal("")
  const [replaceFeedbackState, setReplaceFeedbackState] = createSignal<ReplaceFeedbackState | null>(null)
  const errorSummary = createMemo(() => (hasSearchError() ? t("workspace_search.failed") : ""))
  const formatWarnings = createMemo(() => {
    const state = replaceFeedbackState()
    if (!state || state.kind === "error") return []
    return state.outcomes.flatMap((item) => item.status === "replaced" && item.warning
      ? [{ path: item.path, ...item.warning }] : [])
  })
  const replaceFeedback = createMemo<ReplaceSummaryFeedback | null>(() => {
    const state = replaceFeedbackState()
    if (!state) return null
    const num = new Intl.NumberFormat(localeTag())
    if (state.kind === "done") {
      return {
        tone: formatWarnings().length ? "warning" : "success",
        details: state.pattern,
        message: t("workspace_search.replace_done", {
          count: tc("workspace_search.match_count", state.count, { count: num.format(state.count) }),
          files: tc("workspace_search.file_count", state.files, { count: num.format(state.files) }),
        }),
      }
    }
    if (state.kind === "partial") {
      return {
        tone: state.tone,
        message: t("workspace_search.replace_partial", {
          replaced: tc("workspace_search.match_count", state.replaced, { count: num.format(state.replaced) }),
          files: tc("workspace_search.file_count", state.files, { count: num.format(state.files) }),
          failed: tc("workspace_search.file_count", state.failed, { count: num.format(state.failed) }),
        }),
        details: [
          state.pattern,
          ...state.outcomes.map((item) =>
            item.status === "replaced"
              ? `${item.path} · ${num.format(item.replacementCount)}`
              : `${item.path}: ${formatErrorDetails(item.error)}`,
          ),
        ].join("\n"),
      }
    }
    return {
      tone: "error",
      message: t("workspace_search.replace_failed"),
      details: state.details,
    }
  })
  let replacementOperation = 0
  const snapshot = () => ({
    selectionEpoch: boardStore.selectEpoch,
    directory: props.directory().trim(), authority: captureApiAuthority(),
    fileChangeRevision: workspaceFileChangeRevision(),
    pattern: query(), caseSensitive: caseSensitive(), wholeWord: wholeWord(), regex: regex(),
    path: folderPath().trim() || undefined,
    glob: buildWorkspaceSearchGlobParam(includeGlob(), excludeGlob()),
  })
  const [accepted, setAccepted] = createSignal<{ query: ReturnType<typeof snapshot>; result: WorkspaceSearchResult }>()
  const current = createMemo(() => {
    const value = accepted()
    if (value && JSON.stringify(value.query) === JSON.stringify(snapshot())) return value
  })
  const result = () => current()?.result ?? { groups: [], totalMatches: 0, fileCount: 0, truncated: false }
  let lastAcceptedQueryKey = ""
  const modifiedPathsSinceLastAccept = new Set<string>()
  const queryIdentityKey = (req: ReturnType<typeof snapshot>) =>
    JSON.stringify({
      selectionEpoch: req.selectionEpoch,
      directory: req.directory,
      authorityRevision: req.authority.revision,
      pattern: req.pattern,
      caseSensitive: req.caseSensitive,
      wholeWord: req.wholeWord,
      regex: req.regex,
      path: req.path,
      glob: req.glob,
    })

  const [collapsedFiles, setCollapsedFiles] = createSignal<Set<string>>(new Set())
  const [dismissedFiles, setDismissedFiles] = createSignal<Set<string>>(new Set())
  const [dismissedMatchKeys, setDismissedMatchKeys] = createSignal<Set<string>>(new Set())
  const [openEditorsOnly, setOpenEditorsOnly] = createSignal(false)

  const currentDirectory = createMemo(() => props.directory().trim())
  const hasQuery = createMemo(() => query().trim().length > 0)
  const regexError = createMemo(() => validateWorkspaceSearchRegex(query(), regex()))
  const hasFilters = createMemo(() =>
    Boolean(folderPath().trim() || includeGlob().trim() || excludeGlob().trim() || openEditorsOnly()),
  )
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

  const historyKey = createMemo(() => workspaceHistoryKey(currentDirectory(), captureApiAuthority()))
  createEffect(on(() => [historyKey(), currentDirectory()] as const, ([key], previous) => {
    setSearchHistory(readSearchHistory(key))
    setHistoryCursor(-1)
    historyDraftBeforeStep = null
    if (previous !== undefined) {
      replacementOperation += 1
      setReplacing(false)
      setQuery("")
      setReplaceText("")
      setFolderPath("")
      setIncludeGlob("")
      setExcludeGlob("")
      setOpenEditorsOnly(false)
      setCollapsedFiles(new Set<string>())
      setDismissedFiles(new Set<string>())
      setDismissedMatchKeys(new Set<string>())
      setReplaceFeedbackState(null)
    }
  }))

  createEffect(() => {
    const req = workspaceSearchRequest()
    if (!req || !props.active()) return
    consumeWorkspaceSearchRequest(req)
    if (!ownsWorkspaceSearchRequest(req, currentDirectory())) return
    if (req.folderPath !== undefined) {
      setFolderPath(req.folderPath)
      if (req.folderPath.trim()) setFiltersOpen(true)
    }
    if (req.includeGlob !== undefined) {
      setIncludeGlob(req.includeGlob)
      if (req.includeGlob.trim()) setFiltersOpen(true)
    }
    if (req.excludeGlob !== undefined) {
      setExcludeGlob(req.excludeGlob)
      if (req.excludeGlob.trim()) setFiltersOpen(true)
    }
    if (req.openEditorsOnly !== undefined) {
      setOpenEditorsOnly(req.openEditorsOnly)
    }
    if (req.query !== undefined) {
      setQuery(req.query)
    }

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
    const generation = ++searchGeneration
    const request = snapshot()
    const { directory, pattern, authority } = request
    setAccepted(undefined)
    if (!directory || !pattern.trim() || validateWorkspaceSearchRegex(pattern, request.regex)) {
      setLoading(false)
      setHasSearchError(false)
      setErrorDetails("")
      setAccepted(undefined)
      lastAcceptedQueryKey = ""
      modifiedPathsSinceLastAccept.clear()
      setDismissedFiles(new Set<string>())
      setDismissedMatchKeys(new Set<string>())
      return
    }

    setLoading(true)
    const execute = async () => {
      if (disposed || generation !== searchGeneration || !isApiAuthorityCurrent(authority)) return
      const controller = new AbortController()
      activeController = controller
      const ownsRun = () =>
        !disposed &&
        generation === searchGeneration &&
        !controller.signal.aborted &&
        isApiAuthorityCurrent(authority) &&
        request.selectionEpoch === boardStore.selectEpoch &&
        currentDirectory() === directory
      setHasSearchError(false)
      setErrorDetails("")
      try {
        const next = await searchWorkspaceText(
          {
            pattern, caseSensitive: request.caseSensitive, wholeWord: request.wholeWord,
            regex: request.regex, path: request.path, glob: request.glob,
            limit: SEARCH_RESULT_LIMIT,
          },
          { directory, authority, signal: controller.signal },
        )
        if (!ownsRun()) return
        const nextQueryKey = queryIdentityKey(request)
        const sameQueryRefresh = nextQueryKey === lastAcceptedQueryKey
        const nextPaths = new Set(next.groups.map((group) => group.path))
        const nextMatchKeys = new Set<string>()
        for (const group of next.groups) {
          for (const match of group.matches) {
            nextMatchKeys.add(searchMatchKey(match.path, match.lineNumber, directory))
          }
        }
        const modifiedKeys = new Set(modifiedPathsSinceLastAccept)
        lastAcceptedQueryKey = nextQueryKey
        modifiedPathsSinceLastAccept.clear()
        setAccepted({ query: request, result: next })
        if (sameQueryRefresh) {
          // Preserve user-dismissed files and unchanged-file line exclusions across
          // selective replacements or file-change refreshes of the same query.
          setCollapsedFiles((prev) => new Set([...prev].filter((path) => nextPaths.has(path))))
          setDismissedFiles(
            (prev) =>
              new Set(
                [...prev].filter(
                  (path) => nextPaths.has(path) && !modifiedKeys.has(searchPathKey(path, directory)),
                ),
              ),
          )
          setDismissedMatchKeys(
            (prev) =>
              new Set(
                [...prev].filter((key) => {
                  if (!nextMatchKeys.has(key)) return false
                  const sep = key.lastIndexOf(":")
                  const pathKey = sep > 0 ? key.slice(0, sep) : key
                  return !modifiedKeys.has(pathKey)
                }),
              ),
          )
        } else {
          setCollapsedFiles(new Set<string>())
          setDismissedFiles(new Set<string>())
          setDismissedMatchKeys(new Set<string>())
        }
        const trimmedTerm = pattern.trim()
        if (trimmedTerm && next.totalMatches > 0 && (immediate || historyCursor() === -1)) {
          setSearchHistory((current) => {
            const updated = recordSearchHistoryEntry(current, {
              pattern,
              caseSensitive: request.caseSensitive,
              wholeWord: request.wholeWord,
              regex: request.regex,
              include: includeGlob(),
              exclude: excludeGlob(),
              openEditorsOnly: openEditorsOnly(),
            })
            writeSearchHistory(workspaceHistoryKey(directory, authority), updated)
            return updated
          })
          setHistoryCursor(-1)
          historyDraftBeforeStep = null
        }
      } catch (error) {
        if (
          !ownsRun() ||
          error instanceof ApiAuthorityChangedError ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return
        }
        setHasSearchError(true)
        setErrorDetails(formatErrorDetails(error))
        setAccepted(undefined)
      } finally {
        if (activeController === controller) activeController = undefined
        if (!disposed && generation === searchGeneration) {
          setLoading(false)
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
          folderPath(),
          combinedGlob(),
          captureApiAuthority().revision,
          boardStore.selectEpoch,
          fileWorkbenchRevision(),
          workspaceFileChangeRevision(),
        ] as const,
      ([, nextQuery]) => {
        const fb = replaceFeedbackState()
        if (fb && nextQuery !== fb.pattern) setReplaceFeedbackState(null)
        void runSearch(false)
      },
    ),
  )

  onCleanup(() => {
    disposed = true
    replacementOperation += 1
    setReplacing(false)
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

  function applySearchHistoryEntry(entry: WorkspaceSearchHistoryEntry, executeNow = false) {
    const hasScopedFilters = Boolean(entry.include || entry.exclude || entry.openEditorsOnly)
    batch(() => {
      if (executeNow) {
        setHistoryCursor(-1)
        historyDraftBeforeStep = null
      }
      setCaseSensitive(entry.caseSensitive)
      setWholeWord(entry.wholeWord)
      setRegex(entry.regex)
      setIncludeGlob(entry.include)
      setExcludeGlob(entry.exclude)
      setOpenEditorsOnly(entry.openEditorsOnly)
      if (hasScopedFilters) setFiltersOpen(true)
      setQuery(entry.pattern)
    })
    if (executeNow) {
      const restoreCaret = () => {
        if (disposed || !refs.searchInput?.isConnected || refs.searchInput.disabled) return
        const active = document.activeElement
        if (
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          active !== refs.searchInput &&
          active.isConnected
        ) {
          return
        }
        refs.searchInput.focus({ preventScroll: true })
        const end = refs.searchInput.value.length
        refs.searchInput.setSelectionRange(end, end)
      }
      queueMicrotask(restoreCaret)
      window.requestAnimationFrame(restoreCaret)
      void runSearch(true)
    }
  }

  function stepSearchHistory(direction: -1 | 1) {
    const list = searchHistory()
    if (list.length === 0) return
    const currentIndex = historyCursor()
    const next =
      direction > 0
        ? Math.min(list.length - 1, currentIndex + 1)
        : Math.max(-1, currentIndex - 1)
    if (next === currentIndex) return
    if (currentIndex === -1 && next >= 0) {
      historyDraftBeforeStep = {
        pattern: query(),
        caseSensitive: caseSensitive(),
        wholeWord: wholeWord(),
        regex: regex(),
        include: includeGlob(),
        exclude: excludeGlob(),
        openEditorsOnly: openEditorsOnly(),
      }
    }
    setHistoryCursor(next)
    if (next >= 0) {
      const entry = list[next]
      if (entry) applySearchHistoryEntry(entry, false)
      return
    }
    const restored = historyDraftBeforeStep ?? {
      pattern: "",
      caseSensitive: false,
      wholeWord: false,
      regex: false,
      include: "",
      exclude: "",
      openEditorsOnly: false,
    }
    historyDraftBeforeStep = null
    applySearchHistoryEntry(restored, false)
  }

  const matchNavigation = createSearchResultNavigation(
    () => Array.from(refs.resultsEl?.querySelectorAll<HTMLButtonElement>('[data-ui="workspace-search-match"]') ?? []),
    {
      homeEnd: true,
      returnToSearch: () => refs.searchInput,
      pageViewport: (action) => action.closest<HTMLElement>(".workspace-search-panel__body"),
      pageRow: (action) => action.closest<HTMLElement>(".workspace-search-match-row"),
    },
  )

  const { preview, previewLines, previewError, previewPending, retryPreview } = createReplacementPreview({
    current, visibleGroups, replaceOpen, dismissedMatchKeys, replaceText, preserveCase,
    disposed: () => disposed,
  })

  async function executeReplaceForPaths(
    paths: readonly string[],
    scope?: { singleFilePath?: string },
  ) {
    const prepared = preview()
    if (!prepared || replacing() || loading()) return
    const { directory, pattern, authority, replacement } = prepared
    const selectionEpoch = boardStore.selectEpoch
    const operation = ++replacementOperation
    const ownsFeedback = () => !disposed && replacementOperation === operation &&
      isApiAuthorityCurrent(authority) && currentDirectory() === directory
    // Pre-confirmation checks require the live preview reference to remain current.
    const ownsPlan = () => ownsFeedback() && preview() === prepared
    // Once confirmed, own execution by operation/project/selection epoch rather than
    // live preview reference so our own file.edited SSE events do not abort file 2..N;
    // per-file expectedRevision/expectedEntryIdentity still guards against external edits.
    const ownsExecution = () => ownsFeedback() && boardStore.selectEpoch === selectionEpoch
    const files = prepared.files.filter(file => paths.includes(file.path))
    if (!files.length) return
    const plan = { ...prepared, files, totalReplacements: files.reduce((sum, file) => sum + file.replacementCount, 0) }
    const num = new Intl.NumberFormat(localeTag())
    let confirmed = false
    setReplacing(true)
    setReplaceFeedbackState(null)
    try {
      if (!ownsPlan()) return
      if (plan.files.length) {
        const dirty = new Set(dirtyOpenFilePathsForDirectory(directory).map((path) => searchPathKey(path, directory)))
        const overlap = plan.files.filter(({ path }) => dirty.has(searchPathKey(path, directory))).length
        const singleFilePath = scope?.singleFilePath && plan.files.length === 1 ? scope.singleFilePath : undefined
        const baseMessage = t("workspace_search.replace_all_confirm", {
          pattern, replacement,
          matches: tc("workspace_search.match_count", plan.totalReplacements, { count: num.format(plan.totalReplacements) }),
          files: tc("workspace_search.file_count", plan.files.length, { count: num.format(plan.files.length) }),
        })
        const scopedMessage = singleFilePath ? `${singleFilePath}\n\n${baseMessage}` : baseMessage
        const decision = await showAppDialog({
          kind: "confirm",
          title: singleFilePath
            ? t("workspace_search.replace_in_file", { file: singleFilePath })
            : t("workspace_search.replace_all_title"),
          message: overlap
            ? `${scopedMessage}\n\n${tc("workspace_search.replace_dirty_warning", overlap, { count: num.format(overlap) })}`
            : scopedMessage,
          okLabel: singleFilePath
            ? t("workspace_search.replace_in_file", { file: singleFilePath })
            : t("workspace_search.replace_all"),
          okTone: "danger",
          cancel: true,
        })
        if (!decision.confirmed || !ownsPlan()) return
        confirmed = true
      } else {
        confirmed = true
      }
      const { outcomes, totalReplacements, remaining } = await executeWorkspaceReplacePlan(plan, ownsExecution)
      if (disposed || !isApiAuthorityCurrent(authority) || currentDirectory() !== directory) return
      const failed = outcomes.filter((item) => item.status !== "replaced")
      const written = outcomes.length - failed.length
      for (const item of outcomes) {
        if (item.status === "replaced") {
          modifiedPathsSinceLastAccept.add(searchPathKey(item.path, directory))
        }
      }
      if (written) requestOpenFileDiskCheck()
      if (!ownsFeedback()) return
      if (failed.length || remaining) {
        setReplaceFeedbackState({
          kind: "partial",
          tone: written ? "warning" : "error",
          pattern,
          replaced: totalReplacements,
          files: written,
          failed: failed.length + remaining,
          outcomes,
        })
      } else {
        setReplaceFeedbackState({
          kind: "done",
          outcomes,
          pattern,
          count: totalReplacements,
          files: written,
        })
      }
      if (ownsExecution()) await runSearch(true)
    } catch (error) {
      if (ownsFeedback()) {
        setReplaceFeedbackState({ kind: "error", pattern, details: formatErrorDetails(error) })
      }
    } finally {
      if (ownsFeedback()) {
        setReplacing(false)
        if (confirmed) {
          const active = document.activeElement
          if (!active || active === document.body || !active.isConnected) {
            focusSearchInput()
          }
        }
      }
    }
  }

  function replaceAllVisible() {
    return executeReplaceForPaths(visibleGroups().map((group) => group.path))
  }

  const summaryText = createMemo(() => {
    const num = new Intl.NumberFormat(localeTag())
    const matches = visibleMatchCount()
    const files = visibleGroups().length
    return t("workspace_search.summary", {
      matches: tc("workspace_search.match_count", matches, { count: num.format(matches) }),
      files: tc("workspace_search.file_count", files, { count: num.format(files) }),
    })
  })

  function focusSearchInput() {
    queueMicrotask(() => {
      if (!disposed && refs.searchInput?.isConnected && !refs.searchInput.disabled) {
        refs.searchInput.focus({ preventScroll: true })
      }
    })
  }

  return {
    refs, query, setQuery, replaceText, setReplaceText, replaceOpen, setReplaceOpen, caseSensitive, setCaseSensitive,
    wholeWord, setWholeWord, regex, setRegex, preserveCase, setPreserveCase, searchHistory, setHistoryCursor,
    folderPath, setFolderPath, includeGlob, setIncludeGlob, excludeGlob, setExcludeGlob, filtersOpen, setFiltersOpen,
    loading, replacing,
    errorSummary, errorDetails, regexError, replaceFeedback, formatWarnings, result, collapsedFiles, openEditorsOnly, setOpenEditorsOnly,
    currentDirectory, hasQuery, hasFilters, visibleGroups, resultsCopy, allCollapsed, runSearch, toggleFileGroup,
    dismissFileGroup, dismissSingleMatch, toggleAllGroups, openMatch, quoteMatch, sendVisibleResultsToChat,
    stepSearchHistory, applySearchHistoryEntry, matchNavigation, preview, previewLines, previewError, previewPending,
    retryPreview, executeReplaceForPaths, replaceAllVisible, summaryText, focusSearchInput,
  }
}
