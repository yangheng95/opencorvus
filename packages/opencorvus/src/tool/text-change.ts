import { formatPatch, structuredPatch } from "diff"
import { directLineReplacement, MAX_LINE_EDITS, wholeTextReplacement } from "@opencorvus-ai/util/line-comparison"
import type { ToolTextExcerpt } from "@opencorvus-ai/transport-protocol"
import { sliceUtf16 } from "../util/utf8"

export const MAX_INLINE_DIFF_CHARS = 256 * 1024
const MAX_EXCERPT_CHARS = 1024
const MAX_EXCERPT_LINES = 5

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

function replacementPatch(oldFile: string, newFile: string, block: ReturnType<typeof wholeTextReplacement>) {
  const { prefix, removed, inserted, suffix } = block
  const head = prefix.slice(-4)
  const tail = suffix.slice(0, 4)
  const start = prefix.length - head.length + 1
  const lines: string[] = []
  const append = (sign: string, content: string[]) => {
    for (const line of content) {
      if (line.endsWith("\n")) lines.push(sign + line.slice(0, -1))
      else lines.push(sign + line, "\\ No newline at end of file")
    }
  }
  append(" ", head)
  append("-", removed)
  append("+", inserted)
  append(" ", tail)
  return {
    oldFileName: oldFile, newFileName: newFile,
    oldHeader: undefined, newHeader: undefined,
    hunks: [{
      oldStart: start, newStart: start,
      oldLines: head.length + removed.length + tail.length,
      newLines: head.length + inserted.length + tail.length,
      lines,
    }],
  }
}

function inlinePatch(oldFile: string, before: string, after: string, newFile = oldFile) {
  const block = directLineReplacement(before, after)
  if (block) return replacementPatch(oldFile, newFile, block)
  return structuredPatch(oldFile, newFile, before, after, undefined, undefined, { maxEditLength: MAX_LINE_EDITS })
}

function counts(patch: ReturnType<typeof inlinePatch>) {
  if (!patch) return { additions: null, deletions: null }
  let additions = 0, deletions = 0
  for (const hunk of patch.hunks) {
    for (const line of hunk.lines) {
      if (line[0] === "+") additions++
      if (line[0] === "-") deletions++
    }
  }
  return { additions, deletions }
}

/** Formatting reports a replayable transformation even when there is no economical line alignment. */
export function formattingFeedback(file: string, submitted: string, committed: string): string {
  if (submitted === committed) return ""
  if (submitted.length + committed.length > MAX_INLINE_DIFF_CHARS)
    return "Formatted on disk. " + toolTextChange(file, submitted, committed).diff
  const patch = inlinePatch(file, submitted, committed) ?? replacementPatch(file, file, wholeTextReplacement(submitted, committed))
  return formatPatch({ ...patch, oldHeader: "submitted", newHeader: "committed" })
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
    ? inlinePatch("", before.slice(start, oldEnd), after.slice(start, newEnd))
    : undefined
  return { excerpt, ...counts(changes) }
}

export function toolTextChange(file: string, before: string, after: string, newFile = file) {
  if (before.length + after.length > MAX_INLINE_DIFF_CHARS) {
    const comparison = largeComparison(before, after)
    const { firstLine, beforeLines, afterLines } = comparison.excerpt
    const diff = before === after && file === newFile ? "" :
      `[Inline diff omitted for large file (${beforeLines} -> ${afterLines} lines, first change at line ${firstLine})]`
    return { diff, comparison }
  }
  const patch = inlinePatch(file, before, after, newFile)
  const comparison = { comparisonKind: "text" as const, before, after, ...counts(patch) }
  const diff = patch ? trimDiff(formatPatch(patch)) : "[Line alignment budget exceeded. Both file versions are recorded.]"
  return { comparison, diff }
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
