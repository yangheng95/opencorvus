import { UNICODE_SIMPLE_CASE_FOLD_GROUPS } from "./unicode-simple-case-fold.generated.js"

const variants = new Map<string, { canonical: string; glob: string }>()
for (const group of UNICODE_SIMPLE_CASE_FOLD_GROUPS) {
  const canonical = [...group][0]!
  const entry = { canonical, glob: `[${group}]` }
  for (const member of group) variants.set(member, entry)
}

/** The pinned, locale-independent Unicode simple fold, preserving original code-point widths. */
export function unicodeSimpleCaseFold(text: string): string {
  let result = ""
  for (const point of text) result += variants.get(point)?.canonical ?? point
  return result
}

/** Preserve ASCII capitals as fuzzy-scoring word boundaries; fold other case variants with the same data. */
export function unicodeFuzzySearchKey(text: string): string {
  return text.replace(/[^\x00-\x7f]/gu, unicodeSimpleCaseFold)
}

/** Literal substring matching using the pinned, locale-independent Unicode simple case fold. */
export function unicodeCaseInsensitiveIncludes(text: string, term: string): boolean {
  return unicodeSimpleCaseFold(text).includes(unicodeSimpleCaseFold(term))
}

/** A bound SQLite GLOB value with the same case equivalence and literal input characters. */
export function unicodeCaseInsensitiveGlob(term: string): string {
  // SQLite GLOB evaluates C-strings and truncates at embedded NUL bytes. An unclosed
  // character class ("[]") never matches any string in SQLite GLOB, preserving literal semantics.
  if (term.includes("\0")) return "[]"
  let pattern = "*"
  for (const point of term) {
    const entry = variants.get(point)
    pattern += entry?.glob ?? (point === "*" ? "[*]" : point === "?" ? "[?]" : point === "[" ? "[[]" : point)
  }
  return pattern + "*"
}
