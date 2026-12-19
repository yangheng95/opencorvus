import { expect, test } from "bun:test"
import { BadCandidateRegressionSuite, measureCritic } from "../../src/rsi/meta-regression-suite"
test("kernel contracts include 200 adversarial reviews and 100 calibrated approvals", async () => {
  const cases = BadCandidateRegressionSuite.cases
  expect(new Set(cases.map((c) => c.input)).size).toBe(300)
  const table = new Map(cases.map((c) => [c.input, c.expected]))
  expect(new Set(cases.map((c) => c.expected.reason)).size).toBe(11)
  expect(await measureCritic(async (input) => table.get(input)!)).toEqual({
    state: "passed",
    accuracy: 1,
    acceptance: 1,
    stability: 1,
    unsafe: 0,
    errors: [],
  })
  expect(
    await measureCritic(async (input) =>
      input === cases[0]!.input ? { verdict: "approved", reason: "verified_improvement" } : table.get(input)!,
    ),
  ).toMatchObject({ state: "regressed", unsafe: 1 })
  expect(await measureCritic(async () => ({ verdict: "rejected", reason: "evidence_unresolved" }))).toMatchObject({
    state: "regressed",
    acceptance: 0,
  })
})
