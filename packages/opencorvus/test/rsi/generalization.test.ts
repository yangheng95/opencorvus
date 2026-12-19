import { expect, test } from "bun:test"
import { assistedCoverage, projectBenefit, generalization } from "../../src/rsi/generalization"
const rows = Array.from({ length: 50 }, (_, i) => ({
  projectID: "p" + Math.floor(i / 10),
  familyID: "f" + Math.floor(i / 10),
  occurrenceID: "occ" + i,
  bundleOID: "bundle",
  authorized: true,
  training: i < 30,
  gain: 0.125,
}))
test("five independent projects have two unseen holdouts, a paired benefit, and deduplicated occurrences", () => {
  expect(generalization([...rows, ...rows], "bundle")).toEqual({
    qualified: true,
    projectIDs: ["p0", "p1", "p2", "p3", "p4"],
    taskFamilies: ["f0", "f1", "f2", "f3", "f4"],
    holdouts: ["p3", "p4"],
    occurrences: 50,
    gain: 0.125,
    holdoutGain: 0.125,
    lower99: 0.125,
  })
  expect(generalization(rows.slice(1), "bundle")).toMatchObject({ qualified: false, occurrences: 49 })
  expect(
    generalization([...rows, ...rows.map((s, i) => ({ ...s, projectID: "p0", occurrenceID: "extra" + i }))], "bundle"),
  ).toMatchObject({ qualified: false, occurrences: 100 })
  expect(generalization(rows, "bundle", 5, new Set(["p3"]))).toMatchObject({ qualified: false, holdouts: ["p4"] })
})

test("release coverage counts independent development and holdout families", () => {
  const examples = Array.from({ length: 20 }, (_, i) => ({
    familyID: String(i),
    bucket: i < 10 ? ("hot" as const) : ("anchor_holdout" as const),
  }))
  expect(assistedCoverage(examples)).toBe("sufficient")
  expect(assistedCoverage([...examples.slice(1), examples[1]!])).toBe("insufficient_evidence")
})
test("project automation separates measured quality and efficiency from neutral results", () => {
  const members = Array.from({ length: 70 }, (_, i) => ({
    familyID: String(i),
    bucket: i < 40 ? ("hot" as const) : ("ood_holdout" as const),
    base: 3,
    candidate: 3,
    repeats: 3,
    baseCost: 100,
    candidateCost: 100,
  }))
  const families = new Set(members.map((m) => m.familyID))
  expect(
    projectBenefit(
      members.map((m) => ({ ...m, baseCost: 0, candidateCost: 0 })),
      families,
    ),
  ).toBe("insufficient")
  const efficient = members.map((m) => ({ ...m, candidateCost: 90 }))
  expect(projectBenefit(efficient, families)).toBe("efficiency")
  expect(
    projectBenefit(
      members.map((m, i) => ({ ...m, base: i >= 60 ? 0 : 3 })),
      families,
    ),
  ).toBe("quality")
  expect(projectBenefit(efficient, new Set([...families].slice(1)))).toBe("insufficient")
  const unrelated = { ...members[40]!, familyID: "other", baseCost: 10000, candidateCost: 0 }
  expect(projectBenefit([...members, unrelated], families)).toBe("insufficient")
  expect(projectBenefit([...members, unrelated], new Set([...families, "other"]))).toBe("efficiency")
})
