export const SEARCH_HISTORY_LIMIT = 15

export interface WorkspaceSearchHistoryEntry {
  pattern: string
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
}

export function sameWorkspaceSearchHistoryEntry(
  left: Readonly<WorkspaceSearchHistoryEntry>,
  right: Readonly<WorkspaceSearchHistoryEntry>,
): boolean {
  return (
    left.pattern === right.pattern &&
    left.caseSensitive === right.caseSensitive &&
    left.wholeWord === right.wholeWord &&
    left.regex === right.regex
  )
}

export function recordSearchHistoryEntry(
  entries: readonly WorkspaceSearchHistoryEntry[],
  next: Readonly<WorkspaceSearchHistoryEntry>,
): WorkspaceSearchHistoryEntry[] {
  const pattern = next.pattern.trim()
  if (!pattern) return [...entries].slice(0, SEARCH_HISTORY_LIMIT)
  const normalized: WorkspaceSearchHistoryEntry = {
    pattern,
    caseSensitive: Boolean(next.caseSensitive),
    wholeWord: Boolean(next.wholeWord),
    regex: Boolean(next.regex),
  }
  return [
    normalized,
    ...entries.filter((entry) => !sameWorkspaceSearchHistoryEntry(entry, normalized)),
  ].slice(0, SEARCH_HISTORY_LIMIT)
}

export function searchHistoryModeBadges(entry: Readonly<WorkspaceSearchHistoryEntry>): string[] {
  const badges: string[] = []
  if (entry.caseSensitive) badges.push("Aa")
  if (entry.wholeWord) badges.push("ab")
  if (entry.regex) badges.push(".*")
  return badges
}

export function searchHistoryModeLabelKeys(entry: Readonly<WorkspaceSearchHistoryEntry>): string[] {
  const keys: string[] = []
  if (entry.caseSensitive) keys.push("workspace_search.case_sensitive")
  if (entry.wholeWord) keys.push("workspace_search.whole_word")
  if (entry.regex) keys.push("workspace_search.use_regex")
  return keys
}

export function searchHistoryAccessibleLabel(
  entry: Readonly<WorkspaceSearchHistoryEntry>,
  translate: (key: string, vars?: Record<string, string | number>) => string,
): string {
  const modes = searchHistoryModeLabelKeys(entry).map((key) => translate(key))
  if (modes.length === 0) return entry.pattern
  return translate("workspace_search.history_chip_label", {
    pattern: entry.pattern,
    modes: modes.join(translate("workspace_search.history_mode_separator")),
  })
}

function normalizeStoredEntry(item: unknown): WorkspaceSearchHistoryEntry | null {
  if (typeof item === "string") {
    const pattern = item.trim()
    return pattern ? { pattern, caseSensitive: false, wholeWord: false, regex: false } : null
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) return null
  const candidate = item as Record<string, unknown>
  if (typeof candidate.pattern !== "string") return null
  const pattern = candidate.pattern.trim()
  if (!pattern) return null
  return {
    pattern,
    caseSensitive: candidate.caseSensitive === true,
    wholeWord: candidate.wholeWord === true,
    regex: candidate.regex === true,
  }
}

export function readSearchHistory(key: string): WorkspaceSearchHistoryEntry[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const normalized: WorkspaceSearchHistoryEntry[] = []
    for (const item of parsed) {
      const entry = normalizeStoredEntry(item)
      if (!entry) continue
      if (normalized.some((existing) => sameWorkspaceSearchHistoryEntry(existing, entry))) continue
      normalized.push(entry)
      if (normalized.length >= SEARCH_HISTORY_LIMIT) break
    }
    return normalized
  } catch {
    return []
  }
}

export function writeSearchHistory(key: string, entries: readonly WorkspaceSearchHistoryEntry[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, JSON.stringify(entries.slice(0, SEARCH_HISTORY_LIMIT)))
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
