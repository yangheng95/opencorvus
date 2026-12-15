/** Maximum edit distance explored for an unresolved line alignment. */
export const MAX_LINE_EDITS = 512

function lines(text: string): string[] {
  // Keep separators on the tokens, including the distinction between "a" and "a\n".
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

export function wholeTextReplacement(before: string, after: string) {
  return { prefix: [] as string[], removed: lines(before), inserted: lines(after), suffix: [] as string[] }
}

/** For large edit distances, prove a single replacement without exploring a quadratic edit graph. */
export function directLineReplacement(before: string, after: string) {
  if (before === after || before.length + after.length <= MAX_LINE_EDITS) return
  const { removed: left, inserted: right } = wholeTextReplacement(before, after)
  let first = 0
  while (first < left.length && left[first] === right[first]) first++
  let end = left.length
  let next = right.length
  while (end > first && next > first && left[end - 1] === right[next - 1]) {
    end--
    next--
  }
  if (end + next - first * 2 <= MAX_LINE_EDITS) return
  const removed = left.slice(first, end)
  const inserted = right.slice(first, next)
  if (removed.length && inserted.length) {
    const oldLines = new Set(removed)
    if (inserted.some(line => oldLines.has(line))) return
  }
  return { prefix: left.slice(0, first), removed, inserted, suffix: left.slice(end) }
}
