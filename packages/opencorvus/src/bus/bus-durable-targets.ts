import { busRuntimeID } from "./peer-change"
import { Database, and, asc, eq, inArray, isNotNull, isNull } from "../storage/db"
import { BusPublicationDeliveryReceiptTable, BusPublicationDeliveryTable, BusPublicationOutboxTable } from "./bus.sql"
import { Identifier } from "@/id/id"
import {
  type ControlLeaseAcquisition,
  ControlLeaseFenceLostError,
  currentControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
  renewControlLease,
} from "@/engine/control-lease"
import { commitDeliveryTransaction } from "./delivery-transaction"
import { type DurableRow, type DurablePhase, assertPublicationOwner, settlePhase } from "./outbox-facts"
import { type Envelope, log } from "./bus-subscriptions"

let beforeDurableDeliveryLeaseForTest:
  | ((input: { occurrenceID: string; phase: DurablePhase; subscriberID: string }) => Promise<void>)
  | undefined

type DurableTarget = {
  id: string
  durable: boolean
  effectContract?: "idempotent_by_occurrence"
  settleFailure?: boolean
  deliver: () => unknown | Promise<unknown>
  transaction?: (db: Database.TxOrDb) => unknown
}

export function durableOutboxExists(id: string) {
  return Database.use((db) =>
    Boolean(
      db
        .select({ id: BusPublicationOutboxTable.occurrence_id })
        .from(BusPublicationOutboxTable)
        .where(eq(BusPublicationOutboxTable.occurrence_id, id))
        .get(),
    ),
  )
}

export async function dispatchDurableTargets(
  acquireLease: (db: Database.TxOrDb, deliveryID: string, ownerID: string) => ControlLeaseAcquisition,
  row: DurableRow, payload: Envelope<any>, phase: DurablePhase, targets: DurableTarget[], deferSettlement = false,
) {
  const activeIDs = new Set(targets.map((target) => target.id))
  const deliveryOutcome = (subscriberID: string) =>
    Database.use((db) => {
      const outcomes = db
        .select({ outcome: BusPublicationDeliveryReceiptTable.outcome })
        .from(BusPublicationDeliveryReceiptTable)
        .where(
          and(
            eq(BusPublicationDeliveryReceiptTable.occurrence_id, payload.occurrenceID),
            eq(BusPublicationDeliveryReceiptTable.phase, phase),
            eq(BusPublicationDeliveryReceiptTable.subscriber_id, subscriberID),
          ),
        )
        .orderBy(asc(BusPublicationDeliveryReceiptTable.time_created), asc(BusPublicationDeliveryReceiptTable.id))
        .all()
      if (outcomes.some((receipt) => receipt.outcome === "succeeded")) return "succeeded" as const
      if (outcomes.some((receipt) => receipt.outcome === "ignored")) return "ignored" as const
      return outcomes.at(-1)?.outcome
    })
  await commitDeliveryTransaction((db) => {
    const stale = db
      .select()
      .from(BusPublicationDeliveryTable)
      .where(
        and(
          eq(BusPublicationDeliveryTable.occurrence_id, payload.occurrenceID),
          eq(BusPublicationDeliveryTable.phase, phase),
          isNull(BusPublicationDeliveryTable.effect_contract),
        ),
      )
      .all()
    for (const receipt of stale) {
      if (activeIDs.has(receipt.subscriber_id)) continue
      const settled = db
        .select({ outcome: BusPublicationDeliveryReceiptTable.outcome })
        .from(BusPublicationDeliveryReceiptTable)
        .where(
          and(
            eq(BusPublicationDeliveryReceiptTable.occurrence_id, payload.occurrenceID),
            eq(BusPublicationDeliveryReceiptTable.phase, phase),
            eq(BusPublicationDeliveryReceiptTable.subscriber_id, receipt.subscriber_id),
          ),
        )
        .all()
        .some((row) => row.outcome === "succeeded" || row.outcome === "ignored")
      if (!settled)
        db.insert(BusPublicationDeliveryReceiptTable)
          .values({
            id: Identifier.ascending("call"),
            occurrence_id: payload.occurrenceID,
            phase,
            subscriber_id: receipt.subscriber_id,
            outcome: "ignored",
            error: null,
            retry_at: null,
            time_created: Date.now(),
          })
          .run()
    }
    for (const target of targets) {
      if (target.durable && target.effectContract !== "idempotent_by_occurrence") {
        throw new Error(`Durable Bus subscriber ${target.id} must declare occurrenceID idempotency`)
      }
      db.insert(BusPublicationDeliveryTable)
        .values({
          occurrence_id: payload.occurrenceID,
          phase,
          subscriber_id: target.id,
          effect_contract: target.effectContract ?? null,
          time_created: Date.now(),
        })
        .onConflictDoNothing()
        .run()
      const request = db
        .select()
        .from(BusPublicationDeliveryTable)
        .where(
          and(
            eq(BusPublicationDeliveryTable.occurrence_id, payload.occurrenceID),
            eq(BusPublicationDeliveryTable.phase, phase),
            eq(BusPublicationDeliveryTable.subscriber_id, target.id),
          ),
        )
        .get()
      if (
        !request ||
        (request.effect_contract !== null) !== target.durable ||
        request.effect_contract !== (target.effectContract ?? null)
      ) {
        throw new Error(`Durable Bus subscriber ${target.id} changed its immutable delivery contract`)
      }
    }
  })

  const failures: unknown[] = []
  for (const target of targets) {
    const prior = deliveryOutcome(target.id)
    if (prior === "succeeded" || prior === "ignored") continue
    await beforeDurableDeliveryLeaseForTest?.({ occurrenceID: payload.occurrenceID, phase, subscriberID: target.id })
    const deliveryID = `${payload.occurrenceID}\0${phase}\0${target.id}`
    const ownerID = `bus:${busRuntimeID}`
    // Receipts now end their own lease, so a live lease for this exact
    // delivery is a real concurrent owner rather than this runtime's own
    // leftover. Reusing one would have been a way of tolerating a lease that
    // nothing handed back.
    const lease = await commitDeliveryTransaction((db) => {
      const terminal = db
        .select({ id: BusPublicationDeliveryReceiptTable.id })
        .from(BusPublicationDeliveryReceiptTable)
        .where(
          and(
            eq(BusPublicationDeliveryReceiptTable.occurrence_id, payload.occurrenceID),
            eq(BusPublicationDeliveryReceiptTable.phase, phase),
            eq(BusPublicationDeliveryReceiptTable.subscriber_id, target.id),
            inArray(BusPublicationDeliveryReceiptTable.outcome, ["succeeded", "ignored"]),
          ),
        )
        .get()
      if (terminal) return undefined
      return acquireLease(db, deliveryID, ownerID)
    })
    if (!lease) continue
    if (!lease.acquired) {
      failures.push(new Error(`Durable Bus delivery ${deliveryID} is leased by another runtime`))
      continue
    }
    const renewal = setInterval(() => {
      try {
        renewControlLease({
          target: "bus_delivery",
          targetID: deliveryID,
          leaseID: lease.lease.id,
          ownerOccurrenceID: ownerID,
          leaseMilliseconds: 30_000,
        })
      } catch (error) {
        // A lost fence means another runtime took this lease; the receipt
        // fence surfaces that when this delivery settles, and renewing again
        // is pointless. Anything else — a busy database, shutdown-in-progress
        // — is transient, and ending renewal on it would let a long delivery
        // outlive its lease over a hiccup. Renewal cannot lose to this
        // delivery's own receipt: its committed write resolves before the
        // next timer callback, and the Promise continuation clears renewal.
        const fenceLost = error instanceof ControlLeaseFenceLostError
        log.warn("durable Bus delivery lease renewal failed", {
          deliveryID,
          fenceLost,
          error: error instanceof Error ? error.message : String(error),
        })
        if (fenceLost) clearInterval(renewal)
      }
    }, 10_000)
    renewal.unref()
    const recordSuccess = (db: Database.TxOrDb) => {
      // The source is immutable. Revalidate its current Project generation
      // without decoding the entire publication again for each recipient.
      assertPublicationOwner(db, row, false)
      const settledAt = Date.now()
      const current = currentControlLeaseInTransaction(db, "bus_delivery", deliveryID)
      if (
        !current ||
        current.id !== lease.lease.id ||
        current.owner_occurrence_id !== ownerID ||
        current.expires_at <= settledAt
      )
        throw new Error(`Durable Bus delivery ${deliveryID} lost its lease before receipt`)
      db.insert(BusPublicationDeliveryReceiptTable)
        .values({
          id: Identifier.ascending("call"),
          occurrence_id: payload.occurrenceID,
          phase,
          subscriber_id: target.id,
          outcome: "succeeded",
          error: null,
          retry_at: null,
          time_created: settledAt,
        })
        .run()
      releaseControlLeaseInTransaction(db, {
        target: "bus_delivery",
        targetID: deliveryID,
        leaseID: lease.lease.id,
        ownerOccurrenceID: ownerID,
        now: settledAt,
      })
    }
    try {
      if (target.transaction) {
        // Run in this delivery's Instance context. The shared batched receipt
        // queue can contain writes from other Projects and cannot own effects.
        Database.immediateTransaction((db) => {
          assertPublicationOwner(db, row)
          target.transaction!(db)
          recordSuccess(db)
        })
      } else {
        Database.use((db) => assertPublicationOwner(db, row))
        await target.deliver()
        await commitDeliveryTransaction(recordSuccess)
      }
    } catch (error) {
      const outcome = target.settleFailure ? ("ignored" as const) : ("failed" as const)
      const settled = await commitDeliveryTransaction((db) => {
        const terminal = db
          .select({ outcome: BusPublicationDeliveryReceiptTable.outcome })
          .from(BusPublicationDeliveryReceiptTable)
          .where(
            and(
              eq(BusPublicationDeliveryReceiptTable.occurrence_id, payload.occurrenceID),
              eq(BusPublicationDeliveryReceiptTable.phase, phase),
              eq(BusPublicationDeliveryReceiptTable.subscriber_id, target.id),
              inArray(BusPublicationDeliveryReceiptTable.outcome, ["succeeded", "ignored"]),
            ),
          )
          .get()
        const settledAt = Date.now()
        const current = currentControlLeaseInTransaction(db, "bus_delivery", deliveryID)
        const held =
          current &&
          current.id === lease.lease.id &&
          current.owner_occurrence_id === ownerID &&
          current.expires_at > settledAt
        if (terminal) {
          // Somebody else — the stale-subscriber sweep, or another runtime —
          // already settled this delivery. This owner writes nothing, so the
          // only thing it still has to do is stop holding the lease.
          if (held)
            releaseControlLeaseInTransaction(db, {
              target: "bus_delivery",
              targetID: deliveryID,
              leaseID: lease.lease.id,
              ownerOccurrenceID: ownerID,
              now: settledAt,
            })
          return { kind: "terminal" as const, outcome: terminal.outcome }
        }
        if (!held) return { kind: "stale" as const }
        db.insert(BusPublicationDeliveryReceiptTable)
          .values({
            id: Identifier.ascending("call"),
            occurrence_id: payload.occurrenceID,
            phase,
            subscriber_id: target.id,
            outcome,
            error: error instanceof Error ? error.message : String(error),
            retry_at: null,
            time_created: settledAt,
          })
          .run()
        // This delivery has its terminal receipt, so its owner is done.
        releaseControlLeaseInTransaction(db, {
          target: "bus_delivery",
          targetID: deliveryID,
          leaseID: lease.lease.id,
          ownerOccurrenceID: ownerID,
          now: settledAt,
        })
        return { kind: "written" as const }
      })
      if (settled.kind === "terminal") continue
      if (settled.kind === "stale") {
        failures.push(
          new Error(`Durable Bus delivery ${deliveryID} lost its lease before failure receipt`, { cause: error }),
        )
        continue
      }
      if (target.settleFailure) {
        log.warn("transient Bus projection failed", {
          occurrenceID: payload.occurrenceID,
          subscriberID: target.id,
          error: error instanceof Error ? error.message : String(error),
        })
      } else {
        failures.push(error)
      }
    } finally {
      clearInterval(renewal)
    }
  }
  if (deferSettlement && !failures.length) return
  const durableRequests = Database.use((db) =>
    db
      .select({ id: BusPublicationDeliveryTable.subscriber_id })
      .from(BusPublicationDeliveryTable)
      .where(
        and(
          eq(BusPublicationDeliveryTable.occurrence_id, payload.occurrenceID),
          eq(BusPublicationDeliveryTable.phase, phase),
          isNotNull(BusPublicationDeliveryTable.effect_contract),
        ),
      )
      .all(),
  )
  const durablePending = durableRequests.filter((entry) => {
    const outcome = deliveryOutcome(entry.id)
    return outcome !== "succeeded" && outcome !== "ignored"
  })
  if (durablePending.some((entry) => !activeIDs.has(entry.id))) {
    failures.push(new Error(`Durable Bus ${phase} subscriber is unavailable for ${payload.occurrenceID}`))
  }
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, `Durable Bus ${phase} phase failed`)
  await settlePhase(payload.occurrenceID, phase)
}

export function installBeforeDurableDeliveryLease(
  hook: NonNullable<typeof beforeDurableDeliveryLeaseForTest>,
): Disposable {
  if (beforeDurableDeliveryLeaseForTest) throw new Error("Bus delivery lease hook is already installed")
  beforeDurableDeliveryLeaseForTest = hook
  return {
    [Symbol.dispose]() {
      beforeDurableDeliveryLeaseForTest = undefined
    },
  }
}
