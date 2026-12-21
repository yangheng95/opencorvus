import { evidenceProjection } from "../../src/rsi/evidence-projection"
import { afterAll, beforeEach, expect, test } from "bun:test"
import { Config } from "../../src/config/config"
import { Instance } from "../../src/project/instance"
import { ProjectTable } from "../../src/project/project.sql"
import { RsiDomainError } from "../../src/rsi/types"
import { GATEWAY_RUNTIME_CURATOR_PROMPT, RsiRuntimeCurator } from "../../src/rsi/runtime-curator"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { assessAutoEvolutionTrigger, scheduleGatewayCuration } from "../../src/rsi/learning-queue"
import { developmentEvidence } from "../../src/rsi/trace-projection"
import { settleOccurrence } from "../../src/rsi/occurrence"
import { RsiOperationStore } from "../../src/rsi/operation-store"
import { RsiFrictionEventTable, RsiOperationTable } from "../../src/rsi/rsi.sql"
import { Session } from "../../src/session"
import { SessionTable } from "../../src/session/session.sql"
import { Database, sql } from "../../src/storage/db"
import { resetMemoryDatabase } from "../fixture/memory"
import { rsiProject } from "./project"

const HOUR_MS = 3_600_000

afterAll(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
})

beforeEach(async () => {
  await Daemon.stop()
  RsiOperationStore.start()
  GenomeRepository.clearCaches()
  await resetMemoryDatabase()
})

function seedObservation(
  db: Database.TxOrDb,
  input: {
    projectID: string
    occurrenceID: string
    sessionID?: string
    kind: "session" | "task" | "mission"
    createdAt: number
    friction?: { fingerprint: string; kind: "verified_error_recovery" | "repeat_execution" }
    hotCapsule?: { scopeKey: string; familyID: string; expiresAt: number }
  },
) {
  const scopeKey = `project:${input.projectID}`
  const sessionID = input.sessionID ?? `ses_${input.occurrenceID}`
  db.insert(SessionTable)
    .values({
      id: sessionID,
      project_id: input.projectID,
      slug: sessionID,
      directory: `/tmp/${input.projectID}`,
      title: input.occurrenceID,
      version: "1",
      kind: "assistant",
    })
    .onConflictDoNothing()
    .run()
  const opID = crypto.randomUUID()
  db.insert(RsiOperationTable)
    .values({
      id: opID,
      scope_key: scopeKey,
      correlation_id: opID,
      idem: input.occurrenceID,
      kind: "observe",
      request: { kind: input.kind, projectID: input.projectID, sessionID },
      state: "done",
      phase: "observed",
      result: { terminal: input.kind === "task" ? "resolved" : input.kind === "mission" ? "accepted" : "completed" },
      due_ms: input.createdAt,
      created_ms: input.createdAt,
      updated_ms: input.createdAt,
    })
    .run()

  if (input.friction) {
    db.insert(RsiFrictionEventTable)
      .values({
        id: crypto.randomUUID(),
        project_id: input.projectID,
        session_id: sessionID,
        occurrence_id: input.occurrenceID,
        kind: input.friction.kind,
        fingerprint: input.friction.fingerprint,
        severity: "high",
        summary: input.friction.kind,
        evidence: {},
      })
      .run()
  }

  if (input.hotCapsule) {
    db.run(sql`INSERT INTO rsi_family(id, bucket) VALUES(${input.hotCapsule.familyID}, 'hot') ON CONFLICT DO NOTHING`)
    db.run(sql`
      INSERT INTO rsi_capsule_revision(id, scope_key, family_id, rev, spec_ref, verifier_ref, state, expires_ms)
      VALUES(
        ${crypto.randomUUID()},
        ${input.hotCapsule.scopeKey},
        ${input.hotCapsule.familyID},
        1,
        ${JSON.stringify({
          evidenceProjection,
          sourceOccurrenceIDs: [input.occurrenceID],
          turns: [{ text: `Resolved ${input.occurrenceID} build recovery`, requiredReplyRef: "sealed" }],
        })},
        '{}',
        'eligible',
        ${input.hotCapsule.expiresAt}
      )
    `)
  }
}

test("runtime settlements are strictly observe-only and the 24-hour preset window requires multi-day maturity before Gateway curation", async () => {
  await using projectA = await rsiProject("window-curation-a")
  await using projectB = await rsiProject("window-curation-b")
  let idA = ""
  let idB = ""

  await Instance.provide({
    directory: projectA.path,
    fn: async () => {
      idA = Instance.project.id
      const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID: idA })
      await Daemon.submit(
        "policy",
        {
          scope: "project",
          projectID: idA,
          expected: ptr.deployment,
          idempotencyKey: "enable-auto-a",
          autoEvolveEnabled: true,
        },
        true,
      )
      // Settle multiple real task occurrences back-to-back: only 'observe' facts are persisted.
      const rootSession = await Session.create({ kind: "root" })
      Database.immediateTransaction((db) => {
        for (let i = 1; i <= 4; i++) {
          settleOccurrence(db, {
            kind: "task",
            projectID: idA,
            sessionID: rootSession.id,
            taskID: `task-${i}`,
            ingressID: `ing-${i}`,
            dispositionID: `disp-${i}`,
            terminal: "resolved",
          })
        }
      })
    },
  })

  await Instance.provide({
    directory: projectB.path,
    fn: async () => {
      idB = Instance.project.id
      const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID: idB })
      await Daemon.submit(
        "policy",
        {
          scope: "project",
          projectID: idB,
          expected: ptr.deployment,
          idempotencyKey: "enable-auto-b",
          autoEvolveEnabled: true,
        },
        true,
      )
    },
  })

  const scopeA = `project:${idA}`
  const scopeB = `project:${idB}`

  const kindsAfterSettlements = Database.use((db) =>
    db.all<{ kind: string; n: number }>(
      sql`SELECT kind, count(*) AS n FROM rsi_operation WHERE scope_key = ${scopeA} GROUP BY kind ORDER BY kind`,
    ),
  )
  expect(kindsAfterSettlements).toEqual([
    { kind: "import", n: 1 },
    { kind: "observe", n: 4 },
    { kind: "policy", n: 1 },
  ])

  // Clear the 4 initial observations to test deterministic 24-hour window timestamps cleanly.
  Database.immediateTransaction((db) => {
    db.run(sql`DELETE FROM rsi_operation WHERE scope_key = ${scopeA} AND kind = 'observe'`)
  })

  // Anchor at 2026-12-17T08:00:00Z so Day 1 and Day 2 span two distinct UTC dates.
  const day1 = Date.parse("2026-12-17T08:00:00Z")
  const expiresAt = Math.max(day1, Date.now()) + 10 * 86_400_000

  // Cancelled or missing-terminal observations are ignored by readiness counts.
  Database.immediateTransaction((db) => {
    for (const [occurrenceID, terminal] of [
      ["stopped", "cancelled"],
      ["unknown", null],
    ] as const) {
      seedObservation(db, {
        projectID: idA,
        occurrenceID,
        kind: "task",
        createdAt: day1,
        friction: { fingerprint: "fp-build-err", kind: "verified_error_recovery" },
      })
      db.run(
        sql`UPDATE rsi_operation SET result=${JSON.stringify({ terminal })} WHERE scope_key=${scopeA} AND idem=${occurrenceID}`,
      )
    }
  })

  // A rapid 20-minute burst of 16 runs + 5 signals on Day 1 meets raw counts (16/15, 5/4)
  // yet remains in window_accumulating because the 24-hour preset window has not matured.
  Database.immediateTransaction((db) => {
    for (let i = 1; i <= 16; i++) {
      seedObservation(db, {
        projectID: idA,
        occurrenceID: `burst-${i}`,
        sessionID: `ses_day1_${(i % 3) + 1}`,
        kind: i % 3 === 0 ? "mission" : i % 2 === 0 ? "task" : "session",
        createdAt: day1 + i * 60_000,
        friction: i <= 5 ? { fingerprint: "fp-build-err", kind: "verified_error_recovery" } : undefined,
        hotCapsule: i <= 5 ? { scopeKey: scopeA, familyID: `fam-burst-${i}`, expiresAt } : undefined,
      })
    }
  })

  const duringBurst = Database.use((db) => assessAutoEvolutionTrigger(db, scopeA, { now: day1 + 30 * 60_000 }))
  expect(duringBurst).toMatchObject({
    ready: false,
    reason: "window_accumulating",
    newOccurrences: 16,
    requiredOccurrences: 15,
    activeDays: 1,
    requiredActiveDays: 2,
    windowElapsedHours: 0,
    windowRequiredHours: 24,
    recurringSignals: 5,
    requiredSignals: 4,
  })

  // Even 26 hours later without any Day-2 activity, activeDays is still 1 (< 2) -> prevents post-idle single-burst triggers.
  const idleAfterBurst = Database.use((db) => assessAutoEvolutionTrigger(db, scopeA, { now: day1 + 26 * HOUR_MS }))
  expect(idleAfterBurst).toMatchObject({
    ready: false,
    reason: "window_accumulating",
    activeDays: 1,
    requiredActiveDays: 2,
    windowElapsedHours: 25,
  })

  // Day 2 activity arrives (25 hours after Day 1) with another recurring signal -> window is now mature across 2 days!
  const day2 = day1 + 25 * HOUR_MS
  Database.immediateTransaction((db) => {
    seedObservation(db, {
      projectID: idA,
      occurrenceID: "day2-occ-1",
      sessionID: "ses_day2_1",
      kind: "task",
      createdAt: day2,
      friction: { fingerprint: "fp-build-err", kind: "repeat_execution" },
      hotCapsule: { scopeKey: scopeA, familyID: "fam-day2-1", expiresAt },
    })
  })

  const curateAt = day1 + 26 * HOUR_MS
  const scheduled = Database.immediateTransaction((db) =>
    scheduleGatewayCuration(db, { scope: "project", projectID: idA, now: curateAt }),
  )
  expect(scheduled.readiness).toMatchObject({
    ready: true,
    reason: "ready",
    newOccurrences: 17,
    activeDays: 2,
    windowElapsedHours: 25,
    recurringSignals: 6,
    signalSessions: 4,
  })
  expect(scheduled.scheduled).toMatchObject({
    kind: "evolve",
    state: "queued",
    scope_key: scopeA,
  })
  const ptrA = GenomeRepository.getPointerSync("project", idA)!
  expect(scheduled.scheduled?.request).toEqual({
    scope: "project",
    projectID: idA,
    expected: ptrA.deployment,
    idempotencyKey: `curate:rev${ptrA.deployment.revision}:after0:occ17`,
    mode: "curate",
    automatic: true,
    maxTier: 2,
  })

  // Concurrent patrol while curation is queued reports operation_in_flight.
  const inFlight = Database.use((db) => assessAutoEvolutionTrigger(db, scopeA, { now: curateAt + 1000 }))
  expect(inFlight).toMatchObject({ ready: false, reason: "operation_in_flight" })

  const failed = Database.immediateTransaction((db) => {
    RsiOperationStore.interrupt(db, scheduled.scheduled!, new RsiDomainError("provider_unavailable"))
    return RsiOperationStore.row(db, scheduled.scheduled!.id)
  })
  expect(failed.state).toBe("failed")
  const retryAt = curateAt + 120_000
  const retry = Database.immediateTransaction((db) =>
    scheduleGatewayCuration(db, { scope: "project", projectID: idA, now: retryAt }),
  )
  expect(retry.scheduled).toMatchObject({ state: "queued", scope_key: scopeA, created_ms: retryAt })
  expect(retry.readiness).toMatchObject({ newOccurrences: 17, recurringSignals: 6 })

  // A new observation arriving during the model decision belongs to the following window.
  Database.immediateTransaction((db) => {
    seedObservation(db, {
      projectID: idA,
      occurrenceID: "during-curation",
      kind: "mission",
      createdAt: retryAt + 10,
      friction: { fingerprint: "fp-build-err", kind: "verified_error_recovery" },
      hotCapsule: { scopeKey: scopeA, familyID: "next-window", expiresAt },
    })
  })
  const digest = RsiRuntimeCurator.buildWindowDigest({
    scope: "project",
    projectID: idA,
    activeActivationID: ptrA.deployment.activationID,
    allowBuiltinToolEvolution: false,
    now: retryAt,
  })
  expect(digest.summary).toMatchObject({ successfulOccurrences: 17, freshSignalOccurrences: 6 })
  expect(digest.evidence).toHaveLength(6)
  Database.immediateTransaction((db) => {
    RsiOperationStore.finish(db, retry.scheduled!, "done", "evolution_requested")
    const childID = crypto.randomUUID()
    db.insert(RsiOperationTable).values({
      id: childID,
      scope_key: scopeA,
      correlation_id: retry.scheduled!.correlation_id,
      idem: "curated:" + retry.scheduled!.id,
      kind: "evolve",
      request: { mode: "evolve", automatic: true, curation: { curationOperationID: retry.scheduled!.id } },
      state: "noop",
      phase: "noop",
      due_ms: retryAt + 20,
      created_ms: retryAt + 20,
      updated_ms: retryAt + 30,
    }).run()
  })
  expect(GenomeRepository.getPointerSync("project", idA)?.cycleCounter).toBe(1)
  const cooling = Database.use((db) => assessAutoEvolutionTrigger(db, scopeA, { now: retryAt + 2 * HOUR_MS }))
  expect(cooling).toMatchObject({
    reason: "cooldown_active",
    lastAutoEvolutionAt: retryAt,
    newOccurrences: 1,
    recurringSignals: 1,
    freshSignals: 1,
    nextEligibleAt: retryAt + 10 + 24 * HOUR_MS,
  })

  // Project B remains completely isolated.
  const projectBReadiness = Database.use((db) =>
    assessAutoEvolutionTrigger(db, scopeB, { now: curateAt + 2 * HOUR_MS }),
  )
  expect(projectBReadiness).toMatchObject({
    ready: false,
    reason: "window_accumulating",
    newOccurrences: 0,
    lastAutoEvolutionAt: null,
  })

  // Staged candidate blocks new automatic curations even after cooldown expires.
  Database.immediateTransaction((db) => {
    const stagedID = crypto.randomUUID()
    db.insert(RsiOperationTable)
      .values({
        id: stagedID,
        scope_key: scopeA,
        correlation_id: stagedID,
        idem: "staged-op-blocker",
        kind: "evolve",
        request: { scope: "project", projectID: idA, mode: "evolve", maxTier: 2 },
        state: "staged",
        phase: "staged",
        due_ms: curateAt + 25 * HOUR_MS,
        created_ms: curateAt + 25 * HOUR_MS,
        updated_ms: curateAt + 25 * HOUR_MS,
      })
      .run()
  })
  const whileStaged = Database.use((db) => assessAutoEvolutionTrigger(db, scopeA, { now: curateAt + 26 * HOUR_MS }))
  expect(whileStaged).toMatchObject({ ready: false, reason: "staged_approval_pending" })
}, 30000)

test("project patrol detects recurring exit sequences from ordinary work with only status evidence", async () => {
  await using project = await rsiProject("operational-evidence")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const scope = { scope: "project" as const, projectID }
      const ptr = await GenomeRepository.ensureInitialized(scope)
      const now = Date.now()
      const before = now - 25 * HOUR_MS
      Database.immediateTransaction((db) => {
        const record = (id: string, kind: "session" | "task" | "mission", createdAt: number, overlap = false) => {
          const sessionID = "ses_" + id
          seedObservation(db, { projectID, sessionID, kind, occurrenceID: id, createdAt })
          const user = "input-" + id
          const info = { role: "assistant", parentID: user, author: "work", time: { created: 1 } }
          db.run(sql`INSERT INTO message(id,session_id,time_created,time_updated,data)
            VALUES(${id},${sessionID},1,1,${JSON.stringify(info)})`)
          for (const seq of [1, 2]) {
            const ref = id + "-" + seq
            const start = seq === 1 ? 2 : overlap ? 3 : 5
            const end = seq === 1 ? 4 : 6
            const request = { type: "tool-request", tool: "bash", input: { command: id }, time: { start }, callID: ref }
            const outcome = { outcome: "completed", title: "Check", output: id, metadata: { exit: seq === 1 ? 127 : 0 }, time: { end } }
            db.run(sql`INSERT INTO tool_part_request(id,message_id,data,time_created)
              VALUES(${ref},${id},${JSON.stringify(request)},${start})`)
            db.run(sql`INSERT INTO tool_part_outcome(id,request_part_id,data,time_created)
              VALUES(${"end-" + ref},${ref},${JSON.stringify(outcome)},${end})`)
            db.run(sql`INSERT INTO session_event(session_id,seq,kind,ref_id,payload,time_created)
              VALUES(${sessionID},${seq},'tool_result',${ref},'{}',${end})`)
          }
          db.run(sql`UPDATE rsi_operation SET request=json_set(request,'$.userMessageID',${user}),
            result=json_set(result,'$.from_seq',1,'$.through_seq',2,'$.failed',json_array(${id + "-1"}),
              '$.verified',json_array(${id + "-2"})) WHERE kind='observe' AND idem=${id}`)
        }
        record("ordinary", "session", before)
        record("task-work", "task", before + 4)
        record("mission-work", "mission", now - 10)
        record("new-day", "session", now - 8)
        record("parallel", "session", now - 6, true)
        record("cancelled", "mission", now - 5)
        db.run(sql`UPDATE rsi_operation SET result=json_set(result,'$.terminal','cancelled') WHERE idem='cancelled'`)
        record("withheld", "session", now - 4)
        db.run(sql`INSERT INTO rsi_family VALUES('withheld','anchor_holdout')`)
        db.run(sql`INSERT INTO rsi_capsule_revision VALUES('withheld',${ptr.scopeKey},'withheld',1,
          '{"sourceOccurrenceIDs":["withheld"]}','{}','eligible',${now + HOUR_MS})`)
        for (let i = 0; i < 9; i++)
          seedObservation(db, { projectID, kind: "session", occurrenceID: "normal-" + i, createdAt: now - 3 })
      })
      const patrol = Database.immediateTransaction(db => scheduleGatewayCuration(db, { ...scope, now }))
      expect(patrol.readiness).toMatchObject({ reason: "ready", newOccurrences: 15, recurringSignals: 4, signalSessions: 4 })
      expect(patrol.scheduled?.request).toMatchObject({ mode: "curate", automatic: true })
      const digest = RsiRuntimeCurator.buildWindowDigest({
        ...scope, activeActivationID: ptr.deployment.activationID, allowBuiltinToolEvolution: false, now,
        windowOperationID: patrol.scheduled!.id,
      })
      expect(digest.evidence.map(row => row.occurrenceID).sort()).toEqual(["mission-work", "new-day", "ordinary", "task-work"])
      expect(digest.evidence[0]).toMatchObject({
        kind: "observed_command_exits", turns: [],
        parts: [{ tool: "bash", outcome: "completed", exit: 127 }, { tool: "bash", outcome: "completed", exit: 0 }],
      })
      expect(digest.workflowPatterns).toEqual([{
        toolSequence: "bash (exit 127) -> bash (exit 0)", occurrences: 4, kinds: ["observed_command_exits"],
      }])
      const after = developmentEvidence({ ...scope, window: { sinceMs: before + 4, throughMs: now } })
      expect(after.map(row => row.occurrenceID).sort()).toEqual(["mission-work", "new-day"])
    },
  })
}, 30000)

test("a checked first delivery informs a project without a second request or a failure label", async () => {
  const projectID = "prj_daily"
  const scope = { scope: "project" as const, projectID }
  const now = Date.now()
  const turns = [{ text: "Prepare the daily inventory review." }]
  Database.immediateTransaction(db => {
    db.insert(ProjectTable).values({ id: projectID, worktree: "/tmp/daily", sandboxes: [] }).run()
    seedObservation(db, { projectID, kind: "session", occurrenceID: "inventory", createdAt: now - 10 })
    const spec = {
      evidenceProjection,
      sourceOccurrenceIDs: ["inventory"], turns,
      transition: { failure: { pass: false }, success: { pass: true, checks: [{ path: "items", pass: true }] } },
    }
    db.run(sql`INSERT INTO rsi_family VALUES('daily','hot')`)
    db.run(sql`INSERT INTO rsi_capsule_revision VALUES('daily',${"project:" + projectID},'daily',1,${JSON.stringify(spec)},
      '{"kind":"workspace","proof":"snapshot_transition"}','eligible',${now + HOUR_MS})`)
  })
  expect(developmentEvidence(scope)).toEqual([{
    id: "daily", projectID, sessionID: "ses_inventory", occurrenceID: "inventory", kind: "verified_workspace_delivery",
    fingerprint: null, turns, parts: [],
  }])
  Database.immediateTransaction(db => {
    db.run(sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms)
      VALUES('trial',${"project:" + projectID},'trial','trial','evolve','{}','rejected','rejected',${now},${now},${now})`)
    for (const purpose of ["qualification", "publication"]) {
      db.run(sql`INSERT INTO rsi_evaluation_plan VALUES(${purpose},'trial',${purpose},'{}',${now},0,'passed')`)
      db.run(sql`INSERT INTO rsi_plan_member VALUES(${purpose},'daily','daily','{"bucket":"hot"}',1)`)
      for (const arm of ["base", "candidate"]) {
        const receipt = purpose === "publication" && arm === "candidate"
          ? { skills: [{ complete: true, load: "part_load" }] }
          : {}
        db.run(sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state,evidence_ref,started_ms,ended_ms)
          VALUES(${purpose + arm},${purpose},'daily',${arm},1,1,'pass',${JSON.stringify(receipt)},${now - 1},${now})`)
      }
    }
  })
  expect(developmentEvidence(scope)).toMatchObject([{
    qualification: { completed: 2, passed: 2, authorizedMemoryRuns: 0, withSkillLoad: 0 },
    loadedSkillTrials: { pairs: 1, basePassed: 1, candidatePassed: 1, baseCalls: 0, candidateCalls: 0 },
  }])
})

test("an authorized revised delivery reaches learning without inflating the recurring signal count", async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const now = Date.now()
  const projectID = "prj_shifts"
  const sessionID = "ses_day"
  const turns = [{ text: "Prepare today's handoff" }, { text: "Leave waiting cases with the original team" }]
  Database.immediateTransaction((db) => {
    db.insert(ProjectTable).values({ id: projectID, worktree: "/tmp/shifts", sandboxes: [] }).run()
    seedObservation(db, { projectID, sessionID, kind: "session", occurrenceID: "draft", createdAt: now - 20 })
    seedObservation(db, { projectID, sessionID, kind: "session", occurrenceID: "revision", createdAt: now - 10 })
    seedObservation(db, {
      projectID, kind: "task", occurrenceID: "repair", createdAt: now - 5,
      friction: { fingerprint: "repair", kind: "verified_error_recovery" },
      hotCapsule: { scopeKey: "global", familyID: "repair", expiresAt: now + HOUR_MS },
    })
    const facts = {
      evidenceProjection,
      sourceOccurrenceIDs: ["draft", "revision"],
      turns,
      transition: { failure: { pass: false }, success: { pass: true } },
    }
    db.run(sql`INSERT INTO rsi_family VALUES('shift','hot')`)
    db.run(sql`INSERT INTO rsi_capsule_revision VALUES('shift','global','shift',1,${JSON.stringify(facts)},
      '{"kind":"workspace","proof":"snapshot_transition"}','eligible',${now + HOUR_MS})`)
  })
  const digest = RsiRuntimeCurator.buildWindowDigest({
    scope: "global", projectID: null, activeActivationID: ptr.deployment.activationID,
    allowBuiltinToolEvolution: false, now,
  })
  expect(digest.summary).toMatchObject({ qualifiedEvidenceCount: 2, freshSignalOccurrences: 1, clusterCount: 1 })
  expect(digest.evidence.find((row) => row.id === "shift")).toEqual({
    id: "shift", projectID, sessionID, occurrenceID: "revision", kind: "verified_multi_turn_delivery",
    fingerprint: null, turns, parts: [],
  })
  const recent = developmentEvidence({ scope: "global", window: { sinceMs: now - 15, throughMs: now } })
  expect(recent.map((e) => e.occurrenceID)).toEqual(["repair"])
  expect(developmentEvidence({ scope: "global", sessionID }).map((e) => e.turns)).toEqual([turns])
}, 30000)

test("project patrol counts a revised checked artifact once across distinct authorized inputs", async () => {
  await using project = await rsiProject("revision-confidence")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const scope = { scope: "project" as const, projectID }
      const ptr = await GenomeRepository.ensureInitialized(scope)
      const now = Date.now()
      const before = now - 25 * HOUR_MS
      const seed = (id: string, options: { added?: boolean; copied?: boolean; holdout?: boolean; friction?: boolean } = {}) =>
        Database.immediateTransaction((db) => {
          const sessionID = "ses_" + id
          const sourceOccurrenceIDs = [id + "-first", id + "-last"]
          for (const [i, occurrenceID] of sourceOccurrenceIDs.entries()) {
            const userID = "input-" + occurrenceID
            const msg = "reply-" + occurrenceID
            const createdAt = id === "early" ? before + i : now - 10 + i
            seedObservation(db, {
              projectID, sessionID, occurrenceID, kind: "session", createdAt,
              friction: i && options.friction ? { kind: "repeat_execution", fingerprint: "repeat" } : undefined,
            })
            const seq = i * 2 + 1
            db.run(sql`UPDATE rsi_operation SET request=json_set(request,'$.userMessageID',${userID}),
              result=json_set(result,'$.from_seq',${seq},'$.through_seq',${seq + 1}) WHERE idem=${occurrenceID}`)
            const info = { role: "assistant", parentID: userID, copySources: i && options.copied ? ["prior"] : undefined }
            db.run(sql`INSERT INTO message(id,session_id,time_created,time_updated,data)
              VALUES(${msg},${sessionID},${createdAt},${createdAt},${JSON.stringify(info)})`)
            // The same assistant message can have both start and finish events.
            for (const n of [seq, seq + 1]) {
              db.run(sql`INSERT INTO session_event(session_id,seq,kind,ref_id,payload,time_created)
                VALUES(${sessionID},${n},'assistant_turn',${msg},'{}',${createdAt})`)
            }
            const files = i === 0 && options.added ? ["notes"] : ["delivery", "notes"]
            db.run(sql`INSERT INTO part(id,message_id,time_created,time_updated,data)
              VALUES(${"patch-" + msg},${msg},${createdAt},${createdAt},${JSON.stringify({ type: "patch", files })})`)
          }
          const spec = {
            evidenceProjection,
            sourceOccurrenceIDs, turns: [{ text: "First" }, { text: "Follow-up" }],
            transition: { failure: { pass: false }, success: { pass: true, checks: [{ path: "delivery", pass: true }] } },
          }
          db.run(sql`INSERT INTO rsi_family VALUES(${id},${options.holdout ? "anchor_holdout" : "hot"})`)
          db.run(sql`INSERT INTO rsi_capsule_revision VALUES(${id},${ptr.scopeKey},${id},1,${JSON.stringify(spec)},
            '{"kind":"workspace","proof":"snapshot_transition"}','eligible',${now + HOUR_MS})`)
        })
      const readiness = () => Database.use((db) => assessAutoEvolutionTrigger(db, ptr.scopeKey, { now }))
      seed("early")
      expect(readiness()).toMatchObject({ ready: false, freshSignals: 1, recurringSignals: 1, signalSessions: 1 })
      seed("new-delivery", { added: true })
      seed("copied", { copied: true })
      seed("sealed", { holdout: true })
      seed("repeat", { friction: true })
      seed("revised")
      expect(readiness()).toMatchObject({ freshSignals: 3, recurringSignals: 3, signalSessions: 3 })
      seed("another")
      seed("new-output", { added: true })
      const patrol = Database.immediateTransaction((db) => scheduleGatewayCuration(db, { ...scope, now }))
      expect(patrol.readiness).toMatchObject({ reason: "ready", recurringSignals: 4, signalSpanHours: 24 })
      expect(patrol.scheduled?.request).toMatchObject({ automatic: true, mode: "curate" })
      const digest = RsiRuntimeCurator.buildWindowDigest({
        ...scope, activeActivationID: ptr.deployment.activationID, allowBuiltinToolEvolution: false, now,
        windowOperationID: patrol.scheduled!.id,
      })
      expect(digest.summary).toMatchObject({ qualifiedEvidenceCount: 7, freshSignalOccurrences: 4, clusterCount: 1 })
      expect(digest.evidence.find((item) => item.id === "early")).toMatchObject({
        kind: "verified_workspace_revision", fingerprint: null, occurrenceID: "early-last",
      })
      expect(digest.evidence.find((item) => item.id === "new-delivery")?.kind).toBe("verified_multi_turn_delivery")
      Database.immediateTransaction((db) => {
        db.run(sql`UPDATE rsi_capsule_revision SET state='quarantined' WHERE id='another'`)
      })
      expect(readiness()).toMatchObject({ reason: "operation_in_flight", recurringSignals: 3 })
    },
  })
}, 30000)

test("window totals cover independent evidence and clusters beyond the curator context", async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const now = Date.now()
  Database.immediateTransaction((db) => {
    const projectID = "prj_digest"
    db.insert(ProjectTable).values({ id: projectID, worktree: "/tmp/prj_digest", sandboxes: [] }).run()
    for (let i = 0; i < 21; i++) {
      seedObservation(db, {
        projectID,
        occurrenceID: `observation-${i}`,
        kind: "task",
        createdAt: now - 1000 + i,
        friction: { fingerprint: `fp-${i}`, kind: "repeat_execution" },
        hotCapsule: { scopeKey: "global", familyID: `family-${i}`, expiresAt: now + HOUR_MS },
      })
    }
  })
  const digest = RsiRuntimeCurator.buildWindowDigest({
    scope: "global",
    projectID: null,
    activeActivationID: ptr.deployment.activationID,
    allowBuiltinToolEvolution: false,
    now,
  })
  expect(digest.summary).toMatchObject({ qualifiedEvidenceCount: 21, clusterCount: 21, freshSignalOccurrences: 21 })
  expect(digest.evidence).toHaveLength(20)
  expect(digest.clusters).toHaveLength(15)
  const tail = Database.use((db) => db.get<{ fingerprint: string }>(sql`
    SELECT e.fingerprint FROM rsi_capsule_revision r JOIN rsi_friction_event e
    ON e.occurrence_id=json_extract(r.spec_ref,'$.sourceOccurrenceIDs[0]') ORDER BY r.id DESC LIMIT 1`))!
  const focused = developmentEvidence({ scope: "global", focusFingerprints: [tail.fingerprint] })
  expect(focused[0]?.fingerprint).toBe(tail.fingerprint)
  expect(focused[0]?.turns).toEqual([{ text: "Resolved " + focused[0]!.occurrenceID + " build recovery" }])
  const revision = focused[0]!
  Database.immediateTransaction((db) => {
    seedObservation(db, { projectID: "prj_digest", occurrenceID: "later", kind: "mission", createdAt: now + 1 })
    db.run(sql`UPDATE rsi_capsule_revision SET spec_ref=json_set(spec_ref,
      '$.sourceOccurrenceIDs[#]','later','$.turns[#]',json_object('text','Future turn'))
      WHERE id=${revision.id}`)
  })
  const historical = developmentEvidence({ scope: "global", focusFingerprints: [tail.fingerprint], window: { sinceMs: 0, throughMs: now } })
  expect(historical[0]?.turns).toEqual(revision.turns)
})

test("lowering window thresholds for testing enables end-to-end streaming Gateway curation (noop de-noising and on-demand evolution dispatch)", async () => {
  const curatorReplies: unknown[] = []
  const capturedSystems: string[] = []
  const curatorInputs: string[] = []
  const proposerTools: string[][] = []
  const inspected: string[] = []
  const sseServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body = (await req.json()) as { messages?: Array<{ role?: string; content?: string }>; model?: string; tools?: { function: { name: string } }[] }
      const sys = body.messages?.find((m) => m.role === "system")?.content ?? ""
      capturedSystems.push(sys)
      const isCurator = sys.includes("Gateway Central RSI Runtime Curator")
      if (isCurator) curatorInputs.push(body.messages?.find((m) => m.role === "user")?.content ?? "")
      if (!isCurator) {
        proposerTools.push(body.tools?.map((tool) => tool.function.name).sort() ?? [])
        const receipt = body.messages?.find((m) => m.role === "tool")
        if (receipt?.content) inspected.push(receipt.content)
      }
      const inspect = !isCurator && proposerTools.length === 1
      const replyObj = isCurator
        ? (curatorReplies.shift() ?? { action: "noop", summary: "No systemic pattern found." })
        : { action: "noop", reason: "Proposer verified curated brief and elected noop." }
      const content = JSON.stringify(replyObj)
      const created = Math.floor(Date.now() / 1000)
      const id = `chatcmpl-curator-${crypto.randomUUID()}`
      const chunks = [
        {
          id,
          object: "chat.completion.chunk",
          created,
          model: body.model ?? "curator-test-model",
          choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
        },
        {
          id,
          object: "chat.completion.chunk",
          created,
          model: body.model ?? "curator-test-model",
          choices: [inspect ? {
            index: 0, delta: { content: "Inspecting the selected run.", tool_calls: [{
              index: 0, id: "inspect-run", type: "function",
              function: { name: "inspect_evidence", arguments: JSON.stringify({ refs: ["test-occ-3"] }) },
            }] }, finish_reason: "tool_calls",
          } : { index: 0, delta: { content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 48, completion_tokens: 24, total_tokens: 72 },
        },
      ]
      const payload = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`
      return new Response(payload, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "close",
        },
      })
    },
  })

  try {
    await using project = await rsiProject("lowered-test-window")
    let projectID = ""
    const apiURL = `http://127.0.0.1:${sseServer.port}/v1`
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        projectID = Instance.project.id
        await Config.updateProjectPatch({
          model: "local_curator/curator-test-model",
          small_model: "local_curator/curator-test-model",
          enabled_providers: ["local_curator"],
          provider: {
            local_curator: {
              npm: "@ai-sdk/openai-compatible",
              api: apiURL,
              options: { apiKey: "test-local-key" },
              models: {
                "curator-test-model": {
                  name: "Curator Test Model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  cost: { input: 0.5, output: 1.5, cache_read: 0, cache_write: 0 },
                  limit: { context: 128_000, output: 4096 },
                },
              },
            },
          },
        })
        const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
        // Lower thresholds for testing: 0h window, 2 min runs, 1 min signal.
        await Daemon.submit(
          "policy",
          {
            scope: "project",
            projectID,
            expected: ptr.deployment,
            idempotencyKey: "lower-for-test",
            autoEvolveEnabled: true,
            dailyBudgetUsd: 5,
            cooldownHours: 0,
            minTriggerOccurrences: 2,
            minTriggerSignals: 1,
          },
          true,
        )
      },
    })

    const scopeKey = `project:${projectID}`
    const t0 = Date.now() - 5000
    const expiresAt = t0 + 86_400_000

    // 1 run is still below minOccurrences = 2 even in testing mode.
    Database.immediateTransaction((db) => {
      seedObservation(db, {
        projectID,
        occurrenceID: "test-occ-1",
        kind: "task",
        createdAt: t0,
        friction: { fingerprint: "fp-build-err", kind: "verified_error_recovery" },
        hotCapsule: { scopeKey, familyID: "fam-test-1", expiresAt },
      })
    })
    expect(Database.use((db) => assessAutoEvolutionTrigger(db, scopeKey, { now: t0 + 100 }))).toMatchObject({
      ready: false,
      reason: "insufficient_occurrences",
      newOccurrences: 1,
      requiredOccurrences: 2,
    })

    // 2nd run reaches test-mode readiness immediately without a 24h block.
    Database.immediateTransaction((db) => {
      seedObservation(db, {
        projectID,
        occurrenceID: "test-occ-2",
        kind: "session",
        createdAt: t0 + 200,
      })
    })
    expect(Database.use((db) => assessAutoEvolutionTrigger(db, scopeKey, { now: t0 + 300 }))).toMatchObject({
      ready: true,
      reason: "ready",
      newOccurrences: 2,
      windowRequiredHours: 0,
    })

    // Round A: Gateway Hub patrols, streams Curator, Curator concludes sporadic noise -> noop (zero child evolve op).
    curatorReplies.push({
      action: "noop",
      summary: "Single isolated build hiccup across two test turns; skipping evolution request.",
    })
    Daemon.ensureStarted()
    const firstTick = await Daemon.runScheduledMaintenance()
    expect(firstTick).toEqual({ ran: true })
    expect(capturedSystems[0]).toContain(GATEWAY_RUNTIME_CURATOR_PROMPT.slice(0, 40))
    const summary = curatorInputs[0]!.split("\n").find(line => line.includes('"observationRequirements"'))!
    expect(JSON.parse(summary)).toMatchObject({
      activeDays: 1,
      observationRequirements: {
        cooldownHours: 0, minOccurrences: 2, minSignals: 1, minActiveDays: 1,
        minSignalSessions: 1, minObservationSpanHours: 0, minSignalSpanHours: 0,
      },
    })

    const afterNoopOps = Database.use((db) =>
      db.all<{ id: string; state: string; mode: string; reason: string }>(sql`
        SELECT id, state, json_extract(request, '$.mode') AS mode, json_extract(result, '$.reasonCode') AS reason
        FROM rsi_operation
        WHERE scope_key = ${scopeKey} AND kind = 'evolve'
        ORDER BY created_ms, rowid
      `),
    )
    expect(afterNoopOps).toEqual([
      expect.objectContaining({ mode: "curate", state: "noop", reason: "curated_noop" }),
    ])

    // Watermark advanced past test-occ-1 and test-occ-2 -> immediate re-patrol does not re-curate consumed records.
    expect(Database.use((db) => assessAutoEvolutionTrigger(db, scopeKey))).toMatchObject({
      ready: false,
      reason: "insufficient_occurrences",
      newOccurrences: 0,
    })
    const repeatTick = await Daemon.runScheduledMaintenance()
    expect(repeatTick).toEqual({ ran: false, reason: "window_accumulating" })

    const scope = { scope: "project" as const, projectID }
    async function setWindow(cooldownHours: number) {
      const expected = (await Daemon.overview(scope)).project!.deployment
      await Daemon.submit("policy", {
        ...scope, expected, cooldownHours, idempotencyKey: "change-window-" + cooldownHours,
      }, true)
    }
    await setWindow(24)

    // Round B: Accumulate 2 fresh runs after the watermark; Curator detects recurring pattern and requests targeted evolve.
    const t2 = Date.now() + 50
    await Bun.sleep(60)
    Database.immediateTransaction((db) => {
      seedObservation(db, {
        projectID,
        occurrenceID: "test-occ-3",
        kind: "task",
        createdAt: t2,
        friction: { fingerprint: "fp-build-err", kind: "verified_error_recovery" },
        hotCapsule: { scopeKey, familyID: "fam-test-2", expiresAt },
      })
      seedObservation(db, {
        projectID,
        occurrenceID: "test-occ-4",
        kind: "mission",
        createdAt: t2 + 5,
      })
    })

    curatorReplies.push({
      action: "request_evolution",
      mode: "evolve",
      summary: "Recurring build error recovery pattern verified across multiple window tasks.",
      hypothesis: "Distill a deterministic build-verification skill for this repository.",
      targetModules: ["skill"],
      recommendedTier: 1,
      focusFingerprints: ["fp-build-err"],
    })

    expect(Database.use(db => assessAutoEvolutionTrigger(db, scopeKey))).toMatchObject({
      reason: "cooldown_active", windowRequiredHours: 24,
    })
    // An already-running gateway must honor the changed policy on its own timer.
    await setWindow(0)
    const deadline = Date.now() + 25_000
    while (Date.now() < deadline) {
      const completed = Database.use((db) =>
        db.get(sql`
          SELECT 1 FROM rsi_operation
          WHERE scope_key = ${scopeKey} AND kind = 'evolve' AND json_extract(request,'$.mode')='evolve'
            AND state='noop'
        `),
      )
      if (completed) break
      await Bun.sleep(40)
    }

    const allEvolveOps = Database.use((db) =>
      db.all<{
        id: string
        correlationID: string
        state: string
        mode: string
        reason: string
        request: string
      }>(sql`
        SELECT id, correlation_id AS correlationID, state,
               json_extract(request, '$.mode') AS mode,
               json_extract(result, '$.reasonCode') AS reason,
               request
        FROM rsi_operation
        WHERE scope_key = ${scopeKey} AND kind = 'evolve'
        ORDER BY created_ms, rowid
      `),
    )
    expect(allEvolveOps).toHaveLength(3)
    const curateReqOp = allEvolveOps[1]!
    const dispatchedChildOp = allEvolveOps[2]!
    expect(curateReqOp).toMatchObject({
      mode: "curate",
      state: "done",
      reason: "evolution_requested",
    })
    expect(dispatchedChildOp.correlationID).toBe(curateReqOp.correlationID)
    expect(dispatchedChildOp).toMatchObject({ state: "noop", reason: "no_proposal" })
    const tools = ["inspect_evidence", "list_genome_assets", "read_genome_asset"]
    expect(proposerTools).toEqual([tools, tools])
    expect(inspected[0]).toContain("Resolved test-occ-3 build recovery")
    expect(Database.use((db) => db.all(sql`SELECT state, json_extract(quote,'$.decisionID') decision
      FROM rsi_budget_reservation WHERE op_id=${dispatchedChildOp.id} ORDER BY rowid`))).toEqual([
        { state: "settled", decision: "propose:" + dispatchedChildOp.id },
        { state: "settled", decision: "propose:" + dispatchedChildOp.id },
      ])
    const childReq = JSON.parse(dispatchedChildOp.request)
    expect(childReq).toMatchObject({
      scope: "project",
      projectID,
      mode: "evolve",
      automatic: true,
      maxTier: 1,
      targetModules: ["skill"],
      curation: {
        curationOperationID: curateReqOp.id,
        focusFingerprints: ["fp-build-err"],
        reviewedOccurrences: 2,
        reviewedSignals: 1,
      },
    })

    const curationLogs = Database.use((db) =>
      db.all<{ action: string; status: string; title: string }>(sql`
        SELECT action, status, title FROM rsi_audit_log
        WHERE scope_key = ${scopeKey} AND action = 'daemon_maintenance'
        ORDER BY time_created, rowid
      `),
    )
    expect(curationLogs).toEqual([
      { action: "daemon_maintenance", status: "noop", title: "Gateway window curation: no evolution needed" },
      { action: "daemon_maintenance", status: "ok", title: "Gateway window curation -> evolve" },
    ])
  } finally {
    sseServer.stop(true)
  }
}, 60000)

test("global automatic curation ignores stale clusters, enforces 24-hour multi-day cross-project maturity, and retains cancelled watermarks", async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  await Daemon.submit(
    "policy",
    {
      scope: "global",
      projectID: null,
      expected: ptr.deployment,
      idempotencyKey: "enable-global-auto",
      autoEvolveEnabled: true,
    },
    true,
  )

  const histAt = Date.parse("2026-12-10T08:00:00Z")
  const expiresAt = Date.parse("2027-01-15T00:00:00Z")

  Database.immediateTransaction((db) => {
    for (let i = 1; i <= 5; i++) {
      const pid = `prj_hist_${i}`
      db.insert(ProjectTable).values({ id: pid, worktree: `/tmp/${pid}`, sandboxes: [] }).onConflictDoNothing().run()
      seedObservation(db, {
        projectID: pid,
        occurrenceID: `hist-occ-${i}`,
        sessionID: `ses_hist_${i}`,
        kind: "task",
        createdAt: histAt + (i <= 2 ? 0 : 18 * HOUR_MS) + i * 1000,
        friction: { fingerprint: "fp-global-shared", kind: "verified_error_recovery" },
        hotCapsule: i <= 4 ? { scopeKey: "global", familyID: `global-fam-${i}`, expiresAt } : undefined,
      })
    }
    const prevID = crypto.randomUUID()
    const prevAt = histAt + 30 * HOUR_MS
    db.insert(RsiOperationTable)
      .values({
        id: prevID,
        scope_key: "global",
        correlation_id: prevID,
        idem: "curate:prev",
        kind: "evolve",
        request: { scope: "global", projectID: null, mode: "curate", automatic: true, maxTier: 2 },
        state: "noop",
        phase: "noop",
        due_ms: prevAt,
        created_ms: prevAt,
        updated_ms: prevAt,
      })
      .run()
  })

  // Stale historical cluster after cooldown stays idle until a new multi-day window accumulates.
  const staleAt = Date.parse("2026-12-15T08:00:00Z")
  expect(Database.use((db) => assessAutoEvolutionTrigger(db, "global", { now: staleAt }))).toMatchObject({
    ready: false,
    reason: "window_accumulating",
    newOccurrences: 0,
    qualifyingProjects: 0,
  })

  // Accumulate 15 fresh occurrences across 2 active days (Day 1 and Day 2, 26h span) with a fresh hit on the 5-project cluster.
  const winDay1 = Date.parse("2026-12-16T08:00:00Z")
  Database.immediateTransaction((db) => {
    for (let i = 1; i <= 15; i++) {
      const pid = `prj_hist_${((i - 1) % 5) + 1}`
      const at = i <= 8 ? winDay1 + i * 60_000 : winDay1 + 25 * HOUR_MS + i * 60_000
      seedObservation(db, {
        projectID: pid,
        occurrenceID: `fresh-occ-${i}`,
        sessionID: `ses_fresh_${i}`,
        kind: "session",
        createdAt: at,
        friction: i === 15 ? { fingerprint: "fp-global-shared", kind: "verified_error_recovery" } : undefined,
      })
    }
  })

  const checkAt = winDay1 + 26 * HOUR_MS
  const partial = Database.use((db) => assessAutoEvolutionTrigger(db, "global", { now: checkAt }))
  expect(partial).toMatchObject({
    reason: "insufficient_cross_project_clusters",
    qualifyingProjects: 1,
    recurringSignals: 0,
    freshSignals: 1,
  })
  Database.immediateTransaction((db) => {
    for (let i = 1; i <= 4; i++) {
      seedObservation(db, {
        projectID: `prj_hist_${i}`,
        occurrenceID: `verified-fresh-${i}`,
        kind: i <= 2 ? "task" : "mission",
        createdAt: winDay1 + (i <= 2 ? 1 : 25) * HOUR_MS,
        friction: { fingerprint: "fp-global-shared", kind: "verified_error_recovery" },
        hotCapsule: { scopeKey: "global", familyID: `global-fresh-${i}`, expiresAt },
      })
    }
  })
  const readyCheck = Database.use((db) => assessAutoEvolutionTrigger(db, "global", { now: checkAt }))
  expect(readyCheck).toMatchObject({
    ready: true,
    reason: "ready",
    newOccurrences: 19,
    activeDays: 2,
    qualifyingProjects: 5,
    recurringSignals: 4,
    freshSignals: 5,
  })

  const triggerTime = checkAt + 60_000
  const cancelled = Database.immediateTransaction((db) => {
    const { scheduled } = scheduleGatewayCuration(db, {
      scope: "global",
      projectID: null,
      now: triggerTime,
    })
    RsiOperationStore.cancel(db, scheduled!.id, "global")
    return RsiOperationStore.row(db, scheduled!.id)
  })
  expect(cancelled.state).toBe("cancelled")
  expect(GenomeRepository.getPointerSync("global")?.cycleCounter).toBe(0)

  const cooling = Database.use((db) => assessAutoEvolutionTrigger(db, "global", { now: triggerTime + 2 * HOUR_MS }))
  expect(cooling).toMatchObject({
    reason: "cooldown_active",
    lastAutoEvolutionAt: triggerTime,
    newOccurrences: 0,
    freshSignals: 0,
  })
})

test("trigger policy presets a 24-hour window, enforces bounds with 403 operator_policy_denied, and allows lowering for testing", async () => {
  const initial = (await Daemon.overview({ scope: "global" })).global
  expect(initial.triggerLimits).toEqual({
    minimum: { minOccurrences: 2, minSignals: 1, cooldownHours: 0 },
    maximum: { minOccurrences: 1000, minSignals: 200, cooldownHours: 720 },
  })
  expect(initial.triggerPolicy).toEqual({ minOccurrences: 15, minSignals: 4, cooldownHours: 24 })
  expect(initial.triggerReadiness).toMatchObject({
    ready: false,
    reason: "window_accumulating",
    requiredOccurrences: 15,
    requiredSignals: 4,
    cooldownHours: 24,
    windowRequiredHours: 24,
  })

  for (const [key, patch] of [
    ["below-occ", { minTriggerOccurrences: 1 }],
    ["below-sig", { minTriggerSignals: 0 }],
    ["below-win", { cooldownHours: -1 }],
    ["above-win", { cooldownHours: 721 }],
  ] as const) {
    await expect(
      Daemon.submit(
        "policy",
        { scope: "global", projectID: null, expected: initial.deployment, idempotencyKey: key, ...patch },
        true,
      ),
    ).rejects.toMatchObject({ status: 403, code: "operator_policy_denied" })
  }

  // Lowering thresholds for testing (0h window, 2 runs, 1 signal) succeeds cleanly.
  await Daemon.submit(
    "policy",
    {
      scope: "global",
      projectID: null,
      expected: initial.deployment,
      idempotencyKey: "test-mode-cadence",
      minTriggerOccurrences: 2,
      minTriggerSignals: 1,
      cooldownHours: 0,
    },
    true,
  )
  const testMode = (await Daemon.overview({ scope: "global" })).global
  expect(testMode.triggerPolicy).toEqual({ minOccurrences: 2, minSignals: 1, cooldownHours: 0 })

  // Custom multi-day production window (72h, 30 runs, 8 signals) also persists cleanly.
  await Daemon.submit(
    "policy",
    {
      scope: "global",
      projectID: null,
      expected: testMode.deployment,
      idempotencyKey: "long-term-cadence",
      minTriggerOccurrences: 30,
      minTriggerSignals: 8,
      cooldownHours: 72,
    },
    true,
  )
  const prodMode = (await Daemon.overview({ scope: "global" })).global
  expect(prodMode.triggerPolicy).toEqual({ minOccurrences: 30, minSignals: 8, cooldownHours: 72 })
  expect(prodMode.triggerReadiness).toMatchObject({
    requiredOccurrences: 30,
    requiredSignals: 8,
    cooldownHours: 72,
    windowRequiredHours: 72,
  })
})
