import { diffArrays } from "diff"
import { directLineReplacement, MAX_LINE_EDITS } from "@opencorvus-ai/util/line-comparison"
import { readTextLineEndings, type LineSeparator } from "./text-line-endings"

export function splitComparisonLines(text: string): string[] {
  const value = text.replace(/\r\n|\r/g, "\n")
  if (!value) return []
  const lines = value.split("\n")
  if (lines[lines.length - 1] === "") lines.pop()
  return lines
}

interface LineEndingChange {
  firstLine: number
  lastLine: number
  before: LineSeparator | null
  after: LineSeparator | null
}

export function compareLineEndings(before: string, after: string): LineEndingChange[] | undefined {
  if (before === after) return
  const oldLines = splitComparisonLines(before)
  const newLines = splitComparisonLines(after)
  if (oldLines.length !== newLines.length || oldLines.some((line, index) => line !== newLines[index])) return

  const oldEndings = readTextLineEndings(before).entries
  const newEndings = readTextLineEndings(after).entries
  const ranges: LineEndingChange[] = []
  for (let index = 0; index < oldLines.length; index++) {
    const previous = oldEndings[index]?.separator ?? null
    const next = newEndings[index]?.separator ?? null
    if (previous === next) continue
    const line = index + 1
    const range = ranges.at(-1)
    if (range && range.lastLine === index && range.before === previous && range.after === next) range.lastLine = line
    else ranges.push({ firstLine: line, lastLine: line, before: previous, after: next })
  }
  return ranges
}

export type ComparisonRange = { from: number; to: number; line: number; count: number; text: string }
export type ComparisonHunk = { left: ComparisonRange; right: ComparisonRange }
export type ComparisonPart = ComparisonHunk & {
  added: boolean
  removed: boolean
  count: number
  value: string
  hunkIndex?: number
}

function rawLines(text: string) {
  return text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []
}

// A context match in whitespace mode may have different lengths on each
// side. Advance independently, taking every slice from its actual source.
function cursor(source: string) {
  let offset = 0, line = 1
  return (count: number) => {
    const from = offset
    for (let n = 0; n < count; n++) {
      while (offset < source.length && source[offset] !== "\r" && source[offset] !== "\n") offset++
      if (source[offset] === "\r") offset++
      if (source[offset] === "\n") offset++
    }
    const range = { from, to: offset, line, count, text: source.slice(from, offset) }
    line += count
    return range
  }
}

export function comparisonParts(before: string, after: string, options?: { ignoreWhitespace?: boolean }): ComparisonPart[] | undefined {
  const ignore = options?.ignoreWhitespace
  // The shared fast path tokenizes at LF, so only use it for LF and CRLF files.
  const block = !ignore && !/\r(?!\n)/.test(before) && !/\r(?!\n)/.test(after)
    ? directLineReplacement(before, after) : undefined
  const changes = block
    ? [block.prefix, block.removed, block.inserted, block.suffix]
        .filter(lines => lines.length > 0)
        .map(lines => ({ count: lines.length, removed: lines === block.removed, added: lines === block.inserted }))
    : diffArrays(rawLines(before), rawLines(after), {
        maxEditLength: MAX_LINE_EDITS,
        comparator: ignore ? (a, b) => a.trim() === b.trim() : undefined,
      })
  if (!changes) return
  const takeLeft = cursor(before), takeRight = cursor(after)
  let index = -1, changing = false
  return changes.map(({ count, added, removed }) => {
    const left = takeLeft(added ? 0 : count)
    const right = takeRight(removed ? 0 : count)
    if ((added || removed) && !changing) index++
    changing = added || removed
    return { count, added, removed, left, right, value: removed ? left.text : right.text,
      hunkIndex: changing ? index : undefined }
  })
}

export function compareText(before: string, after: string, ignoreWhitespace = false) {
  const endings = compareLineEndings(before, after)
  const parts = endings ? [] : comparisonParts(before, after, { ignoreWhitespace })
  const hunks: ComparisonHunk[] = []
  for (const part of parts ?? []) {
    if (part.hunkIndex === undefined) continue
    const current = hunks[part.hunkIndex]
    if (!current) hunks.push({ left: part.left, right: part.right })
    else {
      // jsdiff emits adjacent removal/insertion runs for one replacement.
      if (part.removed) current.left = part.left
      if (part.added) current.right = part.right
    }
  }
  const reason = endings ? "endings" : !parts ? "budget" : ignoreWhitespace ? "whitespace" : undefined
  const kind = endings ? "endings" : !parts ? "budget" : hunks.length ? "changes" :
    before === after ? "unchanged" : "whitespace"
  return { before, after, parts, endings, hunks, reason, ignoreWhitespace, kind } as const
}

export type TextComparison = ReturnType<typeof compareText>

export function textComparisonCounts(before: string, after: string) {
  const parts = comparisonParts(before, after)
  if (!parts) return { additions: null, deletions: null }
  const counts = { additions: 0, deletions: 0 }
  for (const change of parts) {
    if (change.added) counts.additions += change.count ?? 0
    if (change.removed) counts.deletions += change.count ?? 0
  }
  return counts
}
