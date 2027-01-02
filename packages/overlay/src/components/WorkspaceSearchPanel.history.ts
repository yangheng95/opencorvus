const SEARCH_HISTORY_LIMIT = 15
const SEARCH_HISTORY_VERSION = 2

export interface WorkspaceSearchHistoryEntry {
  pattern: string
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
  folderPath: string
  include: string
  exclude: string
  openEditorsOnly: boolean
}

export type WorkspaceSearchHistoryInput = {
  pattern: string
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
  folderPath?: string
  include?: string
  exclude?: string
  openEditorsOnly?: boolean
}

function normalizeScope(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function sameWorkspaceSearchHistoryEntry(
  left: Readonly<WorkspaceSearchHistoryEntry>,
  right: Readonly<WorkspaceSearchHistoryEntry>,
): boolean {
  return (
    left.pattern === right.pattern &&
    left.caseSensitive === right.caseSensitive &&
    left.wholeWord === right.wholeWord &&
    left.regex === right.regex &&
    left.folderPath === right.folderPath &&
    left.include === right.include &&
    left.exclude === right.exclude &&
    left.openEditorsOnly === right.openEditorsOnly
  )
}

export function recordSearchHistoryEntry(
  entries: readonly WorkspaceSearchHistoryEntry[],
  next: Readonly<WorkspaceSearchHistoryInput>,
): WorkspaceSearchHistoryEntry[] {
  const pattern = next.pattern
  if (!pattern.trim()) return [...entries].slice(0, SEARCH_HISTORY_LIMIT)
  const normalized: WorkspaceSearchHistoryEntry = {
    pattern,
    caseSensitive: Boolean(next.caseSensitive),
    wholeWord: Boolean(next.wholeWord),
    regex: Boolean(next.regex),
    folderPath: normalizeScope(next.folderPath),
    include: normalizeScope(next.include),
    exclude: normalizeScope(next.exclude),
    openEditorsOnly: Boolean(next.openEditorsOnly),
  }
  return [
    normalized,
    ...entries.filter((entry) => !sameWorkspaceSearchHistoryEntry(entry, normalized)),
  ].slice(0, SEARCH_HISTORY_LIMIT)
}

export function searchHistoryModeBadges(
  entry: Readonly<WorkspaceSearchHistoryEntry>,
  translate: (key: string) => string,
): string[] {
  const badges = [entry.folderPath || translate("explorer.root_directory")]
  if (entry.openEditorsOnly) badges.push(translate("workspace_search.open_editors_only"))
  if (entry.caseSensitive) badges.push("Aa")
  if (entry.wholeWord) badges.push("ab")
  if (entry.regex) badges.push(".*")
  if (entry.include) badges.push(entry.include)
  if (entry.exclude) badges.push(`!${entry.exclude}`)
  return badges
}

function searchHistoryModeLabelKeys(entry: Readonly<WorkspaceSearchHistoryEntry>): string[] {
  const keys: string[] = []
  if (entry.caseSensitive) keys.push("workspace_search.case_sensitive")
  if (entry.wholeWord) keys.push("workspace_search.whole_word")
  if (entry.regex) keys.push("workspace_search.use_regex")
  if (entry.openEditorsOnly) keys.push("workspace_search.open_editors_only")
  return keys
}

export function searchHistoryAccessibleLabel(
  entry: Readonly<WorkspaceSearchHistoryEntry>,
  translate: (key: string, vars?: Record<string, string | number>) => string,
): string {
  const modes = [entry.folderPath || translate("explorer.root_directory"), ...searchHistoryModeLabelKeys(entry).map((key) => translate(key))]
  if (entry.include) modes.push(`${translate("workspace_search.include_label")}: ${entry.include}`)
  if (entry.exclude) modes.push(`${translate("workspace_search.exclude_label")}: ${entry.exclude}`)
  return translate("workspace_search.history_chip_label", {
    pattern: entry.pattern,
    modes: modes.join(translate("workspace_search.history_mode_separator")),
  })
}

function normalizeStoredEntry(item: unknown): WorkspaceSearchHistoryEntry | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null
  const candidate = item as Record<string, unknown>
  if (typeof candidate.pattern !== "string") return null
  const pattern = candidate.pattern
  if (!pattern.trim()) return null
  return {
    pattern,
    caseSensitive: candidate.caseSensitive === true,
    wholeWord: candidate.wholeWord === true,
    regex: candidate.regex === true,
    folderPath: normalizeScope(candidate.folderPath),
    include: normalizeScope(candidate.include),
    exclude: normalizeScope(candidate.exclude),
    openEditorsOnly: candidate.openEditorsOnly === true,
  }
}

export function readSearchHistory(key: string): WorkspaceSearchHistoryEntry[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null
    if (!raw) return []
    const parsed = JSON.parse(raw)
    // The original array mixed literal terms and records without a folder.
    const migrate = Array.isArray(parsed)
    const entries = migrate ? parsed : parsed?.version === SEARCH_HISTORY_VERSION ? parsed.entries : undefined
    if (!Array.isArray(entries)) return []
    const normalized: WorkspaceSearchHistoryEntry[] = []
    for (const item of entries) {
      const entry = normalizeStoredEntry(migrate && typeof item === "string" ? { pattern: item } : item)
      if (!entry) continue
      if (normalized.some((existing) => sameWorkspaceSearchHistoryEntry(existing, entry))) continue
      normalized.push(entry)
      if (normalized.length >= SEARCH_HISTORY_LIMIT) break
    }
    if (migrate) writeSearchHistory(key, normalized)
    return normalized
  } catch {
    return []
  }
}

export function writeSearchHistory(key: string, entries: readonly WorkspaceSearchHistoryEntry[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, JSON.stringify({ version: SEARCH_HISTORY_VERSION, entries: entries.slice(0, SEARCH_HISTORY_LIMIT) }))
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
