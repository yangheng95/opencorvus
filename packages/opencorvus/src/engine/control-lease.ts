import { Identifier } from "@/id/id"
import { isLaterLease } from "./control-lease-order"
import { Log } from "@/util/log"
import { Database, and, desc, eq, gt, sql, type SQL } from "@/storage/db"
import {
  EngineControlActivationLeaseGrantTable,
  EngineControlActivationLeaseTable,
  type EngineControlActivationTarget,
} from "./engine.sql"

const log = Log.create({ service: "control-lease" })
const releaseWaiters = new Map<string, Set<() => void>>()

function releaseWaiterKey(target: EngineControlActivationTarget, targetID: string): string {
  return `${target}\0${targetID}`
}

export function subscribeControlLeaseRelease(
  target: EngineControlActivationTarget,
  targetID: string,
  listener: () => void,
): () => void {
  const key = releaseWaiterKey(target, targetID)
  let waiters = releaseWaiters.get(key)
  if (!waiters) {
    waiters = new Set()
    releaseWaiters.set(key, waiters)
  }
  waiters.add(listener)
  return () => {
    const current = releaseWaiters.get(key)
    current?.delete(listener)
    if (current?.size === 0) releaseWaiters.delete(key)
  }
}

function notifyControlLeaseReleased(target: EngineControlActivationTarget, targetID: string): void {
  const waiters = releaseWaiters.get(releaseWaiterKey(target, targetID))
  if (!waiters || waiters.size === 0) return
  for (const listener of [...waiters]) listener()
}

/**
 * The exact lease this caller held is no longer current. Distinct from every
 * transient failure — a busy database, shutdown in progress — because the
 * correct reactions differ: a lost fence ends renewal and defers to the new
 * owner, a transient failure retries.
 */
export class ControlLeaseFenceLostError extends Error {
  override readonly name = "ControlLeaseFenceLostError"
}

export type ControlLease = typeof EngineControlActivationLeaseTable.$inferSelect

/** One indexed winner seek per requested target, in one database statement. */
export function currentControlLeaseRowsSQL(target: EngineControlActivationTarget, targetIDs: readonly string[]) {
  if (targetIDs.length === 0) throw new Error("Current lease query requires at least one target")
  const requested = sql.join(
    [...new Set(targetIDs)].map((id) => sql`(${id})`),
    sql`, `,
  )
  return sql`
    WITH requested(target_id) AS (VALUES ${requested})
    SELECT lease.* FROM requested
    JOIN engine_control_activation_lease AS lease ON lease.id=(
      SELECT latest.id FROM engine_control_activation_lease AS latest
      WHERE latest.target=${target} AND latest.target_id=requested.target_id
      ORDER BY latest.time_activated DESC, latest.id DESC LIMIT 1
    )
  `
}

export function currentControlLeasesInTransaction(
  db: Database.TxOrDb,
  target: EngineControlActivationTarget,
  targetIDs: readonly string[],
): Map<string, ControlLease> {
  if (targetIDs.length === 0) return new Map()
  return new Map(db.all<ControlLease>(currentControlLeaseRowsSQL(target, targetIDs)).map((row) => [row.target_id, row]))
}

export function currentControlLeaseInTransaction(
  db: Database.TxOrDb,
  target: EngineControlActivationTarget,
  targetID: string,
): ControlLease | undefined {
  // The target/time/id index seeks the winner directly, regardless of retained
  // attempt history. Expiry is evaluated by the caller on that exact winner.
  return currentControlLeasesInTransaction(db, target, [targetID]).get(targetID)
}

/** Correlated lookup for projections that already selected a physical attempt. */
export function latestControlLeaseGrantExpirySQL(leaseID: SQL) {
  const grant = EngineControlActivationLeaseGrantTable
  return sql<number | null>`(
    SELECT ${grant.expires_at} FROM ${grant}
    WHERE ${grant.lease_id} = ${leaseID} ORDER BY ${grant.ordinal} DESC LIMIT 1
  )`
}

// The current expiry can only be shortened without a new grant by a handback.
// Read both facts in one snapshot so a clock regression cannot revive it.
export function controlLeaseAuthorityInTransaction(
  db: Database.TxOrDb,
  target: EngineControlActivationTarget,
  targetID: string,
  invalidGrant?: (leaseID: string) => Error,
) {
  const lease = EngineControlActivationLeaseTable
  const grant = EngineControlActivationLeaseGrantTable
  const winner = currentControlLeaseRowsSQL(target, [targetID])
  const row = db.select({ lease, grant }).from(lease)
    .leftJoin(grant, eq(grant.lease_id, lease.id))
    .where(eq(lease.id, sql`(SELECT id FROM (${winner}))`))
    .orderBy(desc(grant.ordinal)).limit(1).get()
  if (!row) return
  if (!row.grant || row.lease.expires_at > row.grant.expires_at) {
    if (invalidGrant) throw invalidGrant(row.lease.id)
    throw new ControlLeaseFenceLostError(`Control lease ${row.lease.id} has inconsistent grant history`)
  }
  return { lease: row.lease, grant: row.grant, released: row.lease.expires_at < row.grant.expires_at }
}

type ControlLeaseAuthority = NonNullable<ReturnType<typeof controlLeaseAuthorityInTransaction>>

export function sameControlLeaseAuthority(
  current: ControlLeaseAuthority | undefined,
  observed: ControlLeaseAuthority | undefined,
): boolean {
  if (!current || !observed) return current === observed
  return current.lease.id === observed.lease.id &&
    current.lease.owner_occurrence_id === observed.lease.owner_occurrence_id &&
    current.lease.expires_at === observed.lease.expires_at &&
    current.grant.ordinal === observed.grant.ordinal && current.grant.expires_at === observed.grant.expires_at
}

export function isActiveControlLease(authority: ControlLeaseAuthority, now: number) {
  return !authority.released && authority.lease.expires_at > now
}

export function activeControlLeaseInTransaction(
  db: Database.TxOrDb,
  target: EngineControlActivationTarget,
  targetID: string,
  now: number,
) {
  const current = controlLeaseAuthorityInTransaction(db, target, targetID)
  if (current && isActiveControlLease(current, now)) return current
}

/** Sample authority only after the writer reservation, independently of scheduled occurrence time. */
export function ownedControlLeaseInTransaction(
  db: Database.TxOrDb,
  target: EngineControlActivationTarget,
  targetID: string,
  owner: string,
) {
  Database.requireActiveTransaction("ownedControlLeaseInTransaction")
  const now = Date.now()
  const current = activeControlLeaseInTransaction(db, target, targetID, now)
  return { now, lease: current?.lease.owner_occurrence_id === owner ? current.lease : undefined }
}

export type ControlLeaseAcquisition = { acquired: true; lease: ControlLease } | { acquired: false; lease: ControlLease }

export interface AcquireControlLeaseInput {
  target: EngineControlActivationTarget
  targetID: string
  ownerOccurrenceID: string
  now: number
  leaseMilliseconds: number
  /** Domain occurrences such as Task activations may also be the physical lease identity. */
  leaseID?: string
  /** An immutable receipt may consume a still-unexpired physical lease. */
  supersedeLeaseID?: string
}

/**
 * Take the fire owner inside the caller's transaction.
 *
 * A caller that must also validate what it is claiming — the exact definition
 * revision, an active status, a due time — has to do that validation and this
 * acquisition under one write lock. Acquiring in a separate transaction leaves
 * a window in which the validated fact changes after the lease exists, and the
 * caller then abandons a live lease that no fire owner holds.
 */
function computeControlLeaseExpiresAt(
  now: number,
  leaseMilliseconds: number,
  operation: "acquire" | "renew",
): number {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(leaseMilliseconds) || leaseMilliseconds <= 0) {
    throw new Error(
      operation === "acquire"
        ? "Control lease duration must be a positive safe integer"
        : "Control lease renewal must extend into the future",
    )
  }
  const expiresAt = now + leaseMilliseconds
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) {
    throw new Error(
      operation === "acquire"
        ? "Control lease expiry must be a finite safe integer in the future"
        : "Control lease renewal must extend into the future",
    )
  }
  return expiresAt
}

export function acquireControlLeaseInTransaction(
  db: Database.TxOrDb,
  input: AcquireControlLeaseInput,
): ControlLeaseAcquisition {
  const expiresAt = computeControlLeaseExpiresAt(input.now, input.leaseMilliseconds, "acquire")
  const authority = controlLeaseAuthorityInTransaction(db, input.target, input.targetID)
  if (authority && isActiveControlLease(authority, input.now) && authority.lease.id !== input.supersedeLeaseID) {
    return { acquired: false as const, lease: authority.lease }
  }
  const current = authority?.lease
  const leaseID = input.leaseID === undefined ? Identifier.ascending("call") : input.leaseID.trim()
  if (!leaseID) throw new Error("Control lease identity must be non-empty")
  // Releasing or explicitly superseding a lease changes eligibility, not
  // the ordering used by every current-owner read and admission trigger.
  if (current && !isLaterLease(input.now, leaseID, current.time_activated, current.id)) {
    throw new ControlLeaseFenceLostError(
      `Stale lease claim ${input.target}/${input.targetID}/${leaseID} would sort behind ${current.id}`,
    )
  }
  const lease = {
    id: leaseID,
    target: input.target,
    target_id: input.targetID,
    owner_occurrence_id: input.ownerOccurrenceID,
    time_activated: input.now,
    expires_at: expiresAt,
  }
  db.insert(EngineControlActivationLeaseTable).values(lease).run()
  db.insert(EngineControlActivationLeaseGrantTable).values({
    lease_id: lease.id,
    ordinal: 1,
    expires_at: lease.expires_at,
    time_created: input.now,
  }).run()
  return { acquired: true as const, lease }
}

export interface AcquireControlLeaseOptions extends AcquireControlLeaseInput {
  /**
   * Optional predicate evaluated outside any SQLite transaction when a live
   * lease blocks initial acquisition (for example, OS process liveness proof
   * that the prior owning process is dead or reused).
   */
  shouldSupersedeActive?: (lease: ControlLease) => boolean
}

export function acquireControlLease(input: AcquireControlLeaseOptions): ControlLeaseAcquisition {
  const first = Database.immediateTransaction((db) => acquireControlLeaseInTransaction(db, input))
  if (first.acquired || !input.shouldSupersedeActive?.(first.lease)) return first
  return Database.immediateTransaction((db) =>
    acquireControlLeaseInTransaction(db, {
      ...input,
      now: Math.max(input.now, Date.now()),
      supersedeLeaseID: first.lease.id,
    }),
  )
}

export function currentControlLease(target: EngineControlActivationTarget, targetID: string): ControlLease | undefined {
  return Database.use((db) => currentControlLeaseInTransaction(db, target, targetID))
}

function heldLease(db: Database.TxOrDb, input: ControlLeaseFence) {
  const current = activeControlLeaseInTransaction(db, input.target, input.targetID, input.now)
  if (!current || current.lease.id !== input.leaseID || current.lease.owner_occurrence_id !== input.ownerOccurrenceID) return
  return current
}

function requireHeldLease(db: Database.TxOrDb, input: ControlLeaseFence) {
  const current = heldLease(db, input)
  if (!current) {
    throw new ControlLeaseFenceLostError(`Control lease fence rejected ${input.target}/${input.targetID}/${input.leaseID}`)
  }
  return current
}

export function assertControlLeaseInTransaction(db: Database.TxOrDb, input: ControlLeaseFence): ControlLease {
  return requireHeldLease(db, input).lease
}

export interface ControlLeaseFence {
  target: EngineControlActivationTarget
  targetID: string
  /** A physical attempt is identified by both the lease and owner occurrence. */
  leaseID: string
  ownerOccurrenceID: string
  now: number
}

/**
 * End one lease early, inside the transaction that records why it ended.
 *
 * Leases otherwise only end by expiry, which silently becomes the retry
 * period: a caller that records "try again in 500ms" and keeps holding a
 * two-minute lease is not retried in 500ms, it is retried in two minutes. A
 * completed fire that keeps its lease likewise blocks update, delete and
 * manual rerun until expiry. Settlement state and lease state are therefore
 * one fact and must commit together. Expiring in place rather than deleting
 * keeps the attempt history that `projectProtocolDeliveryInTransaction`
 * counts.
 */
export function releaseControlLeaseInTransaction(db: Database.TxOrDb, input: ControlLeaseFence): boolean {
  if (!heldLease(db, input)) return false
  db.update(EngineControlActivationLeaseTable)
    .set({ expires_at: input.now })
    .where(eq(EngineControlActivationLeaseTable.id, input.leaseID))
    .run()
  Database.effect(() => notifyControlLeaseReleased(input.target, input.targetID))
  return true
}

export function releaseControlLease(input: ControlLeaseFence): boolean {
  return Database.immediateTransaction((db) => releaseControlLeaseInTransaction(db, { ...input, now: Date.now() }))
}

/**
 * Hand the lease back while an error is already being raised.
 *
 * Releasing is a database write, and a write can fail — on shutdown, or under
 * contention. On an error path the caller is carrying the real failure, and
 * that failure holds the keys recovery needs; a bookkeeping write must never
 * take its place. The lease then ends by expiry, which is exactly the behavior
 * that existed before it was released here at all.
 */
export function releaseControlLeaseOnErrorPath(input: ControlLeaseFence): {
  released: boolean
  error?: unknown
} {
  try {
    return { released: releaseControlLease(input) }
  } catch (error) {
    // Report here rather than relying on the caller: an error path is exactly
    // where a caller has something more important to do with its control flow,
    // and a handback that silently did not happen is how a lease outlives its
    // owner unnoticed.
    log.warn("control lease could not be handed back on an error path", {
      target: input.target,
      targetID: input.targetID,
      leaseID: input.leaseID,
      error: error instanceof Error ? error.message : String(error),
    })
    return { released: false, error }
  }
}

export interface RenewControlLeaseInput {
  target: EngineControlActivationTarget
  targetID: string
  leaseID: string
  ownerOccurrenceID: string
  leaseMilliseconds: number
}

export function renewControlLeaseInTransaction(db: Database.TxOrDb, input: RenewControlLeaseInput): number {
  // A heartbeat may wait for another writer past the deadline of the original grant.
  const now = Date.now()
  const { lease: current, grant } = requireHeldLease(db, { ...input, now })
  const requested = computeControlLeaseExpiresAt(now, input.leaseMilliseconds, "renew")
  // A clock correction cannot withdraw time already granted to this owner.
  const expiresAt = Math.max(current.expires_at, requested)
  const updated = db.update(EngineControlActivationLeaseTable).set({ expires_at: expiresAt })
    .where(and(eq(EngineControlActivationLeaseTable.id, input.leaseID), eq(EngineControlActivationLeaseTable.expires_at, current.expires_at), gt(EngineControlActivationLeaseTable.expires_at, now)))
    .returning({ id: EngineControlActivationLeaseTable.id }).get()
  if (!updated) throw new ControlLeaseFenceLostError(`Control lease renewal lost fence ${input.leaseID}`)
  db.insert(EngineControlActivationLeaseGrantTable).values({
    lease_id: input.leaseID,
    ordinal: grant.ordinal + 1,
    expires_at: expiresAt,
    time_created: now,
  }).run()
  return expiresAt
}

export function renewControlLease(input: RenewControlLeaseInput): number {
  return Database.immediateTransaction((db) => renewControlLeaseInTransaction(db, input))
}
