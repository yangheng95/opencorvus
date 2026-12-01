import type { InteractiveArtifactPayload } from "./interactive-artifact"
import { matchesSearchTerms } from "./text-search"

type TablePayload = Extract<InteractiveArtifactPayload, { renderer: "table@1" }>
export type ArtifactTableCell = TablePayload["rows"][number][string] | undefined
export type ArtifactTableDataType = TablePayload["columns"][number]["dataType"]

function compareParsedValues(left: number | undefined, right: number | undefined): number {
  if (left === undefined || right === undefined) return left === undefined ? (right === undefined ? 0 : 1) : -1
  return left === right ? 0 : left < right ? -1 : 1
}

/** Order actual numeric cells before the stable group of other source scalars. */
export function compareArtifactTableNumbers(left: ArtifactTableCell, right: ArtifactTableCell): number {
  return compareParsedValues(
    typeof left === "number" && Number.isFinite(left) ? left : undefined,
    typeof right === "number" && Number.isFinite(right) ? right : undefined,
  )
}

/** Preserve mixed source scalars while ordering actual false before true. */
export function compareArtifactTableBooleans(left: ArtifactTableCell, right: ArtifactTableCell): number {
  return compareParsedValues(
    typeof left === "boolean" ? Number(left) : undefined,
    typeof right === "boolean" ? Number(right) : undefined,
  )
}

function artifactTableDate(value: ArtifactTableCell): Date | undefined {
  if (value === null || value === undefined) return undefined
  const date = new Date(String(value))
  return Number.isNaN(date.getTime()) ? undefined : date
}

/** Compare instants while keeping unparsed cells together in source order. */
export function compareArtifactTableDates(left: ArtifactTableCell, right: ArtifactTableCell): number {
  const a = artifactTableDate(left)
  const b = artifactTableDate(right)
  return compareParsedValues(a?.getTime(), b?.getTime())
}

export function createArtifactTablePresentation(locale: string, labels: { yes: string; no: string }) {
  const numbers = new Intl.NumberFormat(locale, { maximumSignificantDigits: 21 })
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: "medium" })
  const text = new Intl.Collator(locale, { numeric: true })
  const formatCell = (value: ArtifactTableCell, dataType: ArtifactTableDataType): string => {
    if (value === null || value === undefined) return "—"
    if (dataType === "boolean" && typeof value === "boolean") return value ? labels.yes : labels.no
    if (dataType === "number" && typeof value === "number") return numbers.format(value)
    if (dataType === "date") {
      const date = artifactTableDate(value)
      if (date) return dates.format(date)
    }
    return String(value)
  }
  return {
    formatCell,
    compareText: (left: ArtifactTableCell, right: ArtifactTableCell): number =>
      text.compare(formatCell(left, "string"), formatCell(right, "string")),
    matchesRow: (query: string, row: TablePayload["rows"][number], columns: readonly TablePayload["columns"][number][]) =>
      matchesSearchTerms(query, columns.flatMap((column) => [row[column.id], formatCell(row[column.id], column.dataType)])),
  }
}
