import { diffWordsWithSpace } from "diff"
import { comparisonParts, splitComparisonLines } from "./text-comparison"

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

export type RichDiffOp = RichDiffLine | { kind: "skip"; lines: RichDiffLine[] }

export interface SplitDiffRow {
  kind: "context" | "change"
  left?: RichDiffLine
  right?: RichDiffLine
  hunkIndex?: number
}

export type SplitDiffOp = SplitDiffRow | { kind: "skip"; rows: SplitDiffRow[] }

const LONG_DIFF_RUN = 80
const MAX_INLINE_DIFF_LINE_LENGTH = 1_500
const MAX_PAIRED_INLINE_BLOCK = 40

export function computeInlineHighlightPair(
  beforeLine: string,
  afterLine: string,
): { before: InlineDiffSegment[]; after: InlineDiffSegment[] } | undefined {
  if (!beforeLine || !afterLine || beforeLine === afterLine) return undefined
  if (beforeLine.length > MAX_INLINE_DIFF_LINE_LENGTH || afterLine.length > MAX_INLINE_DIFF_LINE_LENGTH) {
    return undefined
  }
  const parts = diffWordsWithSpace(beforeLine, afterLine)
  const before: InlineDiffSegment[] = []
  const after: InlineDiffSegment[] = []
  let hasChangedBefore = false
  let hasChangedAfter = false
  let unchangedChars = 0

  const push = (list: InlineDiffSegment[], text: string, changed: boolean) => {
    if (!text) return
    const last = list[list.length - 1]
    if (last && last.changed === changed) {
      last.text += text
      return
    }
    list.push({ text, changed })
  }

  for (const part of parts) {
    if (part.removed) {
      hasChangedBefore = true
      push(before, part.value, true)
    } else if (part.added) {
      hasChangedAfter = true
      push(after, part.value, true)
    } else {
      unchangedChars += part.value.length
      push(before, part.value, false)
      push(after, part.value, false)
    }
  }

  // Skip intra-line highlighting when lines are completely dissimilar (avoids visual noise).
  const minLen = Math.min(beforeLine.length, afterLine.length)
  if ((!hasChangedBefore && !hasChangedAfter) || (minLen > 0 && unchangedChars / minLen < 0.15)) {
    return undefined
  }
  return { before, after }
}

export function buildRichDiffLines(
  before: string,
  after: string,
  options?: { ignoreWhitespace?: boolean },
): { lines: RichDiffLine[]; hunkCount: number } | undefined {
  const parts = comparisonParts(before, after, options)
  if (!parts) return undefined
  const ops: RichDiffLine[] = []
  let leftLine = 1
  let rightLine = 1

  for (const part of parts) {
    const lines = splitComparisonLines(part.value)
    if (part.added) {
      for (const text of lines) {
        ops.push({ kind: "add", left: "", right: rightLine, text })
        rightLine += 1
      }
      continue
    }
    if (part.removed) {
      for (const text of lines) {
        ops.push({ kind: "del", left: leftLine, right: "", text })
        leftLine += 1
      }
      continue
    }
    for (const text of lines) {
      ops.push({ kind: "context", left: leftLine, right: rightLine, text })
      leftLine += 1
      rightLine += 1
    }
  }

  // Assign hunk indices & compute paired intra-line word/character diffs.
  let hunkCount = 0
  let i = 0
  while (i < ops.length) {
    if (ops[i]!.kind === "context") {
      i += 1
      continue
    }
    const currentHunk = hunkCount
    hunkCount += 1
    const blockStart = i
    while (i < ops.length && ops[i]!.kind !== "context") {
      ops[i]!.hunkIndex = currentHunk
      i += 1
    }
    const blockEnd = i

    // Within a contiguous change hunk, pair adjacent del-runs followed by add-runs.
    let cursor = blockStart
    while (cursor < blockEnd) {
      const delStart = cursor
      while (cursor < blockEnd && ops[cursor]!.kind === "del") cursor += 1
      const delEnd = cursor
      const addStart = cursor
      while (cursor < blockEnd && ops[cursor]!.kind === "add") cursor += 1
      const addEnd = cursor
      const delCount = delEnd - delStart
      const addCount = addEnd - addStart
      if (delCount > 0 && addCount > 0 && delCount <= MAX_PAIRED_INLINE_BLOCK && addCount <= MAX_PAIRED_INLINE_BLOCK) {
        const pairCount = Math.min(delCount, addCount)
        for (let offset = 0; offset < pairCount; offset += 1) {
          const delLine = ops[delStart + offset]!
          const addLine = ops[addStart + offset]!
          const inline = computeInlineHighlightPair(delLine.text, addLine.text)
          if (inline) {
            delLine.segments = inline.before
            addLine.segments = inline.after
          }
        }
      }
    }
  }

  return { lines: ops, hunkCount }
}

export function collapseRichDiffLines(
  ops: readonly RichDiffLine[],
  options?: { expandAll?: boolean },
): RichDiffOp[] {
  if (options?.expandAll) return [...ops]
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
  options?: { expandAll?: boolean },
): SplitDiffOp[] {
  if (options?.expandAll) return [...rows]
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
