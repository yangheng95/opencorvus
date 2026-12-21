import { expect, test } from "bun:test"
import { peakResidentGrowth, verifyServerTranscript } from "./fixture/server-lifecycle-soak"

test("resident growth counts a rise from any earlier low, including after reclamation", () => {
  expect(peakResidentGrowth([435, 469, 412, 366])).toBe(34)
  expect(peakResidentGrowth([485, 370, 430, 475, 395])).toBe(105)
  expect(peakResidentGrowth([430, 418, 401])).toBe(0)
})

test("server retains the canonical transcript across thousands of tool result turns with large results", async () => {
  await verifyServerTranscript({ turns: 2048, calls: 1, payloadBytes: 112 * 1024 })
}, 1_800_000)
