import { diffArrays } from "diff"
import { comparisonParts, splitComparisonLines, type ComparisonPart } from "./text-comparison"

export interface InlineDiffSegment {
  text: string
  changed: boolean
}

export interface RichDiffLine {
  kind: "context" | "add" | "del"
  left: number | ""
  right: number | ""
  text: string
  segments?: readonly InlineDiffSegment[]
  hunkIndex?: number
}

export type DiffLineTarget = { side: "before" | "after"; line: number; split?: boolean }

export function diffLineTarget(side: DiffLineTarget["side"], line: number, split: boolean): DiffLineTarget {
  return split ? { side, line, split } : { side, line }
}

export interface UnifiedDiffLineCells {
  leftLabel: number | ""
  rightLabel: number | ""
  leftOpenLine: number | undefined
  rightOpenLine: number | undefined
}

function parsePositiveLineNumber(raw: number | "" | undefined): number | undefined {
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw > 0 ? raw : undefined
  const parsed = Number.parseInt(String(raw ?? ""), 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

export function resolveUnifiedDiffLineCells(
  line: Pick<RichDiffLine, "left" | "right">,
): UnifiedDiffLineCells {
  const leftLine = parsePositiveLineNumber(line.left)
  const rightLine = parsePositiveLineNumber(line.right)
  return {
    leftLabel: line.left,
    rightLabel: line.right,
    leftOpenLine: rightLine === undefined ? leftLine : undefined,
    rightOpenLine: rightLine,
  }
}

export type RichDiffOp = RichDiffLine | { kind: "skip"; lines: RichDiffLine[] }

export interface SplitDiffRow {
  kind: "context" | "change"
  left?: RichDiffLine
  right?: RichDiffLine
  hunkIndex?: number
}

export type SplitDiffOp = SplitDiffRow | { kind: "skip"; rows: SplitDiffRow[] }

export const LONG_DIFF_RUN = 80
const MAX_INLINE_DIFF_LINE_LENGTH = 1_500
const MAX_PAIRED_INLINE_BLOCK = 40

const words = new Intl.Segmenter(undefined, { granularity: "word" })
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const tokens = (segmenter: Intl.Segmenter, text: string) => Array.from(segmenter.segment(text), s => s.segment)

function trimShared(a: string, b: string) {
  let prefix = 0, suffix = 0
  const max = Math.min(a.length, b.length)
  while (prefix < max && a[prefix] === b[prefix]) prefix++
  while (suffix < max - prefix && a.at(-1 - suffix) === b.at(-1 - suffix)) suffix++
  // A shared sequence of code units can end inside a combined glyph, or
  // begin on a regional indicator whose grouping depends on prior text.
  const left = graphemes.segment(a), right = graphemes.segment(b)
  const begin = (s: Intl.Segments, i: number) => s.containing(i)?.index ?? i
  const end = (s: Intl.Segments, i: number) => {
    const last = s.containing(i - 1)
    return last ? last.index + last.segment.length : i
  }
  while (prefix && (begin(left, prefix) !== prefix || begin(right, prefix) !== prefix))
    prefix = Math.min(begin(left, prefix), begin(right, prefix))
  while (suffix) {
    const next = Math.min(a.length - end(left, a.length - suffix), b.length - end(right, b.length - suffix))
    if (next === suffix) break
    suffix = next
  }
  return { prefix, suffix }
}

export function computeInlineHighlightPair(beforeLine: string, afterLine: string) {
  if (!beforeLine || !afterLine || beforeLine === afterLine) return undefined
  const long = Math.max(beforeLine.length, afterLine.length) > MAX_INLINE_DIFF_LINE_LENGTH
  const { prefix, suffix } = long ? trimShared(beforeLine, afterLine) : { prefix: 0, suffix: 0 }
  const a = beforeLine.slice(prefix, beforeLine.length - suffix)
  const b = afterLine.slice(prefix, afterLine.length - suffix)
  const before: InlineDiffSegment[] = [], after: InlineDiffSegment[] = []
  const push = (list: InlineDiffSegment[], text: string, changed: boolean) => {
    if (!text) return
    const last = list.at(-1)
    if (last && last.changed === changed) last.text += text
    else list.push({ text, changed })
  }
  let unchanged = 0
  const same = (text: string) => {
    push(before, text, false)
    push(after, text, false)
    unchanged += text.length
  }
  const change = (old: string, next: string) => {
    push(before, old, true)
    push(after, next, true)
  }
  const budget = { maxEditLength: MAX_INLINE_DIFF_LINE_LENGTH }
  const parts = Math.max(a.length, b.length) <= MAX_INLINE_DIFF_LINE_LENGTH
    ? diffArrays(tokens(words, a), tokens(words, b), budget) : undefined
  let limited = !parts
  same(beforeLine.slice(0, prefix))
  if (!parts) change(a, b)
  else for (let i = 0; i < parts.length; i++) {
    const part = parts[i], text = part.value.join("")
    if (!part.added && !part.removed) same(text)
    else if (part.removed && parts[i + 1]?.added) {
      const replacement = parts[++i].value.join("")
      const inner = diffArrays(tokens(graphemes, text), tokens(graphemes, replacement), budget)
      const shared = inner?.reduce((n, p) => n + (p.added || p.removed ? 0 : p.count), 0) ?? 0
      // Keep unrelated English words and numeric literals readable as units.
      if (!inner) limited = true
      if (!inner || (/^\w+$/.test(text) && /^\w+$/.test(replacement) &&
        (shared * 2 < Math.max(text.length, replacement.length) || /^\d+$/.test(text)))) change(text, replacement)
      else for (const p of inner) {
        const value = p.value.join("")
        if (p.added || p.removed) change(p.removed ? value : "", p.added ? value : "")
        else same(value)
      }
    } else change(part.removed ? text : "", part.added ? text : "")
  }
  same(beforeLine.slice(beforeLine.length - suffix))
  if (!limited && unchanged / Math.min(beforeLine.length, afterLine.length) < 0.15) return undefined
  return { before, after, limited }
}

export function buildRichDiffLines(before: string, after: string, options?: { ignoreWhitespace?: boolean }) {
  return richDiffFromParts(comparisonParts(before, after, options))
}

export function richDiffFromParts(parts: readonly ComparisonPart[] | undefined) {
  if (!parts) return undefined
  const lines: RichDiffLine[] = []
  let hunkCount = 0, limited = false
  for (const [i, part] of parts.entries()) {
    const { hunkIndex, left, right } = part
    const start = lines.length
    if (hunkIndex !== undefined) hunkCount = hunkIndex + 1
    splitComparisonLines(part.value).forEach((text, offset) => lines.push({
      kind: part.added ? "add" : part.removed ? "del" : "context",
      left: part.added ? "" : left.line + offset,
      right: part.removed ? "" : right.line + offset,
      text, hunkIndex,
    }))
    const previous = parts[i - 1]
    if (!part.added || !previous?.removed) continue
    if (Math.max(previous.count, part.count) > MAX_PAIRED_INLINE_BLOCK) {
      limited = true
      continue
    }
    for (let j = 0; j < Math.min(previous.count, part.count); j++) {
      const del = lines[start - previous.count + j], add = lines[start + j]
      const pair = computeInlineHighlightPair(del.text, add.text)
      if (pair) {
        del.segments = pair.before
        add.segments = pair.after
        limited ||= pair.limited
      }
    }
  }
  return { lines, hunkCount, limited }
}

export function collapseRichDiffLines(
  ops: readonly RichDiffLine[],
): RichDiffOp[] {
  const next: RichDiffOp[] = []
  let index = 0
  while (index < ops.length) {
    const kind = ops[index]!.kind
    let end = index
    while (end < ops.length && ops[end]!.kind === kind) {
      end += 1
    }
    const chunk = ops.slice(index, end)
    if (chunk.length <= (kind === "context" ? 8 : LONG_DIFF_RUN)) {
      next.push(...chunk)
    } else {
      next.push(...chunk.slice(0, 3))
      next.push({ kind: "skip", lines: chunk.slice(3, -3) })
      next.push(...chunk.slice(-3))
    }
    index = end
  }
  return next
}

export function buildSplitDiffRows(lines: readonly RichDiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  let i = 0
  while (i < lines.length) {
    const current = lines[i]!
    if (current.kind === "context") {
      rows.push({ kind: "context", left: current, right: current })
      i += 1
      continue
    }

    const delStart = i
    while (i < lines.length && lines[i]!.kind === "del") i += 1
    const delEnd = i
    const addStart = i
    while (i < lines.length && lines[i]!.kind === "add") i += 1
    const addEnd = i

    const delCount = delEnd - delStart
    const addCount = addEnd - addStart
    const maxCount = Math.max(delCount, addCount)
    for (let offset = 0; offset < maxCount; offset += 1) {
      const left = offset < delCount ? lines[delStart + offset] : undefined
      const right = offset < addCount ? lines[addStart + offset] : undefined
      rows.push({
        kind: "change",
        left,
        right,
        hunkIndex: left?.hunkIndex ?? right?.hunkIndex,
      })
    }
  }
  return rows
}

export function collapseSplitDiffRows(
  rows: readonly SplitDiffRow[],
): SplitDiffOp[] {
  const next: SplitDiffOp[] = []
  let index = 0
  while (index < rows.length) {
    const kind = rows[index]!.kind
    let end = index
    while (end < rows.length && rows[end]!.kind === kind) {
      end += 1
    }
    const chunk = rows.slice(index, end)
    if (kind === "context" && chunk.length > 8) {
      next.push(...chunk.slice(0, 3))
      next.push({ kind: "skip", rows: chunk.slice(3, -3) })
      next.push(...chunk.slice(-3))
    } else if (kind === "change" && chunk.length > LONG_DIFF_RUN) {
      next.push(...chunk.slice(0, 3))
      next.push({ kind: "skip", rows: chunk.slice(3, -3) })
      next.push(...chunk.slice(-3))
    } else {
      next.push(...chunk)
    }
    index = end
  }
  return next
}
