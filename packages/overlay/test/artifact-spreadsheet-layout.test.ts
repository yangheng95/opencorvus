import { expect, test } from "bun:test"
import { parseSpreadsheetCellAddress } from "../src/services/artifact-spreadsheet-layout"

test("parseSpreadsheetCellAddress converts single and multi-letter A1 addresses into zero-based coordinates", () => {
  expect(parseSpreadsheetCellAddress("A1")).toEqual({ row: 0, column: 0 })
  expect(parseSpreadsheetCellAddress("D8")).toEqual({ row: 7, column: 3 })
  expect(parseSpreadsheetCellAddress("AA12")).toEqual({ row: 11, column: 26 })
})
