import { afterEach, beforeEach, expect, test } from "bun:test"
import { acquireControlLease, releaseControlLease } from "../../src/engine/control-lease"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import { createGitCommitPlumbing, GenomeRepository } from "../../src/rsi/genome-repo"
import { assessAutoEvolutionTrigger, lastSettledCurationWatermarkMs } from "../../src/rsi/learning-queue"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { RsiPublicationAuthority } from "../../src/rsi/publication-authority"
import { RsiRecovery } from "../../src/rsi/recovery"
import { RsiRuntimeHealth } from "../../src/rsi/runtime-health"
import { RsiOperationTable } from "../../src/rsi/rsi.sql"
import { admitWindow, observationWindow, parentWindow } from "../../src/rsi/trace-projection"
import { ProjectTable } from "../../src/project/project.sql"
import { Database, sql } from "../../src/storage/db"
import { resetMemoryDatabase } from "../fixture/memory"

beforeEach(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
  Store.start()
})
afterEach(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
})

async function job(maxTier = 2) {
  const { deployment: expected } = await GenomeRepository.ensureInitialized({ scope: "global" })
  return Store.enqueue("evolve", {
    scope: "global",
    projectID: null,
    expected,
    idempotencyKey: crypto.randomUUID(),
    automatic: true,
    mode: "curate",
    maxTier,
  }).op
}

test("shutdown interrupts the owned patrol and preserves a transferred operation with its physical lease", async () => {
  const settled = await job()
  Database.immediateTransaction((db) => Store.finish(db, settled, "noop", "curated_noop"))
  const prior = await job()
  const owned = await job()
  const claimed = Promise.withResolvers<void>()
  const wait = async ({ signal }: { signal: AbortSignal }) => {
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
  }
  const transferred = Store.launch(prior, wait)
  const local = Store.launch(owned, async (ctx) => {
    claimed.resolve()
    await wait(ctx)
  })
  await claimed.promise
  const targetID = "rsi:operation:" + prior.id
  const lease = {
    target: "lifecycle" as const,
    targetID,
    ownerOccurrenceID: "new-gateway",
    now: Date.now(),
    leaseMilliseconds: 60000,
  }
  const old = Database.use((db) => Store.row(db, prior.id)).lease_id!
  const next = acquireControlLease({ ...lease, supersedeLeaseID: old })
  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE rsi_operation SET lease_id=${next.lease.id} WHERE id=${prior.id}`),
  )
  await Store.stop()
  await Promise.all([transferred, local])
  expect(Database.use((db) => Store.row(db, prior.id))).toMatchObject({ state: "running", lease_id: next.lease.id })
  expect(Store.get(owned.id)).toMatchObject({ state: "failed", reasonCode: "operation_interrupted" })
  expect(Database.use((db) => lastSettledCurationWatermarkMs(db, "global"))).toBe(settled.created_ms)
  expect((await RsiRecovery.collectRecoverable()).nextWakeAt).toBe(next.lease.expires_at)
  releaseControlLease({ ...lease, leaseID: next.lease.id, now: Date.now() })
})

test("a superseded physical lease protects even a stale running row during handoff", async () => {
  const op = await job()
  const ready = Promise.withResolvers<void>()
  const owner = Store.launch(op, async ({ signal }) => {
    ready.resolve()
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
  })
  await ready.promise
  const original = Database.use((db) => Store.row(db, op.id)).lease_id!
  const input = {
    target: "lifecycle" as const,
    targetID: "rsi:operation:" + op.id,
    ownerOccurrenceID: "handoff",
    leaseMilliseconds: 60000,
    now: Date.now(),
    supersedeLeaseID: original,
  }
  const replacement = acquireControlLease(input)
  await Store.stop()
  await owner
  expect(Store.get(op.id)).toMatchObject({ state: "running", phase: "preparing" })
  releaseControlLease({ ...input, leaseID: replacement.lease.id, now: Date.now() })
})

test("settlement holds admission across drain and rollback restores the daemon", async () => {
  Daemon.ensureStarted()
  const gate = Daemon.acquireProcessSettlementGate()
  await Daemon.stop()
  expect(() => Daemon.ensureStarted()).toThrow(expect.objectContaining({ code: "provider_unavailable" }))
  gate.rollback()
  expect(await Daemon.runScheduledMaintenance()).toMatchObject({ ran: false, reason: "window_accumulating" })
})

test("recovered automatic owners share two physical slots and queued work resumes as capacity returns", async () => {
  const jobs = [await job(), await job(), await job()]
  const release = Promise.withResolvers<void>()
  const finish = async (ctx: import("../../src/rsi/operation-store").OperationContext) => {
    await release.promise
    Database.immediateTransaction((db) => Store.finish(db, ctx.op, "noop", "curated_noop"))
  }
  const owners = jobs.slice(0, 2).map((op) => Store.launch(op, finish))
  try {
    // An accidental admission must settle immediately so teardown can still
    // release the two deliberately blocked owners.
    await expect(Store.launch(jobs[2]!, async (ctx) => {
      Database.immediateTransaction((db) => Store.finish(db, ctx.op, "noop", "curated_noop"))
    })).rejects.toMatchObject({ code: "lease_busy" })
    expect(jobs.map((op) => Store.get(op.id).state)).toEqual(["running", "running", "queued"])
  } finally {
    release.resolve()
    await Promise.all(owners)
  }
  const recovered = await RsiRecovery.collectRecoverable()
  expect(recovered.ready.map((op) => op.id)).toEqual([jobs[2]!.id])
  await Store.launch(recovered.ready[0]!, finish)
  expect(Store.get(jobs[2]!.id)).toMatchObject({ state: "noop", reasonCode: "curated_noop" })
})

test("breaker retries use fresh identities after conflict and failure and roll back the original activation", async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const sha = createGitCommitPlumbing({
    repoDir: ptr.repoPath,
    tree: new Map([["prompts/system.txt", "Imported"]]),
    parentCommits: [],
    message: "import",
  })
  const id = crypto.randomUUID()
  Database.immediateTransaction((db) => {
    const at = Date.now()
    db.insert(RsiOperationTable)
      .values({
        id,
        scope_key: "global",
        correlation_id: id,
        idem: id,
        kind: "import",
        request: {},
        commit_sha: sha,
        state: "activated",
        phase: "import",
        created_ms: at,
        due_ms: at,
        updated_ms: at,
      })
      .run()
    db.run(sql`INSERT INTO rsi_activation(id,scope_key,commit_sha,prior_id,recovery_id)
      VALUES(${id},'global',${sha},${ptr.deployment.activationID},${ptr.deployment.activationID})`)
    db.run(sql`UPDATE rsi_genome_pointer SET active_id=${id},rev=rev+1 WHERE scope_key='global'`)
  })
  const expected = GenomeRepository.getPointerSync("global")!.deployment
  const key = "breaker:" + id
  for (const [suffix, state] of [
    ["", "conflict"],
    [":retry:1", "failed"],
  ] as const) {
    const { op } = Store.enqueue("circuit_break", {
      scope: "global",
      projectID: null,
      expected,
      failedActivationID: id,
      idempotencyKey: key + suffix,
    })
    Database.immediateTransaction((db) =>
      Store.finish(db, op, state, state === "conflict" ? "genome_conflict" : "operation_interrupted"),
    )
  }
  await RsiRuntimeHealth.record({
    scopeKey: "global",
    activationID: id,
    class: "resolve",
    occurrenceID: "fault",
    evidenceRef: sha,
    integrityFault: true,
  })
  expect(
    Database.use((db) => db.all(sql`SELECT idem,state FROM rsi_operation WHERE kind='circuit_break' ORDER BY rowid`)),
  ).toEqual([
    { idem: key, state: "conflict" },
    { idem: key + ":retry:1", state: "failed" },
    { idem: key + ":retry:2", state: "activated" },
  ])
  expect(GenomeRepository.getPointerSync("global")!.deployment.commitSha).toBe("factory")
})

test("all automatic modes enforce the kernel tier ceiling before execution", async () => {
  const op = await job(3)
  await Store.launch(op, RsiPublicationAuthority.execute)
  expect(Store.get(op.id)).toMatchObject({ state: "rejected", reasonCode: "tier_exceeded" })
})

test("same-millisecond observations split at admission, including an empty boundary and a child reading a settled parent", async () => {
  const { deployment: expected } = await GenomeRepository.ensureInitialized({ scope: "global" })
  const at = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(ProjectTable).values({ id: "scope", worktree: "/scope", sandboxes: [] }).run()
    function observe(id: string, kind: string, terminal: string) {
      db.insert(RsiOperationTable)
        .values({
          id,
          scope_key: "project:scope",
          idem: id,
          correlation_id: id,
          kind: "observe",
          request: { kind },
          result: { terminal },
          state: "done",
          phase: "observed",
          created_ms: at,
          updated_ms: at,
          due_ms: at,
        })
        .run()
    }
    function admit(id: string) {
      const op = db
        .insert(RsiOperationTable)
        .values({
          id,
          scope_key: "global",
          idem: id,
          correlation_id: id,
          kind: "evolve",
          request: { expected, automatic: true, mode: "curate" },
          state: "queued",
          phase: "queued",
          created_ms: at,
          updated_ms: at,
          due_ms: at,
        })
        .returning()
        .get()
      admitWindow(db, op)
      return op
    }
    Store.finish(db, admit("empty"), "noop", "curated_noop")
    observe("first", "session", "completed")
    const parent = admit("parent")
    observe("second", "task", "resolved")
    observe("third", "mission", "accepted")
    Store.finish(db, parent, "done", "evolution_requested")
    const window = parentWindow(parent.id, "global", parent.correlation_id)
    expect(
      db.all(sql`WITH ${observationWindow("global", window.sinceMs, window.throughMs, window.operationID)}
      SELECT occurrence FROM successful`),
    ).toEqual([{ occurrence: "first" }])
    expect(assessAutoEvolutionTrigger(db, "global", { now: at }).newOccurrences).toBe(2)
    expect(assessAutoEvolutionTrigger(db, "project:scope", { now: at }).newOccurrences).toBe(3)
  })
})
