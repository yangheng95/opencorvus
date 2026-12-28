import { randomUUID } from "node:crypto"
import { and, Database, eq, gt, not } from "@/storage/db"
import { Log } from "@/util/log"
import { sleepAbortable } from "@/util/abort"
import { RuntimeExecutionCapacityLeaseTable as leases } from "./execution-capacity.sql"

const log = Log.create({ service: "durable-execution-capacity" })
const LEASE_MS = 30_000
const RENEW_MS = 10_000
const SATURATED_RETRY_MS = 25

type DurableExecutionCapacityLease = {
  resourceKey: string
  slot: number
  leaseID: string
  ownerID: string
  signal: AbortSignal
  release(): void
}

type AcquiredRow = typeof leases.$inferSelect

function liveLease(now: number) {
  return gt(leases.expires_at, now)
}

function heldLease(row: AcquiredRow, now: number) {
  return and(
    eq(leases.resource_key, row.resource_key),
    eq(leases.slot, row.slot),
    eq(leases.lease_id, row.lease_id),
    eq(leases.owner_id, row.owner_id),
    eq(leases.expires_at, row.expires_at),
    liveLease(now),
  )
}

function assertLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64) {
    throw new Error(`Durable execution capacity must be an integer between 1 and 64: ${limit}`)
  }
}

function assertResourceKey(resourceKey: string): void {
  if (!/^[a-f0-9]{64}$/.test(resourceKey)) {
    throw new Error("Durable execution capacity resource key must be a lowercase SHA-256 digest")
  }
}

function tryAcquire(input: {
  resourceKey: string
  limit: number
  leaseID: string
  ownerID: string
}): AcquiredRow | undefined {
  return Database.immediateTransaction((db) => {
    const now = Date.now()
    // A live slot above a reduced limit still consumes capacity.
    const occupied = db.select({ slot: leases.slot }).from(leases)
      .where(and(eq(leases.resource_key, input.resourceKey), liveLease(now)))
      .orderBy(leases.slot).all()
    if (occupied.length >= input.limit) return
    let slot = 0
    while (occupied[slot]?.slot === slot) slot++
    const row: AcquiredRow = {
      resource_key: input.resourceKey,
      slot,
      lease_id: input.leaseID,
      owner_id: input.ownerID,
      time_acquired: now,
      expires_at: now + LEASE_MS,
    }
    return db.insert(leases).values(row).onConflictDoUpdate({
      target: [leases.resource_key, leases.slot],
      set: row,
      setWhere: not(liveLease(now)),
    }).returning().get()
  })
}

export namespace DurableExecutionCapacity {
  export async function acquire(input: {
    resourceKey: string
    limit: number
    signal?: AbortSignal
  }): Promise<DurableExecutionCapacityLease> {
    assertResourceKey(input.resourceKey)
    assertLimit(input.limit)
    const leaseID = randomUUID()
    const ownerID = `runtime:${process.pid}:${randomUUID()}`
    let row: AcquiredRow | undefined
    while (!row) {
      input.signal?.throwIfAborted()
      row = tryAcquire({
        resourceKey: input.resourceKey,
        limit: input.limit,
        leaseID,
        ownerID,
      })
      if (!row) await sleepAbortable(SATURATED_RETRY_MS, input.signal, { ref: false })
    }

    const controller = new AbortController()
    let released = false
    const renewTimer = setInterval(() => {
      if (released) return
      try {
        const renewed = Database.immediateTransaction((db) => {
          const now = Date.now()
          return db.update(leases)
            .set({ expires_at: now + LEASE_MS })
            .where(heldLease(row!, now))
            .returning().get()
        })
        if (!renewed) throw new Error(`Physical capacity slot ${row!.slot} lost its lease fence`)
        row = renewed
      } catch (error) {
        clearInterval(renewTimer)
        controller.abort(error)
      }
    }, RENEW_MS)
    renewTimer.unref()

    return {
      resourceKey: row.resource_key,
      slot: row.slot,
      leaseID: row.lease_id,
      ownerID: row.owner_id,
      signal: controller.signal,
      release() {
        if (released) return
        released = true
        clearInterval(renewTimer)
        try {
          Database.immediateTransaction((db) => {
            const now = Math.max(Date.now(), row!.time_acquired)
            db.update(leases).set({ expires_at: now }).where(heldLease(row!, now)).run()
          })
        } catch (error) {
          log.warn("physical capacity lease release failed; expiry remains the crash bound", {
            resourceKey: row!.resource_key,
            slot: row!.slot,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    }
  }

  export const TestHooks = {
    snapshot(resourceKey: string): AcquiredRow[] {
      return Database.use((db) =>
        db
          .select()
          .from(leases)
          .where(eq(leases.resource_key, resourceKey))
          .orderBy(leases.slot)
          .all(),
      )
    },
  }
}
