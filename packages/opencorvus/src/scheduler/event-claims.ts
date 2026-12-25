import { Database, and, eq, sql } from "@/storage/db"
import { MessageTable } from "@/session/session.sql"
import { createHash } from "node:crypto"
import { EventJobFireTable, EventJobTable } from "./event.sql"
import { currentEventFireHeadForOccurrenceInTransaction, projectEventFireInTransaction } from "./event-projection"
import {
  acquireControlLeaseInTransaction,
  ownedControlLeaseInTransaction,
  renewControlLeaseInTransaction,
} from "@/engine/control-lease"
import { schedulerEventWakeReasonJSONPath } from "@/protocol/scheduler-event-wake-reason"
import { assertSchedulerProjectOwner } from "./project-owner"
import { type EventJobFire, FIRE_LEASE_MS } from "./event-contracts"

/**
 * Take the fire owner for the exact fire that is still at the head of its
 * job's queue.
 *
 * Head-of-queue validation and lease acquisition share one write
 * transaction. Split apart, another process can settle or supersede the fire
 * between the two, and this claim then holds a lease over a fire it never
 * validated.
 */
export function claimFire(fireID: string, ownerID: string): EventJobFire | undefined {
  return Database.immediateTransaction((db) => {
    const now = Date.now()
    const candidate = db
      .select({ fire: EventJobFireTable, projectID: EventJobTable.project_id })
      .from(EventJobFireTable)
      .innerJoin(EventJobTable, eq(EventJobTable.id, EventJobFireTable.event_job_revision_id))
      .where(eq(EventJobFireTable.id, fireID))
      .get()
    if (!candidate) return undefined
    const head = currentEventFireHeadForOccurrenceInTransaction(db, {
      projectID: candidate.projectID,
      fireID,
      now,
    })
    if (!head || head.status !== "pending") return undefined
    const acquired = acquireControlLeaseInTransaction(db, {
      target: "event_fire",
      targetID: fireID,
      ownerOccurrenceID: ownerID,
      now,
      leaseMilliseconds: FIRE_LEASE_MS,
    })
    if (!acquired.acquired) return undefined
    // Re-project inside the same transaction. `attempt` and `time_started`
    // are derived from the lease rows, so a projection taken before the
    // acquire under-counts this very attempt — and `attempt` is the retry
    // backoff exponent.
    return projectEventFireInTransaction(db, candidate.fire, now)
  })
}

export function renewFireLease(fireID: string, ownerID: string): boolean {
  return Database.immediateTransaction((db) => {
    const { lease } = ownedControlLeaseInTransaction(db, "event_fire", fireID, ownerID)
    if (!lease) return false
    renewControlLeaseInTransaction(db, {
      target: "event_fire",
      targetID: fireID,
      leaseID: lease.id,
      ownerOccurrenceID: ownerID,
      leaseMilliseconds: FIRE_LEASE_MS,
    })
    return true
  })
}

export class EventWakeOwnershipConflictError extends Error {
  constructor(readonly fireID: string) {
    super(`Event fire ${fireID} lost its lease before wake admission`)
    this.name = "EventWakeOwnershipConflictError"
  }
}

export function assertEventWakeOwnerInTransaction(
  db: Database.TxOrDb,
  input: { fireID: string; ownerID: string; sessionID: string },
): void {
  Database.requireActiveTransaction("assertEventWakeOwnerInTransaction")
  const committedAt = Date.now()
  const row = db.select().from(EventJobFireTable).where(eq(EventJobFireTable.id, input.fireID)).get()
  const authority = row ? projectEventFireInTransaction(db, row, committedAt) : undefined
  if (authority) assertEventProjectOwner(db, authority)
  if (
    authority?.status !== "running" ||
    authority.owner_id !== input.ownerID ||
    authority.lease_until <= committedAt ||
    authority.target_session_id !== input.sessionID
  ) {
    throw new EventWakeOwnershipConflictError(input.fireID)
  }
}

export function assertEventProjectOwner(db: Database.TxOrDb, fire: EventJobFire, requireInstance = true): void {
  assertSchedulerProjectOwner(
    db,
    { occurrenceID: fire.id, projectID: fire.project_id, generation: fire.project_generation },
    requireInstance,
  )
}

export function deterministicEventWakeID(prefix: "msg" | "prt", fireID: string): string {
  const digest = createHash("sha256").update(fireID).digest("hex")
  return `${prefix}_event_${digest.slice(0, 32)}`
}

export function findWakeMessageID(fire: Pick<EventJobFire, "id" | "target_session_id">): string | undefined {
  const rows = Database.use((db) =>
    db
      .select({ id: MessageTable.id })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, fire.target_session_id),
          sql`json_extract(${MessageTable.data}, ${schedulerEventWakeReasonJSONPath("source")}) = 'scheduler.event'`,
          sql`json_extract(${MessageTable.data}, ${schedulerEventWakeReasonJSONPath("fireID")}) = ${fire.id}`,
        ),
      )
      .orderBy(MessageTable.time_created, MessageTable.id)
      .limit(2)
      .all(),
  )
  if (rows.length > 1) throw new Error(`Event fire ${fire.id} has ${rows.length} persisted wake Messages`)
  return rows[0]?.id
}
