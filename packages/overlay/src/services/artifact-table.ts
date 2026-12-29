import type { InteractiveArtifactPayload } from "./interactive-artifact"
import {
  artifactExportFilenames,
  artifactExports,
  artifactLabelFilename,
  artifactTableCSV,
  type ArtifactExport,
} from "./artifact-export"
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

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function parseDateOnlyUtc(value: string): Date | undefined {
  const match = DATE_ONLY_PATTERN.exec(value.trim())
  if (!match) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = new Date(Date.UTC(year, month - 1, day))
  if (
    Number.isNaN(utc.getTime()) ||
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return undefined
  }
  return utc
}

function artifactTableDate(value: ArtifactTableCell): { date: Date; dateOnly: boolean } | undefined {
  if (typeof value !== "string") return undefined
  const dateOnly = parseDateOnlyUtc(value)
  if (dateOnly) return { date: dateOnly, dateOnly: true }
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : { date, dateOnly: false }
}

/** Compare instants while keeping unparsed cells together in source order. */
export function compareArtifactTableDates(left: ArtifactTableCell, right: ArtifactTableCell): number {
  const a = artifactTableDate(left)
  const b = artifactTableDate(right)
  return compareParsedValues(a?.date.getTime(), b?.date.getTime())
}

export function matchesArtifactTableCell(
  query: string,
  raw: ArtifactTableCell,
  formatted: string,
): boolean {
  if (!query.trim()) return false
  return matchesSearchTerms(query, [raw, formatted])
}

export function createArtifactTablePresentation(locale: string, labels: { yes: string; no: string }) {
  const numbers = new Intl.NumberFormat(locale, { maximumSignificantDigits: 21 })
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: "medium" })
  const utcDates = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" })
  const text = new Intl.Collator(locale, { numeric: true })
  const formatCell = (value: ArtifactTableCell, dataType: ArtifactTableDataType): string => {
    if (value === null || value === undefined) return "—"
    if (dataType === "boolean" && typeof value === "boolean") return value ? labels.yes : labels.no
    if (dataType === "number" && typeof value === "number") return numbers.format(value)
    if (dataType === "date") {
      const parsed = artifactTableDate(value)
      if (parsed) return parsed.dateOnly ? utcDates.format(parsed.date) : dates.format(parsed.date)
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

function appendJsonExtension(stem: string): string {
  return stem.toLowerCase().endsWith(".json") ? stem : `${stem}.json`
}

/** Serialize declared table columns and ordered rows into structured JSON. */
export function artifactTableJSON(
  payload: Pick<TablePayload, "columns" | "rows">,
  rows: readonly TablePayload["rows"][number][] = payload.rows,
): string {
  const orderedRows = rows.map((row) =>
    Object.fromEntries(payload.columns.map((column) => [column.id, row[column.id] ?? null])),
  )
  return JSON.stringify(
    {
      columns: payload.columns,
      rows: orderedRows,
    },
    null,
    2,
  )
}

export function buildTableArtifactExports(input: {
  payload: TablePayload
  customExportFiles?: () => ArtifactExport[]
  currentRows?: readonly TablePayload["rows"][number][]
  currentResultsLabel: string
}): ArtifactExport[] {
  const original = input.customExportFiles ? input.customExportFiles() : artifactExports(input.payload)
  const baseName = artifactLabelFilename(input.payload.title)
  const exports: ArtifactExport[] = [...original]
  if (!input.customExportFiles) {
    exports.push({
      filename: appendJsonExtension(baseName),
      mime: "application/json",
      text: artifactTableJSON(input.payload),
    })
  }
  if (input.currentRows !== undefined) {
    const stem = `${baseName} - ${input.currentResultsLabel}`
    exports.push({
      filename: `${stem}.csv`,
      mime: "text/csv;charset=utf-8",
      text: artifactTableCSV(input.payload, [...input.currentRows]),
    })
    if (!input.customExportFiles) {
      exports.push({
        filename: `${stem}.json`,
        mime: "application/json",
        text: artifactTableJSON(input.payload, input.currentRows),
      })
    }
  }
  const filenames = artifactExportFilenames(exports.map((file) => file.filename))
  return exports.map((file, index) => ({ ...file, filename: filenames[index]! }))
}

export function tableArtifactCopyLabel(hasActiveView: boolean, fullOriginalLabel: string): string | undefined {
  return hasActiveView ? fullOriginalLabel : undefined
}
