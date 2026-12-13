import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"

const HAN_BOUNDARY = /\p{Script=Han}/gu
const HAN_CHARACTER = /\p{Script=Han}/u
const EXCERPT_CONTEXT_CODE_UNITS = 80

/** Version 14's persisted full-text search (FTS) text contract. Changes to this
 * transform require another versioned migration; canonical chunks stay intact. */
export function memoryIndexTextV1(source: string): string {
  return source.replace(HAN_BOUNDARY, " $& ")
}

// Compose before extracting words so a combining accent cannot split a filename mid-word.
export function memoryQueryTerms(raw: string, grouping: "words" | "hyphenated" = "words"): string[] {
  const pattern = grouping === "hyphenated" ? /[\p{L}\p{M}\p{N}_-]+/gu : /[\p{L}\p{M}\p{N}_]+/gu
  return raw.normalize("NFC").match(pattern) ?? []
}

export function memoryFtsQuery(raw: string, maxTerms?: number) {
  const tokens = memoryQueryTerms(raw).slice(0, maxTerms)
  return {
    ftsQuery: tokens.map((token) => `"${memoryIndexTextV1(token)}"`).join(" "),
    tokenCount: tokens.length,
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
  let first: { offset: number; excerpt: string; partialSection: boolean } | undefined
  for (const section of markdown.split(/^(?=## )/m)) {
    const text = section.trim()
    const offset = base + section.indexOf(text)
    base += section.length
    const tokens = [...text.matchAll(word)]
    const folded = tokens.map((token) => token[0].normalize("NFC").toLowerCase())
    const starts = new Map<string[], number>()
    for (const [i, token] of tokens.entries()) {
      const candidates = endings.get(folded[i]!)
      if (!candidates) continue
      for (const phrase of candidates) {
        const start = i + 1 - phrase.length
        if (start >= 0 && phrase.every((value, j) => folded[start + j] === value)) {
          starts.set(phrase, tokens[start]!.index)
        }
      }
      if (starts.size !== terms.length) continue
      // At this end position the latest occurrence of each phrase gives the tightest span.
      const left = Math.min(...starts.values())
      const right = token.index + token[0].length
      if (right - left > limit) continue
      matchingSections++
      if (!first) {
        const margin = Math.floor((limit - (right - left)) / 2)
        let from = Math.max(0, Math.min(text.length - limit, left - margin))
        if (splitsSurrogatePair(text, from)) from++
        const excerpt = sliceUtf16(text, from, from + limit)
        first = { offset: offset + from, excerpt, partialSection: excerpt.length < text.length }
      }
      break
    }
  }
  if (first) return { ...first, matchingSections }
}

export class MemorySearchExcerptError extends Error {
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
  let sourceOffset = 0
  let indexOffset = 0
  let left: number | undefined
  let right: number | undefined
  for (const character of source) {
    const han = HAN_CHARACTER.test(character)
    const characterStart = indexOffset + (han ? 1 : 0)
    const characterEnd = characterStart + character.length
    if (characterEnd > start && characterStart < end) {
      left ??= sourceOffset
      right = sourceOffset + character.length
    }
    indexOffset += character.length + (han ? 2 : 0)
    sourceOffset += character.length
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
