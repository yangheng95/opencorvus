import { expect, test } from "bun:test"
import { csvParseRows } from "d3-dsv"
import { usageCostStatus } from "../src/utils/format-usage"
import { usageModelCSV, type UsageModelCSVLabels } from "../src/services/usage-export"

const labels: UsageModelCSVLabels = {
  period: "Scope", timeZone: "Zone", start: "From", end: "Until", provider: "Source", model: "Identity",
  calls: "Requests", input: "In", output: "Out", reasoning: "Reason", cacheRead: "Read", cacheWrite: "Write",
  total: "Total", costUSD: "USD", priced: "Priced", unpriced: "Unpriced", unknown: "Unknown",
}
const headers = ["Scope", "Zone", "From", "Until", "Source", "Identity", "Requests", "In", "Out", "Reason", "Read", "Write", "Total", "USD", "Priced", "Unpriced", "Unknown"]

test("usage distinguishes a measured zero amount from unpriced and unknown coverage", () => {
  const summary = { tokens: { total: 120 }, costUSD: 0 }
  expect(usageCostStatus({ ...summary, billing: { pricedTokens: 120, unknownTokens: 0 } })).toBe("amount")
  expect(usageCostStatus({ ...summary, billing: { pricedTokens: 0, unknownTokens: 0 } })).toBe("unpriced")
  expect(usageCostStatus({ ...summary, billing: { pricedTokens: 0, unknownTokens: 120 } })).toBe("unknown")
  expect(usageCostStatus({ ...summary, billing: { pricedTokens: 45, unknownTokens: 75 } })).toBe("amount")
})

test("the accepted model report exports every exact count and cost in its original row order", () => {
  const file = usageModelCSV({
    period: "day", timeZone: "Asia/Shanghai",
    current: { start: Date.parse("2026-12-06T16:00:00Z"), end: Date.parse("2026-12-07T16:00:00Z") },
    models: [
      {
        providerID: '厂商,"甲"', modelID: "模型\nA", share: 1_235_322 / 1_235_366,
        summary: {
          calls: 3, costUSD: 0.000456123456, averageTokensPerCall: 411_774,
          tokens: { input: 1_234_567, output: 200, reasoning: 33, cacheRead: 500, cacheWrite: 22, total: 1_235_322 },
          billing: { pricedTokens: 1_000_000, unpricedTokens: 200_000, unknownTokens: 35_322, percent: 80.95054 },
        },
      },
      {
        providerID: "second", modelID: "measured-model", share: 44 / 1_235_366,
        summary: {
          calls: 1, costUSD: 0, averageTokensPerCall: 44,
          tokens: { input: 0, output: 3, reasoning: 1, cacheRead: 40, cacheWrite: 0, total: 44 },
          billing: { pricedTokens: 0, unpricedTokens: 44, unknownTokens: 0, percent: 0 },
        },
      },
    ],
  }, labels)
  expect({ filename: file.filename, mime: file.mime, encodingMarker: file.text.charCodeAt(0) }).toEqual({
    filename: "usage-models-day.csv", mime: "text/csv;charset=utf-8", encodingMarker: 0xfeff,
  })
  expect(csvParseRows(file.text.slice(1))).toEqual([
    headers,
    ["day", "Asia/Shanghai", "2026-12-06T16:00:00.000Z", "2026-12-07T16:00:00.000Z", '厂商,"甲"', "模型\nA", "3", "1234567", "200", "33", "500", "22", "1235322", "0.000456123456", "1000000", "200000", "35322"],
    ["day", "Asia/Shanghai", "2026-12-06T16:00:00.000Z", "2026-12-07T16:00:00.000Z", "second", "measured-model", "1", "0", "3", "1", "40", "0", "44", "", "0", "44", "0"],
  ])
})

test("an empty annual model report still exports the declared CSV columns", () => {
  const file = usageModelCSV({
    period: "year", timeZone: "Asia/Shanghai",
    current: { start: Date.parse("2025-12-31T16:00:00Z"), end: Date.parse("2026-12-31T16:00:00Z") }, models: [],
  }, labels)
  expect(file.filename).toBe("usage-models-year.csv")
  expect(csvParseRows(file.text.slice(1))).toEqual([headers])
})
