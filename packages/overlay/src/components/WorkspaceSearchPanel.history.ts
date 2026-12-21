export const SEARCH_HISTORY_LIMIT = 15

export function readSearchHistory(key: string): string[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, SEARCH_HISTORY_LIMIT)
  } catch {
    return []
  }
}

export function writeSearchHistory(key: string, entries: readonly string[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, JSON.stringify(entries.slice(0, SEARCH_HISTORY_LIMIT)))
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
