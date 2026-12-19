import { diffLines } from "diff"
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

export function comparisonParts(before: string, after: string, options?: { ignoreWhitespace?: boolean }) {
  if (options?.ignoreWhitespace) {
    return diffLines(before, after, { maxEditLength: MAX_LINE_EDITS, ignoreWhitespace: true })
  }
  const block = directLineReplacement(before, after)
  if (!block) return diffLines(before, after, { maxEditLength: MAX_LINE_EDITS })
  return [block.prefix, block.removed, block.inserted, block.suffix]
    .filter(lines => lines.length > 0)
    .map(lines => ({
      value: lines.join(""),
      count: lines.length,
      removed: lines === block.removed,
      added: lines === block.inserted,
    }))
}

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
