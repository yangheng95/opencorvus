import type { ChangelogEntry } from "@opencorvus-ai/util/changelog"
import { matchesSearchTerms } from "../services/text-search"

function normalizeReleaseVersionQuery(term: string): string {
  return term.trim().replace(/^v/i, "").toLowerCase()
}

export function filterAndRankReleaseNotes(
  entries: readonly ChangelogEntry[],
  rawQuery: string,
  metadataOf: (entry: ChangelogEntry) => readonly string[],
  bodyOf: (entry: ChangelogEntry) => string,
): ChangelogEntry[] {
  const term = rawQuery.trim()
  if (!term) return [...entries]
  const normalizedVersion = normalizeReleaseVersionQuery(term)
  const searchTerm = /^v\d/i.test(term) && !/\s/.test(term) ? normalizedVersion : term
  const matched = entries.filter((entry) =>
    matchesSearchTerms(searchTerm, [...metadataOf(entry), `v${entry.displayVersion}`, `v${entry.version}`, bodyOf(entry)]),
  )
  if (!normalizedVersion || /\s/.test(normalizedVersion)) return matched
  const rank = (entry: ChangelogEntry): number => {
    const version = entry.version.toLowerCase()
    const display = entry.displayVersion.toLowerCase()
    if (version === normalizedVersion || display === normalizedVersion) return 0
    if (version.startsWith(normalizedVersion) || display.startsWith(normalizedVersion)) return 1
    return 2
  }
  return matched
    .map((entry, index) => ({ entry, index, score: rank(entry) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((item) => item.entry)
}
