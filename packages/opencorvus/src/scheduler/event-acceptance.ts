import { Instance } from "@/project/instance"
import { Database, and, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { isDeepStrictEqual } from "node:util"
import { EventJobFireTable, EventJobTable, EventOccurrenceTable } from "./event.sql"
import { BusPublicationOutboxTable, BusPublicationOwnerTable } from "@/bus/bus.sql"
import { nextEventFireQueuePositionsInTransaction, projectEventFireInTransaction } from "./event-projection"
import { schedulerMissionReservationInTransaction } from "./mission-reservation"
import { assertSchedulerProjectOwner } from "./project-owner"
import { type EventEnvelope, type EventJobFire, type FireCausation } from "./event-contracts"
import * as definitions from "./event-definitions"
import { resolveCausation } from "./event-causation"

export function acceptOccurrence(event: EventEnvelope, beforeInsert: () => void) {
  let replayed = false
  const fires = Database.immediateTransaction((db) => {
    const now = Date.now()
    assertSchedulerProjectOwner(db, {
      occurrenceID: event.occurrenceID,
      projectID: Instance.project.id,
      generation: Instance.projectGeneration,
    })
    const outbox = db
      .select()
      .from(BusPublicationOutboxTable)
      .where(eq(BusPublicationOutboxTable.occurrence_id, event.occurrenceID))
      .get()
    if (
      outbox &&
      (outbox.project_id !== Instance.project.id ||
        outbox.event_type !== event.type ||
        !isDeepStrictEqual(outbox.properties, event.properties))
    )
      throw new Error(`Event occurrence ${event.occurrenceID} conflicts with its immutable input fact`)
    if (outbox) {
      const owner = db
        .select()
        .from(BusPublicationOwnerTable)
        .where(eq(BusPublicationOwnerTable.occurrence_id, outbox.occurrence_id))
        .get()
      if (!owner) throw new Error(`Event source ${event.occurrenceID} has no immutable owner fact`)
      assertSchedulerProjectOwner(db, {
        occurrenceID: event.occurrenceID,
        projectID: outbox.project_id,
        generation: owner.project_generation,
      })
    }
    const existing = db
      .select()
      .from(EventOccurrenceTable)
      .where(eq(EventOccurrenceTable.id, event.occurrenceID))
      .get()
    const occurrence = {
      id: event.occurrenceID,
      bus_outbox_id: outbox?.occurrence_id ?? null,
      project_id: outbox ? null : Instance.project.id,
      event_type: outbox ? null : event.type,
      properties: outbox ? null : event.properties,
      time_created: now,
    }
    if (existing) {
      if (
        existing.bus_outbox_id !== occurrence.bus_outbox_id ||
        existing.project_id !== occurrence.project_id ||
        existing.event_type !== occurrence.event_type ||
        !isDeepStrictEqual(existing.properties, occurrence.properties)
      )
        throw new Error(`Event occurrence ${event.occurrenceID} conflicts with its immutable input fact`)
      replayed = true
      return []
    }
    // This fact and all matched Fires share this writer snapshot. Durable
    // empty acceptance is an effect too; a later definition cannot consume it.
    let occurrenceInserted = Boolean(outbox)
    if (occurrenceInserted) db.insert(EventOccurrenceTable).values(occurrence).run()
    const accepted: EventJobFire[] = []
    let causation: FireCausation | undefined
    for (const jobs of definitions.matchingDefinitions(db, event)) {
      if (!occurrenceInserted) {
        db.insert(EventOccurrenceTable).values(occurrence).run()
        occurrenceInserted = true
      }
      causation ??= resolveCausation(event)
      beforeInsert()
      accepted.push(...createFires({ jobs, occurrenceID: event.occurrenceID, causation, now }))
    }
    return accepted
  })
  return { fires, replayed }
}

function createFires(input: {
  jobs: Array<typeof EventJobTable.$inferSelect>
  occurrenceID: string
  causation: FireCausation
  now: number
}): EventJobFire[] {
  return Database.immediateTransaction((db) => {
    const queuePositions = nextEventFireQueuePositionsInTransaction(
      db,
      input.jobs.map((job) => job.definition_id),
    )
    const fires: EventJobFire[] = []
    for (const job of input.jobs) {
      const fireID = Identifier.ascending("call")
      const queuePosition = queuePositions.get(job.definition_id)
      if (!queuePosition) throw new Error(`Event definition ${job.definition_id} has no queue position`)
      const targetSessionID = job.session_id?.trim() || null
      const cycle = input.causation.ancestry.some((entry) => entry.jobID === job.definition_id)
      const missionReservation = schedulerMissionReservationInTransaction(db, targetSessionID)
      if (missionReservation.kind === "mission_not_opened") {
        // An undispatched Mission draft cannot accept scheduler executions yet.
        // Skip only this ineligible target so valid sibling event jobs settle
        // atomically in the same occurrence transaction.
        continue
      }
      const inserted = db
        .insert(EventJobFireTable)
        .values({
          id: fireID,
          definition_id: job.definition_id,
          queue_position: queuePosition,
          event_job_revision_id: job.id,
          event_occurrence_id: input.occurrenceID,
          project_generation: Instance.projectGeneration,
          causation_fire_id: input.causation.parentFireID,
          causal_cycle: cycle,
          created_session_id: targetSessionID === null ? Identifier.ascending("session") : null,
          mission_opened_event_id: missionReservation.openedEventID,
          mission_disposition: missionReservation.disposition,
          mission_closure_event_id: missionReservation.closureEventID,
          time_created: input.now,
        })
        .onConflictDoNothing({
          target: [EventJobFireTable.event_job_revision_id, EventJobFireTable.event_occurrence_id],
        })
        .returning()
        .get()
      if (inserted) {
        fires.push(projectEventFireInTransaction(db, inserted, input.now))
        continue
      }
      const existing = db
        .select()
        .from(EventJobFireTable)
        .where(
          and(
            eq(EventJobFireTable.event_job_revision_id, job.id),
            eq(EventJobFireTable.event_occurrence_id, input.occurrenceID),
          ),
        )
        .get()
      if (!existing) {
        throw new Error(
          `Event occurrence ${input.occurrenceID} conflict has no durable fire for job ${job.definition_id}`,
        )
      }
      fires.push(projectEventFireInTransaction(db, existing, input.now))
    }
    return fires
  })
}
