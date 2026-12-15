import { createTwoFilesPatch, diffLines } from "diff"
import type { ToolTextExcerpt } from "@opencorvus-ai/transport-protocol"
import { sliceUtf16 } from "../util/utf8"

export const MAX_INLINE_DIFF_CHARS = 256 * 1024
const MAX_EXCERPT_CHARS = 1024
const MAX_EXCERPT_LINES = 5
const MAX_WINDOW_EDITS = 512

function lineCount(text: string, start = 0, end = text.length) {
  if (start >= end) return 0
  let count = text.charCodeAt(end - 1) === 10 ? 0 : 1
  for (let i = start; i < end; i++) if (text.charCodeAt(i) === 10) count++
  return count
}

function sample(text: string, start: number, end: number, mismatch: number): string {
  if (start >= end) return ""
  // Keep the changed column in a long minified line, including for a deletion at EOF.
  const from = Math.max(start, mismatch - Math.floor(MAX_EXCERPT_CHARS / 2))
  const stop = Math.min(end, from + MAX_EXCERPT_CHARS)
  let lines = 0
  let to = from
  while (to < stop && lines < MAX_EXCERPT_LINES) if (text.charCodeAt(to++) === 10) lines++
  const snippet = sliceUtf16(text, from, to)
  return (from > start ? "…" : "") + snippet + (to < end ? "…" : "")
}

function counts(changes: ReturnType<typeof diffLines> | undefined) {
  if (!changes) return { additions: null, deletions: null }
  let additions = 0, deletions = 0
  for (const change of changes) {
    if (change.added) additions += change.count ?? 0
    if (change.removed) deletions += change.count ?? 0
  }
  return { additions, deletions }
}

/** Peel only identical whole lines. Never tokenize the entire oversized document. */
function largeComparison(before: string, after: string) {
  let mismatch = 0, start = 0, firstLine = 1
  while (mismatch < before.length && before[mismatch] === after[mismatch]) {
    if (before.charCodeAt(mismatch++) === 10) {
      start = mismatch
      firstLine++
    }
  }
  let oldEnd = before.length, newEnd = after.length
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  // Suffixes can begin mid-line on either side, including a final newline.
  while (oldEnd < before.length && (
    (oldEnd > start && before.charCodeAt(oldEnd - 1) !== 10) ||
    (newEnd > start && after.charCodeAt(newEnd - 1) !== 10)
  )) {
    oldEnd++
    newEnd++
  }
  const excerpt: ToolTextExcerpt = {
    firstLine, beforeLines: lineCount(before), afterLines: lineCount(after),
    before: sample(before, start, oldEnd, mismatch),
    after: sample(after, start, newEnd, mismatch),
  }
  const removed = lineCount(before, start, oldEnd)
  const inserted = lineCount(after, start, newEnd)
  if (!removed || !inserted || (removed === 1 && inserted === 1))
    return { excerpt, additions: inserted, deletions: removed }
  const changes = oldEnd + newEnd - 2 * start <= MAX_INLINE_DIFF_CHARS
    ? diffLines(before.slice(start, oldEnd), after.slice(start, newEnd), { maxEditLength: MAX_WINDOW_EDITS })
    : undefined
  return { excerpt, ...counts(changes) }
}

export function toolTextChange(file: string, before: string, after: string) {
  if (before.length + after.length > MAX_INLINE_DIFF_CHARS) {
    const comparison = largeComparison(before, after)
    const { firstLine, beforeLines, afterLines } = comparison.excerpt
    const diff = before === after ? "" :
      `[Inline diff omitted for large file (${beforeLines} -> ${afterLines} lines, first change at line ${firstLine})]`
    return { diff, comparison }
  }
  const comparison = { comparisonKind: "text" as const, before, after, ...counts(diffLines(before, after)) }
  return { comparison, diff: trimDiff(createTwoFilesPatch(file, file, before, after)) }
}

export function toolFileDiff(file: string, before: string, after: string, status: "added" | "modified") {
  const { diff, comparison } = toolTextChange(file, before, after)
  return { diff, filediff: { file, status, ...comparison } }
}

function trimDiff(diff: string): string {
  const lines = diff.split("\n")
  const contentLines = lines.filter(
    (line) =>
      (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) &&
      !line.startsWith("---") &&
      !line.startsWith("+++"),
  )

  if (contentLines.length === 0) return diff

  let min = Infinity
  for (const line of contentLines) {
    const content = line.slice(1)
    if (content.trim().length > 0) {
      const match = content.match(/^(\s*)/)
      if (match) min = Math.min(min, match[1].length)
    }
  }
  if (min === Infinity || min === 0) return diff
  const trimmedLines = lines.map((line) => {
    if (
      (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) &&
      !line.startsWith("---") &&
      !line.startsWith("+++")
    ) {
      const prefix = line[0]
      const content = line.slice(1)
      return prefix + content.slice(min)
    }
    return line
  })

  return trimmedLines.join("\n")
}
