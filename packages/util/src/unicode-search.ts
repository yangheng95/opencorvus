import { UNICODE_SIMPLE_CASE_FOLD_GROUPS } from "./unicode-simple-case-fold.generated.js"

/** SQLite's compile-time SQLITE_MAX_LIKE_PATTERN_LENGTH cap for LIKE and GLOB patterns (UTF-8 bytes). */
export const MAX_SQLITE_GLOB_PATTERN_BYTES = 50_000

export class SearchPatternTooComplexError extends Error {
  override readonly name = "SearchPatternTooComplexError"
  readonly maxBytes: number
  readonly actualBytes: number

  constructor(actualBytes: number, maxBytes = MAX_SQLITE_GLOB_PATTERN_BYTES) {
    super(`Search query expands to ${actualBytes} UTF-8 bytes, exceeding the ${maxBytes}-byte limit`)
    this.maxBytes = maxBytes
    this.actualBytes = actualBytes
  }
}

function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code <= 0x7f) {
      bytes += 1
    } else if (code <= 0x7ff) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i += 1
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

const variants = new Map<string, { canonical: string; glob: string; globBytes: number }>()
for (const group of UNICODE_SIMPLE_CASE_FOLD_GROUPS) {
  const canonical = [...group][0]!
  const glob = `[${group}]`
  const entry = { canonical, glob, globBytes: utf8ByteLength(glob) }
  for (const member of group) variants.set(member, entry)
}

/** The pinned, locale-independent Unicode simple fold, preserving original code-point widths. */
export function unicodeSimpleCaseFold(text: string): string {
  let result = ""
  for (const point of text) result += variants.get(point)?.canonical ?? point
  return result
}

/** Compose to Unicode Normalization Form C (NFC) before applying the pinned simple case fold. */
export function unicodeNormalizedCaseFold(text: string): string {
  return unicodeSimpleCaseFold(text.normalize("NFC"))
}

/** Preserve ASCII capitals as fuzzy-scoring word boundaries; fold other case variants with the same data. */
export function unicodeFuzzySearchKey(text: string): string {
  return text.replace(/[^\x00-\x7f]/gu, unicodeSimpleCaseFold)
}

/** Literal substring matching using the pinned, locale-independent Unicode simple case fold. */
export function unicodeCaseInsensitiveIncludes(text: string, term: string): boolean {
  return unicodeSimpleCaseFold(text).includes(unicodeSimpleCaseFold(term))
}

/** Literal substring matching with NFC canonical equivalence and the pinned Unicode simple case fold. */
export function unicodeNormalizedCaseInsensitiveIncludes(text: string, term: string): boolean {
  return unicodeNormalizedCaseFold(text).includes(unicodeNormalizedCaseFold(term))
}

export interface UnicodeGlobOptions {
  maxBytes?: number
}

/** A bound SQLite GLOB value with the same case equivalence and literal input characters. */
export function unicodeCaseInsensitiveGlob(term: string, options?: UnicodeGlobOptions): string {
  const maxBytes = options?.maxBytes === undefined ? MAX_SQLITE_GLOB_PATTERN_BYTES : options.maxBytes
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_SQLITE_GLOB_PATTERN_BYTES) {
    throw new RangeError("maxBytes must be an integer from 1 to " + MAX_SQLITE_GLOB_PATTERN_BYTES)
  }
  let totalBytes = 2 // Both the wildcard pair and the embedded-NUL pattern require two bytes.
  if (totalBytes > maxBytes) throw new SearchPatternTooComplexError(totalBytes, maxBytes)
  // SQLite GLOB evaluates C-strings and truncates at embedded NUL bytes. An unclosed
  // character class ("[]") never matches any string in SQLite GLOB, preserving literal semantics.
  if (term.includes("\0")) return "[]"
  let pattern = "*"
  for (const point of term) {
    const entry = variants.get(point)
    const piece = entry?.glob ?? (point === "*" ? "[*]" : point === "?" ? "[?]" : point === "[" ? "[[]" : point)
    totalBytes += entry?.globBytes ?? utf8ByteLength(piece)
    if (totalBytes > maxBytes) throw new SearchPatternTooComplexError(totalBytes, maxBytes)
    pattern += piece
  }
  return pattern + "*"
}
