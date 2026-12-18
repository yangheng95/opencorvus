import { expect, test } from "bun:test"
import { QualityDiversity as Q, type Elite } from "../../src/rsi/quality-diversity"
import { normalizeModelFamily } from "../../src/rsi/types"
const elite: Elite = {
  domain: "coding",
  modelFamily: "openai",
  comparisonCohort: "cohort",
  commit: "quality",
  complete: true,
  status: "activated",
  quality: 0.98,
  gain: 0.04,
  cost: 110,
  costRatio: 0.8,
  prefix: 110,
  prefixRatio: 0.93,
}
test("three distinct elites per cell and independent catalog families", () => {
  const grid = Q.archive([
    elite,
    { ...elite, commit: "cheap", quality: 0.96, cost: 60 },
    { ...elite, commit: "short", quality: 0.97, prefix: 70 },
    { ...elite, commit: "other", quality: 0.95 },
    { ...elite, commit: "claude", modelFamily: normalizeModelFamily("claude-sonnet") },
    ...["staged", "staged_l2", "rejected", "rolled_back"].map((status) => ({
      ...elite,
      status,
      commit: status,
      quality: 1,
      cost: 0,
      prefix: 0,
    })),
  ])
  expect([...grid.values()].map((entries) => entries.map((e) => e.commit))).toEqual([
    ["quality", "cheap", "short"],
    ["claude"],
  ])
  expect(Q.cell({ ...elite, costRatio: 1.05, prefixRatio: 1.03 })?.efficiency).toBe("balanced")
  expect(Q.cell({ ...elite, costRatio: 1.17 })?.efficiency).toBe("quality_first")
  expect(normalizeModelFamily("gpt-6")).toBe("openai")
  expect(() => Q.archive([elite, { ...elite, comparisonCohort: "another" }])).toThrow("comparison_cohort_required")
})
