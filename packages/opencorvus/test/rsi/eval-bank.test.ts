import { gradeRubric } from "../../src/rsi/verifiers/rubric"
import { test, expect } from "bun:test"
import { EvalBank } from "../../src/rsi/eval-bank"
import { Database } from "../../src/storage/db"
test("exposed family stays in development", () => {
  Database.immediateTransaction((db) => {
    const id = crypto.randomUUID()
    expect(EvalBank.assign(db, id, "hot").bucket).toBe("hot")
    expect(() => EvalBank.assign(db, id, "anchor_holdout")).toThrow("holdout_family_exposed")
  })
})
test("a workspace verifier must prove distinct failure and success", () => {
  expect(() =>
    EvalBank.validate({
      kind: "workspace",
      checkerID: "artifact-content",
      checkerRevision: "1",
      expectedArtifactRefs: ["output"],
      failureRef: "a",
      successRef: "a",
    }),
  ).toThrow("invalid_oracle")
})

test("rubric citations resolve against the particular replay and its registered criteria", () => {
  const spec = {
    kind: "multi_turn_rubric" as const,
    rubricID: "draft",
    requiredEvidence: ["original"],
    dimensions: ["revision"],
    minScore: 0.8,
  }
  const verdict = JSON.stringify({
    decision: "pass",
    dimensions: [{ criterionID: "revision", score: 1, evidenceRefs: ["p1", "p2"] }],
  })
  for (const id of ["base", "candidate"]) {
    const refs = new Map([
      ["p1", "user-" + id],
      ["p2", "answer-" + id],
    ])
    const result = gradeRubric(verdict, spec, ["p2"], refs)
    expect(result.dimensions[0]?.evidenceRefs).toEqual(["user-" + id, "answer-" + id])
    expect(result.pass).toBe(true)
  }
  expect(() => gradeRubric(verdict, spec, ["p2"], new Map([["p1", "request"]]))).toThrow("rubric_unbound_evidence")
  expect(() => gradeRubric("{}", spec, ["p2"], new Map())).toThrow("rubric_invalid_response")
})
