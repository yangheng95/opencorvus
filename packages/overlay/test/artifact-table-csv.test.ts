import { expect, test } from "bun:test"
import { artifactExports, artifactTableCSV } from "../src/services/artifact-export"
import type { InteractiveArtifactPayload } from "../src/services/interactive-artifact"

const payload: Extract<InteractiveArtifactPayload, { renderer: "table@1" }> = {
  schemaVersion: "1",
  renderer: "table@1",
  title: "订单复核",
  columns: [
    { id: "id", label: "订单号", dataType: "string" },
    { id: "amount", label: "金额", dataType: "number" },
    { id: "confirmed", label: "已确认", dataType: "boolean" },
    { id: "note", label: "备注", dataType: "string" },
  ],
  rows: [
    { note: '=SUM(1,2)', confirmed: true, amount: -1.25, id: "9007199254740994" },
    { id: "9007199254740993", note: '含,逗号和"引号"\n复核', amount: null, confirmed: false },
    { id: "9007199254740995", amount: 0, confirmed: true, note: "常规记录" },
  ],
}

test("selected rows serialize declared columns and supplied order with original scalar values", () => {
  expect(artifactTableCSV(payload, [payload.rows[2]!, payload.rows[0]!])).toBe(
    '"订单号","金额","已确认","备注"\r\n' +
    '"9007199254740995","0","true","常规记录"\r\n' +
    '"9007199254740994","-1.25","true","\'=SUM(1,2)"',
  )
})

test("empty current results serialize the complete declared header", () => {
  expect(artifactTableCSV(payload, [])).toBe('"订单号","金额","已确认","备注"')
})

test("original table export serializes every published row with CSV quoting and text escaping", () => {
  const text = '"订单号","金额","已确认","备注"\r\n' +
    '"9007199254740994","-1.25","true","\'=SUM(1,2)"\r\n' +
    '"9007199254740993","","false","含,逗号和""引号""\n复核"\r\n' +
    '"9007199254740995","0","true","常规记录"'
  expect(artifactTableCSV(payload)).toBe(text)
  expect(artifactExports(payload)).toEqual([
    { filename: "订单复核.csv", mime: "text/csv;charset=utf-8", text },
  ])
})
