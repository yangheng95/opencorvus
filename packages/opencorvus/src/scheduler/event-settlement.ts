import { Database, and, eq, sql } from "@/storage/db"
import type { Log } from "@/util/log"
import { Identifier } from "@/id/id"
import { EventJobFireReceiptTable } from "./event.sql"
import { currentControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { type EventJob, type EventJobFire } from "./event-contracts"
import { assertEventProjectOwner } from "./event-claims"

const FIRE_RETRY_BASE_MS = 1_000
const FIRE_RETRY_MAX_MS = 60_000
export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const prefix = `${error.name}: `
  return error.message.startsWith(prefix) ? error.message : `${prefix}${error.message}`
}

export function createEventSettlement(
  log: ReturnType<typeof Log.create>,
  recoverProjectFires: () => void,
  scheduleLeaseRecovery: (fireID: string) => void,
) {
  function settleSuccess(
    fire: EventJobFire,
    job: EventJob | undefined,
    ownerID: string,
    sessionID: string,
    messageID: string,
  ): void {
    const now = Date.now()
    Database.immediateTransaction((db) => {
      assertEventProjectOwner(db, fire)
      const terminal = db
        .select()
        .from(EventJobFireReceiptTable)
        .where(
          and(eq(EventJobFireReceiptTable.fire_id, fire.id), sql`${EventJobFireReceiptTable.outcome} <> 'retry_wait'`),
        )
        .get()
      if (terminal) {
        if (terminal.outcome !== "succeeded" || terminal.message_id !== messageID)
          throw new Error(`Event fire ${fire.id} conflicts with its immutable terminal receipt`)
        return
      }
      const lease = currentControlLeaseInTransaction(db, "event_fire", fire.id)
      if (
        !lease ||
        lease.owner_occurrence_id !== ownerID ||
        lease.expires_at <= now ||
        fire.target_session_id !== sessionID
      )
        throw new Error(`Event fire ${fire.id} owner is no longer authoritative at success`)
      db.insert(EventJobFireReceiptTable)
        .values({
          id: Identifier.ascending("call"),
          fire_id: fire.id,
          definition_id: fire.definition_id,
          queue_position: fire.queue_position,
          outcome: "succeeded",
          disposition: null,
          message_id: messageID,
          retry_at: null,
          error: null,
          time_created: now,
        })
        .run()
      releaseControlLeaseInTransaction(db, {
        target: "event_fire",
        targetID: fire.id,
        leaseID: lease.id,
        ownerOccurrenceID: ownerID,
        now,
      })
    })
    recoverProjectFires()
    log.info("event job fire settled", {
      jobId: fire.event_job_id,
      fireID: fire.id,
      event: fire.event_type,
      sessionID,
      messageID,
      oneShot: job?.one_shot ?? false,
    })
  }

  function settleDisposition(
    fire: EventJobFire,
    ownerID: string,
    disposition:
      | "causal_cycle"
      | "cooldown"
      | "job_disabled"
      | "mission_closed"
      | "target_deleted"
      | "owner_unresolved",
    error: string | null,
    closureEventID: string | null = null,
  ): void {
    const now = Date.now()
    const settled = Database.immediateTransaction((db) => {
      const terminal = db
        .select()
        .from(EventJobFireReceiptTable)
        .where(
          and(eq(EventJobFireReceiptTable.fire_id, fire.id), sql`${EventJobFireReceiptTable.outcome} <> 'retry_wait'`),
        )
        .get()
      if (terminal) {
        if (
          terminal.outcome !== "disposition" ||
          terminal.disposition !== disposition ||
          terminal.closure_event_id !== closureEventID ||
          terminal.error !== error
        )
          throw new Error(`Event fire ${fire.id} conflicts with its immutable terminal receipt`)
        return true
      }
      const lease = currentControlLeaseInTransaction(db, "event_fire", fire.id)
      if (!lease || lease.owner_occurrence_id !== ownerID || lease.expires_at <= now) return false
      db.insert(EventJobFireReceiptTable)
        .values({
          id: Identifier.ascending("call"),
          fire_id: fire.id,
          definition_id: fire.definition_id,
          queue_position: fire.queue_position,
          outcome: "disposition",
          disposition,
          closure_event_id: closureEventID,
          message_id: null,
          retry_at: null,
          error,
          time_created: now,
        })
        .run()
      releaseControlLeaseInTransaction(db, {
        target: "event_fire",
        targetID: fire.id,
        leaseID: lease.id,
        ownerOccurrenceID: ownerID,
        now,
      })
      return true
    })
    if (settled) recoverProjectFires()
  }

  function deferFire(fire: EventJobFire, ownerID: string, error: unknown): void {
    log.info("event fire deferred to its current owner", { fireID: fire.id, ownerID, error: errorMessage(error) })
  }

  function scheduleRetry(fire: EventJobFire, ownerID: string, error: unknown): void {
    const now = Date.now()
    const message = errorMessage(error)
    const retryAt = now + Math.min(FIRE_RETRY_MAX_MS, FIRE_RETRY_BASE_MS * 2 ** Math.min(16, fire.attempt - 1))
    const settled = Database.immediateTransaction((db) => {
      const lease = currentControlLeaseInTransaction(db, "event_fire", fire.id)
      if (!lease || lease.owner_occurrence_id !== ownerID || lease.expires_at <= now) return false
      db.insert(EventJobFireReceiptTable)
        .values({
          id: Identifier.ascending("call"),
          fire_id: fire.id,
          definition_id: fire.definition_id,
          queue_position: fire.queue_position,
          outcome: "retry_wait",
          disposition: null,
          message_id: null,
          retry_at: retryAt,
          error: message,
          time_created: now,
        })
        .run()
      // The receipt owns the retry time. Holding the lease past it would make
      // the lease duration the retry period instead.
      releaseControlLeaseInTransaction(db, {
        target: "event_fire",
        targetID: fire.id,
        leaseID: lease.id,
        ownerOccurrenceID: ownerID,
        now,
      })
      return true
    })
    if (settled) scheduleLeaseRecovery(fire.id)
  }

  return { settleSuccess, settleDisposition, deferFire, scheduleRetry }
}
