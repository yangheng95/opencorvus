import { test, expect } from "bun:test"
import { Database, sql } from "../../src/storage/db"
import { EvalBank } from "../../src/rsi/eval-bank"
import { EvaluationPlan, type FrozenPlan } from "../../src/rsi/evaluation-plan"
import { GenomeRepository } from "../../src/rsi/genome-repo"

async function seal() {
  const deployment = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment
  const familyID = crypto.randomUUID()
  return Database.immediateTransaction((db) => {
    const id = EvalBank.draft(db, {
      scopeKey: "global",
      familyID,
      bucket: "hot",
      sourceOccurrenceIDs: ["case-" + familyID],
      sourceEvidenceRefs: ["failure", "success"],
      agentID: "coding",
      modelFamily: "openai",
      turns: [{ text: "Fix " + familyID }],
      workspace: {
        projectID: "p",
        snapshotTreeOID: "tree",
        runtimeProfileID: "runtime",
        sourceOccurrenceID: "case-" + familyID,
        capturedAt: 1,
        dependencyLockRefs: [],
        artifactRefs: [],
      },
      verifier: {
        kind: "workspace",
        checkerID: "artifact-content",
        checkerRevision: "1",
        expectedArtifactRefs: ["result"],
        failureRef: "failure",
        successRef: "success",
      },
    })
    const op = crypto.randomUUID()
    db.run(
      sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms) VALUES(${op},'global',${op},${op},'evolve','{}','running','evaluating',1,1,1)`,
    )
    const plan: FrozenPlan = {
      id: crypto.randomUUID(),
      operationID: op,
      purpose: "qualification",
      basis: { deploymentBase: deployment, effectiveTier: 1, modelFamily: "openai" } as FrozenPlan["basis"],
      modelID: "m",
      apiModelID: "api",
      modelProviderID: "p",
      baseTreeOID: "base",
      candidateTreeOID: "candidate",
      capsuleRevisionIDs: [id],
      runtimeProfileID: "runtime",
      verifierRevision: "1",
      priceRevision: "price",
      randomizationSeed: "2",
      deadlineMs: Date.now() + 60000,
      costCapMicroUsd: 100,
    }
    EvaluationPlan.seal(db, plan, [EvalBank.read(db, id)])
    return plan
  })
}
test("both arms read one frozen revision and workspace across three repetitions", async () => {
  const plan = await seal()
  const seen: string[] = []
  const state = await EvaluationPlan.execute(plan.id, new AbortController().signal, async (_, row, c) => {
    seen.push([row.arm, c.id, c.workspace.snapshotTreeOID].join("/"))
    return { result: "pass" }
  })
  expect(state).toBe("passed")
  for (const arm of ["base", "candidate"])
    expect(seen.filter((s) => s === arm + "/" + plan.capsuleRevisionIDs[0] + "/tree")).toHaveLength(3)
  Database.immediateTransaction((db) => EvalBank.calibrate(db, plan.capsuleRevisionIDs[0]!))
  expect(Database.use((db) => EvalBank.read(db, plan.capsuleRevisionIDs[0]!).state)).toBe("eligible")
})
test("cancellation retains the billed run", async () => {
  const plan = await seal(),
    controller = new AbortController()
  const state = await EvaluationPlan.execute(plan.id, controller.signal, async (_, row) => {
    Database.immediateTransaction((db) =>
      db.run(sql`INSERT INTO rsi_budget_reservation(call_id,op_id,run_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
    VALUES(${row.id},${plan.operationID},${row.id},'start',1,'2026-12-19',17,'{}','opening',1,1)`),
    )
    controller.abort()
    return { result: "pass" }
  })
  expect(state).toBe("cancelled")
  expect(Database.use((db) => JSON.parse(EvaluationPlan.results(db, plan.id)[0]!.evidence_ref!).costMicro)).toBe(17)
})
for (const result of ["infra", "timeout", "budget"] as const)
  test("terminal plan " + result, async () => {
    const plan = await seal()
    expect(await EvaluationPlan.execute(plan.id, new AbortController().signal, async () => ({ result }))).toBe(result)
  })
test("unstable production calibration quarantines the revision", async () => {
  const plan = await seal()
  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE rsi_capsule_revision SET state='eligible' WHERE id=${plan.capsuleRevisionIDs[0]}`),
  )
  expect(
    await EvaluationPlan.execute(plan.id, new AbortController().signal, async (_, row) => ({
      result: row.arm === "base" && row.rep === 2 ? "fail" : "pass",
    })),
  ).toBe("flaky")
  expect(Database.use((db) => EvalBank.read(db, plan.capsuleRevisionIDs[0]!).state)).toBe("quarantined")
})
