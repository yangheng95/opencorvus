import type { SearchAddon, ISearchResultChangeEvent } from "@xterm/addon-search"
import { createMemo, createSignal } from "solid-js"
import { terminalSearchDecorations } from "../../services/theme"
import { localeTag, t } from "../../utils/i18n"

/**
 * Validate regular expression syntax using the exact JavaScript RegExp flags
 * that `@xterm/addon-search` compiles at search time.
 */
export function validateTerminalSearchRegex(
  query: string,
  regexEnabled: boolean,
  caseSensitive = false,
): string | null {
  if (!regexEnabled || !query) return null
  try {
    new RegExp(query, caseSensitive ? "g" : "gi")
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function createTerminalSearch(options: {
  viewport: () => HTMLDivElement | undefined
  addon: () => SearchAddon | undefined
  input: () => HTMLInputElement | undefined
  captureFocusOwner: () => () => boolean
  restoreTerminalFocus: (owns?: () => boolean) => void
  onSearchJump?: (run: () => void) => void
  onClearSearchSelection?: () => void
}) {
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [searchQuery, setSearchQuery] = createSignal("")
  const [searchCaseSensitive, setSearchCaseSensitive] = createSignal(false)
  const [searchRegex, setSearchRegex] = createSignal(false)
  const [searchResults, setSearchResults] = createSignal<ISearchResultChangeEvent>({
    resultIndex: -1,
    resultCount: 0,
  })

  const searchRegexError = createMemo(() =>
    validateTerminalSearchRegex(searchQuery(), searchRegex(), searchCaseSensitive()),
  )

  const searchStatusText = createMemo(() => {
    if (!searchQuery()) return ""
    if (searchRegexError()) return t("workspace_search.invalid_regex")
    const { resultIndex, resultCount } = searchResults()
    if (!resultCount) return t("artifact.terminal.no_matches")
    const formatter = new Intl.NumberFormat(localeTag())
    const count = formatter.format(resultCount)
    return resultIndex >= 0
      ? t("artifact.terminal.active_match", { current: formatter.format(resultIndex + 1), count })
      : t("artifact.terminal.highlighted_matches", { count })
  })

  function searchOptions(incremental = false) {
    const base = {
      incremental,
      caseSensitive: searchCaseSensitive(),
      regex: searchRegex(),
    }
    const viewportHost = options.viewport()
    if (!viewportHost) return base
    return { ...base, decorations: terminalSearchDecorations(viewportHost) }
  }

  function resetSearchMatches() {
    options.addon()?.clearDecorations()
    options.onClearSearchSelection?.()
    setSearchResults({ resultIndex: -1, resultCount: 0 })
  }

  function runSearch(direction: "next" | "previous", incremental = false) {
    const query = searchQuery()
    const searchAddon = options.addon()
    if (!query || !searchAddon) return
    if (searchRegexError()) {
      resetSearchMatches()
      return
    }
    const opts = searchOptions(incremental)
    const execute = () => {
      if (direction === "next") searchAddon.findNext(query, opts)
      else searchAddon.findPrevious(query, opts)
    }
    try {
      if (options.onSearchJump) options.onSearchJump(execute)
      else execute()
    } catch {
      resetSearchMatches()
    }
  }

  function updateSearchQuery(value: string) {
    setSearchQuery(value)
    if (!value) resetSearchMatches()
    else runSearch("next", true)
  }

  function toggleSearch() {
    const owns = options.captureFocusOwner()
    const next = !searchOpen()
    setSearchOpen(next)
    if (next) {
      refreshSearchHighlights()
      queueMicrotask(() => {
        if (!owns() || !searchOpen()) return
        const input = options.input()
        if (input?.isConnected) input.focus({ preventScroll: true })
      })
    } else {
      resetSearchMatches()
      options.restoreTerminalFocus(owns)
    }
  }

  function refreshSearchHighlights() {
    resetSearchMatches()
    if (searchOpen() && searchQuery()) runSearch("next", true)
  }

  return {
    setSearchResults,
    searchOpen,
    searchQuery,
    setSearchQuery,
    updateSearchQuery,
    searchCaseSensitive,
    setSearchCaseSensitive,
    searchRegex,
    setSearchRegex,
    searchRegexError,
    searchStatusText,
    runSearch,
    toggleSearch,
    refreshSearchHighlights,
  }
}
