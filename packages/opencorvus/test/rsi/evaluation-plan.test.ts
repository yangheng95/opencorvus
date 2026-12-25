import { GenomeTreeCache } from "../../src/rsi/tree-cache"
import { PermissionAuthority } from "../../src/permission/authority"
import { KernelLimits, replayDeadline } from "../../src/rsi/kernel-limits"
import { SystemPrompt } from "../../src/session/system"
import { SessionEventLog } from "../../src/session/event-log"
import { Config } from "../../src/config/config"
import { ProjectReplayContext } from "../../src/project/instance-context"
import { initialMemoryRef } from "../../src/rsi/replay-memory"
import { memoryDirectory, memorySession } from "../../src/memory/global-source"
import { GlobalUserMemory } from "../../src/memory/global-user-memory"
import { recordReplayPrefixes, rsiProject } from "./project"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { Question } from "../../src/question"
import { RsiBudgetLedger } from "../../src/rsi/budget-ledger"
import { listGlobalMissionSessions, ensureMissionSession } from "../../src/mission/session"
import { listWorkLedger } from "../../src/work-ledger/projection"
import { test, expect } from "bun:test"
import { Database, sql } from "../../src/storage/db"
import { EvalBank } from "../../src/rsi/eval-bank"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { EvaluationPlan, verifierRevision, type FrozenPlan } from "../../src/rsi/evaluation-plan"
import { RsiRecovery } from "../../src/rsi/recovery"
import { ReplayHarness } from "../../src/rsi/replay-harness"
import { RsiOperationStore, withRsiLease } from "../../src/rsi/operation-store"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { RsiDomainError, type ScopeRef } from "../../src/rsi/types"

const freeQuote = {
  providerID: "p",
  modelID: "m",
  apiModelID: "api",
  priceRevision: "price",
  maxInputTokens: 50,
  maxOutputTokens: 10,
  maxCacheReadTokens: 0,
  maxCacheWriteTokens: 0,
  maxMicroUsd: 0,
}

function execute(plan: FrozenPlan, signal: AbortSignal, run: Parameters<typeof EvaluationPlan.execute>[2]) {
  const operationID = plan.operationID
  return withRsiLease("operation", operationID, async (operationFence) => {
    Database.immediateTransaction((db) =>
      db.run(sql`UPDATE rsi_operation SET lease_id=${operationFence.leaseID} WHERE id=${operationID}`),
    )
    return EvaluationPlan.execute(
      plan.id,
      { operationID, scopeKey: plan.basis.deploymentBase.scopeKey, correlationID: operationID, operationFence, signal },
      run,
    )
  })
}
async function seal(
  proven = false,
  familyID: string = crypto.randomUUID(),
  scope: ScopeRef = { scope: "global", projectID: null },
  initialSessionMemory?: ReturnType<typeof initialMemoryRef>,
) {
  const { deployment, scopeKey } = await GenomeRepository.ensureInitialized(scope)
  return Database.immediateTransaction((db) => {
    const workspace = {
      projectID: scope.projectID ?? "p",
      snapshotTreeOID: "tree",
      runtimeProfileID: "runtime",
      sourceOccurrenceID: "case-" + familyID,
      capturedAt: 1,
      dependencyLockRefs: [],
      artifactRefs: [],
    }
    const id = EvalBank.draft(db, {
      scopeKey,
      familyID,
      bucket: "hot",
      sourceOccurrenceIDs: ["case-" + familyID],
      sourceEvidenceRefs: ["failure", "success"],
      initialSessionMemory,
      agentID: "coding",
      modelFamily: "openai",
      turns: [{ text: "Fix " + familyID }],
      workspace,
      transition: proven
        ? {
            before: workspace.snapshotTreeOID,
            after: { ...workspace, snapshotTreeOID: "delivered" },
            failure: { pass: false, checker: "artifact-content", checks: [{ path: familyID + ".json", pass: false }] },
            success: { pass: true, checker: "artifact-content", checks: [{ path: familyID + ".json", pass: true }] },
          }
        : undefined,
      verifier: {
        kind: "workspace",
        checkerID: "artifact-content",
        checkerRevision: "1",
        proof: proven ? "snapshot_transition" : undefined,
        expectedArtifactRefs: [JSON.stringify({ path: familyID + ".json", format: "json", content: { count: 1 } })],
        failureRef: "failure",
        successRef: "success",
      },
    })
    const op = crypto.randomUUID()
    db.run(
      sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms) VALUES(${op},${scopeKey},${op},${op},'evolve','{"mode":"qualify"}','running','evaluating',1,1,1)`,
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
      candidateTreeOID: "base",
      capsuleRevisionIDs: [id],
      runtimeProfileID: "runtime",
      verifierRevision: "1",
      priceRevision: "price",
      stepLimits: { regular: 1, long: 2 },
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
  const state = await execute(plan, new AbortController().signal, async (_, row, c) => {
    seen.push([row.arm, c.id, c.workspace.snapshotTreeOID].join("/"))
    return { result: "pass" }
  })
  expect(state).toBe("passed")
  for (const arm of ["base", "candidate"])
    expect(seen.filter((s) => s === arm + "/" + plan.capsuleRevisionIDs[0] + "/tree")).toHaveLength(3)
  Database.immediateTransaction((db) => EvalBank.calibrate(db, plan.capsuleRevisionIDs[0]!))
  expect(Database.use((db) => EvalBank.read(db, plan.capsuleRevisionIDs[0]!).state)).toBe("eligible")
})
test("paired workspace cleanup re-enters the exact owner after serving leases leave", async () => {
  const plan = await seal()
  const pair = Database.use(db => EvaluationPlan.results(db, plan.id)).filter(run => run.rep === 1)
  const closed: string[] = []
  const resource = Instance.state(
    () => Instance.project.id,
    async (project) => { closed.push(`${project}:${ProjectReplayContext.current()?.runID}`) },
    "paired workspace cleanup",
  )
  await using base = await rsiProject("close base")
  await using candidate = await rsiProject("close candidate")
  await using ordinary = await rsiProject("configuration peer")
  const peer = await Instance.provide({ directory: ordinary.path, fn: () => Instance.project.id })
  const owners = await Promise.all(pair.map(async run => {
    const root = run.arm === "base" ? base : candidate
    const id = await ProjectReplayContext.provide(root.path, run.id, () =>
      Instance.provide({ directory: root.path, replayRunID: run.id, fn: () => resource() }),
    )
    return { id, directory: root.path, runID: run.id }
  }))
  const visited: string[] = []
  try {
    const status = await Instance.forEachActive({ fn: () => { visited.push(Instance.project.id) } })
    expect(status).toBe("completed")
    const projects = new Set([peer, ...owners.map(owner => owner.id)])
    expect(visited.filter(id => projects.has(id))).toEqual([peer])
  } finally {
    await Promise.all(owners.map(owner => ReplayHarness.closeProject(owner.directory, owner.runID)))
    const status = await execute(plan, AbortSignal.abort(), async () => ({ result: "cancelled" }))
    expect(status).toBe("cancelled")
  }
  expect(closed).toHaveLength(2)
  expect(closed.sort()).toEqual(owners.map(owner => `${owner.id}:${owner.runID}`).sort())
}, 30000)
test("both replay roots read the authorized first memory window after the source has changed", async () => {
  await using original = await rsiProject("frozen input")
  const config = Config.Info.parse({})
  const ref = await Instance.provide({
    directory: original.path,
    fn: async () => {
      const { id: sessionID, projectID } = await Session.create({ kind: "assistant" })
      const { key } = SystemPrompt.projectMemoryWindow({ sessionID, projectID, config })!
      const input = crypto.randomUUID()
      const start = SessionEventLog.append({ sessionID, kind: "user_input", refID: input, payload: {} }).seq
      const record = (text: string) => SystemPrompt.recordActivePrefix(sessionID, {
        providerID: "p", modelID: "m", tools: {}, system0: "instructions\n" + text + "\nworkspace",
      }, { key, text })
      record("值班规则 🌙")
      const end = SessionEventLog.append({
        sessionID, kind: "session_control", refID: "prefix", payload: { control_kind: "rsi_prefix" },
      }).seq
      record("New decision after delivery")
      const receipt = { session: sessionID, input, start, end }
      const memory = Database.use(db => initialMemoryRef(db, receipt, projectID))
      expect(() => Database.use(db => initialMemoryRef(db, receipt, "another-project"))).toThrow("workspace_unreproducible")
      return { memory, projectID }
    },
  })
  const scope = { scope: "project", projectID: ref.projectID } as const
  await expect(seal(true, crypto.randomUUID(), scope, { ...ref.memory, modelID: "other" }))
    .rejects.toThrow("workspace_unreproducible")
  const plan = await seal(true, crypto.randomUUID(), scope, ref.memory)
  const rows = Database.use(db => EvaluationPlan.results(db, plan.id))
  for (const run of rows.filter(row => row.rep === 1)) {
    await using isolated = await rsiProject("memory " + run.arm)
    const { id: sessionID, projectID } = await Instance.provide({
      directory: isolated.path, fn: () => Session.create({ kind: "assistant" }),
    })
    Database.immediateTransaction(db => {
      db.run(sql`UPDATE project SET replay_run_id=${run.id} WHERE id=${projectID}`)
      db.run(sql`UPDATE rsi_capsule_run SET state='running',session_id=${sessionID} WHERE id=${run.id}`)
    })
    ProjectReplayContext.provide(isolated.path, run.id, () => {
      expect(SystemPrompt.projectMemoryWindow({ sessionID, projectID, config })!.read()).toBe("值班规则 🌙")
      const reduced = Config.Info.parse({ experimental: { memory: { global_enabled: false } } })
      expect(() => SystemPrompt.projectMemoryWindow({ sessionID, projectID, config: reduced })!.read())
        .toThrow("workspace_unreproducible")
      const disabled = Config.Info.parse({ experimental: { memory: { auto_inject: false } } })
      expect(() => SystemPrompt.projectMemoryWindow({ sessionID, projectID, config: disabled }))
        .toThrow("workspace_unreproducible")
    })
  }
}, 30000)
test("a delayed qualification preserves the newer eligible family revision after reopening", async () => {
  const familyID = crypto.randomUUID()
  const earlier = await seal(false, familyID)
  const newer = await seal(false, familyID)
  const passed = (plan: FrozenPlan) => execute(plan, new AbortController().signal, async () => ({ result: "pass" }))
  expect(await Promise.all([passed(earlier), passed(newer)])).toEqual(["passed", "passed"])
  const first = earlier.capsuleRevisionIDs[0]!
  const second = newer.capsuleRevisionIDs[0]!
  expect(Database.immediateTransaction((db) => EvalBank.calibrate(db, second))).toBe("eligible")
  Database.close()
  expect(Database.immediateTransaction((db) => EvalBank.calibrate(db, first))).toBe("superseded")
  Database.use((db) => {
    expect(EvalBank.read(db, second)).toMatchObject({ state: "eligible", revision: 2 })
    expect(EvalBank.read(db, first)).toMatchObject({ state: "retired", revision: 1 })
    expect(EvaluationPlan.results(db, earlier.id).map((r) => r.state)).toEqual(Array(6).fill("pass"))
  })
})
test("only a successful successor replaces a live qualification", async () => {
  const familyID = crypto.randomUUID()
  const initial = await seal(false, familyID)
  const failed = await seal(false, familyID)
  const next = await seal(false, familyID)
  const signal = new AbortController().signal
  expect(await execute(initial, signal, async () => ({ result: "pass" }))).toBe("passed")
  expect(await execute(failed, signal, async () => ({ result: "fail" }))).toBe("regressed")
  const apply = (plan: FrozenPlan) =>
    Database.immediateTransaction((db) => EvalBank.calibrate(db, plan.capsuleRevisionIDs[0]!))
  expect(apply(initial)).toBe("eligible")
  expect(() => apply(failed)).toThrow("evaluation_incomplete")
  const current = () =>
    Database.use((db) => EvalBank.eligible(db, "global", "openai").find((item) => item.familyID === familyID))
  expect(current()?.revision).toBe(1)
  expect(await execute(next, signal, async () => ({ result: "pass" }))).toBe("passed")
  expect(apply(next)).toBe("eligible")
  expect(current()?.revision).toBe(3)
})
test("a shared family qualifies independently in global and project scopes", async () => {
  await using project = await rsiProject("scoped qualification")
  const family = crypto.randomUUID()
  const global = await seal(false, family)
  const local = await Instance.provide({
    directory: project.path,
    fn: () => seal(false, family, { scope: "project", projectID: Instance.project.id }),
  })
  for (const plan of [global, local]) {
    expect(await execute(plan, new AbortController().signal, async () => ({ result: "pass" }))).toBe("passed")
    Database.immediateTransaction((db) => EvalBank.calibrate(db, plan.capsuleRevisionIDs[0]!))
  }
  for (const plan of [global, local]) {
    const key = plan.basis.deploymentBase.scopeKey
    const active = Database.use((db) => EvalBank.eligible(db, key, "openai").find((item) => item.familyID === family))
    expect(active).toMatchObject({ id: plan.capsuleRevisionIDs[0], scopeKey: key, revision: 1 })
  }
}, 30000)
test("an unanswered offline clarification stops qualification as insufficient and preserves its evidence", async () => {
  const plan = await seal(true)
  const verificationRef = { checker: "interaction", requestID: "request", outcomeID: "outcome", sessionID: "child" }
  expect(
    await execute(plan, new AbortController().signal, async () => ({
      result: "infra",
      reason: EvaluationPlan.inputUnavailable,
      verificationRef,
    })),
  ).toBe("insufficient")
  Database.close()
  Database.use((db) => {
    expect(EvaluationPlan.outcome(db, plan)).toBe("insufficient")
    expect(EvalBank.read(db, plan.capsuleRevisionIDs[0]!).state).toBe("quarantined")
    const first = EvaluationPlan.results(db, plan.id)[0]!
    expect(JSON.parse(first.evidence_ref!)).toMatchObject({
      result: "infra",
      reason: "replay_input_unavailable",
      verificationRef,
    })
    expect(() => EvalBank.calibrate(db, plan.capsuleRevisionIDs[0]!)).toThrow("evaluation_incomplete")
  })
  expect(RsiOperationStore.details(plan.operationID).runs.map((r) => r.state)).toEqual([
    "replay_input_unavailable",
    "replay_input_unavailable",
    ...Array(4).fill("not_started"),
  ])
})

test("interrupted replay receipts retain cache measurements from the root and workers of that attempt", async () => {
  const plan = await seal()
  const [first, second] = Database.use((db) => EvaluationPlan.results(db, plan.id))
  const worker = Database.immediateTransaction((db) => {
    const [, child] = recordReplayPrefixes(db, first!.id, [prefix("lead", 0.9), prefix("worker", 0), prefix("reviewer", null)])
    recordReplayPrefixes(db, second!.id, [prefix("lead", 0.25)])
    db.run(sql`INSERT INTO message(id,session_id,time_created,time_updated,data)
      VALUES('clarify',${child!},1,1,'{"role":"assistant","time":{"created":1},"author":"work","agent":"work"}')`)
    db.run(sql`INSERT INTO tool_part_request(id,message_id,data,time_created)
      VALUES('ask','clarify','{"type":"tool-request","tool":"question","callID":"q","input":{},"time":{"start":2}}',2)`)
    db.run(sql`INSERT INTO tool_part_outcome(id,request_part_id,data,time_created)
      VALUES('unanswered','ask','{"outcome":"failed","failure":{"kind":"tool-execution","name":"QuestionUnavailableError","message":"Unavailable"},"time":{"end":3}}',3)`)
    return child
  })
  const state = await execute(plan, new AbortController().signal, async (_, run) => {
    const question = Database.use((db) => ReplayHarness.unavailableInput(db, run.id))
    return question
      ? { result: "infra", reason: EvaluationPlan.inputUnavailable, verificationRef: question }
      : { result: "pass" }
  })
  expect(state).toBe("insufficient")
  Database.close()
  const runs = Database.use((db) => EvaluationPlan.results(db, plan.id))
  expect(JSON.parse(runs[0]!.evidence_ref!)).toMatchObject({
    reason: EvaluationPlan.inputUnavailable,
    verificationRef: { sessionID: worker, requestID: "ask", outcomeID: "unanswered" },
    prefixes: [
      { agent: "lead", cacheRatio: 0.9 },
      { agent: "worker", cacheRatio: 0 },
      { agent: "reviewer", cacheRatio: null },
    ],
  })
  expect(JSON.parse(runs[1]!.evidence_ref!)).toMatchObject({
    result: "pass",
    prefixes: [{ agent: "lead", cacheRatio: 0.25 }],
  })
  expect(EvaluationPlan.reports(runs, state).slice(0, 2)).toEqual(
    Array(2).fill({ total: 0, passed: 0, plannedTotal: 3, infraErrorCount: 0, aborted: false, rate: null }),
  )
}, 30000)

function prefix(agent: string, cacheRatio: number | null) {
  return { agent, cacheRatio, totalPrefixTokens: 100, usableContextTokens: 8000, systemTokens: 80, toolSchemaTokens: 20 }
}

test("reports match the final attempts by family and repetition when only one arm needs clarification", async () => {
  const plan = await seal()
  const state = await execute(plan, new AbortController().signal, async (_, r) => {
    if (r.arm === "base" && r.rep === 1 && r.attempt === 1) return { result: "infra", retryable: true }
    if (r.arm === "base" && r.rep === 3) return { result: "infra", reason: EvaluationPlan.inputUnavailable }
    return { result: r.arm === "candidate" && r.rep === 2 ? "fail" : "pass" }
  })
  expect(state).toBe("insufficient")
  const runs = Database.use((db) => EvaluationPlan.results(db, plan.id))
  expect(EvaluationPlan.reports(runs, state).slice(0, 2)).toEqual([
    { total: 1, passed: 1, plannedTotal: 3, infraErrorCount: 0, aborted: false, rate: 1 },
    { total: 1, passed: 0, plannedTotal: 3, infraErrorCount: 0, aborted: false, rate: 0 },
  ])
})

test("a reproducible failed check with a proven transition retains all six failures", async () => {
  const plan = await seal(true)
  expect(
    await execute(plan, new AbortController().signal, async (_, r, c) => ({
      result: "fail",
      executionSessionID: r.id,
      verificationRef: c.transition!.failure,
    })),
  ).toBe("passed")
  Database.immediateTransaction((db) => EvalBank.calibrate(db, plan.capsuleRevisionIDs[0]!))
  expect(Database.use((db) => EvaluationPlan.results(db, plan.id).map((r) => r.state))).toEqual(Array(6).fill("fail"))
  expect(Database.use((db) => EvalBank.read(db, plan.capsuleRevisionIDs[0]!).state)).toBe("eligible")
})
test("a failed unproven workspace stays a regression", async () => {
  const plan = await seal()
  expect(await execute(plan, new AbortController().signal, async () => ({ result: "fail" }))).toBe("regressed")
})
test("identical deployments with opposite results have unstable qualification", async () => {
  const plan = await seal()
  expect(
    await execute(plan, new AbortController().signal, async (_, row) => ({
      result: row.arm === "base" ? "pass" : "fail",
    })),
  ).toBe("flaky")
})
test("cancellation retains the billed run", async () => {
  const plan = await seal(),
    controller = new AbortController()
  const state = await execute(plan, controller.signal, async (_, row) => {
    Database.immediateTransaction((db) => recordReplayPrefixes(db, row.id, [prefix("worker", 0.75)]))
    Database.immediateTransaction((db) =>
      db.run(sql`INSERT INTO rsi_budget_reservation(call_id,op_id,run_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
    VALUES(${row.id},${plan.operationID},${row.id},'start',1,'2026-12-19',17,'{}','opening',1,1)`),
    )
    controller.abort()
    return { result: "pass" }
  })
  expect(state).toBe("cancelled")
  expect(Database.use((db) => JSON.parse(EvaluationPlan.results(db, plan.id)[0]!.evidence_ref!))).toMatchObject({
    costMicro: 17, result: "cancelled", prefixes: [prefix("worker", 0.75)],
  })
  const { runs } = RsiOperationStore.details(plan.operationID)
  expect(runs.map((r) => r.state)).toEqual(["cancelled", ...Array(5).fill("not_started")])
})
for (const result of ["infra", "timeout", "budget"] as const)
  test("terminal plan " + result, async () => {
    const plan = await seal()
    expect(await execute(plan, new AbortController().signal, async () => ({ result }))).toBe(result)
    Database.close()
    const details = RsiOperationStore.details(plan.operationID)
    expect(details.plans[0]?.state).toBe(result)
    expect(details.runs.map((r) => r.state)).toEqual([result, result, ...Array(4).fill("not_started")])
  })
test("unstable production calibration quarantines the revision", async () => {
  const plan = await seal()
  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE rsi_capsule_revision SET state='eligible' WHERE id=${plan.capsuleRevisionIDs[0]}`),
  )
  expect(
    await execute(plan, new AbortController().signal, async (_, row) => ({
      result: row.arm === "base" && row.rep === 2 ? "fail" : "pass",
    })),
  ).toBe("flaky")
  expect(Database.use((db) => EvalBank.read(db, plan.capsuleRevisionIDs[0]!).state)).toBe("quarantined")
})

test("a durable cancellation fences other workers and retry attempts", async () => {
  const plan = await seal()
  const state = await execute(plan, new AbortController().signal, async () => {
    Database.immediateTransaction((db) =>
      db.run(sql`UPDATE rsi_operation SET state='cancelling' WHERE id=${plan.operationID}`),
    )
    return { result: "infra", reason: "provider_unavailable", retryable: true }
  })
  expect(state).toBe("cancelled")
  const rows = Database.use((db) => EvaluationPlan.results(db, plan.id))
  expect(rows.filter((row) => row.evidence_ref)).toHaveLength(1)
  expect(rows.map((row) => [row.attempt, row.state])).toEqual(Array(6).fill([1, "cancelled"]))
})
test("operation interruption settles cache evidence only for started attempts", async () => {
  const plan = await seal()
  Database.immediateTransaction((db) => {
    const [run] = EvaluationPlan.results(db, plan.id)
    db.run(sql`UPDATE rsi_evaluation_plan SET state='running' WHERE id=${plan.id}`)
    db.run(sql`UPDATE rsi_capsule_run SET state='running',started_ms=1 WHERE id=${run!.id}`)
    recordReplayPrefixes(db, run!.id, [prefix("lead", 0.72)])
    const op = RsiOperationStore.row(db, plan.operationID)
    RsiOperationStore.interrupt(db, op, new RsiDomainError("operation_interrupted"))
  })
  Database.close()
  const [run] = Database.use((db) => EvaluationPlan.results(db, plan.id))
  expect(JSON.parse(run!.evidence_ref!)).toMatchObject({
    result: "infra", reason: "operation_interrupted", prefixes: [prefix("lead", 0.72)],
  })
  const details = RsiOperationStore.details(plan.operationID)
  expect(details.runs.map((r) => r.state)).toEqual(["infra", ...Array(5).fill("not_started")])
})
test("paired runs overlap within the frozen plan limit", async () => {
  const plan = await seal()
  let active = 0,
    peak = 0
  const state = await execute(plan, new AbortController().signal, async () => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return { result: "pass" }
  })
  expect([state, peak]).toEqual(["passed", 2])
})

test("qualification recovery retains the frozen revision and charges and retries only the interrupted slot", async () => {
  const plan = await seal()
  const interrupted = Database.immediateTransaction((db) => {
    db.run(sql`UPDATE rsi_evaluation_plan SET state='running' WHERE id=${plan.id}`)
    const row = EvaluationPlan.results(db, plan.id)[0]!
    db.run(sql`UPDATE rsi_capsule_run SET state='running',started_ms=1 WHERE id=${row.id}`)
    recordReplayPrefixes(db, row.id, [prefix("worker", 0.8)])
    db.run(sql`INSERT INTO rsi_budget_reservation(call_id,op_id,run_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
      VALUES(${row.id},${plan.operationID},${row.id},'start',1,'2026-12-19',17,'{}','opening',1,1)`)
    return row
  })
  const queued: string[] = []
  await RsiRecovery.scan(async (op) => {
    queued.push(op.id)
  })
  expect(queued).toContain(plan.operationID)
  const rows = Database.use((db) => EvaluationPlan.results(db, plan.id))
  expect(rows).toHaveLength(6)
  expect(rows.filter((r) => r.attempt === 2)).toMatchObject([
    { state: "queued", arm: interrupted.arm, rep: interrupted.rep },
  ])
  const receipt = Database.use((db) =>
    db.get<{ evidence_ref: string }>(sql`SELECT evidence_ref FROM rsi_capsule_run WHERE id=${interrupted.id}`),
  )
  expect(JSON.parse(receipt!.evidence_ref)).toMatchObject({
    reason: "operation_interrupted", costMicro: 17, prefixes: [prefix("worker", 0.8)],
  })
})

test("a completed run reconciles zero-quoted disconnects without consuming its sibling's calls", async () => {
  const plan = await seal()
  const rows = Database.use((db) => EvaluationPlan.results(db, plan.id))
  const { RsiBudgetLedger } = await import("../../src/rsi/budget-ledger")
  const charges = Database.immediateTransaction((db) => {
    for (const row of rows.slice(0, 2)) {
      db.run(sql`INSERT INTO rsi_budget_reservation(call_id,op_id,run_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
       VALUES(${row.id},${plan.operationID},${row.id},${row.id},1,'2026-12-19',0,'{"maxMicroUsd":0}','sent',1,1)`)
    }
    const bill = RsiBudgetLedger.reconcile(db, plan.operationID, rows[0]!.id)
    const states = db.all<{ state: string }>(
      sql`SELECT state FROM rsi_budget_reservation WHERE op_id=${plan.operationID} ORDER BY rowid`,
    )
    return { states, bill }
  })
  expect(charges.states).toEqual([{ state: "uncertain" }, { state: "sent" }])
  expect(charges.bill).toMatchObject({ open: 1, blocking: 0, pending: 0 })
})

test("an isolated project reports unavailable user input for ordinary and durable questions", async () => {
  const plan = await seal()
  const run = Database.use((db) => EvaluationPlan.results(db, plan.id)[0]!)
  await using project = await rsiProject("unattended question")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant" })
      Database.immediateTransaction((db) => {
        db.run(sql`UPDATE project SET replay_run_id=${run.id} WHERE id=${session.projectID}`)
        db.run(sql`UPDATE rsi_capsule_run SET state='running',session_id=${session.id} WHERE id=${run.id}`)
      })
      const input = {
        sessionID: session.id,
        questions: [{ header: "Import", question: "Which format?", options: [], custom: true }],
        signal: AbortSignal.timeout(5000),
      }
      const unavailable = {
        name: "QuestionUnavailableError",
        message: expect.stringContaining("leave dependent decisions and deliverables pending"),
      }
      await expect(Question.askAndFormat(input)).rejects.toMatchObject(unavailable)
      await expect(Question.ask({ ...input, requestID: "que_import", expireOnDeadline: false })).rejects.toMatchObject(unavailable)
      const stopped = new Error("replay stopped")
      await expect(Question.ask({ ...input, signal: AbortSignal.abort(stopped) })).rejects.toBe(stopped)
    },
  })
}, 30000)

test("the global ledger and mission list page only registered projects, while evidence keeps its own run", async () => {
  const plan = await seal()
  const run = Database.use((db) => EvaluationPlan.results(db, plan.id)[0]!)
  await using ordinary = await rsiProject("ordinary")
  await using isolated = await rsiProject("replayed")
  async function create(directory: string, missionID: string) {
    return Instance.provide({
      directory,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID,
          defaultCwd: directory,
          productPillar: "work",
          heldExpertSquadIDs: ["base"],
        })
        return { id: mission.id, missionID, projectID: Instance.project.id }
      },
    })
  }
  const first = await create(ordinary.path, "ordinary-source")
  const other = await create(isolated.path, "isolated-source")
  Database.immediateTransaction((db) => {
    db.run(sql`UPDATE project SET replay_run_id=${run.id} WHERE id=${other.projectID}`)
    db.run(sql`UPDATE rsi_capsule_run SET state='running',session_id=${other.id} WHERE id=${run.id}`)
  })
  Database.immediateTransaction((db) => {
    db.run(sql`UPDATE session SET time_updated=${Date.now() + 10000} WHERE id=${first.id}`)
    db.run(sql`UPDATE session SET time_updated=${Date.now() + 20000} WHERE id=${other.id}`)
  })
  expect(Database.use((db) => memorySession(db)?.id)).toBe(first.id)
  expect(memoryDirectory()).toBe(ordinary.path)
  const note = { content: "Prefer concise summaries", sourceProjectID: first.projectID, sourceSessionID: first.id }
  expect(GlobalUserMemory.addNote(note)).toMatchObject(note)
  expect(() =>
    GlobalUserMemory.addNote({ ...note, sourceSessionID: other.id, sourceProjectID: other.projectID }),
  ).toThrow("Global memory requires a live session in its registered project")
  const rows = await listWorkLedger({ search: "mission" })
  expect(rows.rows.filter((x) => x.kind === "mission").map((x) => x.id)).toEqual([first.missionID])
  const ids: string[] = []
  for await (const item of listGlobalMissionSessions()) ids.push(item.id)
  expect(ids).toEqual([first.id])
  const operationID = plan.operationID
  await withRsiLease("operation", operationID, async (operationFence) => {
    const ctx = { operationID, scopeKey: "global", correlationID: operationID, operationFence, runID: run.id }
    Database.immediateTransaction((db) => {
      db.run(sql`UPDATE rsi_operation SET lease_id=${operationFence.leaseID} WHERE id=${operationID}`)
      db.run(sql`UPDATE rsi_evaluation_plan SET state='running' WHERE id=${plan.id}`)
      db.run(sql`UPDATE rsi_capsule_run SET started_ms=${Date.now()} WHERE id=${run.id}`)
    })
    RsiBudgetLedger.run(ctx, () => {
      const owners = [first.id, other.id].map((id) => RsiBudgetLedger.forSession(id)?.runID ?? "production")
      expect(owners).toEqual(["production", run.id])
      expect(RsiBudgetLedger.forSession(other.id)?.stepRoot).toBe(other.id)
      expect(RsiBudgetLedger.replayStepBudgetForSession(other.id)).toEqual({
        used: 0,
        limit: 1,
        deadlineMs: plan.deadlineMs,
      })
      const instructions = [{ role: "system" as const, content: "Current task" }]
      const firstStep = SystemPrompt.replayStepInstructions(other.id, instructions)!
      expect(firstStep).toHaveLength(2)
      expect(firstStep[0]).toEqual(instructions[0]!)
      expect(firstStep[1]!.content).toContain("1 of 1 model calls remaining including this request. At most 0 further calls")
      expect(firstStep[1]!.content).toMatch(/across all sessions and tasks: \d+ seconds/)
      RsiBudgetLedger.reserve(RsiBudgetLedger.forSession(other.id)!, "worker", 1, freeQuote)
      const nextStep = SystemPrompt.replayStepInstructions(other.id, instructions)!
      expect(nextStep).toHaveLength(2)
      expect(nextStep[1]!.content).toContain("0 of 1 model calls remaining")
    })
  })
  expect(() => RsiBudgetLedger.forSession(other.id)).toThrow("evaluation_incomplete")
}, 30000)

test("the frozen step ceiling is shared by workers of a task even for a free model", async () => {
  const plan = await seal()
  const row = Database.use((db) => EvaluationPlan.results(db, plan.id)[0]!)
  const operationID = plan.operationID
  await withRsiLease("operation", operationID, async (operationFence) => {
    Database.immediateTransaction((db) => {
      db.run(sql`UPDATE rsi_operation SET lease_id=${operationFence.leaseID} WHERE id=${operationID}`)
      db.run(sql`UPDATE rsi_evaluation_plan SET state='running' WHERE id=${plan.id}`)
      db.run(sql`UPDATE rsi_capsule_run SET state='running', started_ms=${Date.now()} WHERE id=${row.id}`)
    })
    const stopReplay = new AbortController()
    const ctx = {
      operationID,
      correlationID: operationID,
      runID: row.id,
      scopeKey: "global",
      operationFence,
      stepRoot: "task",
      stopReplay,
    }
    const price = freeQuote
    const initial = { used: 0, limit: 1, deadlineMs: plan.deadlineMs }
    expect(RsiBudgetLedger.replayStepBudget(ctx)).toEqual(initial)
    const held = RsiBudgetLedger.reserve(ctx, "orchestrator", 1, price)
    expect(RsiBudgetLedger.replayStepBudget(ctx)).toEqual({ ...initial, used: 1 })
    expect(RsiBudgetLedger.replayStepBudget({ ...ctx, stepRoot: "mission" })).toEqual(initial)
    expect(() => RsiBudgetLedger.reserve(ctx, "late", 1, price, plan.deadlineMs)).toThrow("Replay deadline exceeded")
    const start = Date.now()
    Database.immediateTransaction((db) =>
      db.run(sql`UPDATE rsi_capsule_run SET started_ms=${start - KernelLimits.timeout} WHERE id=${row.id}`),
    )
    expect(() => RsiBudgetLedger.sent(ctx, held)).toThrow("Replay deadline exceeded")
    expect(() => RsiBudgetLedger.reserve({ ...ctx, stepRoot: "mission" }, "new-task", 1, price)).toThrow(
      "Replay deadline exceeded",
    )
    Database.immediateTransaction((db) =>
      db.run(sql`UPDATE rsi_capsule_run SET started_ms=${start} WHERE id=${row.id}`),
    )
    RsiBudgetLedger.sent(ctx, held)
    expect(() => RsiBudgetLedger.reserve({ ...ctx }, "worker", 1, price)).toThrow("replay_step_limit")
    expect(stopReplay.signal.reason.code).toBe("replay_step_limit")
  })
})

test("retries and long tasks share the original plan deadline", () => {
  const start = 1000
  expect(replayDeadline(700000, start, false)).toBe(181000)
  expect(replayDeadline(700000, start, true)).toBe(601000)
  expect(replayDeadline(700000, 500000, true)).toBe(700000)
})

test("isolated replay settles host escalation as a durable denial and keeps workspace execution available", async () => {
  await using project = await rsiProject("permission boundary")
  const plan = await seal()
  await withRsiLease("operation", plan.operationID, async (operationFence) => {
    const replayRunID = Database.immediateTransaction((db) => {
      const [run] = EvaluationPlan.results(db, plan.id)
      db.run(sql`UPDATE rsi_operation SET lease_id=${operationFence.leaseID} WHERE id=${plan.operationID}`)
      db.run(sql`UPDATE rsi_evaluation_plan SET state='running' WHERE id=${plan.id}`)
      db.run(sql`UPDATE rsi_capsule_run SET state='running',started_ms=${Date.now()} WHERE id=${run!.id}`)
      return run!.id
    })
    const context = {
      operationID: plan.operationID,
      correlationID: plan.operationID,
      operationFence,
      runID: replayRunID,
      scopeKey: "global",
    }
    const pin = {
      globalCommit: "factory",
      projectCommit: "factory",
      projectID: null,
      replayRunID,
      modelFamily: plan.basis.modelFamily,
      factoryRevision: GenomeTreeCache.factoryRevision(),
    }
    await ProjectReplayContext.provide(project.path, replayRunID, async () => {
      try {
        await RsiBudgetLedger.run(context, () =>
          GenomeTreeCache.providePin(pin, () =>
            Instance.provide({
              directory: project.path,
              replayRunID,
              fn: async () => {
                const session = await Session.create({ kind: "assistant" })
                const invocation = {
                  projectID: Instance.project.id,
                  sessionID: session.id,
                  messageID: "msg_workspace",
                  providerKind: "builtin" as const,
                  providerID: "builtin",
                  toolName: "bash",
                }
                const args = { command: "echo ready", description: "Print the workspace readiness marker" }
                await expect(
                  PermissionAuthority.authorizeAndExecute(
                    {
                      ...invocation,
                      toolCallID: "call_host",
                      args: {
                        ...args,
                        sandbox_permissions: "require_escalated",
                        justification: "Request host execution",
                      },
                    },
                    async () => "host",
                  ),
                ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
                const allowed = await PermissionAuthority.authorizeAndExecute(
                  { ...invocation, toolCallID: "call_workspace", args },
                  async () => "workspace",
                )
                expect(allowed).toBe("workspace")
                const history = await PermissionAuthority.history()
                expect(history.find((row) => row.event_type === "denied")).toMatchObject({
                  actor_id: "replay-sandbox-policy",
                  decision_scope: "invocation",
                })
              },
            }),
          ),
        )
      } finally {
        await Instance.disposeAll()
      }
    })
  })
}, 60000)

test("a replay retains exact owner evidence through interruption and records its later physical release", async () => {
  const plan = await seal()
  const row = Database.use((db) => EvaluationPlan.results(db, plan.id)[0]!)
  const capsule = Database.use((db) => EvalBank.read(db, plan.capsuleRevisionIDs[0]!))
  const genome = EffectiveGenome.compile(new Map(), new Map(), {
    projectID: null, modelFamily: "general", globalCommit: "factory", projectCommit: "factory",
    factoryRevision: GenomeTreeCache.factoryRevision(), replayRunID: row.id,
  })
  const resume = Promise.withResolvers<void>()
  const evidence = () => Database.use((db) => JSON.parse(db.get<{ evidence_ref: string }>(
    sql`SELECT evidence_ref FROM rsi_capsule_run WHERE id=${row.id}`,
  )!.evidence_ref))
  Database.immediateTransaction((db) => db.run(sql`UPDATE rsi_capsule_run SET state='running',started_ms=1 WHERE id=${row.id}`))
  ReplayHarness.registerExecutor({
    describeIsolation: ReplayHarness.describeIsolation,
    async run() {
      await resume.promise
      return { result: "cancelled" }
    },
  })
  const work = ReplayHarness.run(plan, row, capsule, new AbortController().signal, genome)
  try {
    Database.immediateTransaction((db) => EvaluationPlan.recordAttempt(db, row.id, { result: "cancelled" }, 0))
    expect(evidence()).toMatchObject({ result: "cancelled", workspaceOwner: { pid: process.pid } })
  } finally {
    resume.resolve()
    ReplayHarness.registerExecutor(undefined)
    await work
  }
  expect(evidence()).toMatchObject({ result: "cancelled", workspaceReleased: 1, workspaceOwner: { pid: process.pid } })
  expect(verifierRevision).toBe("7:workspace-v1:micro-tool-v1:rubric-v1")
})
