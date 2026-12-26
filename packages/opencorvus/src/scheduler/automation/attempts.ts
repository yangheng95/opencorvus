import { MAX_FIRE_ATTEMPTS } from "./runtime-state"
import { settleFailureInTransaction } from "./failure"
import { Database, desc, eq } from "@/storage/db"
import { type AutomationRow } from "../automation-projection"
import {
  AutomationFireAttemptReceiptTable,
  AutomationFireAttemptTable,
  AutomationFireTable,
  AutomationTable,
} from "../automation.sql"
import { currentControlLeaseInTransaction } from "@/engine/control-lease"
import { EngineControlActivationLeaseGrantTable } from "@/engine/engine.sql"
import { AutomationRunningConflictError } from "./contracts"
import { Identifier } from "@/id/id"

export function ensureAutomationFireInTransaction(
  db: Database.TxOrDb,
  input: {
    job: AutomationRow
    fireID: string
    scheduledDueAt: number
    now: number
    origin: "scheduled" | "manual_api" | "manual_tool"
  },
): void {
  const existing = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, input.fireID)).get()
  if (existing) {
    if (
      existing.automation_revision_id !== input.job.revision_id ||
      existing.scheduled_due_at !== input.scheduledDueAt ||
      existing.origin !== input.origin
    ) {
      throw new Error(`Automation logical fire ${input.fireID} changed its immutable occurrence`)
    }
    return
  }
  if (input.origin === "manual_tool") throw new Error(`Automation manual Tool Fire ${input.fireID} lost its occurrence`)
  db.insert(AutomationFireTable)
    .values({
      id: input.fireID,
      automation_revision_id: input.job.revision_id,
      scheduled_due_at: input.scheduledDueAt,
      origin: input.origin,
      time_created: input.now,
    })
    .onConflictDoNothing()
    .run()
  const fire = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, input.fireID)).get()
  if (
    !fire ||
    fire.automation_revision_id !== input.job.revision_id ||
    fire.scheduled_due_at !== input.scheduledDueAt ||
    fire.origin !== input.origin
  ) {
    throw new Error(`Automation logical fire ${input.fireID} changed its immutable occurrence`)
  }
}

export function reserveAutomationFireAttemptInTransaction(
  db: Database.TxOrDb,
  input: { job: AutomationRow; fireID: string; owner: string; now: number; read: (at: number) => number | null },
): typeof AutomationFireAttemptTable.$inferSelect | undefined {
  const fire = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, input.fireID)).get()
  const definition = fire
    ? db.select().from(AutomationTable).where(eq(AutomationTable.id, fire.automation_revision_id)).get()
    : undefined
  const lease = definition ? currentControlLeaseInTransaction(db, "automation", definition.definition_id) : undefined
  if (!lease || lease.owner_occurrence_id !== input.owner || lease.expires_at <= input.now) {
    throw new Error(`Automation fire ${input.fireID} has no live owner admission`)
  }
  const leaseGrant = db
    .select()
    .from(EngineControlActivationLeaseGrantTable)
    .where(eq(EngineControlActivationLeaseGrantTable.lease_id, lease.id))
    .orderBy(desc(EngineControlActivationLeaseGrantTable.ordinal))
    .limit(1)
    .get()
  if (!leaseGrant || leaseGrant.expires_at !== lease.expires_at || leaseGrant.time_created > input.now) {
    throw new Error(`Automation fire ${input.fireID} has no current immutable lease grant`)
  }
  const latest = db
    .select()
    .from(AutomationFireAttemptTable)
    .where(eq(AutomationFireAttemptTable.fire_id, input.fireID))
    .orderBy(desc(AutomationFireAttemptTable.ordinal), desc(AutomationFireAttemptTable.id))
    .limit(1)
    .get()
  if (latest) {
    const receipt = db
      .select()
      .from(AutomationFireAttemptReceiptTable)
      .where(eq(AutomationFireAttemptReceiptTable.attempt_id, latest.id))
      .get()
    if (latest.ordinal >= MAX_FIRE_ATTEMPTS && receipt?.outcome !== "failed") {
      settleFailureInTransaction(
        db,
        {
          ...input.job,
          pending_fire_id: input.fireID,
          attempt_id: latest.id,
          attempt_ordinal: latest.ordinal,
        },
        input.owner,
        "Automation attempt budget exhausted after owner expiry: " + latest.owner_occurrence_id,
        null,
        input.now,
        input.read,
      )
      return undefined
    }
    if (!receipt) {
      db.insert(AutomationFireAttemptReceiptTable)
        .values({
          attempt_id: latest.id,
          outcome: "retry_wait",
          retry_at: input.now,
          error: `Automation fire owner ${latest.owner_occurrence_id} expired before target reservation`,
          time_created: input.now,
        })
        .run()
    } else if (receipt.outcome === "failed") {
      throw new AutomationRunningConflictError({
        message: `Automation fire ${input.fireID} is already terminal`,
        automationID: input.fireID,
      })
    } else if (receipt.outcome === "retry_wait" && receipt.retry_at! > input.now) {
      throw new AutomationRunningConflictError({
        message: `Automation fire ${input.fireID} is not ready for its next attempt`,
        automationID: input.fireID,
      })
    }
  }
  const ordinal = (latest?.ordinal ?? 0) + 1
  const attemptID = Identifier.deterministic("automation", `automation-fire-attempt-v1\0${input.fireID}\0${ordinal}`)
  db.insert(AutomationFireAttemptTable)
    .values({
      id: attemptID,
      fire_id: input.fireID,
      ordinal,
      owner_occurrence_id: input.owner,
      lease_id: lease.id,
      lease_grant_ordinal: leaseGrant.ordinal,
      lease_expires_at: lease.expires_at,
      time_created: input.now,
    })
    .run()
  return db.select().from(AutomationFireAttemptTable).where(eq(AutomationFireAttemptTable.id, attemptID)).get()!
}

export function settleAutomationFireAttemptReservedInTransaction(
  db: Database.TxOrDb,
  job: AutomationRow,
  now: number,
): void {
  if (!job.attempt_id) throw new Error(`Automation fire ${job.pending_fire_id ?? job.id} has no physical attempt`)
  const existing = db
    .select()
    .from(AutomationFireAttemptReceiptTable)
    .where(eq(AutomationFireAttemptReceiptTable.attempt_id, job.attempt_id))
    .get()
  if (existing) {
    if (existing.outcome !== "reserved") {
      throw new Error(`Automation fire attempt ${job.attempt_id} was already settled as ${existing.outcome}`)
    }
    return
  }
  db.insert(AutomationFireAttemptReceiptTable)
    .values({ attempt_id: job.attempt_id, outcome: "reserved", time_created: now })
    .run()
}
