import { gradeRubric } from "../../src/rsi/verifiers/rubric"
import { test, expect } from "bun:test"
import { EvalBank, type VerifierSpec } from "../../src/rsi/eval-bank"
import { Database } from "../../src/storage/db"
import { verifyWorkspace } from "../../src/rsi/verifiers/workspace"
import { domainError } from "../../src/rsi/types"
import { memoryDirectory } from "../fixture/memory"
import path from "node:path"
import fs from "node:fs/promises"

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
      expectedArtifactRefs: [JSON.stringify({ path: "output", content: "ready" })],
      failureRef: "a",
      successRef: "a",
    }),
  ).toThrow("invalid_oracle")
})

test("workspace registration and replay agree on malformed artifact errors", async () => {
  await using project = await memoryDirectory()
  const spec = {
    kind: "workspace", checkerID: "artifact-content", checkerRevision: "1",
    failureRef: "before", successRef: "after",
  } as const
  for (const ref of [
    "{",
    "null",
    JSON.stringify({ path: "answer", format: "yaml", content: "ready" }),
    JSON.stringify({ path: "answer", format: "text", content: 2 }),
    JSON.stringify({ path: "../answer", content: "ready" }),
    JSON.stringify({ path: "data//answer", content: "ready" }),
    JSON.stringify({ path: "data\\\\answer", content: "ready" }),
    JSON.stringify({ path: "C:answer", content: "ready" }),
    JSON.stringify({ path: path.join(project.path, "answer"), content: "ready" }),
  ]) {
    const verifier = { ...spec, expectedArtifactRefs: [ref] }
    const failure = await verifyWorkspace(project.path, verifier).catch(domainError)
    expect(failure).toMatchObject({ code: "invalid_oracle", status: 422 })
    expect(() => EvalBank.validate(verifier)).toThrow("invalid_oracle")
  }
})

test("workspace replay compares text exactly and checks structured data independently of key order", async () => {
  await using project = await memoryDirectory()
  await fs.writeFile(path.join(project.path, "note.txt"), "ready\n")
  await fs.writeFile(path.join(project.path, "summary.json"), '{"b":2,"a":1}')
  const verifier: VerifierSpec = {
    kind: "workspace", checkerID: "artifact-content", checkerRevision: "1",
    failureRef: "before", successRef: "after",
    expectedArtifactRefs: [
      JSON.stringify({ path: "note.txt", format: "text", content: "ready\n" }),
      JSON.stringify({ path: "summary.json", format: "json", content: { a: 1, b: 2 } }),
    ],
  }
  EvalBank.validate(verifier)
  expect(await verifyWorkspace(project.path, verifier)).toMatchObject({ pass: true })
  await fs.writeFile(path.join(project.path, "summary.json"), "{")
  expect((await verifyWorkspace(project.path, verifier)).checks).toEqual([
    { path: "note.txt", pass: true }, { path: "summary.json", pass: false },
  ])
})

test("first delivery preserves the per-file verdict before feedback corrects the workspace", async () => {
  await using project = await memoryDirectory()
  const spec: VerifierSpec = {
    kind: "workspace", checkerID: "artifact-content", checkerRevision: "1",
    failureRef: "before", successRef: "after",
    expectedArtifactRefs: [
      JSON.stringify({ path: "handoff", content: "night" }),
      JSON.stringify({ path: "audit", content: "all" }),
    ],
  }
  await fs.writeFile(path.join(project.path, "handoff"), "day")
  await fs.writeFile(path.join(project.path, "audit"), "all")
  const first = await verifyWorkspace(project.path, spec)
  await fs.writeFile(path.join(project.path, "handoff"), "night")
  const final = await verifyWorkspace(project.path, spec)
  expect(first).toEqual({
    checker: "artifact-content", pass: false,
    checks: [{ path: "handoff", pass: false }, { path: "audit", pass: true }],
  })
  expect(final).toEqual({
    checker: "artifact-content", pass: true,
    checks: [{ path: "handoff", pass: true }, { path: "audit", pass: true }],
  })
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
