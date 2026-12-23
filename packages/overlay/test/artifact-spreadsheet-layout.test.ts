import { expect, test } from "bun:test"
import {
  SPREADSHEET_BANNER_COLUMN_CAP,
  SPREADSHEET_DEFAULT_COLUMN_WIDTH,
  SPREADSHEET_MAX_AUTO_COLUMN_WIDTH,
  computeSpreadsheetInitialColumnData,
  estimateSpreadsheetCellWidth,
  parseSpreadsheetCellAddress,
} from "../src/services/artifact-spreadsheet-layout"

test("parseSpreadsheetCellAddress converts single and multi-letter A1 addresses into zero-based coordinates", () => {
  expect(parseSpreadsheetCellAddress("A1")).toEqual({ row: 0, column: 0 })
  expect(parseSpreadsheetCellAddress("D8")).toEqual({ row: 7, column: 3 })
  expect(parseSpreadsheetCellAddress("AA12")).toEqual({ row: 11, column: 26 })
})

test("computeSpreadsheetInitialColumnData widens populated label columns while keeping numeric columns compact and capping banner overflow", () => {
  const columns = computeSpreadsheetInitialColumnData({
    columnCount: 4,
    cells: [
      { address: "A1", value: "Item" },
      { address: "B1", value: "Q1" },
      { address: "C1", value: "Q2" },
      { address: "D1", value: "Total" },
      { address: "A2", value: "Synthetic — Engineering" },
      { address: "B2", value: 12000 },
      { address: "C2", value: 13000 },
      { address: "D2", formula: "=SUM(B2:C2)", computed: 25000 },
      // Standalone footnote in A8 with empty B8 should not force column A to max width
      { address: "A8", value: "SYNTHETIC: illustrative budget only; not actual financial data." },
    ],
  })

  expect(columns[0]!.w).toBe(estimateSpreadsheetCellWidth("Synthetic — Engineering"))
  expect(columns[0]!.w).toBeGreaterThan(SPREADSHEET_BANNER_COLUMN_CAP)
  expect(columns[0]!.w).toBeLessThan(SPREADSHEET_MAX_AUTO_COLUMN_WIDTH)
  expect(columns[1]!.w).toBe(SPREADSHEET_DEFAULT_COLUMN_WIDTH)
  expect(columns[2]!.w).toBe(SPREADSHEET_DEFAULT_COLUMN_WIDTH)
  expect(columns[3]!.w).toBe(SPREADSHEET_DEFAULT_COLUMN_WIDTH)
})

test("computeSpreadsheetInitialColumnData accounts for wide CJK glyphs and respects max cap on trailing columns", () => {
  const columns = computeSpreadsheetInitialColumnData({
    columnCount: 2,
    cells: [
      { address: "A1", value: "合成预算项目说明" },
      { address: "B1", value: "A very long explanatory note placed in the final column of the sheet that exceeds the auto width ceiling" },
    ],
  })

  expect(columns[0]!.w).toBe(8 * 14 + 28)
  expect(columns[1]!.w).toBe(SPREADSHEET_MAX_AUTO_COLUMN_WIDTH)
})
