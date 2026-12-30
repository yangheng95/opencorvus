import { unicodeCaseInsensitiveGlob, unicodeSimpleCaseFold } from "@opencorvus-ai/util/unicode-search"
import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"

const HAN_BOUNDARY = /\p{Script=Han}/gu
const HAN_CHARACTER = /\p{Script=Han}/u
const COMBINING_MARK = /\p{M}/u
const EXCERPT_CONTEXT_CODE_UNITS = 80

function isNfcContinuation(character: string): boolean {
  if (COMBINING_MARK.test(character)) return true
  const code = character.codePointAt(0)
  return code !== undefined && ((code >= 0x1161 && code <= 0x1175) || (code >= 0x11a8 && code <= 0x11c2))
}

export function normalizeMemoryText(source: string) {
  return source.replace(/\0/g, " ").normalize("NFC")
}

/** Versioned persisted full-text search (FTS) text contract: replaces NUL bytes so
 * SQLite FTS5 C-string highlight cannot truncate, composes to NFC so decomposed Hangul
 * and accents match canonical queries, and separates Han characters. */
export function memoryIndexTextV1(source: string): string {
  return normalizeMemoryText(source).replace(HAN_BOUNDARY, " $& ")
}

// Compose before extracting words so a combining accent cannot split a filename mid-word.
export function memoryQueryTerms(raw: string, grouping: "words" | "hyphenated" = "words"): string[] {
  const pattern = grouping === "hyphenated" ? /[\p{L}\p{M}\p{N}-]+/gu : /[\p{L}\p{M}\p{N}]+/gu
  return normalizeMemoryText(raw).match(pattern) ?? []
}

export function memoryFtsPhrases(raw: string, maxTerms?: number) {
  return memoryQueryTerms(raw).slice(0, maxTerms).map((token) => `"${memoryIndexTextV1(token)}"`)
}

export type MemorySearchQueryPlan =
  | { kind: "empty"; query: "" }
  | { kind: "fts"; query: string; phrases: string[] }
  | { kind: "literal"; query: string; globPattern: string }

/**
 * Shared query classification across searchable memory records (semantic project
 * notes and rollout summaries): FTS5 word queries when letter/mark/number tokens
 * exist, or NFC-normalized Unicode case-insensitive literal matching for
 * non-blank symbol/emoji/punctuation queries.
 */
export function classifyMemorySearchQuery(raw: string, maxTerms?: number): MemorySearchQueryPlan {
  const normalized = normalizeMemoryText(raw).trim()
  if (!normalized) return { kind: "empty", query: "" }
  const phrases = memoryFtsPhrases(normalized, maxTerms)
  if (phrases.length > 0) return { kind: "fts", query: normalized, phrases }
  return {
    kind: "literal",
    query: normalized,
    globPattern: unicodeCaseInsensitiveGlob(normalized),
  }
}

/**
 * Find the first NFC-normalized, Unicode case-insensitive literal match in
 * `source` and return a bounded verbatim excerpt with its UTF-16 `matchOffset`.
 */
export function memoryLiteralExcerpt(
  source: string,
  query: string,
): { text: string; matchOffset: number } | undefined {
  const normalizedQuery = normalizeMemoryText(query).trim()
  if (!normalizedQuery) return undefined
  const foldedQuery = unicodeSimpleCaseFold(normalizedQuery)
  if (!foldedQuery) return undefined

  const units = Array.from(source)
  const clusters: Array<{ sourceStart: number; sourceEnd: number; foldedStart: number; foldedEnd: number }> = []
  let sourceOffset = 0
  let folded = ""
  for (let i = 0; i < units.length; ) {
    let cluster = units[i]!
    i++
    while (i < units.length && isNfcContinuation(units[i]!)) {
      cluster += units[i]!
      i++
    }
    const foldedCluster = unicodeSimpleCaseFold(normalizeMemoryText(cluster))
    const foldedStart = folded.length
    folded += foldedCluster
    clusters.push({
      sourceStart: sourceOffset,
      sourceEnd: sourceOffset + cluster.length,
      foldedStart,
      foldedEnd: folded.length,
    })
    sourceOffset += cluster.length
  }

  const hitStart = folded.indexOf(foldedQuery)
  if (hitStart < 0) return undefined
  const hitEnd = hitStart + foldedQuery.length
  let left: number | undefined
  let right: number | undefined
  for (const cluster of clusters) {
    if (cluster.foldedEnd > hitStart && cluster.foldedStart < hitEnd) {
      left ??= cluster.sourceStart
      right = cluster.sourceEnd
    }
    if (cluster.foldedStart >= hitEnd) break
  }
  if (left === undefined || right === undefined) return undefined
  const matchOffset = left
  left = Math.max(0, left - EXCERPT_CONTEXT_CODE_UNITS)
  right = Math.min(source.length, right + EXCERPT_CONTEXT_CODE_UNITS)
  if (splitsSurrogatePair(source, left)) left--
  if (splitsSurrogatePair(source, right)) right++
  return {
    text: `${left ? "…" : ""}${source.slice(left, right)}${right < source.length ? "…" : ""}`,
    matchOffset,
  }
}

/** A verbatim window in the committed Markdown, separate from ranked note hits.
 * Fold only for matching. Offsets refer to the unmodified UTF-16 source. */
export function projectDocumentExcerpt(markdown: string, query: string) {
  const limit = 700
  // Retain original indices while splitting Han code points as in memoryIndexTextV1.
  const word = /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}_])+/gu
  const terms = [...new Set(memoryQueryTerms(query).map((term) => term.toLowerCase()))]
  if (!terms.length) return
  const endings = new Map<string, string[][]>()
  for (const term of terms) {
    const tokens = memoryQueryTerms(memoryIndexTextV1(term))
    const last = tokens.at(-1)!
    const phrases = endings.get(last) ?? []
    phrases.push(tokens)
    endings.set(last, phrases)
  }
  let base = 0
  let matchingSections = 0
  type Position = { at: number; section: number; offset: number }
  const starts = new Map<string[], Position>()
  let best: { left: number; right: number; from: number; to: number; spannedSections: number } | undefined
  for (const [index, section] of markdown.split(/^(?=## )/m).entries()) {
    const text = section.trim()
    const offset = base + section.indexOf(text)
    base += section.length
    // A phrase belongs to one section. Separate query terms can straddle a
    // heading, but a complete local hit always outranks a wider passage.
    if (matchingSections) starts.clear()
    const tokens = [...text.matchAll(word)]
    const folded = tokens.map((token) => token[0].normalize("NFC").toLowerCase())
    for (const [i, token] of tokens.entries()) {
      const candidates = endings.get(folded[i]!)
      if (!candidates) continue
      const right = offset + token.index + token[0].length
      let matched = false
      for (const phrase of candidates) {
        const start = i + 1 - phrase.length
        if (start >= 0 && phrase.every((value, j) => folded[start + j] === value)) {
          starts.set(phrase, { at: offset + tokens[start]!.index, section: index, offset })
          matched = true
        }
      }
      if (!matched || starts.size !== terms.length) continue
      // At this end position the latest occurrence of each phrase gives the tightest span.
      let earliest: Position | undefined
      for (const pos of starts.values()) {
        if (!earliest || pos.at < earliest.at) earliest = pos
      }
      if (!earliest || right - earliest.at > limit) continue
      const spannedSections = index - earliest.section + 1
      if (!best || spannedSections < best.spannedSections) {
        best = { left: earliest.at, right, from: earliest.offset, to: offset + text.length, spannedSections }
      }
      if (spannedSections === 1) {
        matchingSections++
        break
      }
    }
  }
  if (!best) return
  const { left, right, from, to, spannedSections } = best
  const margin = Math.floor((limit - (right - left)) / 2)
  let offset = Math.max(from, Math.min(to - limit, left - margin))
  if (splitsSurrogatePair(markdown, offset)) offset++
  const excerpt = sliceUtf16(markdown, offset, Math.min(to, offset + limit))
  return { offset, excerpt, partialSection: excerpt.length < to - from, matchingSections, spannedSections }
}

class MemorySearchExcerptError extends Error {
  override readonly name = "MemorySearchExcerptError"
  readonly code = "MEMORY_SEARCH_EXCERPT_MISMATCH"

  constructor() {
    super("Memory search excerpt does not map to its original chunk")
  }
}

export function memoryExcerptMarkers(): { start: string; end: string } {
  const identity = crypto.randomUUID()
  return { start: `\uE000${identity}\uE001`, end: `\uE002${identity}\uE003` }
}

/** Keep the last occurrence of each native highlight in document order.
 * A frequent label alone is weaker evidence than the label next to its value. */
function highlightedWindow(highlighted: string, markers: { start: string; end: string }) {
  const recent = new Map<string, number>()
  let best: { start: number; end: number } | undefined
  let distinct = 0
  let removed = 0
  let cursor = 0
  while (cursor < highlighted.length) {
    const open = highlighted.indexOf(markers.start, cursor)
    const close = highlighted.indexOf(markers.end, cursor)
    if (open < 0 && close < 0) break
    const from = open + markers.start.length
    if (open < 0 || close <= from) throw new MemorySearchExcerptError()
    const raw = highlighted.slice(from, close)
    if (raw.includes(markers.start)) throw new MemorySearchExcerptError()
    const phrase = raw.normalize("NFC").toLowerCase()
    const start = open - removed
    const end = close - removed - markers.start.length
    removed += markers.start.length + markers.end.length
    cursor = close + markers.end.length
    recent.delete(phrase)
    recent.set(phrase, start)
    let first = recent.entries().next().value!
    while (recent.size > 1 && end - first[1] > EXCERPT_CONTEXT_CODE_UNITS) {
      recent.delete(first[0])
      first = recent.entries().next().value!
    }
    const left = first[1]
    if (
      !best ||
      recent.size > distinct ||
      (recent.size === distinct && distinct > 1 && end - left < best.end - best.start)
    ) {
      best = { start: left, end }
      distinct = recent.size
    }
  }
  if (!best) throw new MemorySearchExcerptError()
  return best
}

/** Keep complete native matches and bounded original context. SQLite's fixed
 * token-count snippet can cut a matched phrase at a window boundary. */
export function memorySourceExcerpt(
  source: string,
  highlighted: string,
  markers: { start: string; end: string },
): { text: string; matchOffset: number } {
  const indexed = memoryIndexTextV1(source)
  if (
    !markers.start ||
    !markers.end ||
    source.includes(markers.start) ||
    source.includes(markers.end) ||
    highlighted.replaceAll(markers.start, "").replaceAll(markers.end, "") !== indexed
  ) {
    throw new MemorySearchExcerptError()
  }
  const { start, end } = highlightedWindow(highlighted, markers)
  const units = Array.from(source)
  let sourceOffset = 0
  let indexOffset = 0
  let left: number | undefined
  let right: number | undefined
  for (let i = 0; i < units.length; ) {
    let cluster = units[i]!
    i++
    while (i < units.length && isNfcContinuation(units[i]!)) {
      cluster += units[i]!
      i++
    }
    const clusterIndexed = memoryIndexTextV1(cluster)
    const leadingPad = clusterIndexed.startsWith(" ") && !cluster.startsWith(" ") && !cluster.startsWith("\0") ? 1 : 0
    const trailingPad = clusterIndexed.endsWith(" ") && !cluster.endsWith(" ") && !cluster.endsWith("\0") ? 1 : 0
    const clusterStart = indexOffset + leadingPad
    const clusterEnd = indexOffset + clusterIndexed.length - trailingPad
    if (clusterEnd > start && clusterStart < end) {
      left ??= sourceOffset
      right = sourceOffset + cluster.length
    }
    indexOffset += clusterIndexed.length
    sourceOffset += cluster.length
    if (indexOffset >= end) break
  }
  if (left === undefined || right === undefined) throw new MemorySearchExcerptError()
  const matchOffset = left
  left = Math.max(0, left - EXCERPT_CONTEXT_CODE_UNITS)
  right = Math.min(source.length, right + EXCERPT_CONTEXT_CODE_UNITS)
  if (splitsSurrogatePair(source, left)) left--
  if (splitsSurrogatePair(source, right)) right++
  return { text: `${left ? "…" : ""}${source.slice(left, right)}${right < source.length ? "…" : ""}`, matchOffset }
}
