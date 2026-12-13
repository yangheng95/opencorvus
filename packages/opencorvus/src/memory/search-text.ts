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

/** Keep a complete native match and bounded original context. SQLite's fixed
 * token-count snippet can cut a matched phrase at a window boundary. */
export function memorySourceExcerpt(
  source: string,
  highlighted: string,
  markers: { start: string; end: string },
): string {
  const indexed = memoryIndexTextV1(source)
  const start = highlighted.indexOf(markers.start)
  const closing = highlighted.indexOf(markers.end)
  if (
    !markers.start ||
    !markers.end ||
    source.includes(markers.start) ||
    source.includes(markers.end) ||
    start < 0 ||
    closing <= start + markers.start.length ||
    highlighted.replaceAll(markers.start, "").replaceAll(markers.end, "") !== indexed
  ) {
    throw new MemorySearchExcerptError()
  }
  const end = closing - markers.start.length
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
  left = Math.max(0, left - EXCERPT_CONTEXT_CODE_UNITS)
  right = Math.min(source.length, right + EXCERPT_CONTEXT_CODE_UNITS)
  if (splitsSurrogatePair(source, left)) left--
  if (splitsSurrogatePair(source, right)) right++
  return `${left ? "…" : ""}${source.slice(left, right)}${right < source.length ? "…" : ""}`
}
