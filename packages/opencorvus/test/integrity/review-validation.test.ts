/**
 * The integrity check-graph audit decides whether a submitted review is
 * structurally complete: whether it registered check items at all, whether its
 * rows cite check IDs that exist, whether a `pass` was recorded over failed
 * checks, and whether the selected requirement facts were actually covered.
 *
 * Until now nothing asserted any of it directly. The functions lived unexported
 * inside `team-agent.ts`, so the only way to observe a wrong verdict was to run
 * a whole integrity sub-agent session end to end — the same shape the memory
 * ranking math was in before it was pulled out and tested.
 */
import type { Tool } from "ai"
import type z from "zod"
import { describe, expect, test } from "bun:test"
import {
  integrityCheckGraphIssues,
  integrityRequirementCoverageIssues,
  normalizeIntegrityReview,
  unknownIntegrityCheckIDIssues,
  unknownIntegrityRepairFindingIDIssues,
  unsupportedIntegrityEvidenceIssues,
} from "../../src/integrity/review-validation"
import { createSingleSessionIntegrityToolKit, emptyConsensusCollector } from "../../src/integrity/team-agent"
import {
  IntegrityCheckItemSchema,
  IntegrityFindingSchema,
  IntegrityRequiredRepairSchema,
  IntegrityReviewSchema,
  type IntegrityReview,
} from "../../src/integrity/team-schema"
import type { ParsedRequirement } from "../../src/requirements/types"

function review(overrides: Partial<z.input<typeof IntegrityReviewSchema>> = {}): IntegrityReview {
  return IntegrityReviewSchema.parse({ fact_check_items: [], ...overrides })
}

function checkItem(overrides: Partial<z.input<typeof IntegrityCheckItemSchema>> = {}) {
  return IntegrityCheckItemSchema.parse({
    id: "chk-1",
    category: "requirement",
    target: "REQ-1",
    question: "Does the delivery preserve the requested behavior?",
    status: "passed",
    expected: "The route returns the persisted row.",
    observed: "The route returned the persisted row.",
    evidence: ["ev-1"],
    requirementIDs: ["REQ-1"],
    specIDs: [],
    targetIDs: [],
    userRequestQuotes: [],
    ...overrides,
  })
}

function requirement(id: string): ParsedRequirement {
  return {
    id,
    type: "explicit",
    description: `${id} description`,
    acceptance: `${id} acceptance`,
    non_goals: "Other requirements",
    evidence_refs: [],
  }
}

describe("integrity check ID references", () => {
  const known = new Set(["chk-1", "chk-2"])

  test("treats an empty checkID list as its own defect, not as vacuously valid", () => {
    expect(unknownIntegrityCheckIDIssues(known, "finding", "f-1", [])).toEqual([
      'finding "f-1" has no checkIDs; register a check item and reference it.',
    ])
  })

  test("names every unregistered checkID it was handed", () => {
    const issues = unknownIntegrityCheckIDIssues(known, "finding", "f-1", ["chk-1", "chk-9", "chk-8"])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("chk-9")
    expect(issues[0]).toContain("chk-8")
  })

  test("reports the precise unresolved subset of a mixed citation", () => {
    expect(unknownIntegrityCheckIDIssues(known, "finding", "f-1", ["chk-1", "chk-2", "chk-3"])).toEqual([
      `finding "f-1" references unknown checkIDs: chk-3.`,
    ])
  })
})

describe("integrity check graph audit", () => {
  test("stops at the first structural gap: a review with no registered check items", () => {
    const issues = integrityCheckGraphIssues(review())
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("no registered checkItems")
  })

  test("reports an active requirement that no check item claims", () => {
    const issues = integrityCheckGraphIssues(review({ checkItems: [checkItem()] }), [
      requirement("REQ-1"),
      requirement("REQ-2"),
    ])
    expect(issues).toEqual([
      "integrity review has no registered coverageAudit rows; the coverage facts are incomplete.",
      "active requirement REQ-2 has no registered integrity check item.",
      'checkItem "chk-1" has no reviewer evidence, drilldown, or coverage support row.',
    ])
  })

  test("refuses a pass recorded over a failed check item", () => {
    const issues = integrityCheckGraphIssues(
      review({ verdict: "pass", checkItems: [checkItem({ id: "chk-1", status: "failed" })] }),
    )
    expect(
      issues.some((issue) => issue.includes("pass judgment was recorded with failed/inconclusive checkItems")),
    ).toBe(true)
  })

  test("accepts the same failed check item when the verdict is not a pass", () => {
    const issues = integrityCheckGraphIssues(
      review({ verdict: "needs_correction", checkItems: [checkItem({ id: "chk-1", status: "failed" })] }),
    )
    expect(issues).toContain(
      "integrity review has no registered coverageAudit rows; the coverage facts are incomplete.",
    )
  })
})

describe("integrity evidence support", () => {
  test("flags a check item that no reviewer row supports", () => {
    const issues = unsupportedIntegrityEvidenceIssues(review({ checkItems: [checkItem()] }))
    expect(issues).toEqual(['checkItem "chk-1" has no reviewer evidence, drilldown, or coverage support row.'])
  })
})

describe("integrity requirement coverage", () => {
  test("deduplicates repeated persisted requirements in the repair instruction", () => {
    expect(integrityRequirementCoverageIssues(review(), [requirement("REQ-1"), requirement("REQ-1")])).toEqual([
      "REQ-1 missing from reviewer coverage rows, findings, and requiredRepairs; the selected persisted requirement facts are incomplete.",
    ])
  })

  test("names the requirements that no coverage row, finding, or repair touched", () => {
    const issues = integrityRequirementCoverageIssues(review(), [requirement("REQ-1"), requirement("REQ-2")])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("REQ-1")
    expect(issues[0]).toContain("REQ-2")
  })

  test("counts a requirement as touched when a finding carries it", () => {
    const touched = review({
      checkItems: [checkItem()],
      findings: [
        {
          id: "f-1",
          checkIDs: ["chk-1"],
          severity: "advisory",
          verdictImpact: "needs_correction",
          canonicalSymptom: "REQ-1 is not met",
          title: "REQ-1 regression",
          description: "The route drops the persisted row.",
          evidence: ["ev-1"],
          targetIDs: [],
          requirementIDs: ["REQ-1"],
          specIDs: [],
          userRequestQuotes: [],
          filePaths: [],
          affectedSymbols: [],
          repair: "Restore the persisted row on the route response.",
          verify: ["Re-run the route contract test."],
          sourceFindingIDs: [],
          priorReviewRefs: [],
          reviewers: ["reviewer-1"],
          consensus: "agreed",
        },
      ],
    })
    expect(integrityRequirementCoverageIssues(touched, [requirement("REQ-1"), requirement("REQ-2")])).toEqual([
      "REQ-2 missing from reviewer coverage rows, findings, and requiredRepairs; the selected persisted requirement facts are incomplete.",
    ])
  })

  test("register_integrity_required_repair validates current finding IDs at tool time before settlement", async () => {
    const collector = emptyConsensusCollector()
    const kit = await createSingleSessionIntegrityToolKit({ agentID: "system-integrity-reviewer", collector })
    async function execute(id: string, schema: z.ZodType, input: unknown) {
      const tool: Tool | undefined = await kit.materializeExact(id)
      if (!tool?.execute || tool.inputSchema !== schema) throw new Error("Unexpected integrity tool contract for " + id)
      return tool.execute(schema.parse(input), { toolCallId: id, messages: [], context: {} })
    }

    await execute("register_integrity_check_item", IntegrityCheckItemSchema, {
      id: "chk-release",
      reviewerID: "release-correspondence",
      category: "integration",
      target: "Final build",
      question: "Is final release verified?",
      expected: "Six inspected final PNGs exist.",
      observed: "Final PNGs are missing.",
      status: "failed",
      evidence: ["Final screenshots are missing."],
      targetIDs: [],
      requirementIDs: ["REQ-1"],
      specIDs: [],
      userRequestQuotes: [],
    })
    await execute("register_integrity_finding", IntegrityFindingSchema, {
      id: "corrected-release-proof-missing",
      checkIDs: ["chk-release"],
      severity: "blocking",
      verdictImpact: "needs_correction",
      canonicalSymptom: "Missing final release captures",
      title: "Missing final captures",
      description: "Final screenshots are missing.",
      evidence: ["Final screenshots are missing."],
      targetIDs: [],
      requirementIDs: ["REQ-1"],
      specIDs: [],
      userRequestQuotes: [],
      filePaths: ["dist/index.html"],
      affectedSymbols: [],
      repair: "Capture and publish final screenshots.",
      verify: ["Inspect all final PNGs."],
      sourceFindingIDs: ["prior-visual-finding"],
      priorReviewRefs: ["art_prior@1"],
      reviewers: ["release-correspondence"],
      consensus: "agreed",
    })

    const repairBase = {
      id: "repair-release-proof",
      checkIDs: ["chk-release"],
      severity: "blocking" as const,
      title: "Capture final screenshots",
      canonicalSymptom: "Missing final release captures",
      description: "Final screenshots must match the rebuilt bundle.",
      evidence: ["Final screenshots are missing."],
      targetIDs: [],
      requirementIDs: ["REQ-1"],
      specIDs: [],
      filePaths: ["dist/index.html"],
      affectedSymbols: [],
      repair: "Run final visible Chrome verification and publish captures.",
      verify: ["Inspect all final PNGs."],
      priorReviewRefs: ["art_prior@1"],
    }
    const invalidOutcome = await execute("register_integrity_required_repair", IntegrityRequiredRepairSchema, {
      ...repairBase,
      sourceFindingIDs: ["corrected-release-proof-missing", "prior-visual-finding"],
    })
    expect(String(invalidOutcome)).toContain("Error:")
    expect(String(invalidOutcome)).toContain("prior-visual-finding")
    expect(
      unknownIntegrityRepairFindingIDIssues(new Set(["corrected-release-proof-missing"]), "repair-release-proof", [
        "corrected-release-proof-missing",
        "prior-visual-finding",
      ]),
    ).toHaveLength(1)

    const validOutcome = await execute("register_integrity_required_repair", IntegrityRequiredRepairSchema, {
      ...repairBase,
      sourceFindingIDs: ["corrected-release-proof-missing"],
    })
    expect(String(validOutcome)).toContain('OK: integrity requiredRepair "repair-release-proof" registered')
    expect(collector.requiredRepairs).toHaveLength(1)
    const normalized = normalizeIntegrityReview(
      review({
        checkItems: collector.checkItems,
        findings: collector.findings,
        requiredRepairs: collector.requiredRepairs,
      }),
    )
    expect(normalized.requiredRepairs[0]?.fingerprint).toMatch(/^if_[a-f0-9]{16}$/)
  })
})
