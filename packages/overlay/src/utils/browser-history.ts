export interface BrowserHistoryState {
  readonly entries: readonly string[]
  readonly index: number
}

const MAX_BROWSER_HISTORY_ENTRIES = 50

export function createBrowserHistory(initialUrl?: string): BrowserHistoryState {
  const trimmed = initialUrl?.trim()
  if (!trimmed) return { entries: [], index: -1 }
  return { entries: [trimmed], index: 0 }
}

export function mountBrowserHistory(taskID: string, directory: string, targetID: string, url: string) {
  return { key: JSON.stringify([taskID, directory, targetID, url]), history: createBrowserHistory(url) }
}

export function currentBrowserHistoryUrl(state: BrowserHistoryState): string {
  if (state.index < 0 || state.index >= state.entries.length) return ""
  return state.entries[state.index] ?? ""
}

export function canGoBack(state: BrowserHistoryState): boolean {
  return state.index > 0
}

export function canGoForward(state: BrowserHistoryState): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1
}

export function pushBrowserHistory(state: BrowserHistoryState, rawUrl: string): BrowserHistoryState {
  const url = rawUrl.trim()
  if (!url) return state
  if (currentBrowserHistoryUrl(state) === url) return state
  const prefix = state.index >= 0 ? state.entries.slice(0, state.index + 1) : []
  const nextEntries = [...prefix, url]
  if (nextEntries.length > MAX_BROWSER_HISTORY_ENTRIES) {
    const trimmed = nextEntries.slice(nextEntries.length - MAX_BROWSER_HISTORY_ENTRIES)
    return { entries: trimmed, index: trimmed.length - 1 }
  }
  return { entries: nextEntries, index: nextEntries.length - 1 }
}

export function stepBrowserHistory(
  state: BrowserHistoryState,
  delta: -1 | 1,
): { state: BrowserHistoryState; url: string | null } {
  const nextIndex = state.index + delta
  if (nextIndex < 0 || nextIndex >= state.entries.length) {
    return { state, url: null }
  }
  const url = state.entries[nextIndex] ?? null
  if (!url) return { state, url: null }
  return {
    state: { entries: state.entries, index: nextIndex },
    url,
  }
}

export interface EmbeddedFrameLoadState {
  loadCount: number
  diverged: boolean
  syncedUrl?: string
}

/**
 * Pure embedded-iframe load transition (R6-05):
 * - Same-origin readable href syncs address & history when it differs from the start URL.
 * - Cross-origin secondary loads (`loadCount >= 2` for the same src) mark the frame as
 *   diverged so the toolbar never pretends the stale start URL is the live page.
 */
export function resolveEmbeddedFrameLoad(input: {
  previousLoadCount: number
  expectedUrl: string
  readableHref: string | null
}): EmbeddedFrameLoadState {
  const nextCount = input.previousLoadCount + 1
  const href = input.readableHref?.trim() || null
  if (href && /^https?:\/\//i.test(href)) {
    return {
      loadCount: nextCount,
      diverged: false,
      syncedUrl: href !== input.expectedUrl ? href : undefined,
    }
  }
  return {
    loadCount: nextCount,
    diverged: nextCount > 1,
  }
}
