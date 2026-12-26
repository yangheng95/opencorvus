import { toolSchemaModel } from "../fixture/tool-schema-model"
import { Database as SQLite } from "bun:sqlite"
import { afterAll, beforeEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Database, sql } from "../../src/storage/db"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionEventLog } from "../../src/session/event-log"
import { Snapshot } from "../../src/snapshot"
import { runtimeProfileID } from "../../src/snapshot/materialize"
import { UsageLedger, UsageStats } from "../../src/usage"
import { Skill } from "../../src/skill/skill"
import { ProjectIdentityConvergence } from "../../src/project/identity-convergence"
import { RsiBudgetLedger as Ledger } from "../../src/rsi/budget-ledger"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { RsiRecovery } from "../../src/rsi/recovery"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import {
  GenomeRepository,
  createGitCommitPlumbing,
  deleteCandidateReferences,
  findUnretainedCandidateReferences,
  listCandidateReferences,
} from "../../src/rsi/genome-repo"
import { assertGlobalProjectCompatibility } from "../../src/rsi/publication-authority"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { RsiRuntimeHealth } from "../../src/rsi/runtime-health"
import { EvalBank } from "../../src/rsi/eval-bank"
import { reclaimReplayWorkspaces } from "../../src/rsi/retention"
import { GenomeTreeCache } from "../../src/rsi/tree-cache"
import { packContext } from "../../src/rsi/context-packing"
import { BadCandidateRegressionSuite, measureCritic } from "../../src/rsi/meta-regression-suite"
import { RsiConversation } from "../../src/rsi/conversation"
import { VerifierRegistry } from "../../src/rsi/verifiers/registry"
import { ReplayHarness } from "../../src/rsi/replay-harness"
import { RsiActivationTable, RsiGenomePointerTable, RsiOperationTable } from "../../src/rsi/rsi.sql"
import { RsiDomainError } from "../../src/rsi/types"
import { resetMemoryDatabase } from "../fixture/memory"
import { rsiProject } from "./project"

beforeEach(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
  GenomeTreeCache.clearCaches()
  Store.start()
})

afterAll(async () => {
  ReplayHarness.registerExecutor(undefined)
  await Daemon.stop()
  await resetMemoryDatabase()
})

const quote = {
  providerID: "p",
  modelID: "m",
  apiModelID: "api",
  priceRevision: "2026",
  maxInputTokens: 8,
  maxOutputTokens: 8,
  maxCacheReadTokens: 8,
  maxCacheWriteTokens: 8,
  maxMicroUsd: 80_000,
}

const baseUsage = {
  providerID: "p",
  modelID: "m",
  costUSD: 0.03,
  tokens: { input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 }, total: 20 },
}

async function globalOperation(id: string = crypto.randomUUID()) {
  const expected = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment
  return Store.enqueue("evolve", { scope: "global", projectID: null, expected, idempotencyKey: id }).op
}

test("F1+F2: v26 indexes and dynamic totals predicates hit covering/targeted indexes", async () => {
  const op = await globalOperation()
  const plans = Database.use((db) => {
    const budgetByOp = db
      .all<{ detail: string }>(
        sql`EXPLAIN QUERY PLAN
            SELECT r.cap_micro FROM rsi_budget_reservation r
            LEFT JOIN rsi_usage_link u ON r.call_id=u.call_id
            LEFT JOIN rsi_budget_resolution res ON res.call_id=r.call_id AND res.kind='settle_uncertain'
            WHERE r.op_id=${op.id}`,
      )
      .map((row) => row.detail)
    const queuedClaim = db
      .all<{ detail: string }>(
        sql`EXPLAIN QUERY PLAN
            SELECT rowid FROM rsi_capsule_run WHERE plan_id='plan-1' AND state='queued' ORDER BY rowid LIMIT 1`,
      )
      .map((row) => row.detail)
    const memberByRevision = db
      .all<{ detail: string }>(
        sql`EXPLAIN QUERY PLAN
            SELECT plan_id,pair_id FROM rsi_plan_member WHERE revision_id='rev-1'`,
      )
      .map((row) => row.detail)
    const recentOps = db
      .all<{ detail: string }>(
        sql`EXPLAIN QUERY PLAN
            SELECT id FROM rsi_operation WHERE scope_key='global' AND kind NOT IN ('import','observe') ORDER BY updated_ms DESC LIMIT 12`,
      )
      .map((row) => row.detail)
    return { budgetByOp, queuedClaim, memberByRevision, recentOps }
  })

  expect(plans.budgetByOp.some((d) => d.includes("SEARCH r USING INDEX"))).toBe(true)
  expect(plans.queuedClaim.some((d) => d.includes("COVERING INDEX rsi_run_queued"))).toBe(true)
  expect(plans.memberByRevision.some((d) => d.includes("COVERING INDEX rsi_plan_member_revision"))).toBe(true)
  expect(plans.recentOps.some((d) => d.includes("rsi_operation_scope_non_observe"))).toBe(true)
})

test("F3: late priced receipt and explicit budget_resolve converge uncertain calls and lift acknowledged overruns", async () => {
  // 1) Late priced receipt converges an unpriced (micro = NULL) uncertain call
  const opLate = await globalOperation("late-priced")
  let lateCallID = ""
  await Store.launch(opLate, async (ctx) => {
    lateCallID = Ledger.reserve(ctx, "step-1", 1, quote)
    Ledger.sent(ctx, lateCallID)
    UsageLedger.record({
      ...baseUsage,
      sessionID: "priced-session",
      costUSD: 0,
      billing: undefined,
      callID: lateCallID,
    })
    Database.immediateTransaction((db) => Store.cancel(db, opLate.id, "global"))
    ctx.signal.throwIfAborted()
  })
  expect(Store.get(opLate.id)).toMatchObject({ state: "reconciling", pendingMicro: 80_000 })

  const settledUsageID = UsageLedger.record({
    ...baseUsage,
    costUSD: 0.03,
    billing: { status: "priced" },
    callID: lateCallID,
  })
  const duplicateUsageID = UsageLedger.record({
    ...baseUsage,
    costUSD: 0.03,
    billing: { status: "priced" },
    callID: lateCallID,
  })
  const usageRowsForLateCall = Database.use(
    (db) => db.get<{ n: number }>(sql`SELECT count(*) n FROM provider_usage_event`)!.n,
  )
  expect(usageRowsForLateCall).toBe(2)
  expect(duplicateUsageID).toBe(settledUsageID)
  expect(Database.use((db) => Ledger.receipt(db, lateCallID))).toEqual({
    call_id: lateCallID,
    usage_id: settledUsageID,
    micro: 30_000,
  })
  expect(UsageStats.forSession("priced-session")).toMatchObject({
    calls: 1,
    costUSD: 0.03,
    tokens: { total: 20 },
    billing: { pricedTokens: 20 },
  })
  expect(settledUsageID).toBeTruthy()
  await RsiRecovery.scan(async () => {})
  expect(Store.get(opLate.id)).toMatchObject({ state: "cancelled", costMicro: 30_000, pendingMicro: 0 })
  expect(Store.details(opLate.id).charges[0]).toMatchObject({
    callID: lateCallID,
    usageID: settledUsageID,
    state: "settled",
    micro: 30_000,
  })

  // 2) Operator explicit budget_resolve converges a permanently uncertain call with no usage link
  const opManual = await globalOperation("manual-settle")
  let orphanCallID = ""
  await Store.launch(opManual, async (ctx) => {
    orphanCallID = Ledger.reserve(ctx, "step-orphan", 1, quote)
    Ledger.sent(ctx, orphanCallID)
    Database.immediateTransaction((db) => Store.cancel(db, opManual.id, "global"))
    ctx.signal.throwIfAborted()
  })
  expect(Store.get(opManual.id)).toMatchObject({ state: "reconciling", pendingMicro: 80_000 })

  const resolvedOp = await Daemon.submit(
    "budget_resolve",
    {
      scope: "global",
      projectID: null,
      expected: GenomeRepository.getPointerSync("global")!.deployment,
      idempotencyKey: "resolve-orphan",
      callID: orphanCallID,
      action: "settle_uncertain",
      reason: "Provider outage confirmed; settle conservatively at quoted cap",
    },
    true,
  )
  expect(resolvedOp).toMatchObject({ state: "done", reasonCode: "settle_uncertain" })
  expect(Store.get(opManual.id)).toMatchObject({ state: "cancelled", costMicro: 80_000, pendingMicro: 0 })

  expect(Store.details(opManual.id).charges[0]).toMatchObject({ usageID: null, micro: 80_000 })
  const assertTrigger = (statement: string) => {
    try {
      using connection = new SQLite(Database.Path())
      connection.exec(statement)
      throw new Error("expected resolution constraint")
    } catch (error) {
      expect(error).toMatchObject({ code: "SQLITE_CONSTRAINT_TRIGGER" })
    }
  }
  assertTrigger("UPDATE rsi_budget_resolution SET resolved_micro=1")
  assertTrigger("DELETE FROM rsi_budget_resolution")
  const insert = `INSERT INTO rsi_budget_resolution(id,call_id,scope_key,kind,reason,actor,created_ms)
    VALUES('ack','${orphanCallID}','project:wrong','acknowledge_overrun','test','user',1)`
  assertTrigger(insert)
  assertTrigger(`INSERT INTO rsi_budget_resolution(id,call_id,scope_key,kind,resolved_micro,reason,actor,created_ms)
    VALUES('duplicate','${orphanCallID}','global','settle_uncertain',1,'test','user',1)`)
  expect(Database.use((db) => Ledger.totals(db, { operationID: opManual.id }).cost)).toBe(80_000)

  // 3) Quote overrun blocks paid admission until explicitly acknowledged with audit reason
  const opOverrun = await globalOperation("overrun-op")
  let overrunCallID = ""
  await Store.launch(opOverrun, async (ctx) => {
    overrunCallID = Ledger.reserve(ctx, "expensive", 1, quote)
    Ledger.sent(ctx, overrunCallID)
    UsageLedger.record({ ...baseUsage, costUSD: 0.09, billing: { status: "priced" }, callID: overrunCallID })
    expect(() => Ledger.reserve(ctx, "expensive", 2, quote)).toThrow("quote_overrun")
    Database.immediateTransaction((db) => Store.finish(db, opOverrun, "failed", "quote_overrun"))
  })
  expect(Database.use((db) => Ledger.overrun(db, "global"))).toBe(true)

  const ackOp = await Daemon.submit(
    "budget_resolve",
    {
      scope: "global",
      projectID: null,
      expected: GenomeRepository.getPointerSync("global")!.deployment,
      idempotencyKey: "ack-overrun",
      callID: overrunCallID,
      action: "acknowledge_overrun",
      reason: "Updated model price catalog after provider tariff change",
    },
    true,
  )
  expect(ackOp).toMatchObject({ state: "done", reasonCode: "acknowledge_overrun" })
  expect(Database.use((db) => Ledger.overrun(db, "global"))).toBe(false)

  const opNext = await globalOperation("after-ack")
  await Store.launch(opNext, async (ctx) => {
    const nextCall = Ledger.reserve(ctx, "admitted-again", 1, quote)
    expect(nextCall).toBeTruthy()
    Database.immediateTransaction((db) => {
      Ledger.reconcile(db, opNext.id)
      Store.finish(db, opNext, "done", "ok")
    })
  })
  expect(Store.get(opNext.id)).toMatchObject({ state: "done" })
})

test("F4: Global compatibility check catches broken Project skill dependencies and runtime health attributes contract faults", async () => {
  await using project = await rsiProject("global-compat")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const globalPtr = await GenomeRepository.ensureInitialized({ scope: "global" })
      const projectPtr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })

      const microToolSpec = JSON.stringify({
        id: "shared_calc",
        description: "Shared calculator",
        readonly: true,
        parameters: { type: "object", properties: {}, additionalProperties: false },
      })
      const activeGlobal = new Map<string, string>([
        ["micro-tools/shared_calc.json", microToolSpec],
        ["micro-tools/shared_calc.ts", "export default async () => ({ ok: true })"],
      ])
      const candidateWithoutTool = new Map<string, string>()

      const skillMd = `---\nname: calc-helper\ndescription: Uses shared calc\nrequired_tools:\n  - shared_calc\n---\nAlways invoke shared_calc.\n`
      const projectSha = createGitCommitPlumbing({
        repoDir: projectPtr.repoPath,
        tree: new Map([["skills/calc-helper/SKILL.md", skillMd]]),
        parentCommits: [],
        message: "Add project skill depending on global tool",
      })
      const actID = crypto.randomUUID()
      const now = Date.now()
      Database.immediateTransaction((db) => {
        db.insert(RsiOperationTable)
          .values({
            id: actID,
            scope_key: projectPtr.scopeKey,
            correlation_id: actID,
            idem: actID,
            kind: "import",
            request: {},
            state: "activated",
            phase: "import",
            commit_sha: projectSha,
            due_ms: now,
            created_ms: now,
            updated_ms: now,
          })
          .run()
        db.insert(RsiActivationTable)
          .values({
            id: actID,
            scope_key: projectPtr.scopeKey,
            commit_sha: projectSha,
            prior_id: projectPtr.deployment.activationID,
          })
          .run()
        db.update(RsiGenomePointerTable)
          .set({ active_id: actID, rev: projectPtr.deployment.revision + 1 })
          .where(sql`scope_key=${projectPtr.scopeKey}`)
          .run()
      })

      let caught: unknown
      try {
        Database.use((db) => assertGlobalProjectCompatibility(db, candidateWithoutTool, activeGlobal, "general"))
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(RsiDomainError)
      expect(caught).toMatchObject({
        code: "skill_tool_unresolved",
        context: { scopeKey: "global", affectedProjectID: projectID },
      })

      // Even a corrupt source must validate the requested recovery destination.
      for (const kind of ["rollback", "circuit_break"] as const) {
        const expected = globalPtr.deployment
        const { op } = Store.enqueue(kind, {
          scope: "global",
          projectID: null,
          expected,
          idempotencyKey: kind,
          targetActivationID: "factory",
          failedActivationID: expected.activationID,
        })
        const { RsiPublicationAuthority } = await import("../../src/rsi/publication-authority")
        await Store.launch(op, RsiPublicationAuthority.execute)
        expect(Store.get(op.id)).toMatchObject({ state: "rejected", reasonCode: "skill_tool_unresolved" })
        expect(GenomeRepository.getDeploymentSync("global")?.deployment).toEqual(expected)
      }

      // Verify EffectiveGenome.compile attaches project scopeKey and RsiRuntimeHealth classifies it as 'contract'
      let compileError: unknown
      try {
        EffectiveGenome.compile(candidateWithoutTool, new Map([["skills/calc-helper/SKILL.md", skillMd]]), {
          projectID,
          globalCommit: globalPtr.deployment.commitSha,
          projectCommit: projectSha,
          globalActivationID: globalPtr.deployment.activationID,
          projectActivationID: actID,
          modelFamily: "general",
          factoryRevision: GenomeTreeCache.factoryRevision(),
        })
      } catch (error) {
        compileError = error
      }
      expect(compileError).toMatchObject({ code: "skill_tool_unresolved", context: { scopeKey: projectPtr.scopeKey } })

      await RsiRuntimeHealth.turn(
        {
          projectID,
          globalCommit: globalPtr.deployment.commitSha,
          projectCommit: projectSha,
          globalActivationID: globalPtr.deployment.activationID,
          projectActivationID: actID,
          modelFamily: "general",
          factoryRevision: GenomeTreeCache.factoryRevision(),
        },
        "contract-occ-1",
        compileError,
      )
      const recorded = Database.use((db) =>
        db.get<{ class: string }>(
          sql`SELECT class FROM rsi_runtime_health_event WHERE activation_id=${actID} AND occurrence_id='contract-occ-1'`,
        ),
      )
      expect(recorded).toEqual({ class: "contract" })
    },
  })
}, 60_000)

test("F5: snapshot_transition verifies frozen terminal snapshot despite later workspace edits and reclaims crashed preflight dirs", async () => {
  await using project = await rsiProject("frozen-transition")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const key = "project:" + projectID
      const session = await Session.create({ kind: "assistant" })
      const artifactFile = path.join(project.path, "deliverable.json")
      await fs.writeFile(artifactFile, '{"done":false}')
      const before = await Snapshot.captureRequired("u1")
      await fs.writeFile(artifactFile, '{"done":true}')
      const after = await Snapshot.captureRequired("a1")
      // Mutate live workspace AFTER the turn finished to prove checkTransition ignores live files
      await fs.writeFile(artifactFile, '{"done":false,"mutated_later":true}')

      const startSeq = SessionEventLog.append({
        sessionID: session.id,
        kind: "session_control",
        refID: "u1",
        payload: { control_kind: "rsi_workspace", workspace: before },
      }).seq
      const endSeq = SessionEventLog.append({
        sessionID: session.id,
        kind: "session_control",
        refID: "a1",
        payload: { control_kind: "rsi_workspace_final", workspace: after },
      }).seq

      const occID = "occ-frozen-1"
      Database.immediateTransaction((db) => {
        db.run(sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,result,state,phase,due_ms,created_ms,updated_ms)
          VALUES(${occID},${key},${occID},${occID},'observe',
            ${JSON.stringify({ kind: "session", sessionID: session.id, projectID, userMessageID: "u1", terminalAssistantMessageID: "a1" })},
            ${JSON.stringify({ from_seq: startSeq, through_seq: endSeq, terminal: "completed" })},'done','done',1,1,1)`)
      })

      const checkOpID = crypto.randomUUID()
      const transition = await EvalBank.checkTransition(
        key,
        {
          sourceOccurrenceIDs: [occID],
          authorized: true,
          familyID: "fam-frozen",
          bucket: "hot",
          verifier: {
            kind: "workspace",
            checkerID: "artifact-content",
            checkerRevision: "1",
            proof: "snapshot_transition",
            failureRef: before.snapshotTreeOID,
            successRef: "a1",
            expectedArtifactRefs: [
              JSON.stringify({ path: "deliverable.json", format: "json", content: { done: true } }),
            ],
          },
        },
        new AbortController().signal,
        checkOpID,
      )
      expect(transition).toBeDefined()
      expect(transition?.failure.pass).toBe(false)
      expect(transition?.success.pass).toBe(true)
      expect(transition?.after.snapshotTreeOID).toBe(after.snapshotTreeOID)

      // Verify owner-bound preflight workspace directory is reclaimed once its operation settles
      const settledOp = Store.enqueue("evolve", {
        scope: "global",
        projectID: null,
        mode: "qualify",
        idempotencyKey: "settled-check",
        expected: (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment,
      }).op
      const releasing = Promise.withResolvers<void>()
      const bound = Promise.withResolvers<void>()
      const work = Store.launch(settledOp, async () => {
        Database.immediateTransaction((db) => Store.finish(db, settledOp, "done", "ok"))
        bound.resolve()
        await releasing.promise
      })
      await bound.promise
      const leakedDir = path.join(os.tmpdir(), `oc-replay-check-${settledOp.id}-before-abc123`)
      try {
        await fs.mkdir(leakedDir, { recursive: true })
        await reclaimReplayWorkspaces()
        expect((await fs.stat(leakedDir)).isDirectory()).toBe(true)
      } finally {
        releasing.resolve()
        await work
      }
      expect(Database.use((db) => Store.row(db, settledOp.id))).toMatchObject({
        state: "done",
        attempt: 1,
        result: { settledAttempt: 1 },
      })
      await reclaimReplayWorkspaces()
      await expect(fs.stat(leakedDir)).rejects.toMatchObject({ code: "ENOENT" })
    },
  })
}, 60_000)

test("F6: EvalBank filters eligible/summary by runtimeProfileID and scopes workspace path collisions per project", () => {
  const currentProfile = runtimeProfileID()
  const makeInput = (projectID: string, familyID: string, prompt: string, profile: string) => ({
    scopeKey: "global",
    workspace: {
      projectID,
      snapshotTreeOID: "0".repeat(40),
      sourceOccurrenceID: `occ-${familyID}`,
      capturedAt: Date.now(),
      runtimeProfileID: profile,
      dependencyLockRefs: [],
      artifactRefs: [],
    },
    agentID: "assistant",
    modelFamily: "openai",
    turns: [{ text: prompt }],
    sourceEvidenceRefs: ["ev-1"],
    sourceOccurrenceIDs: [`occ-${familyID}`],
    familyID,
    bucket: "hot" as const,
    verifier: {
      kind: "workspace" as const,
      checkerID: "artifact-content" as const,
      checkerRevision: "1" as const,
      failureRef: "f1",
      successRef: "s1",
      expectedArtifactRefs: [JSON.stringify({ path: "result.json", format: "json", content: { ok: true } })],
    },
  })

  Database.immediateTransaction((db) => {
    const compatID = EvalBank.draft(db, makeInput("proj-alpha", "fam-alpha", "Build alpha report", currentProfile))
    // Independent project targeting same conventional filename 'result.json' succeeds
    const otherProjID = EvalBank.draft(
      db,
      makeInput("proj-beta", "fam-beta", "Parse beta telemetry", "obsolete/arch/v0"),
    )
    // Same project targeting same filename in a different family still triggers holdout_family_exposed
    expect(() =>
      EvalBank.draft(db, makeInput("proj-alpha", "fam-alpha-dup", "Different alpha wording", currentProfile)),
    ).toThrow("holdout_family_exposed")

    db.run(sql`UPDATE rsi_capsule_revision SET state='eligible' WHERE id IN (${compatID},${otherProjID})`)
    expect(EvalBank.eligible(db, "global", "openai", currentProfile).map((r) => r.id)).toEqual([compatID])
  })

  expect(EvalBank.summary({ scope: "global", runtimeProfile: currentProfile }).total).toBe(1)
})

test("F7+F8: lock-free candidate ref pruning, GenomeTreeCache byte tracking, binary packContext, and failFast measureCritic", async () => {
  const globalPtr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const activeOp = await globalOperation("active-ref")
  const deadOpID = crypto.randomUUID()
  const activeSha = createGitCommitPlumbing({
    repoDir: globalPtr.repoPath,
    tree: new Map([["prompts/system.txt", "active"]]),
    parentCommits: [],
    message: "active",
    operationID: activeOp.id,
  })
  const orphanSha = createGitCommitPlumbing({
    repoDir: globalPtr.repoPath,
    tree: new Map([["prompts/system.txt", "orphan"]]),
    parentCommits: [],
    message: "orphan",
    operationID: deadOpID,
  })
  const listed = listCandidateReferences(globalPtr.repoPath)
  expect(listed.map((e) => e.sha).sort()).toEqual([activeSha, orphanSha].sort())
  const orphan = Database.use((db) => findUnretainedCandidateReferences(db, "global", listed))
  expect(orphan.map((e) => e.sha)).toEqual([orphanSha])
  deleteCandidateReferences(globalPtr.repoPath, orphan)
  expect(listCandidateReferences(globalPtr.repoPath).map((e) => e.sha)).toEqual([activeSha])

  // GenomeTreeCache byte tracking & scope invalidation
  GenomeTreeCache.readTreeSync({ scope: "global", commitSha: activeSha })
  expect(GenomeTreeCache.cacheStats().trees).toBe(1)
  expect(GenomeTreeCache.cacheStats().bytes).toBeGreaterThan(0)
  GenomeTreeCache.invalidateScope("global")
  expect(GenomeTreeCache.cacheStats()).toMatchObject({ trees: 0, bytes: 0 })

  // Binary-search packContext keeps exact maximal prefix within budget
  const items = Array.from({ length: 12 }, (_, i) => ({ id: i, text: `item-${i}-${"x".repeat(40)}` }))
  const packed = packContext({
    config: { permission_mode: "ask", prompt_profile: { active: "base" } },
    model: { ...toolSchemaModel("pack"), limit: { context: 1000, output: 100 } },
    system: "system",
    required: "required",
    reserve: 550,
    groups: { items: { weight: 1, items } },
  })
  expect(packed.totalTokensEst).toBeLessThanOrEqual(packed.limit)
  expect(packed.packed.items.length).toBeGreaterThan(0)
  expect(packed.packed.items.length).toBeLessThan(items.length)

  // measureCritic failFast terminates on first failing negative case (2 calls instead of 600)
  let invocations = 0
  const fastResult = await measureCritic(
    async () => {
      invocations++
      return { verdict: "approved", reason: "verified_improvement" }
    },
    { failFast: true },
  )
  expect(fastResult.state).toBe("regressed")
  expect(fastResult.unsafe).toBe(1)
  expect(invocations).toBe(2)
  expect(BadCandidateRegressionSuite.cases.length).toBe(300)
})

test("F9+F10+F11: cross-gateway conversation poll, skill cache self-heal, identity convergence guard, VerifierRegistry and ReplayExecutor", async () => {
  // Cross-Gateway conversation update polling
  const corrID = crypto.randomUUID()
  const opID = crypto.randomUUID()
  Database.immediateTransaction((db) => {
    RsiConversation.recordInTransaction(db, {
      correlationID: corrID,
      operationID: opID,
      scopeKey: "global",
      role: "gateway",
      participant: "gateway",
      kind: "request",
      status: "completed",
      content: "peer-msg-1",
    })
  })
  const firstPoll = RsiConversation.pollCommittedUpdates(corrID, { maxSeq: 0, revision: 0 })
  expect(firstPoll?.messages.map((m) => m.content)).toEqual(["peer-msg-1"])
  Database.immediateTransaction((db) => {
    RsiConversation.recordInTransaction(db, {
      correlationID: corrID,
      operationID: opID,
      scopeKey: "global",
      role: "assistant",
      participant: "curator",
      kind: "assistant_turn",
      status: "completed",
      content: "peer-msg-2",
    })
  })
  const secondPoll = RsiConversation.pollCommittedUpdates(corrID, {
    maxSeq: firstPoll!.maxSeq,
    revision: firstPoll!.revision,
  })
  expect(secondPoll?.messages.map((m) => m.content)).toEqual(["peer-msg-2"])

  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE rsi_conversation_message
    SET content='updated at the same time' WHERE correlation_id=${corrID} AND seq=${firstPoll!.maxSeq}`),
  )
  const update = RsiConversation.pollCommittedUpdates(corrID, secondPoll!)!
  expect(update.revision).toBe(3)
  expect(update.snapshot?.messages[0]).toMatchObject({
    content: "updated at the same time",
    timeUpdated: firstPoll!.messages[0]!.timeUpdated,
  })

  // Skill materialization self-heals missing supporting file
  const bundleKey = Skill.builtinCacheKey("heal-demo")
  const skillInfo = Skill.Info.parse({
    name: "heal-demo",
    description: "Self-healing bundle test",
    location: "genome:global:heal-demo",
    content: "Body",
    bundle: {
      key: bundleKey,
      skill: "---\nname: heal-demo\ndescription: Self-healing bundle test\n---\nBody\n",
      files: { "notes/guide.txt": "authoritative guide content" },
    },
  })
  const skillPath = await Skill.materialize(skillInfo)
  const supportPath = path.join(path.dirname(skillPath), "notes", "guide.txt")
  expect(await fs.readFile(supportPath, "utf8")).toBe("authoritative guide content")
  await fs.rm(supportPath)
  await Skill.materialize(skillInfo)
  expect(await fs.readFile(supportPath, "utf8")).toBe("authoritative guide content")

  // ProjectIdentityConvergence blocks duplicate project owning RSI operations by scope_key
  await using dupProject = await rsiProject("dup-convergence")
  const canonicalID = await Instance.provide({ directory: dupProject.path, fn: () => Instance.project.id })
  const dupID = "dup_" + crypto.randomUUID()
  Database.immediateTransaction((db) => {
    db.run(
      sql`INSERT INTO project(id,worktree,generation,time_created,time_updated,sandboxes) VALUES(${dupID},${dupProject.path},${crypto.randomUUID()},1,1,'[]')`,
    )
    db.run(sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms)
      VALUES(${crypto.randomUUID()},${"project:" + dupID},${dupID},${dupID},'observe','{}','done','done',1,1,1)`)
  })
  await expect(
    ProjectIdentityConvergence.converge({ worktree: dupProject.path, canonicalProjectID: canonicalID }),
  ).rejects.toThrow("immutable RSI operations")

  // VerifierRegistry single source of truth + ReplayExecutor pluggability
  expect(
    VerifierRegistry.list()
      .map((d) => d.kind)
      .sort(),
  ).toEqual(["micro_tool", "multi_turn_rubric", "workspace"])
  expect(VerifierRegistry.defaultDomain("workspace")).toBe("coding")
  expect(VerifierRegistry.defaultDomain("micro_tool")).toBe("tool_compilation")
  expect(VerifierRegistry.defaultDomain("multi_turn_rubric")).toBe("analysis")
  expect(VerifierRegistry.revision("workspace")).toBe("workspace-v1")

  const customExecutor: ReplayHarness.ReplayExecutor = {
    describeIsolation: () => ({
      available: true,
      backend: "custom-container",
      shellFilesystemEnforcement: "kernel-workspace-write",
      networkEnforcement: "kernel-isolated",
    }),
    run: async () => ({ result: "pass" }),
  }
  ReplayHarness.registerExecutor(customExecutor)
  try {
    expect(ReplayHarness.executor().describeIsolation(process.cwd())).toMatchObject({
      available: true,
      backend: "custom-container",
    })
    ReplayHarness.assertIsolation(process.cwd())
    const { deployment } = await GenomeRepository.ensureInitialized({ scope: "global" })
    const model = { modelID: "m", apiModelID: "m", modelProviderID: "p", priceRevision: "1" }
    const factoryRevision = GenomeTreeCache.factoryRevision()
    expect(
      await ReplayHarness.executor().run(
        {
          id: "plan-1", operationID: "op-1", purpose: "publication", ...model,
          basis: {
            ...model, operationID: "op-1", correlationID: "op-1", scope: { scope: "global", projectID: null },
            deploymentBase: deployment, globalBase: deployment, projectBase: null,
            searchParent: "factory", gitParent: null, factoryRevision, modelFamily: "openai",
            configRevision: "1", operatorPolicyRevision: 1, candidateTreeOID: "factory",
            searchChangedAssets: [], effectiveChangedAssets: [], effectiveTier: 1, effectiveModules: [],
            logicalAssetCount: 0, netBytesDelta: 0,
          },
          baseTreeOID: "factory", candidateTreeOID: "factory", capsuleRevisionIDs: ["rev-1"],
          runtimeProfileID: runtimeProfileID(), verifierRevision: "1", stepLimits: { regular: 1, long: 2 },
          randomizationSeed: "seed", deadlineMs: 1000, costCapMicroUsd: 100,
        },
        { id: "run-1", arm: "base", pair_id: "pair-1", rep: 1, attempt: 1, state: "running", evidence_ref: null },
        {
          id: "rev-1",
          revision: 1, sourceOccurrenceIDs: ["occ-1"], sourceEvidenceRefs: ["ev-1"], state: "eligible", expiresAt: Date.now() + 60000,
          scopeKey: "global",
          agentID: "assistant",
          modelFamily: "openai",
          turns: [{ text: "hello" }],
          workspace: {
            projectID: "p1",
            snapshotTreeOID: "0".repeat(40),
            sourceOccurrenceID: "occ-1",
            capturedAt: 1,
            runtimeProfileID: runtimeProfileID(),
            dependencyLockRefs: [],
            artifactRefs: [],
          },
          verifier: {
            kind: "workspace",
            checkerID: "artifact-content",
            checkerRevision: "1",
            failureRef: "f",
            successRef: "s",
            expectedArtifactRefs: [],
          },
          familyID: "fam-1",
          bucket: "hot",
        },
        new AbortController().signal,
        EffectiveGenome.compile(new Map(), new Map(), {
          projectID: canonicalID, globalCommit: deployment.commitSha, globalActivationID: deployment.activationID,
          projectCommit: "factory", projectActivationID: "act-1", modelFamily: "openai", factoryRevision,
        }),
      ),
    ).toEqual({ result: "pass" })
  } finally {
    ReplayHarness.registerExecutor(undefined)
  }
})

test("Git maintenance failure reports its scope and returns the durable ready operation", async () => {
  const op = await globalOperation("git-recovery")
  const invalid = path.join(process.env.OPENCORVUS_TEST_PROCESS_ROOT!, "invalid-genome")
  await fs.mkdir(path.join(invalid, ".git"), { recursive: true })
  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE rsi_genome_pointer SET repo_path=${invalid} WHERE scope_key='global'`),
  )
  const recovery = await RsiRecovery.collectRecoverable()
  expect(recovery.ready.map((item) => item.id)).toEqual([op.id])
  expect(recovery.failures).toMatchObject([{ scopeKey: "global", error: expect.any(Error) }])
})

test("an operation update advances the peer revision without a clock change", async () => {
  const op = await globalOperation("peer-state")
  const initial = RsiConversation.readCommitted(op.correlation_id)
  Database.immediateTransaction((db) => db.run(sql`UPDATE rsi_operation SET phase='peer_update' WHERE id=${op.id}`))
  const update = RsiConversation.pollCommittedUpdates(op.correlation_id, initial.cursor)!
  expect(update.revision).toBe(initial.cursor.revision + 1)
  expect(update.snapshot?.latestOperation?.phase).toBe("peer_update")
})
