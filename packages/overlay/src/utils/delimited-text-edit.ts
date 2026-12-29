import { dsvFormat } from "d3-dsv"
import { INTERACTIVE_TABLE_LIMITS } from "@opencorvus-ai/util/interactive-artifact-limits"
import type { DelimitedTextFormat } from "@opencorvus-ai/util/mime"
import { DelimitedTableLimitError, parseDelimitedRecords } from "../services/delimited-text-table"

export type TableOwner = { file: string; loadGeneration: number; draftRevision: number }
export type TableCell = { sourceRecord: number; column: string; originalValue: string }
export type TableEdit =
  | ({ kind: "set"; value: string } & TableCell)
  | { kind: "append" }
  | { kind: "delete"; sourceRecord: number; original: readonly string[] }

export class DelimitedEditError extends Error {
  constructor(readonly code: "format" | "conflict", readonly record: number) {
    super(code + ": " + record)
  }
}

export function sameTableOwner(a: TableOwner, b: TableOwner) {
  return a.file === b.file && a.loadGeneration === b.loadGeneration && a.draftRevision === b.draftRevision
}

// D3 supplies all values. This scanner only verifies field boundaries and
// indexes the original slices, counting quoted newlines as part of the field.
export function readDelimitedDocument(source: string, format: DelimitedTextFormat) {
  const data = parseDelimitedRecords(source, format, INTERACTIVE_TABLE_LIMITS)
  const ranges: { from: number; to: number; end: number }[] = []
  let pos = data.start
  while (pos < source.length) {
    const from = pos
    const invalid = () => new DelimitedEditError("format", ranges.length)
    let fields = 0
    while (true) {
      fields++
      if (source[pos] === '"') {
        pos++
        for (;;) {
          const quote = source.indexOf('"', pos)
          if (quote < 0) throw invalid()
          pos = quote + 1
          if (source[pos] !== '"') break
          pos++
        }
      } else {
        while (pos < source.length && source[pos] !== data.delimiter && source[pos] !== "\n" && source[pos] !== "\r") {
          if (source[pos] === '"') throw invalid()
          pos++
        }
      }
      if (source[pos] !== data.delimiter) break
      pos++
    }
    const to = pos
    if (source[pos] === "\r") pos += source[pos + 1] === "\n" ? 2 : 1
    else if (source[pos] === "\n") pos++
    else if (pos !== source.length) throw invalid()
    if (data.records[ranges.length]?.length !== fields) throw invalid()
    ranges.push({ from, to, end: pos })
  }
  if (ranges.length !== data.records.length) throw new DelimitedEditError("format", ranges.length)
  return { ...data, ranges }
}

export type DelimitedDocument = ReturnType<typeof readDelimitedDocument>

function equalRecord(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export function editDelimitedDocument(doc: DelimitedDocument, edit: TableEdit, owner: TableOwner, current: TableOwner) {
  const { records, source, ranges, width, delimiter, format } = doc
  const index = edit.kind === "append" ? Math.max(1, records.length) : edit.sourceRecord
  const conflict = () => new DelimitedEditError("conflict", index)
  if (!sameTableOwner(owner, current)) throw conflict()
  const expected = records.slice()
  const encode = (row: string[]) => row.length === 1 && row[0] === "" ? '""' : dsvFormat(delimiter).formatRow(row)
  let next: string
  if (edit.kind === "append") {
    if (index > INTERACTIVE_TABLE_LIMITS.rows || width > INTERACTIVE_TABLE_LIMITS.columns)
      throw new DelimitedTableLimitError()
    const row = Array<string>(width).fill("")
    const last = ranges.at(-1)
    const existingSeparator = ranges
      .map((range) => source.slice(range.to, range.end))
      .find((value) => value.length > 0)
    const separator = existingSeparator || (format === "csv" ? "\r\n" : "\n")
    // An empty file needs a real, empty header before its first data record.
    if (!last) expected.push([""])
    expected.push(row)
    next = source + (!last ? '""' + separator : last.end === last.to ? separator : "") +
      encode(row) + (last && last.end !== last.to ? separator : "")
  } else {
    const row = records[index]
    if (!Number.isInteger(index) || index < 1 || !row) throw conflict()
    const { from, to, end } = ranges[index]
    if (edit.kind === "delete") {
      if (!equalRecord(row, edit.original)) throw conflict()
      expected.splice(index, 1)
      if (end === to) {
        // The preceding separator belonged to the removed final record.
        // Materialize a now-unterminated empty predecessor unambiguously.
        const previous = ranges[index - 1]
        next = source.slice(0, previous.to) + (previous.from === previous.to ? '""' : "")
      } else {
        // A bare CR immediately followed by the LF of a blank record would
        // collapse into one CRLF. Keep both boundaries and the empty value.
        const empty = source[from - 1] === "\r" && source[end] === "\n" ? '""' : ""
        next = source.slice(0, from) + empty + source.slice(end)
      }
    } else {
      const column = Number(edit.column.slice("column-".length))
      if (!Number.isInteger(column) || column < 0 || column >= width || edit.column !== "column-" + column ||
          (row[column] ?? "") !== edit.originalValue) throw conflict()
      if (edit.value === edit.originalValue) return source
      const changed = row.slice()
      while (changed.length < column) changed.push("")
      changed[column] = edit.value
      expected[index] = changed
      next = source.slice(0, from) + encode(changed) + source.slice(to)
    }
  }
  const verified = readDelimitedDocument(next, format)
  const mismatch = expected.findIndex((row, i) => !verified.records[i] || !equalRecord(row, verified.records[i]))
  if (mismatch >= 0 || verified.records.length !== expected.length)
    throw new DelimitedEditError("format", mismatch >= 0 ? mismatch : expected.length)
  return next
}

// A textarea exposes LF even for CRLF input. Preserve the original boundaries
// outside the changed span, including a mixed sequence within a quoted cell.
export function cellInputValue(previous: string, input: string) {
  const plain = previous.replace(/\r\n?/g, "\n")
  if (plain === input) return previous
  if (!previous.includes("\r")) return input
  let start = 0, end = 0
  while (start < plain.length && plain[start] === input[start]) start++
  while (end < Math.min(plain.length, input.length) - start && plain.at(-1 - end) === input.at(-1 - end)) end++
  const breaks = previous.match(/\r\n?|\n/g) ?? []
  let i = 0
  const restore = (s: string) => s.replace(/\n/g, () => breaks[i++])
  const prefix = restore(plain.slice(0, start))
  i += plain.slice(start, plain.length - end).split("\n").length - 1
  return prefix + input.slice(start, input.length - end) + restore(plain.slice(plain.length - end))
}
