import { expect, test } from "bun:test"
import { BooleanNumber, CellValueType, LocaleType, Univer, UniverInstanceType, type IWorkbookData, type Workbook } from "@univerjs/core"
import { artifactSpreadsheetExports } from "../src/services/artifact-spreadsheet-export"
import { formatArtifactSpaceQuoteForChat } from "../src/services/artifact-quote"
import { SpreadsheetExportLimitError } from "../src/services/artifact-export"

function savedWorkbook(sheets: IWorkbookData["sheets"], sheetOrder = Object.keys(sheets)) {
  const univer = new Univer()
  try {
    const workbook = univer.createUnit<IWorkbookData, Workbook>(UniverInstanceType.UNIVER_SHEET, {
      id: "native-export", name: "交接登记", appVersion: "1", locale: LocaleType.ZH_CN, sheetOrder, sheets,
    })
    return structuredClone(workbook.getSnapshot())
  } finally {
    univer.dispose()
  }
}

test("a saved workbook keeps the full authored title in its native worksheet export", () => {
  const snapshot = savedWorkbook({ register: {
    id: "register", name: "登记", rowCount: 2, columnCount: 2,
    cellData: { 0: { 0: { v: "完成" }, 1: { t: CellValueType.BOOLEAN, v: BooleanNumber.TRUE } } },
  } })
  expect(artifactSpreadsheetExports("交接/六月", snapshot)).toEqual([{
    filename: "交接_六月 - 登记.csv", mime: "text/csv;charset=utf-8", text: '"完成","true"',
  }])
})

test("saved native rich text exports its user spaces, tabs and final paragraph with the scalar types", () => {
  const snapshot = savedWorkbook({ register: {
    id: "register", name: "登记", rowCount: 8, columnCount: 5,
    cellData: {
      0: {
        0: { v: "000123" }, 1: { v: -9.5 }, 2: { v: 0 }, 3: { v: null },
        4: { v: "earlier scalar", p: { documentStyle: {}, id: "note", body: { dataStream: "首行\r末行  \r\r\n" } } },
      },
      1: {
        0: { v: "=A1+1" }, 1: { v: true }, 2: { v: false },
        3: { p: { documentStyle: {}, id: "space", body: { dataStream: "  \t\u00a0\r\n" } } },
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

test("saved native Boolean numbers export logical values alongside their distinct numeric and text cells", () => {
  const snapshot = savedWorkbook({ flags: {
    id: "flags", name: "Flags", rowCount: 3, columnCount: 5,
    cellData: {
      0: {
        0: { v: "Reviewed" },
        1: { t: CellValueType.BOOLEAN, v: BooleanNumber.TRUE },
        2: { t: CellValueType.BOOLEAN, v: BooleanNumber.FALSE },
        3: { t: CellValueType.NUMBER, v: 1 }, 4: { t: CellValueType.NUMBER, v: 0 },
      },
      1: {
        0: { t: CellValueType.BOOLEAN, f: "=TRUE()", v: BooleanNumber.TRUE },
        1: { t: CellValueType.BOOLEAN, f: "=FALSE()", v: BooleanNumber.FALSE },
        2: { t: CellValueType.STRING, v: "TRUE" }, 3: { t: CellValueType.STRING, v: "fAlSe" },
        4: { t: CellValueType.STRING, v: "001" },
      },
      2: {
        0: { t: CellValueType.BOOLEAN, v: true }, 1: { t: CellValueType.BOOLEAN, v: false },
        2: { t: CellValueType.BOOLEAN, v: 1, p: { documentStyle: {}, id: "literal", body: { dataStream: "TRUE text  \r\n" } } },
        3: { v: null }, 4: { v: -1, t: CellValueType.NUMBER },
      },
    },
  } })
  expect(artifactSpreadsheetExports("Book", snapshot)[0]!.text).toBe(
    '"Reviewed","true","false","1","0"\r\n' +
    '"true","false","TRUE","fAlSe","001"\r\n' +
    '"true","false","TRUE text  ","","-1"',
  )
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

test("a workbook quote carries the published identity and the current values of every worksheet in order", () => {
  const snapshot = savedWorkbook({
    night: { id: "night", name: "夜场", rowCount: 1, columnCount: 1, cellData: { 0: { 0: { v: -4 } } } },
    day: {
      id: "day", name: "日场", rowCount: 1, columnCount: 3,
      cellData: { 0: { 0: { v: 8 }, 1: { v: 6 }, 2: { f: "=A1-B1", v: 2 } } },
    },
  }, ["day", "night"])
  const quote = formatArtifactSpaceQuoteForChat({
    item: {
      title: "白鹭",
      locator: { kind: "interactive", sessionID: "ses_1", messageID: "msg_1", artifactID: "art_1", renderer: "spreadsheet@1" },
      sourceKind: "interactive",
      sourceDownload: null,
    },
    workbook: { label: "本地值", sheets: artifactSpreadsheetExports("白鹭", snapshot) },
  })
  expect(quote).toBe([
    "`白鹭` [art_1] (本地值)",
    '`白鹭 - 日场.csv`\n```plaintext\n"8","6","2"\n```',
    '`白鹭 - 夜场.csv`\n```plaintext\n"-4"\n```',
  ].join("\n\n"))
})

test("a delivered Office workbook stages its editable source from a PDF preview", () => {
  const quote = formatArtifactSpaceQuoteForChat({
    item: {
      title: "装箱工作簿",
      sourceKind: "work_office",
      locator: { kind: "interactive", sessionID: "ses_pack", messageID: "msg_pack", artifactID: "art_pack", renderer: "file-preview@1" },
      sourceDownload: {
        kind: "attachment", url: "/attachment/prj_pack/original.xlsx", filename: "复算表.xlsx",
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    },
    published: {
      schemaVersion: "1", title: "装箱工作簿", renderer: "file-preview@1", kind: "pdf",
      source: {
        url: "/attachment/prj_pack/preview.pdf", filename: "复算表-preview.pdf",
        mime: "application/pdf", sha: "a".repeat(64), size: 1024,
      },
    },
  })
  expect(quote).toEqual({ url: "/attachment/prj_pack/original.xlsx", filename: "复算表.xlsx" })
})

test("quoting same-named session workbooks retains the original file for each message", () => {
  const filename = "值班表 80.xlsx"
  const quote = (messageID: string, url: string) => formatArtifactSpaceQuoteForChat({
    item: {
      title: "最新排班记录",
      sourceKind: "session_file",
      sourceDownload: null,
      locator: { kind: "session_file", sessionID: "ses_roster", messageID, url, filename, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    },
  })
  const draft = "/attachment/prj_roster/draft.xlsx"
  const final = "/attachment/prj_roster/final.xlsx"
  expect([quote("msg_final", final), quote("msg_draft", draft)]).toEqual([
    { url: final, filename },
    { url: draft, filename },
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
