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
  if (
    left > 0 &&
    source.charCodeAt(left) >= 0xdc00 &&
    source.charCodeAt(left) <= 0xdfff &&
    source.charCodeAt(left - 1) >= 0xd800 &&
    source.charCodeAt(left - 1) <= 0xdbff
  ) {
    left -= 1
  }
  if (
    right < source.length &&
    source.charCodeAt(right - 1) >= 0xd800 &&
    source.charCodeAt(right - 1) <= 0xdbff &&
    source.charCodeAt(right) >= 0xdc00 &&
    source.charCodeAt(right) <= 0xdfff
  ) {
    right += 1
  }
  return `${left ? "…" : ""}${source.slice(left, right)}${right < source.length ? "…" : ""}`
}
