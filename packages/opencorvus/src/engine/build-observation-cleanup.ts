import path from "node:path"
import { EngineBuildObservationCleanupReceiptTable, EngineBuildObservationCleanupTable, EngineTaskTable } from "./engine.sql"
import { Database, and, asc, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { hostGit as runGit } from "@/util/git"
import { acquireControlLease, assertControlLeaseInTransaction, currentControlLeaseInTransaction, releaseControlLeaseInTransaction, renewControlLease } from "./control-lease"
import { Log } from "@/util/log"
import { ProjectMaintenanceFenceTable } from "@/project/project.sql"

const log = Log.create({ service: "engine.build-observation-cleanup" })

export class BuildObservationCleanupPendingError extends Error {
  constructor(
    readonly observationID: string,
    override readonly cause: unknown,
  ) {
    super(`Build observation cleanup ${observationID} remains pending`, { cause })
    this.name = "BuildObservationCleanupPendingError"
  }
}

export type BuildObservationCleanupRow = typeof EngineBuildObservationCleanupTable.$inferSelect & {
  status: "active" | "pending" | "retained" | "complete"
  attempts: number
  last_error: string | null
  time_updated: number
}

export type BuildObservationCleanupActivation = {
  leaseID: string
  ownerOccurrenceID: string
}

export type BegunBuildObservationCleanup = BuildObservationCleanupRow & {
  activation?: BuildObservationCleanupActivation
}

function project(db: Database.TxOrDb, row: typeof EngineBuildObservationCleanupTable.$inferSelect): BuildObservationCleanupRow {
  const receipts = db.select().from(EngineBuildObservationCleanupReceiptTable)
    .where(eq(EngineBuildObservationCleanupReceiptTable.observation_id, row.observation_id))
    .orderBy(asc(EngineBuildObservationCleanupReceiptTable.time_created), asc(EngineBuildObservationCleanupReceiptTable.id)).all()
  const latest = receipts.at(-1)
  return {
    ...row,
    status: receipts.some((receipt) => receipt.outcome === "complete") ? "complete" : latest?.outcome === "retained" ? "retained" : latest?.outcome === "failed" ? "pending" : "active",
    attempts: receipts.filter((receipt) => receipt.outcome !== "retained").length,
    last_error: latest?.outcome === "failed" ? latest.error : null,
    time_updated: latest?.time_created ?? row.time_created,
  }
}

export async function resolveBuildObservationGitDir(worktreeDir: string): Promise<string> {
  const args = ["rev-parse", "--git-common-dir"]
  const result = await runGit(args, { cwd: worktreeDir, timeoutProfile: "fast" })
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed with exit code ${result.exitCode}: ${result.stderr.toString().trim()}`,
    )
  }
  const value = result.text().trim()
  if (!value) throw new Error(`git ${args.join(" ")} returned an empty Git directory in ${worktreeDir}`)
  return path.resolve(worktreeDir, value)
}

export function beginBuildObservationCleanup(input: {
  observationID: string
  taskID: string
  gitDir: string
  now?: number
  activate?: boolean
}): BegunBuildObservationCleanup {
  const observationID = Identifier.schema("artifact").parse(input.observationID)
  const now = input.now ?? Date.now()
  const row = Database.immediateTransaction((db) => {
    const task = db
      .select({ projectID: EngineTaskTable.project_id })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.id, input.taskID))
      .get()
    if (!task) throw new Error(`Build observation cleanup Task does not exist: ${input.taskID}`)
    const projectFence = db
      .select({ operationID: ProjectMaintenanceFenceTable.operation_id })
      .from(ProjectMaintenanceFenceTable)
      .where(eq(ProjectMaintenanceFenceTable.project_id, task.projectID))
      .get()
    if (projectFence) {
      throw new Error(
        `Build observation cleanup cannot begin while Project ${task.projectID} maintenance ${projectFence.operationID} is active`,
      )
    }
    db.insert(EngineBuildObservationCleanupTable)
      .values({
        observation_id: observationID,
        task_id: input.taskID,
        git_dir: input.gitDir,
        time_created: now,
      })
      .onConflictDoNothing({ target: EngineBuildObservationCleanupTable.observation_id })
      .run()
    const row = db
      .select()
      .from(EngineBuildObservationCleanupTable)
      .where(eq(EngineBuildObservationCleanupTable.observation_id, observationID))
      .get()
    if (!row) throw new Error(`Build observation cleanup owner ${observationID} was not persisted`)
    if (row.task_id !== input.taskID || path.resolve(row.git_dir) !== path.resolve(input.gitDir)) {
      throw new Error(`Build observation cleanup owner ${observationID} identity drift`)
    }
    return project(db, row)
  })
  if (input.activate === false || row.status !== "active") return row
  const ownerOccurrenceID = Identifier.ascending("call")
  const acquired = acquireControlLease({
    target: "build_cleanup",
    targetID: observationID,
    ownerOccurrenceID,
    now,
    leaseMilliseconds: 120_000,
  })
  if (!acquired.acquired) {
    throw new BuildObservationCleanupPendingError(
      observationID,
      new Error(`owned by ${acquired.lease.owner_occurrence_id} until ${acquired.lease.expires_at}`),
    )
  }
  return { ...row, activation: { leaseID: acquired.lease.id, ownerOccurrenceID } }
}

export function renewBuildObservationCleanupActivation(
  observationID: string,
  activation: BuildObservationCleanupActivation,
): void {
  renewControlLease({
    target: "build_cleanup",
    targetID: observationID,
    leaseID: activation.leaseID,
    ownerOccurrenceID: activation.ownerOccurrenceID,
    leaseMilliseconds: 120_000,
  })
}

async function* stdinBytes(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes
}

async function deleteOwnedRefs(row: BuildObservationCleanupRow, signal: AbortSignal): Promise<void> {
  const prefix = `refs/opencorvus/build-observations/${row.observation_id}/`
  const gitDirArg = `--git-dir=${row.git_dir}`
  const list = await runGit([gitDirArg, "for-each-ref", "--format=%(refname)", prefix], {
    cwd: path.dirname(row.git_dir),
    timeoutProfile: "default",
    abort: signal,
  })
  if (list.exitCode !== 0) {
    throw new Error(`git for-each-ref ${prefix} failed with exit code ${list.exitCode}: ${list.stderr.toString().trim()}`)
  }
  const refs = list.text().split(/\r?\n/).map((value) => value.trim()).filter(Boolean)
  if (refs.length === 0) return
  const payload = Buffer.from(refs.map((refName) => `delete ${refName}\0\0`).join(""))
  const result = await runGit([gitDirArg, "update-ref", "--stdin", "-z"], {
    cwd: path.dirname(row.git_dir),
    timeoutProfile: "default",
    abort: signal,
    input: stdinBytes(payload),
  })
  if (result.exitCode !== 0) {
    throw new Error(`git update-ref --stdin -z for ${prefix} failed with exit code ${result.exitCode}: ${result.stderr.toString().trim()}`)
  }
  const verify = await runGit([gitDirArg, "for-each-ref", "--format=%(refname)", prefix], {
    cwd: path.dirname(row.git_dir),
    timeoutProfile: "default",
    abort: signal,
  })
  if (verify.exitCode !== 0 || verify.text().trim()) {
    throw new Error(`Build observation refs remain after cleanup for ${row.observation_id}`)
  }
}

export async function settleBuildObservationCleanup(input: {
  observationID: string
  releaseRetained?: boolean
  activation?: BuildObservationCleanupActivation
}, options?: {
  /** Test-only executor below the durable owner state machine. */
  deleteRefs?: (row: BuildObservationCleanupRow, signal: AbortSignal) => Promise<void>
  leaseMilliseconds?: number
  renewalMilliseconds?: number
  renewLease?: typeof renewControlLease
}): Promise<void> {
  const id = Identifier.schema("artifact").parse(input.observationID)
  const state = Database.use((db) => {
    const persisted = db.select().from(EngineBuildObservationCleanupTable)
      .where(eq(EngineBuildObservationCleanupTable.observation_id, id)).get()
    if (!persisted) return undefined
    const row = project(db, persisted)
    const lease = currentControlLeaseInTransaction(db, "build_cleanup", id)
    return {
      row,
      supersedeLeaseID:
        (row.status === "pending" || (row.status === "retained" && input.releaseRetained)) &&
        lease &&
        row.time_updated >= lease.time_activated
          ? lease.id
          : undefined,
    }
  })
  if (!state) throw new Error(`Build observation cleanup owner ${id} does not exist`)
  const { row } = state
  if (row.status === "complete") return
  if (row.status === "retained" && !input.releaseRetained) return
  const ownerOccurrenceID = input.activation?.ownerOccurrenceID ?? Identifier.ascending("call")
  const leaseMilliseconds = options?.leaseMilliseconds ?? 120_000
  const acquired = input.activation
    ? {
        acquired: true as const,
        lease: Database.use((db) => assertControlLeaseInTransaction(db, {
          target: "build_cleanup",
          targetID: id,
          leaseID: input.activation!.leaseID,
          ownerOccurrenceID,
          now: Date.now(),
        })),
      }
    : acquireControlLease({
        target: "build_cleanup",
        targetID: id,
        ownerOccurrenceID,
        now: Date.now(),
        leaseMilliseconds,
        supersedeLeaseID: state.supersedeLeaseID,
      })
  if (!acquired.acquired) {
    const settled = Database.use((db) => {
      const persisted = db.select().from(EngineBuildObservationCleanupTable)
        .where(eq(EngineBuildObservationCleanupTable.observation_id, id)).get()
      return persisted ? project(db, persisted) : undefined
    })
    if (settled?.status === "complete") return
    throw new BuildObservationCleanupPendingError(
      id,
      new Error(`owned by ${acquired.lease.owner_occurrence_id} until ${acquired.lease.expires_at}`),
    )
  }
  const owner = new AbortController()
  let renewalFailure: unknown
  const renewal = setInterval(() => {
    if (renewalFailure) {
      clearInterval(renewal)
      return
    }
    try {
      const renew = options?.renewLease ?? renewControlLease
      renew({
        target: "build_cleanup",
        targetID: id,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        leaseMilliseconds,
      })
    } catch (error) {
      renewalFailure = error
      clearInterval(renewal)
      owner.abort(error)
    }
  }, options?.renewalMilliseconds ?? 40_000)
  renewal.unref?.()
  try {
    await (options?.deleteRefs ?? deleteOwnedRefs)(row, owner.signal)
    if (renewalFailure) throw renewalFailure
    Database.immediateTransaction((db) => {
      const settledAt = Date.now()
      assertControlLeaseInTransaction(db, {
        target: "build_cleanup",
        targetID: id,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: settledAt,
      })
      db.insert(EngineBuildObservationCleanupReceiptTable).values({
        id: Identifier.deterministic("artifact", `build-cleanup-complete\0${id}`),
        observation_id: id,
        outcome: "complete",
        error: null,
        time_created: settledAt,
      }).onConflictDoNothing().run()
      // The receipt is terminal, so this owner is done. Reconciliation selects
      // an active row only once its lease has ended; keeping the lease alive
      // after the receipt would make the lease duration the real retry period.
      releaseControlLeaseInTransaction(db, {
        target: "build_cleanup",
        targetID: id,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: settledAt,
      })
    })
  } catch (cause) {
    if (renewalFailure || owner.signal.aborted) {
      throw new BuildObservationCleanupPendingError(id, renewalFailure ?? owner.signal.reason ?? cause)
    }
    Database.immediateTransaction((db) => {
      const settledAt = Date.now()
      assertControlLeaseInTransaction(db, {
        target: "build_cleanup",
        targetID: id,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: settledAt,
      })
      db.insert(EngineBuildObservationCleanupReceiptTable).values({
        id: Identifier.ascending("artifact"),
        observation_id: id,
        outcome: "failed",
        error: cause instanceof Error ? cause.message : String(cause),
        time_created: settledAt,
      }).run()
      // A failure receipt asks for another attempt. Reconciliation can only
      // give it one once this lease has ended.
      releaseControlLeaseInTransaction(db, {
        target: "build_cleanup",
        targetID: id,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: settledAt,
      })
    })
    throw new BuildObservationCleanupPendingError(id, cause)
  } finally {
    clearInterval(renewal)
  }
}

export async function reconcileBuildObservationCleanups(input: { projectID: string }): Promise<number> {
  const rows = Database.use((db) =>
    db.select({ cleanup: EngineBuildObservationCleanupTable })
      .from(EngineBuildObservationCleanupTable)
      .innerJoin(EngineTaskTable, eq(EngineTaskTable.id, EngineBuildObservationCleanupTable.task_id))
      .where(eq(EngineTaskTable.project_id, input.projectID))
      .all(),
  )
  const now = Date.now()
  const pending = Database.use((db) => rows.map((item) => {
    const row = project(db, item.cleanup)
    const lease = currentControlLeaseInTransaction(db, "build_cleanup", row.observation_id)
    return { row, lease }
  }).filter(({ row, lease }) =>
    row.status === "pending" ||
    (row.status === "active" && (!lease || lease.expires_at <= now)),
  ).map(({ row }) => row))
  // Each observation is independent and its row survives a failed pass for the
  // next attempt. This runs inside project open, so propagating one failure
  // would let a single stuck observation keep the Project from opening at all.
  for (const row of pending) {
    try {
      await settleBuildObservationCleanup({ observationID: row.observation_id })
    } catch (error) {
      if (error instanceof BuildObservationCleanupPendingError) continue
      log.error("build observation cleanup could not be settled during recovery", {
        observationID: row.observation_id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return pending.length
}

export function buildObservationCleanupRowsForTask(taskID: string): BuildObservationCleanupRow[] {
  return Database.use((db) =>
    db.select().from(EngineBuildObservationCleanupTable)
      .where(eq(EngineBuildObservationCleanupTable.task_id, taskID)).all().map((row) => project(db, row)),
  )
}

export function assertBuildObservationCleanupsCompleteInTransaction(
  db: Database.TxOrDb,
  taskIDs: readonly string[],
): void {
  for (const taskID of taskIDs) {
    const owners = db
      .select()
      .from(EngineBuildObservationCleanupTable)
      .where(eq(EngineBuildObservationCleanupTable.task_id, taskID))
      .all()
    for (const owner of owners) {
      const current = project(db, owner)
      if (current.status !== "complete") {
        throw new BuildObservationCleanupPendingError(
          current.observation_id,
          new Error(`Project deletion requires a complete Build observation cleanup receipt for Task ${taskID}`),
        )
      }
    }
  }
}
