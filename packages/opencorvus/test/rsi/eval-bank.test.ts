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
