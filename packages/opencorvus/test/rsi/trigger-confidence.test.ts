import { afterAll, beforeEach, expect, test } from "bun:test"
import { Database, sql } from "../../src/storage/db"
import { Instance } from "../../src/project/instance"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { assessAutoEvolutionTrigger, enqueueLearning, scheduleAutomaticEvolution } from "../../src/rsi/learning-queue"
import { RsiOperationStore } from "../../src/rsi/operation-store"
import { RsiFrictionEventTable, RsiOperationTable } from "../../src/rsi/rsi.sql"
import { ProjectTable } from "../../src/project/project.sql"
import { SessionTable } from "../../src/session/session.sql"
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
    kind: "session" | "task" | "mission"
    createdAt: number
    friction?: { fingerprint: string; kind: "verified_error_recovery" | "repeat_execution" }
    hotCapsule?: { scopeKey: string; familyID: string; expiresAt: number }
  },
) {
  const scopeKey = `project:${input.projectID}`
  const sessionID = `ses_${input.occurrenceID}`
  db.insert(SessionTable)
    .values({
      id: sessionID,
      project_id: input.projectID,
      slug: input.occurrenceID,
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
        ${JSON.stringify({ sourceOccurrenceIDs: [input.occurrenceID] })},
        '{}',
        'eligible',
        ${input.hotCapsule.expiresAt}
      )
    `)
  }
}

test("automatic learning requires multi-occurrence volume, multi-run signal confidence, cooldown, and isolates projects", async () => {
  await using projectA = await rsiProject("trigger-confidence-a")
  await using projectB = await rsiProject("trigger-confidence-b")
  let idA = ""
  let idB = ""
  await Instance.provide({
    directory: projectA.path,
    fn: async () => {
      idA = Instance.project.id
      await GenomeRepository.ensureInitialized({ scope: "project", projectID: idA })
    },
  })
  await Instance.provide({
    directory: projectB.path,
    fn: async () => {
      idB = Instance.project.id
      await GenomeRepository.ensureInitialized({ scope: "project", projectID: idB })
    },
  })

  const scopeA = `project:${idA}`
  const scopeB = `project:${idB}`
  const t0 = Date.now()
  const expiresAt = t0 + 86_400_000

  // A terminal observation must explicitly establish a successful outcome.
  Database.immediateTransaction((db) => {
    for (const [occurrenceID, terminal] of [
      ["stopped", "cancelled"],
      ["unknown", null],
    ] as const) {
      seedObservation(db, {
        projectID: idA,
        occurrenceID,
        kind: "task",
        createdAt: t0,
        friction: { fingerprint: "fp-build-err", kind: "verified_error_recovery" },
      })
      db.run(
        sql`UPDATE rsi_operation SET result=${JSON.stringify({ terminal })} WHERE scope_key=${scopeA} AND idem=${occurrenceID}`,
      )
    }
  })
  // 1 successful occurrence + 1 friction signal is below threshold.
  Database.immediateTransaction((db) => {
    seedObservation(db, {
      projectID: idA,
      occurrenceID: "occ-1",
      kind: "session",
      createdAt: t0,
      friction: { fingerprint: "fp-build-err", kind: "verified_error_recovery" },
      hotCapsule: { scopeKey: scopeA, familyID: "fam-a-1", expiresAt },
    })
  })
  const afterOne = Database.use((db) => enqueueLearning(db, idA, "obs-1", t0 + 1000))
  expect(afterOne?.readiness).toMatchObject({
    ready: false,
    reason: "insufficient_occurrences",
    newOccurrences: 1,
    requiredOccurrences: 5,
    recurringSignals: 1,
    requiredSignals: 3,
    freshSignals: 1,
  })

  // Reach 5 occurrences across session, task, and mission, but still only 1 signal.
  Database.immediateTransaction((db) => {
    seedObservation(db, { projectID: idA, occurrenceID: "occ-2", kind: "task", createdAt: t0 + 2000 })
    seedObservation(db, { projectID: idA, occurrenceID: "occ-3", kind: "mission", createdAt: t0 + 3000 })
    seedObservation(db, { projectID: idA, occurrenceID: "occ-4", kind: "session", createdAt: t0 + 4000 })
    seedObservation(db, { projectID: idA, occurrenceID: "occ-5", kind: "task", createdAt: t0 + 5000 })
  })
  const lowConfidence = Database.use((db) => assessAutoEvolutionTrigger(db, scopeA, { now: t0 + 6000 }))
  expect(lowConfidence).toMatchObject({
    ready: false,
    reason: "insufficient_signal_confidence",
    newOccurrences: 5,
    requiredOccurrences: 5,
    recurringSignals: 1,
    requiredSignals: 3,
  })

  // Add 2 more distinct qualified friction occurrences -> reaches confidence threshold (3/3 signals, 5/5 runs).
  Database.immediateTransaction((db) => {
    seedObservation(db, {
      projectID: idA,
      occurrenceID: "occ-6",
      kind: "task",
      createdAt: t0 + 7000,
      friction: { fingerprint: "fp-build-err", kind: "verified_error_recovery" },
      hotCapsule: { scopeKey: scopeA, familyID: "fam-a-2", expiresAt },
    })
    seedObservation(db, {
      projectID: idA,
      occurrenceID: "occ-7",
      kind: "mission",
      createdAt: t0 + 8000,
      friction: { fingerprint: "fp-build-err", kind: "repeat_execution" },
      hotCapsule: { scopeKey: scopeA, familyID: "fam-a-3", expiresAt },
    })
  })

  const triggerTime = t0 + 9000
  const triggered = Database.immediateTransaction((db) => enqueueLearning(db, idA, "obs-7", triggerTime))
  expect(triggered?.readiness).toMatchObject({
    ready: true,
    reason: "ready",
    newOccurrences: 7,
    recurringSignals: 3,
    freshSignals: 3,
  })
  expect(triggered?.scheduled).toMatchObject({
    kind: "evolve",
    state: "queued",
    scope_key: scopeA,
  })
  // The automatic request addresses the full project evidence set.
  expect(triggered?.scheduled?.request).toEqual({
    scope: "project",
    projectID: idA,
    expected: GenomeRepository.getPointerSync("project", idA)!.deployment,
    idempotencyKey: `auto:crystallize:rev1:after0:occ7`,
    mode: "crystallize",
    automatic: true,
    maxTier: 2,
  })

  // Concurrent / repeat settlement while queued is blocked as operation_in_flight.
  const whileInFlight = Database.immediateTransaction((db) => enqueueLearning(db, idA, "obs-7", triggerTime + 500))
  expect(whileInFlight?.readiness).toMatchObject({
    ready: false,
    reason: "operation_in_flight",
  })

  // Settle automatic op and verify cooldown window + project B isolation.
  Database.immediateTransaction((db) => {
    db.run(sql`UPDATE rsi_operation SET state = 'noop', phase = 'noop' WHERE id = ${triggered!.scheduled!.id}`)
  })
  const duringCooldown = Database.use((db) => assessAutoEvolutionTrigger(db, scopeA, { now: triggerTime + HOUR_MS }))
  expect(duringCooldown).toMatchObject({
    ready: false,
    reason: "cooldown_active",
    lastAutoEvolutionAt: triggerTime,
    nextEligibleAt: triggerTime + 6 * HOUR_MS,
  })

  const projectBReadiness = Database.use((db) => assessAutoEvolutionTrigger(db, scopeB, { now: triggerTime + HOUR_MS }))
  expect(projectBReadiness).toMatchObject({
    ready: false,
    reason: "insufficient_occurrences",
    newOccurrences: 0,
    lastAutoEvolutionAt: null,
  })

  Database.immediateTransaction((db) => {
    db.run(sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms)
      VALUES(${crypto.randomUUID()},${scopeA},'calibration','qualification-only','evolve','{"mode":"qualify"}','done','done',${t0},${t0},${t0})`)
  })
  expect(GenomeRepository.getPointerSync("project", idA)?.cycleCounter).toBe(1)
  // After cooldown expires with zero new runtime observations, still waits for new runs.
  const postCooldownIdle = Database.use((db) =>
    assessAutoEvolutionTrigger(db, scopeA, { now: triggerTime + 7 * HOUR_MS }),
  )
  expect(postCooldownIdle).toMatchObject({
    ready: false,
    reason: "insufficient_occurrences",
    newOccurrences: 0,
    freshSignals: 0,
  })

  // Staged approval blocks new automatic cycles even after cooldown.
  Database.immediateTransaction((db) => {
    const stagedID = crypto.randomUUID()
    db.insert(RsiOperationTable)
      .values({
        id: stagedID,
        scope_key: scopeA,
        correlation_id: stagedID,
        idem: "staged-op-blocker",
        kind: "evolve",
        request: { scope: "project", projectID: idA, mode: "evolve", maxTier: 3 },
        state: "staged",
        phase: "staged",
        due_ms: triggerTime + 7 * HOUR_MS,
        created_ms: triggerTime + 7 * HOUR_MS,
        updated_ms: triggerTime + 7 * HOUR_MS,
      })
      .run()
  })
  const whileStaged = Database.use((db) => assessAutoEvolutionTrigger(db, scopeA, { now: triggerTime + 8 * HOUR_MS }))
  expect(whileStaged).toMatchObject({
    ready: false,
    reason: "staged_approval_pending",
  })
}, 30000)

test("global automatic evolution ignores stale historical clusters and requires fresh cross-project observations", async () => {
  await GenomeRepository.ensureInitialized({ scope: "global" })
  const t0 = Date.now() - 24 * HOUR_MS
  const expiresAt = Date.now() + 86_400_000

  Database.immediateTransaction((db) => {
    for (let i = 1; i <= 5; i++) {
      const pid = `prj_hist_${i}`
      db.insert(ProjectTable)
        .values({ id: pid, worktree: `/tmp/${pid}`, sandboxes: [] })
        .onConflictDoNothing()
        .run()
      seedObservation(db, {
        projectID: pid,
        occurrenceID: `hist-occ-${i}`,
        kind: "task",
        createdAt: t0 + i * 1000,
        friction: { fingerprint: "fp-global-shared", kind: "verified_error_recovery" },
        hotCapsule: i <= 3 ? { scopeKey: "global", familyID: `global-fam-${i}`, expiresAt } : undefined,
      })
    }
    // Simulate a previous global automatic evolution cycle completed after those historical events.
    const prevID = crypto.randomUUID()
    const prevAt = t0 + 60_000
    db.insert(RsiOperationTable)
      .values({
        id: prevID,
        scope_key: "global",
        correlation_id: prevID,
        idem: "auto:evolve:prev",
        kind: "evolve",
        request: { scope: "global", projectID: null, mode: "evolve", automatic: true, maxTier: 2 },
        state: "noop",
        phase: "noop",
        due_ms: prevAt,
        created_ms: prevAt,
        updated_ms: prevAt,
      })
      .run()
  })

  // Past cooldown, stale historical cluster alone MUST NOT re-trigger global evolution.
  const staleCheck = Database.use((db) => assessAutoEvolutionTrigger(db, "global", { now: Date.now() }))
  expect(staleCheck).toMatchObject({
    ready: false,
    reason: "insufficient_occurrences",
    newOccurrences: 0,
    qualifyingProjects: 0,
  })

  // Add 5 fresh observations after the watermark, including a fresh hit on the 5-project cluster.
  const freshAt = Date.now()
  Database.immediateTransaction((db) => {
    for (let i = 1; i <= 5; i++) {
      const pid = `prj_hist_${i}`
      seedObservation(db, {
        projectID: pid,
        occurrenceID: `fresh-occ-${i}`,
        kind: "session",
        createdAt: freshAt + i * 10,
        friction: i === 5 ? { fingerprint: "fp-global-shared", kind: "verified_error_recovery" } : undefined,
      })
    }
  })

  const readyCheck = Database.use((db) => assessAutoEvolutionTrigger(db, "global", { now: freshAt + 5000 }))
  expect(readyCheck).toMatchObject({
    ready: true,
    reason: "ready",
    newOccurrences: 5,
    qualifyingProjects: 5,
    recurringSignals: 3,
    freshSignals: 1,
  })

  const triggerTime = freshAt + 6000
  const cancelled = Database.immediateTransaction((db) => {
    const { scheduled } = scheduleAutomaticEvolution(db, {
      scope: "global",
      projectID: null,
      mode: "evolve",
      now: triggerTime,
    })
    RsiOperationStore.cancel(db, scheduled!.id, "global")
    return RsiOperationStore.row(db, scheduled!.id)
  })
  expect(cancelled.state).toBe("cancelled")
  expect(GenomeRepository.getPointerSync("global")?.cycleCounter).toBe(1)
  const cooling = Database.use((db) => assessAutoEvolutionTrigger(db, "global", { now: triggerTime + HOUR_MS }))
  expect(cooling).toMatchObject({
    reason: "cooldown_active",
    lastAutoEvolutionAt: triggerTime,
    newOccurrences: 0,
    freshSignals: 0,
  })
  const afterCancel = Database.use((db) => assessAutoEvolutionTrigger(db, "global", { now: triggerTime + 7 * HOUR_MS }))
  expect(afterCancel).toMatchObject({ reason: "insufficient_occurrences", newOccurrences: 0, freshSignals: 0 })
})

test("trigger policy enforces Kernel floors and persists valid operator cadence settings", async () => {
  const initial = (await Daemon.overview({ scope: "global" })).global
  expect(initial.triggerLimits).toEqual({
    minimum: { minOccurrences: 3, minSignals: 2, cooldownHours: 1 },
    maximum: { minOccurrences: 200, minSignals: 100, cooldownHours: 168 },
  })
  expect(initial.triggerPolicy).toEqual({ minOccurrences: 5, minSignals: 3, cooldownHours: 6 })
  expect(initial.triggerReadiness).toMatchObject({
    ready: false,
    reason: "insufficient_occurrences",
    requiredOccurrences: 5,
    requiredSignals: 3,
    cooldownHours: 6,
  })

  for (const [key, patch] of [
    ["floor-occ", { minTriggerOccurrences: 2 }],
    ["floor-sig", { minTriggerSignals: 1 }],
    ["floor-cd", { cooldownHours: 0 }],
  ] as const) {
    await expect(
      Daemon.submit(
        "policy",
        { scope: "global", projectID: null, expected: initial.deployment, idempotencyKey: key, ...patch },
        true,
      ),
    ).rejects.toMatchObject({ status: 403, code: "operator_policy_denied" })
  }

  await Daemon.submit(
    "policy",
    {
      scope: "global",
      projectID: null,
      expected: initial.deployment,
      idempotencyKey: "custom-cadence",
      minTriggerOccurrences: 8,
      minTriggerSignals: 4,
      cooldownHours: 12,
    },
    true,
  )
  const updated = (await Daemon.overview({ scope: "global" })).global
  expect(updated.triggerPolicy).toEqual({ minOccurrences: 8, minSignals: 4, cooldownHours: 12 })
  expect(updated.triggerReadiness).toMatchObject({
    requiredOccurrences: 8,
    requiredSignals: 4,
    cooldownHours: 12,
  })
})
