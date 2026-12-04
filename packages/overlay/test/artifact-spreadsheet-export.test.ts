import { expect, test } from "bun:test"
import { LocaleType, Univer, UniverInstanceType, type IWorkbookData } from "@univerjs/core"
import { artifactSpreadsheetExports } from "../src/services/artifact-spreadsheet-export"
import { SpreadsheetExportLimitError } from "../src/services/artifact-export"

function savedWorkbook(sheets: IWorkbookData["sheets"], sheetOrder = Object.keys(sheets)) {
  const univer = new Univer()
  try {
    const workbook = univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
      id: "native-export", name: "交接登记", appVersion: "1", locale: LocaleType.ZH_CN, sheetOrder, sheets,
    })
    return structuredClone(workbook.getSnapshot())
  } finally {
    univer.dispose()
  }
}

test("saved native rich text exports its user spaces, tabs and final paragraph with the scalar types", () => {
  const snapshot = savedWorkbook({ register: {
    id: "register", name: "登记", rowCount: 8, columnCount: 5,
    cellData: {
      0: {
        0: { v: "000123" }, 1: { v: -9.5 }, 2: { v: 0 }, 3: { v: null },
        4: { v: "earlier scalar", p: { id: "note", body: { dataStream: "首行\r末行  \r\r\n" } } },
      },
      1: {
        0: { v: "=A1+1" }, 1: { v: true }, 2: { v: false },
        3: { p: { id: "space", body: { dataStream: "  \t\u00a0\r\n" } } },
        4: { v: "single line  " },
      },
    },
  } })
  expect(artifactSpreadsheetExports("交接登记", snapshot)).toEqual([{
    filename: "交接登记 - 登记.csv", mime: "text/csv;charset=utf-8",
    text: '"000123","-9.5","0","","首行\r末行  \r"\r\n"\'=A1+1","true","false","  \t\u00a0","single line  "',
  }])
})

test("saved native formula values export their current zero and amount alongside an unevaluated formula", () => {
  const snapshot = savedWorkbook({ totals: {
    id: "totals", name: "Totals", rowCount: 8, columnCount: 4,
    cellData: { 0: {
      0: { f: "=SUM(A2:A5)", v: 0 }, 1: { f: "=SUM(B2:B5)", v: 120 },
      2: { f: "=SUM(C2:C5)" }, 3: { v: 'check "quoted", text' },
    } },
  } })
  expect(artifactSpreadsheetExports("Report", snapshot)[0]!.text)
    .toBe('"0","120","\'=SUM(C2:C5)","check ""quoted"", text"')
})

test("saved native worksheets export in their declared order with uniquely allocated CSV names", () => {
  const snapshot = savedWorkbook({
    first: { id: "first", name: "Data<raw", rowCount: 1, columnCount: 1, cellData: { 0: { 0: { v: "first" } } } },
    second: { id: "second", name: "Data>raw", rowCount: 1, columnCount: 1, cellData: { 0: { 0: { v: "second" } } } },
  }, ["second", "first"])
  expect(artifactSpreadsheetExports("Book", snapshot)).toEqual([
    { filename: "Book - Data_raw.csv", mime: "text/csv;charset=utf-8", text: '"second"' },
    { filename: "Book - Data_raw (2).csv", mime: "text/csv;charset=utf-8", text: '"first"' },
  ])
})

test("a saved empty native worksheet exports an empty CSV with its worksheet identity", () => {
  const snapshot = savedWorkbook({ empty: { id: "empty", name: "Blank", rowCount: 8, columnCount: 5, cellData: {} } })
  expect(artifactSpreadsheetExports("Book", snapshot)).toEqual([
    { filename: "Book - Blank.csv", mime: "text/csv;charset=utf-8", text: "" },
  ])
})

test("a saved native worksheet beyond export capacity returns its exact range error", () => {
  const snapshot = savedWorkbook({ wide: {
    id: "wide", name: "Wide", rowCount: 100000, columnCount: 26, cellData: { 99999: { 25: { v: "last" } } },
  } })
  expect(() => artifactSpreadsheetExports("Book", snapshot)).toThrow(new SpreadsheetExportLimitError("Wide", 100000, 26))
})
