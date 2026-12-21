import type { SearchAddon, ISearchResultChangeEvent } from "@xterm/addon-search"
import type { Terminal } from "@xterm/xterm"
import { createMemo, createSignal } from "solid-js"
import { terminalSearchDecorations } from "../../services/theme"
import { localeTag, t } from "../../utils/i18n"

export function createTerminalSearch(options: {
  viewport: () => HTMLDivElement | undefined
  addon: () => SearchAddon | undefined
  input: () => HTMLInputElement | undefined
  terminal: () => Terminal | undefined
}) {
  const [searchOpen, setSearchOpen] = createSignal(false)
  const [searchQuery, setSearchQuery] = createSignal("")
  const [searchCaseSensitive, setSearchCaseSensitive] = createSignal(false)
  const [searchRegex, setSearchRegex] = createSignal(false)
  const [searchResults, setSearchResults] = createSignal<ISearchResultChangeEvent>({
    resultIndex: -1,
    resultCount: 0,
  })

  const searchStatusText = createMemo(() => {
    if (!searchQuery()) return ""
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

  function runSearch(direction: "next" | "previous", incremental = false) {
    const query = searchQuery()
    const searchAddon = options.addon()
    if (!query || !searchAddon) return
    const opts = searchOptions(incremental)
    try {
      if (direction === "next") searchAddon.findNext(query, opts)
      else searchAddon.findPrevious(query, opts)
    } catch {
      searchAddon.clearDecorations()
      setSearchResults({ resultIndex: -1, resultCount: 0 })
    }
  }

  function toggleSearch() {
    const next = !searchOpen()
    setSearchOpen(next)
    if (next) {
      queueMicrotask(() => options.input()?.focus({ preventScroll: true }))
    } else {
      options.addon()?.clearDecorations()
      options.terminal()?.focus()
    }
  }

  return {
    setSearchResults,
    searchOpen,
    searchQuery,
    setSearchQuery,
    searchCaseSensitive,
    setSearchCaseSensitive,
    searchRegex,
    setSearchRegex,
    searchStatusText,
    runSearch,
    toggleSearch,
  }
}
