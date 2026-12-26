import { Config } from "@/config/config"
import { expect, test } from "bun:test"
import { packContext } from "../../src/rsi/context-packing"
import { RequestBudget } from "../../src/session/request-budget"
import type { Provider } from "../../src/provider/provider"

const base = {
  config: Config.Info.parse({}),
  model: { limit: { input: 600, context: 1024, output: 128 } } as Provider.Model,
  effectiveOutputTokens: 128,
  system: "Classify evidence",
  required: "Complete records",
}

test("whole multilingual entries, escaped JSON and spare group capacity use the measured request budget", () => {
  const items = [{ text: "界".repeat(2000) }, { text: '中英 "quoted"\n😀' }, { text: "test".repeat(140) }]
  const request = {
    ...base,
    reserve: 40,
    groups: {
      evidence: { weight: 1, items },
      lessons: { weight: 9, items: [{ count: 2 }] },
    },
  }
  const packed = packContext(request)
  expect(packed.limit).toBe(432)
  expect(JSON.parse(String(packed.messages[0]!.content).split("\n")[1]!)).toEqual({
    evidence: items.slice(1),
    lessons: [{ count: 2 }],
  })
  expect(packed.totalTokensEst).toBe(
    RequestBudget.estimate({ system: [base.system], messages: packed.messages }).totalTokensEst,
  )
  expect(packed.totalTokensEst).toBeLessThanOrEqual(packed.limit)
  expect(packContext(request)).toEqual(packed)
})

test("a mandatory prefix exceeding the reserved capacity returns a domain error", () => {
  expect(() => packContext({ ...base, reserve: 500, groups: {} })).toThrow(
    expect.objectContaining({ code: "prefix_budget_exceeded" }),
  )
})
