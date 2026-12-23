export const SPREADSHEET_DEFAULT_COLUMN_WIDTH = 88
export const SPREADSHEET_MAX_AUTO_COLUMN_WIDTH = 320
export const SPREADSHEET_BANNER_COLUMN_CAP = 180

export type SpreadsheetLayoutCell = {
  address: string
  value?: string | number | boolean | null
  formula?: string
  computed?: string | number | boolean | null
}

export type SpreadsheetLayoutSheet = {
  columnCount: number
  cells: readonly SpreadsheetLayoutCell[]
}

export function parseSpreadsheetCellAddress(address: string): { row: number; column: number } {
  const letters = address.match(/^[A-Z]+/)?.[0] ?? "A"
  const row = Number(address.match(/[0-9]+$/)?.[0] ?? 1) - 1
  const column = [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1
  return { row, column }
}

function isWideGlyph(codePoint: number): boolean {
  return (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      codePoint >= 0x1f300)
  )
}

/** Estimate rendered column pixel width for a displayed spreadsheet value. */
export function estimateSpreadsheetCellWidth(value: string | number | boolean | null | undefined): number {
  if (value === null || value === undefined) return SPREADSHEET_DEFAULT_COLUMN_WIDTH
  const text = String(value)
  if (!text.length) return SPREADSHEET_DEFAULT_COLUMN_WIDTH
  let widestLine = 0
  for (const line of text.split(/\r?\n/)) {
    let px = 0
    for (const ch of line) {
      const cp = ch.codePointAt(0) ?? 0
      px += isWideGlyph(cp) ? 14 : 8
    }
    if (px > widestLine) widestLine = px
  }
  return Math.max(SPREADSHEET_DEFAULT_COLUMN_WIDTH, Math.ceil(widestLine + 28))
}

/**
 * Compute bounded initial Univer column widths from authored sheet cells so
 * labels are readable on first paint without mutating the undo stack.
 * Footnote/banner cells whose right neighbor is empty can overflow naturally
 * across empty cells instead of inflating their own column excessively.
 */
export function computeSpreadsheetInitialColumnData(
  sheet: SpreadsheetLayoutSheet,
): Record<number, { w: number }> {
  const occupied = new Set<string>()
  const parsed = sheet.cells.map((cell) => {
    const coords = parseSpreadsheetCellAddress(cell.address)
    const displayValue = cell.formula ? cell.computed : cell.value
    if (displayValue !== null && displayValue !== undefined && String(displayValue).length > 0) {
      occupied.add(`${coords.row}:${coords.column}`)
    }
    return { ...coords, displayValue }
  })

  const widths: Record<number, number> = {}
  for (const entry of parsed) {
    if (entry.column < 0) continue
    const raw = estimateSpreadsheetCellWidth(entry.displayValue)
    const rightBlocked =
      entry.column >= sheet.columnCount - 1 || occupied.has(`${entry.row}:${entry.column + 1}`)
    const cap = rightBlocked ? SPREADSHEET_MAX_AUTO_COLUMN_WIDTH : SPREADSHEET_BANNER_COLUMN_CAP
    const bounded = Math.min(raw, cap)
    widths[entry.column] = Math.max(widths[entry.column] ?? SPREADSHEET_DEFAULT_COLUMN_WIDTH, bounded)
  }

  return Object.fromEntries(Object.entries(widths).map(([column, w]) => [Number(column), { w }]))
}
