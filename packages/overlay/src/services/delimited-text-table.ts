import type { DelimitedTextFormat } from "@opencorvus-ai/util/mime"
import { dsvFormat } from "d3-dsv"
import type { InteractiveArtifactPayload } from "./interactive-artifact"

type TablePayload = Extract<InteractiveArtifactPayload, { renderer: "table@1" }>

export class DelimitedTableLimitError extends RangeError {}

function decimalKey(text: string) {
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d+))?$/i.exec(text)
  if (!match) return undefined
  const integer = match[2] ?? ""
  const coefficient = integer + (match[3] ?? match[4] ?? "")
  const first = coefficient.search(/[1-9]/)
  if (first === -1) return { sign: 0, order: 0n, digits: "" }
  return {
    sign: match[1] === "-" ? -1 : 1,
    order: BigInt(match[5] ?? "0") + BigInt(integer.length - first),
    digits: coefficient.slice(first).replace(/0+$/, ""),
  }
}

/** Compare decimal text precisely while leaving every displayed cell intact. */
export function delimitedCellComparator(locale: string): (left: unknown, right: unknown) => number {
  const collator = new Intl.Collator(locale, { numeric: true })
  const category = (text: string, decimal: ReturnType<typeof decimalKey>) => (text === "" ? 0 : decimal ? 1 : 2)
  return (left, right) => {
    const a = String(left ?? ""),
      b = String(right ?? "")
    const aDecimal = decimalKey(a),
      bDecimal = decimalKey(b)
    const aCategory = category(a, aDecimal),
      bCategory = category(b, bDecimal)
    if (aCategory !== bCategory) return aCategory - bCategory
    if (aDecimal && bDecimal) {
      if (aDecimal.sign !== bDecimal.sign) return aDecimal.sign < bDecimal.sign ? -1 : 1
      if (aDecimal.sign === 0) return 0
      // Compare magnitude without expanding powers or overflowing a decimal range.
      const magnitude = aDecimal.order === bDecimal.order
        ? aDecimal.digits === bDecimal.digits ? 0 : aDecimal.digits < bDecimal.digits ? -1 : 1
        : aDecimal.order < bDecimal.order ? -1 : 1
      return aDecimal.sign * magnitude
    }
    return collator.compare(a, b)
  }
}

/** Present explicitly delimited cells as text; downloads retain the original source. */
export function delimitedArtifactTable(
  title: string,
  source: string,
  format: DelimitedTextFormat,
  columnLabel: (position: number) => string,
  limits?: { columns: number; rows: number },
): TablePayload {
  const records = dsvFormat(format === "csv" ? "," : "\t").parseRows(
    source.startsWith("\uFEFF") ? source.slice(1) : source,
    (row, index) => {
      // Row zero holds labels. Check before filling in missing cells on ragged rows.
      if (limits && (row.length > limits.columns || index > limits.rows)) throw new DelimitedTableLimitError()
      return row
    },
  )
  const header = records[0] ?? []
  const width = records.reduce((maximum, record) => Math.max(maximum, record.length), 1)
  const columns = Array.from({ length: width }, (_, index) => ({
    id: `column-${index}`,
    label: header[index] || columnLabel(index + 1),
    dataType: "string" as const,
  }))
  return {
    schemaVersion: "1",
    renderer: "table@1",
    title,
    columns,
    rows: records
      .slice(1)
      .map((record) => Object.fromEntries(columns.map((column, index) => [column.id, record[index] ?? ""]))),
  }
}
