import { Database, and, eq, inArray, notExists, or, sql } from "../storage/db"
import {
  BusPublicationAttemptReceiptTable,
  BusPublicationDeliveryReceiptTable,
  BusPublicationDeliveryTable,
  BusPublicationOutboxTable,
  BusPublicationOwnerTable,
  BusPublicationPhaseReceiptTable,
} from "./bus.sql"
import { Instance } from "../project/instance"
import { Identifier } from "@/id/id"
import { commitDeliveryTransaction } from "./delivery-transaction"
import { ProjectTable } from "../project/project.sql"

export type DurableRow = typeof BusPublicationOutboxTable.$inferSelect

export type DurablePhase = "exact" | "wildcard" | "global"

export function durableRow(id: string): DurableRow | undefined {
  return Database.use((db) =>
    db.select().from(BusPublicationOutboxTable).where(eq(BusPublicationOutboxTable.occurrence_id, id)).get(),
  )
}

export function publicationOwner(db: Database.TxOrDb, row: DurableRow) {
  const owner = db
    .select()
    .from(BusPublicationOwnerTable)
    .where(eq(BusPublicationOwnerTable.occurrence_id, row.occurrence_id))
    .get()
  const project = db
    .select({ generation: ProjectTable.generation, directory: ProjectTable.worktree, runID: ProjectTable.replay_run_id })
    .from(ProjectTable)
    .where(eq(ProjectTable.id, row.project_id))
    .get()
  if (!owner) throw new Error(`Durable Bus occurrence ${row.occurrence_id} has no immutable owner fact`)
  if (!owner.project_generation) return { kind: "owner_unresolved" as const }
  if (!project || project.generation !== owner.project_generation) return { kind: "owner_retired" as const }
  // A replay checkout dies with its execution. Its archived transcript is
  // evidence, not a directory that a delayed publication can open again.
  if (project.runID && !db.get(sql`SELECT 1 FROM rsi_capsule_run WHERE id=${project.runID} AND state='running'`)) {
    return { kind: "owner_retired" as const }
  }
  return { kind: "bound" as const, generation: owner.project_generation, directory: project.directory }
}

export function assertPublicationOwner(db: Database.TxOrDb, row: DurableRow, requireInstance = true) {
  const owner = publicationOwner(db, row)
  if (
    owner.kind !== "bound" ||
    (requireInstance && (Instance.project.id !== row.project_id || Instance.projectGeneration !== owner.generation))
  )
    throw new Error(
      `Durable Bus occurrence ${row.occurrence_id} cannot execute outside its original Project generation`,
    )
}

export const ownerVerifierID = "host:bus-publication-owner"

export async function preserveUnavailablePublication(row: DurableRow, reason: "owner_unresolved" | "owner_retired") {
  await commitDeliveryTransaction((db) => {
    const currentOwner = publicationOwner(db, row)
    if (currentOwner.kind !== reason)
      throw new Error(`Durable Bus occurrence ${row.occurrence_id} owner changed during validation`)
    // This is a real host validation, including sources interrupted before
    // subscriber registration. It never impersonates a historical callback.
    db.insert(BusPublicationDeliveryTable)
      .values({
        occurrence_id: row.occurrence_id,
        phase: "exact",
        subscriber_id: ownerVerifierID,
        effect_contract: "idempotent_by_occurrence",
        time_created: Date.now(),
      })
      .onConflictDoNothing()
      .run()
    const requests = db
      .select()
      .from(BusPublicationDeliveryTable)
      .where(eq(BusPublicationDeliveryTable.occurrence_id, row.occurrence_id))
      .all()
    for (const request of requests) {
      const terminal = db
        .select({ id: BusPublicationDeliveryReceiptTable.id })
        .from(BusPublicationDeliveryReceiptTable)
        .where(
          and(
            eq(BusPublicationDeliveryReceiptTable.occurrence_id, row.occurrence_id),
            eq(BusPublicationDeliveryReceiptTable.phase, request.phase),
            eq(BusPublicationDeliveryReceiptTable.subscriber_id, request.subscriber_id),
            inArray(BusPublicationDeliveryReceiptTable.outcome, ["succeeded", "ignored"]),
          ),
        )
        .get()
      if (!terminal)
        db.insert(BusPublicationDeliveryReceiptTable)
          .values({
            id: Identifier.ascending("call"),
            occurrence_id: row.occurrence_id,
            phase: request.phase,
            subscriber_id: request.subscriber_id,
            outcome: "ignored",
            error: `BUS_PUBLICATION_${reason.toUpperCase()}: original source retained for review`,
            retry_at: null,
            time_created: Date.now(),
          })
          .run()
    }
    for (const phase of ["exact", "wildcard", "global"] as const)
      db.insert(BusPublicationPhaseReceiptTable)
        .values({
          id: Identifier.deterministic("call", `bus-phase\0${row.occurrence_id}\0${phase}`),
          occurrence_id: row.occurrence_id,
          phase,
          time_created: Date.now(),
        })
        .onConflictDoNothing()
        .run()
  })
}

export function durableAttemptProjection(id: string) {
  const attempts = BusPublicationAttemptReceiptTable
  // SQLite selects the error from the row supplying the single MAX aggregate.
  return Database.use((db) =>
    db
      .select({
        count: sql<number>`count(*)`,
        retry_at: sql<number>`max(${attempts.retry_at})`,
        error: attempts.error,
      })
      .from(attempts)
      .where(eq(attempts.occurrence_id, id))
      .groupBy(attempts.occurrence_id)
      .get(),
  )
}

export function phaseSettled(row: DurableRow, phase: DurablePhase) {
  return Database.use((db) =>
    Boolean(
      db
        .select({ id: BusPublicationPhaseReceiptTable.id })
        .from(BusPublicationPhaseReceiptTable)
        .where(
          and(
            eq(BusPublicationPhaseReceiptTable.occurrence_id, row.occurrence_id),
            eq(BusPublicationPhaseReceiptTable.phase, phase),
          ),
        )
        .get(),
    ),
  )
}

export function unfinishedPublication(db: Database.TxOrDb) {
  return or(
    ...(["exact", "wildcard", "global"] as const).map((phase) =>
      notExists(
        db
          .select({ id: BusPublicationPhaseReceiptTable.id })
          .from(BusPublicationPhaseReceiptTable)
          .where(
            and(
              eq(BusPublicationPhaseReceiptTable.occurrence_id, BusPublicationOutboxTable.occurrence_id),
              eq(BusPublicationPhaseReceiptTable.phase, phase),
            ),
          ),
      ),
    ),
  )
}

export function settlePhase(id: string, phase: DurablePhase) {
  return commitDeliveryTransaction((db) =>
    db
      .insert(BusPublicationPhaseReceiptTable)
      .values({
        id: Identifier.deterministic("call", `bus-phase\0${id}\0${phase}`),
        occurrence_id: id,
        phase,
        time_created: Date.now(),
      })
      .onConflictDoNothing()
      .run(),
  )
}
