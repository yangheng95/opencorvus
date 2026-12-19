import { expect, test } from "bun:test"
import { documentName, pdfSelection, selectionPages, sheetRange, spreadsheetSelection } from "../src/utils/document-selection"

test("converts the actual pages to one-based coordinates and requires continuous PDF text", () => {
  expect(selectionPages([0, 2, 2, 4])).toEqual([1, 3, 5])
  const pages = [{ page: 2, text: "A" }, { page: 3, text: "B" }]
  expect(pdfSelection("report.pdf", pages)).toEqual({ kind: "pdf", name: "report.pdf", pages })
  expect(() => pdfSelection("report.pdf", [pages[0], { page: 4, text: "C" }])).toThrow("incomplete-pages")
})

test("identifies private files by display basename and opaque attachments by a blank display identity", () => {
  expect(documentName("C:\\work\\draft.md")).toBe("draft.md")
  expect(documentName("/home/me/a.pdf")).toBe("a.pdf")
  expect(documentName("/attachment/project/opaque.png")).toBe("")
  expect(documentName("attachment://project/name")).toBe("")
})

test("workbook areas retain their shape and actual addressed values", () => {
  const activeCell = { row: 1, col: 27 }
  const range = spreadsheetSelection("report.xlsx", {
    sheetName: "Q1", truncated: true,
    selection: { areas: [{ kind: "cells", left: 27, right: 29, top: 1, bottom: 1 }, { kind: "rows", firstRow: 4, lastRow: 6 },
      { kind: "columns", firstColumn: 30, lastColumn: 30 }], activeAreaIndex: 0, activeCell, extensionAnchor: activeCell },
    cells: [
      { address: activeCell, formula: "SUM(A1)", value: 0, valueType: "number", displayText: "0.00" },
      { address: { row: 1, col: 28 }, value: false, valueType: "bool", displayText: "FALSE" },
      { address: { row: 1, col: 29 }, value: null, valueType: "empty", displayText: "" },
    ],
  })
  expect(range.range).toBe("AA1:AC1,4:6,AD:AD")
  expect(range.cells.map(cell => [cell.address, cell.value])).toEqual([["AA1", 0], ["AB1", false], ["AC1", null]])
  expect(range.cells[0].formula).toBe("=SUM(A1)")
  expect(range.truncated).toBe(true)
  expect(sheetRange([{ kind: "sheet" }])).toBe("A1:XFD1048576")
  expect(sheetRange([{ kind: "cells", top: 1, bottom: 1, left: 26, right: 26 }])).toBe("Z1")
})
