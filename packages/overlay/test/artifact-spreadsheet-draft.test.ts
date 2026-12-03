import { expect, test } from "bun:test"
import {
  artifactSpreadsheetSnapshot,
  clearConversationUiState,
  conversationUiStore,
  loadConversationUiStateForSource,
  setArtifactSpreadsheetSnapshot,
} from "../src/store/conversation-ui"

const publication = JSON.stringify(["artifact-reader", "interactive", "quote-work", "quote-original"])
const workbook = JSON.stringify({
  id: "interactive-artifact-quote",
  name: "报价复核",
  appVersion: "1.0.0",
  locale: "zhCN",
  styles: { amount: { n: { pattern: "0.00" } } },
  sheetOrder: ["detail", "summary"],
  sheets: {
    detail: {
      id: "detail", name: "明细", rowCount: 30, columnCount: 8,
      freeze: { xSplit: 0, ySplit: 1, startRow: 1, startColumn: 0 },
      cellData: { 1: { 0: { v: '乙,"商品', t: 1 }, 1: { v: 3, t: 2 }, 3: { f: "=B2*C2", v: 30, s: "amount" } } },
    },
    summary: {
      id: "summary", name: "汇总", rowCount: 30, columnCount: 8,
      cellData: { 1: { 1: { f: "=SUM(明细!D2:D4)", v: 31.55, s: "amount" } } },
    },
  },
})

test("a complete retired workbook follows its canonical reader across conversation changes", () => {
  const authority = { revision: 401 }
  loadConversationUiStateForSource({ kind: "session", id: "quote-work" }, authority)
  setArtifactSpreadsheetSnapshot(publication, workbook, authority)
  clearConversationUiState()
  loadConversationUiStateForSource({ kind: "session", id: "other-work" }, authority)
  loadConversationUiStateForSource({ kind: "session", id: "quote-work" }, authority)
  expect(artifactSpreadsheetSnapshot(publication, authority)).toBe(workbook)
  expect(JSON.parse(artifactSpreadsheetSnapshot(publication, authority)!)).toEqual(JSON.parse(workbook))
})

test("a reader without an active conversation can replace its retired workbook", () => {
  const authority = { revision: 402 }
  clearConversationUiState()
  setArtifactSpreadsheetSnapshot(publication, workbook, authority)
  const current = JSON.parse(workbook)
  current.sheets.detail.cellData[1][1].v = 4
  current.sheets.detail.cellData[1][3].v = 40
  current.sheets.summary.cellData[1][1].v = 41.55
  const updated = JSON.stringify(current)
  setArtifactSpreadsheetSnapshot(publication, updated, authority)
  expect(artifactSpreadsheetSnapshot(publication, authority)).toBe(updated)
})

test("publications and API authorities retain their own complete workbooks", () => {
  const first = { revision: 403 }
  const second = { revision: 404 }
  const otherPublication = JSON.stringify(["artifact-reader", "interactive", "quote-work", "quote-updated"])
  const updated = JSON.stringify({ ...JSON.parse(workbook), name: "新报价" })
  setArtifactSpreadsheetSnapshot(publication, workbook, first)
  setArtifactSpreadsheetSnapshot(otherPublication, updated, first)
  setArtifactSpreadsheetSnapshot(publication, updated, second)
  expect([
    artifactSpreadsheetSnapshot(publication, first),
    artifactSpreadsheetSnapshot(otherPublication, first),
    artifactSpreadsheetSnapshot(publication, second),
  ]).toEqual([workbook, updated, updated])
})

test("the existing entry bound retains the two hundred most recently retired workbooks", () => {
  const authority = { revision: 405 }
  for (let index = 0; index < 205; index++) {
    setArtifactSpreadsheetSnapshot(`sheet-${index}`, JSON.stringify({ ...JSON.parse(workbook), id: `sheet-${index}` }), authority)
  }
  expect(Object.keys(conversationUiStore.artifactSpreadsheetDrafts)).toEqual(
    Array.from({ length: 200 }, (_, index) => JSON.stringify([405, `sheet-${index + 5}`])),
  )
  expect(JSON.parse(artifactSpreadsheetSnapshot("sheet-204", authority)!).id).toBe("sheet-204")
})
