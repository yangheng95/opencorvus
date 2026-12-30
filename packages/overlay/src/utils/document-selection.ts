import type { XlsxViewer } from "@silurus/ooxml/xlsx"

type SheetRange = Extract<ReturnType<XlsxViewer["getSelectionContext"]>, { kind: "range" }>
export type DocumentSelection = Readonly<{ name: string; truncated?: boolean } & (
  | { kind: "delimited"; text: string; sourceRecord: number; column: number }
  | { kind: "markdown"; text: string; heading?: string; lines?: readonly [number, number] }
  | { kind: "pdf"; pages: readonly Readonly<{ page: number; text: string }>[] }
  | { kind: "docx" | "pptx"; pages: readonly number[]; text: string }
  | { kind: "xlsx"; sheetName: string; range: string; cells: readonly Readonly<{
      address: string; formula?: string; value: number | boolean | string | null; displayText: string
    }>[] }
)>

export function selectionPages(indexes: readonly number[]) {
  return [...new Set(indexes.filter(n => Number.isInteger(n) && n >= 0))].map(n => n + 1)
}

export function pdfSelection(name: string, pages: readonly { page: number; text: string }[]): DocumentSelection {
  if (!pages.length || pages.some(({ page, text }, i) =>
    !Number.isInteger(page) || page < 1 || (i > 0 && page !== pages[i - 1].page + 1) || !text.trim()))
    throw new RangeError("incomplete-pages")
  return { kind: "pdf", name, pages: pages.map(({ page, text }) => ({ page, text })) }
}

function column(n: number) {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError("column")
  let result = ""
  for (; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result
  return result
}

export function sheetRange(areas: SheetRange["selection"]["areas"]) {
  return areas.map(area => {
    switch (area.kind) {
      case "sheet": return "A1:XFD1048576"
      case "rows": return area.firstRow + ":" + area.lastRow
      case "columns": return column(area.firstColumn) + ":" + column(area.lastColumn)
      case "cells": {
        const start = column(area.left) + area.top
        const end = column(area.right) + area.bottom
        return start === end ? start : start + ":" + end
      }
    }
  }).join(",")
}

export type SpreadsheetCellValueState = "value" | "empty" | "uncached_formula"

export function spreadsheetCellValueState(cell: {
  formula?: string
  value: number | boolean | string | null
  displayText?: string
}): SpreadsheetCellValueState {
  if (cell.value !== null) return "value"
  if (cell.formula && !cell.displayText?.trim()) return "uncached_formula"
  return "empty"
}

export type SelectedSpreadsheetCell = { address: string } & (
  | { kind: "empty" | "range" | "unavailable" }
  | { kind: "formula"; text: string; valueState: SpreadsheetCellValueState }
  | { kind: "value"; text: string }
)

export function readSelectedSpreadsheetCell(context: ReturnType<typeof spreadsheetSelection>): SelectedSpreadsheetCell {
  const address = context.range
  if (address.includes(",") || address.includes(":")) return { address, kind: "range" }
  const cell = context.cells.find(item => item.address === address)
  if (!cell || context.truncated) return { address, kind: "unavailable" }
  if (cell.formula) return { address, kind: "formula", text: cell.formula, valueState: spreadsheetCellValueState(cell) }
  if (cell.value === null) return { address, kind: "empty" }
  return { address, kind: "value", text: String(cell.value) }
}

export function spreadsheetSelection(name: string, context: Pick<SheetRange, "sheetName" | "selection" | "cells" | "truncated">) {
  return {
    kind: "xlsx" as const, name, sheetName: context.sheetName, range: sheetRange(context.selection.areas),
    truncated: context.truncated,
    cells: context.cells.map(cell => ({
      address: column(cell.address.col) + cell.address.row,
      formula: cell.formula && (cell.formula.startsWith("=") ? cell.formula : "=" + cell.formula),
      value: cell.value, displayText: cell.displayText,
    })),
  }
}

// Private targets may be absolute source files or opaque server attachment identifiers.
export function documentName(value: string) {
  const path = value.trim().replaceAll("\\", "/")
  if (/^(?:[a-z][a-z\d+.-]*:|\/+attachment\/)/i.test(path) && !/^[a-z]:\//i.test(path)) return ""
  return path.startsWith("/") || /^[a-z]:/i.test(path) ? path.split("/").at(-1) ?? "" : path
}

export function graphemePrefix(text: string, limit: number) {
  if (text.length <= limit) return text
  const part = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text).containing(limit)
  return text.slice(0, part?.index ?? 0)
}

export function computeDocumentSelectionBottomInset(input: {
  containerBottom: number
  occludedTops: readonly number[]
  minInset?: number
}): number {
  let inset = Math.max(0, Math.ceil(input.minInset ?? 0))
  for (const top of input.occludedTops) {
    if (!Number.isFinite(top)) continue
    const overlap = Math.ceil(input.containerBottom - top)
    if (overlap > inset) inset = overlap
  }
  return inset
}

export interface VerticalBounds {
  top: number
  bottom: number
}

/**
 * Compute the floating selection toolbar's bottom offset so it preserves any
 * bottom chrome inset (e.g. Excel sheet tabs) while lifting cleanly above a
 * visible selection near the bottom edge (e.g. PDF/Markdown footers).
 */
export function computeSelectionToolbarBottomOffset(input: {
  container: VerticalBounds
  selection?: VerticalBounds
  toolbarHeight: number
  baseBottomOffset: number
  gap?: number
  clearance?: number
}): number {
  const gap = Math.max(0, input.gap ?? 12)
  const clearance = Math.max(0, input.clearance ?? 8)
  const base = Math.max(0, Math.ceil(input.baseBottomOffset))
  const toolbarHeight = Math.max(0, Math.ceil(input.toolbarHeight))
  const containerHeight = input.container.bottom - input.container.top
  if (!input.selection || toolbarHeight === 0 || containerHeight <= 0) return base
  if (!Number.isFinite(input.selection.top) || !Number.isFinite(input.selection.bottom)) return base
  if (input.selection.bottom <= input.container.top || input.selection.top >= input.container.bottom) return base

  const barBottom = input.container.bottom - gap - base
  const barTop = barBottom - toolbarHeight
  const overlapsDefault = input.selection.bottom > barTop - clearance && input.selection.top < barBottom + clearance
  if (!overlapsDefault) return base

  const liftedBottom = input.selection.top - clearance
  const aboveOffset = Math.ceil(input.container.bottom - gap - liftedBottom)
  const maxOffset = Math.max(base, Math.floor(containerHeight - 2 * gap - toolbarHeight))
  return Math.min(Math.max(base, aboveOffset), maxOffset)
}
