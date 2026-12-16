import type { Ripgrep } from "../file/ripgrep"
import { redactInlinePayloads } from "../util/inline-base64"

const MATCH_CONTEXT_BEFORE = 40

export function clampLinePreview(rawLine: string, matchOffset = 0, maxLength = 2000): string {
  let effectiveOffset = matchOffset
  const lineText = redactInlinePayloads(rawLine, (start, end, replacement) => {
    if (effectiveOffset >= end) effectiveOffset += replacement.length - (end - start)
    else if (effectiveOffset >= start) effectiveOffset = start
  })
  let start = lineText.length > maxLength ? Math.max(0, effectiveOffset - MATCH_CONTEXT_BEFORE) : 0
  const first = lineText.charCodeAt(start)
  const previous = lineText.charCodeAt(start - 1)
  if (first >= 0xdc00 && first <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff) start--
  let end = Math.min(lineText.length, start + maxLength)
  const last = lineText.charCodeAt(end - 1)
  const next = lineText.charCodeAt(end)
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  const cropped = (start > 0 ? "..." : "") + lineText.slice(start, end) + (end < lineText.length ? "..." : "")
  return start > 0 || end < lineText.length ? redactInlinePayloads(cropped) : cropped
}

export interface SearchCodeLine {
  lineNum: number
  endLine: number
  lineText: string
  matchOffset: number
  startColumn?: number
}

export type SearchCodeEntry = { record: Ripgrep.ParsedMatch; line: SearchCodeLine }

export async function projectSearchPage(
  page: readonly SearchCodeEntry[],
  records: readonly Ripgrep.ParsedMatch[],
  readPrefixes: (paths: string[]) => Promise<Ripgrep.ParsedMatch[]>,
  maxLength?: number,
) {
  // A single LF record can supply several displayed lines. Count its CRs
  // once, and read additional evidence only for gaps before displayed hits.
  const known = records.length ? records : new Set(page.map(entry => entry.record))
  const through = new Map<string, number>()
  for (const { data } of known) {
    const next = (through.get(data.path.text) ?? 0) + 1
    if (data.line_number === next) through.set(data.path.text, next)
  }
  const missing = new Set<string>()
  for (const { record: { data } } of page) {
    if (data.line_number > (through.get(data.path.text) ?? 0)) missing.add(data.path.text)
  }
  const prefixes = await readPrefixes([...missing])
  for (const record of known) {
    if (!missing.has(record.data.path.text) && record.data.lines.text.includes("\r")) prefixes.push(record)
  }
  const extraLines = searchCodeLineOffsets(prefixes)
  const matches = page.map(({ record: { data }, line }) => {
    const path = data.path.text
    const shift = extraLines(path, data.line_number)
    return {
      path, lineNum: line.lineNum + shift, endLine: line.endLine + shift, startColumn: line.startColumn,
      snippet: clampLinePreview(line.lineText, line.matchOffset, maxLength),
    }
  })
  return { matches, extraLines }
}

/** Extra display lines before each ripgrep LF record, from actual bare-CR records. */
function searchCodeLineOffsets(records: readonly Ripgrep.ParsedMatch[]) {
  const files = new Map<string, Array<{ line: number; count: number }>>()
  for (const { data, lineBytes } of records) {
    let count = 0
    for (let index = 0; index < lineBytes.length; index++) {
      if (lineBytes[index] === 13 && lineBytes[index + 1] !== 10) count++
    }
    const entries = files.get(data.path.text) ?? []
    entries.push({ line: data.line_number, count })
    files.set(data.path.text, entries)
  }
  for (const entries of files.values()) {
    entries.sort((a, b) => a.line - b.line)
    let total = 0
    for (const entry of entries) entry.count = total += entry.count
  }
  return (file: string, line: number): number => {
    const entries = files.get(file) ?? []
    let low = 0, high = entries.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (entries[mid]!.line < line) low = mid + 1
      else high = mid
    }
    return low ? entries[low - 1]!.count : 0
  }
}

/** Project original byte spans into the same CR/LF/CRLF lines as read and CodeMirror. */
export function searchCodeLines(record: Ripgrep.ParsedMatch): SearchCodeLine[] {
  const { data, lineBytes } = record
  const lines: Array<{ from: number; to: number }> = []
  let from = 0
  for (let index = 0; index < lineBytes.length; index++) {
    if (lineBytes[index] !== 13 && lineBytes[index] !== 10) continue
    lines.push({ from, to: index })
    if (lineBytes[index] === 13 && lineBytes[index + 1] === 10) index++
    from = index + 1
  }
  if (from < lineBytes.length || !lines.length) lines.push({ from, to: lineBytes.length })
  const lineAt = (byte: number) => {
    let low = 0, high = lines.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (lines[mid]!.from <= byte) low = mid + 1
      else high = mid
    }
    return Math.max(0, low - 1)
  }
  const spans: Array<{ from: number; to: number; byte: number }> = []
  for (const match of data.submatches) {
    const start = lineAt(match.start), end = lineAt(Math.max(match.start, match.end - 1))
    const previous = spans.at(-1)
    if (previous && start <= previous.to) previous.to = Math.max(previous.to, end)
    else spans.push({ from: start, to: end, byte: match.start })
  }
  // ripgrep can report a real zero-width match without submatch coordinates.
  // Its complete record is the only evidenced range; do not guess a position.
  if (!spans.length) spans.push({ from: 0, to: lines.length - 1, byte: 0 })
  return spans.map((span) => {
    const first = lines[span.from]!
    const bytes = lineBytes.subarray(first.from, first.to)
    const byte = Math.min(span.byte - first.from, bytes.length)
    const prefix = bytes.subarray(0, byte).toString("utf8")
    const suffix = bytes.subarray(byte).toString("utf8")
    const firstText = bytes.toString("utf8")
    // A byte regex may split a UTF-8 decoding unit. Anchor its displayed start.
    const matchOffset = prefix.length - (prefix + suffix === firstText ? 0 : 1)
    return {
      lineNum: data.line_number + span.from,
      endLine: data.line_number + span.to,
      lineText: lines.slice(span.from, span.to + 1).map((line) => lineBytes.subarray(line.from, line.to).toString("utf8")).join("\n"),
      matchOffset,
      ...(data.submatches.length && span.from === span.to ? { startColumn: matchOffset + 1 } : {}),
    }
  })
}
