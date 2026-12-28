import type { ChangelogEntry } from "@opencorvus-ai/util/changelog"
import { matchesSearchTerms } from "../services/text-search"

function normalizeReleaseVersionQuery(term: string): string {
  return term.trim().replace(/^v/i, "").toLowerCase()
}

export interface ReleaseNoteExcerptSegment {
  text: string
  matched: boolean
}

export interface ReleaseNoteSearchExcerpt {
  text: string
  matchOffset: number
  segments: ReleaseNoteExcerptSegment[]
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Center a release-note preview window around the earliest matching term so a
 * two-line preview always displays why a release version matched the query.
 */
export function buildReleaseNoteSearchExcerpt(
  rawText: string,
  terms: readonly string[],
  maxLength = 112,
): ReleaseNoteSearchExcerpt {
  const text = rawText.replace(/\s+/g, " ").trim()
  const activeTerms = [...new Set(terms.map((term) => term.trim()).filter(Boolean))]
  if (!text || activeTerms.length === 0) {
    return { text, matchOffset: -1, segments: text ? [{ text, matched: false }] : [] }
  }
  const folded = text.toLocaleLowerCase()
  let bestIndex = -1
  let bestLen = 0
  for (const term of activeTerms) {
    const idx = folded.indexOf(term.toLocaleLowerCase())
    if (idx >= 0 && (bestIndex < 0 || idx < bestIndex)) {
      bestIndex = idx
      bestLen = term.length
    }
  }
  let snippet = text
  let prefix = ""
  let suffix = ""
  if (bestIndex >= 0 && text.length > maxLength) {
    const contextBefore = Math.min(34, Math.max(14, Math.floor((maxLength - bestLen) / 3)))
    let start = bestIndex > contextBefore ? bestIndex - contextBefore : 0
    if (start > 0) {
      const nextSpace = text.indexOf(" ", start)
      if (nextSpace > start && nextSpace < bestIndex - 4) start = nextSpace + 1
    }
    let end = Math.min(text.length, start + maxLength)
    if (end - start < maxLength && start > 0) {
      start = Math.max(0, end - maxLength)
    }
    if (end < text.length) {
      const prevSpace = text.lastIndexOf(" ", end)
      if (prevSpace > bestIndex + bestLen) end = prevSpace
    }
    snippet = text.slice(start, end).trim()
    if (start > 0) prefix = "…"
    if (end < text.length) suffix = "…"
  }
  const rendered = `${prefix}${snippet}${suffix}`
  const pattern = new RegExp(
    activeTerms
      .toSorted((left, right) => right.length - left.length)
      .map(escapeRegExp)
      .join("|"),
    "giu",
  )
  const segments: ReleaseNoteExcerptSegment[] = []
  let cursor = 0
  for (const match of rendered.matchAll(pattern)) {
    const start = match.index ?? 0
    const value = match[0]
    if (!value) continue
    if (start > cursor) segments.push({ text: rendered.slice(cursor, start), matched: false })
    segments.push({ text: value, matched: true })
    cursor = start + value.length
  }
  if (cursor < rendered.length) segments.push({ text: rendered.slice(cursor), matched: false })
  return {
    text: rendered,
    matchOffset: bestIndex,
    segments: segments.length > 0 ? segments : [{ text: rendered, matched: false }],
  }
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
