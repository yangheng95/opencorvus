import { expect, test } from "bun:test"
import { assistedCoverage, projectBenefit, generalization } from "../../src/rsi/generalization"
import { skillBenefitVerdict } from "../../src/rsi/project-skill-benefit"
import { readProjectMemorySlice } from "../../src/session/project-memory-range"
import { releaseRequirements } from "../../src/rsi/operator-policy"
import { KernelLimits } from "../../src/rsi/kernel-limits"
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

test("memory comparison uses only the admitted slice and preserves a recorded empty window", () => {
  const text = "截止时间 🕟"
  const prefix = {
    system0: "A" + text + "B",
    project_memory_range: { version: 1, start: 1, length: text.length, key: "window" },
  }
  expect(readProjectMemorySlice(prefix, "window")).toBe(text)
  prefix.project_memory_range.length = 0
  expect(readProjectMemorySlice(prefix)).toBeNull()
})

test("a project skill must earn its overhead against the same memory even for assisted release", () => {
  const n = releaseRequirements.assistedPerGroup
  const repeats = KernelLimits.regularRepeats
  const usage = {
    calls: 10, attempts: repeats, successes: repeats as number, uncachedInput: 100, cacheRead: 900,
    cacheWrite: 0, output: 100, elapsedMs: 500, micro: 0,
  }
  const members = Array.from({ length: 2 * n }, (_, i) => ({
    familyID: String(i), bucket: i < n ? "hot" as const : "anchor_holdout" as const, repeats,
    base: { ...usage }, candidate: { ...usage },
  }))
  const verdict = () => skillBenefitVerdict(members, members, "matched", "assisted")
  expect(verdict()).toBe("insufficient")
  for (const m of members) m.candidate.uncachedInput = 80
  expect(verdict()).toBe("efficiency")
  expect(skillBenefitVerdict(members, members, "matched", "automatic")).toBe("insufficient")
  const extra = { ...members[0]!, familyID: "unrelated", candidate: { ...usage, calls: 15 } }
  expect(skillBenefitVerdict(members, [...members, extra], "matched", "assisted")).toBe("insufficient")
  extra.candidate = { ...usage, uncachedInput: usage.uncachedInput + members.length * 10 }
  expect(skillBenefitVerdict(members, [...members, extra], "matched", "assisted")).toBe("insufficient")
  for (const m of members) m.candidate.output = 150
  expect(verdict()).toBe("insufficient")
  for (const m of members) {
    m.candidate = { ...usage }
    if (m.bucket === "anchor_holdout") m.base.successes = 0
  }
  expect(verdict()).toBe("quality")
  members.at(-1)!.candidate.successes = 1
  expect(verdict()).toBe("insufficient")
})

test("priced plans compare the full charge per success including repeated attempts", () => {
  const repeats = KernelLimits.regularRepeats
  const usage = {
    calls: 10, attempts: repeats, successes: repeats, uncachedInput: 100, cacheRead: 900,
    cacheWrite: 0, output: 100, elapsedMs: 500, micro: 100,
  }
  const { automaticDevelopment, automaticHoldout } = releaseRequirements
  const members = Array.from({ length: automaticDevelopment + automaticHoldout }, (_, i) => ({
    familyID: String(i), bucket: i < automaticDevelopment ? "hot" as const : "anchor_holdout" as const, repeats,
    base: { ...usage }, candidate: { ...usage, micro: 90 },
  }))
  expect(skillBenefitVerdict(members, members, "paid", "automatic")).toBe("efficiency")
  const retried = members.at(-1)!.candidate
  retried.attempts++
  retried.micro += 5
  expect(skillBenefitVerdict(members, members, "paid", "automatic")).toBe("insufficient")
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
