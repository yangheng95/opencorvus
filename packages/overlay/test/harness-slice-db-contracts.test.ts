import { describe, expect, test } from "bun:test"
import { matchesMarketFeedbackPackage } from "../src/components/settings/market-model"
import { selectNextLocalEnvironmentVariableFocus } from "../src/components/project-runtime/environment"

describe("Round 23 Slice DB pure logic contracts", () => {
  test("DB-03: matchesMarketFeedbackPackage isolates preview feedback by namespace, id, and scope", () => {
    const squadA = { namespace: "official", id: "code-review-squad" }
    const squadB = { namespace: "official", id: "data-ops-squad" }
    const receiptA = { namespace: "official", id: "code-review-squad", scope: "global" as const }

    expect(matchesMarketFeedbackPackage(receiptA, squadA, "global")).toBe(true)
    expect(matchesMarketFeedbackPackage(receiptA, squadB, "global")).toBe(false)
    expect(matchesMarketFeedbackPackage(receiptA, squadA, "project")).toBe(false)
    expect(matchesMarketFeedbackPackage(undefined, squadA, "global")).toBe(false)
    expect(matchesMarketFeedbackPackage(receiptA, null, "global")).toBe(false)
  })

  test("DB-04: selectNextLocalEnvironmentVariableFocus picks next surviving row, then previous row, then add control", () => {
    const threeRows = [{ id: 10 }, { id: 20 }, { id: 30 }]

    expect(selectNextLocalEnvironmentVariableFocus(threeRows, 10)).toEqual({ kind: "row", id: 20 })
    expect(selectNextLocalEnvironmentVariableFocus(threeRows, 20)).toEqual({ kind: "row", id: 30 })
    expect(selectNextLocalEnvironmentVariableFocus(threeRows, 30)).toEqual({ kind: "row", id: 20 })
    expect(selectNextLocalEnvironmentVariableFocus([{ id: 99 }], 99)).toEqual({ kind: "add" })
    expect(selectNextLocalEnvironmentVariableFocus(threeRows, 404)).toEqual({ kind: "add" })
  })
})
