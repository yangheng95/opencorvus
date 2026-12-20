import { Instance } from "@/project/instance"
import { Database, and, desc, eq } from "@/storage/db"
import { Session } from "@/session"
import { EventJobFireTable, EventJobTable } from "./event.sql"
import { projectEventFireInTransaction } from "./event-projection"
import { SchedulerEventWakeReason } from "@/protocol/scheduler-event-wake-reason"
import { type EventEnvelope, type EventJobFire, type FireCausation } from "./event-contracts"
import { objectRecord } from "./event-definitions"

export function resolveCausation(event: EventEnvelope): FireCausation {
  if (event.causation?.source === "scheduler.event") {
    const parent = requireParentFire(event.causation.occurrenceID)
    return causationFromParent(parent)
  }
  const wakeReason = eventWakeReason(event)
  if (wakeReason?.source === "scheduler.event") {
    const parent = requireParentFire(wakeReason.fireID)
    if (parent.event_job_id !== wakeReason.jobID) {
      throw new Error(
        `Event wake ${wakeReason.fireID} names job ${wakeReason.jobID}, expected ${parent.event_job_id}`,
      )
    }
    return causationFromParent(parent)
  }
  if (event.type !== Session.Event.Created.type) return { ancestry: [] }
  const sessionID = eventInfoID(event)
  if (!sessionID) return { ancestry: [] }
  const parent = Database.use((db) => {
    const candidate = db
      .select({ fire: EventJobFireTable })
      .from(EventJobFireTable)
      .innerJoin(EventJobTable, eq(EventJobTable.id, EventJobFireTable.event_job_revision_id))
      .where(
        and(eq(EventJobFireTable.created_session_id, sessionID), eq(EventJobTable.project_id, Instance.project.id)),
      )
      .orderBy(desc(EventJobFireTable.time_created), desc(EventJobFireTable.id))
      .get()
    return candidate ? projectEventFireInTransaction(db, candidate.fire, Date.now()) : undefined
  })
  return parent ? causationFromParent(parent) : { ancestry: [] }
}

function eventWakeReason(event: EventEnvelope): SchedulerEventWakeReason | undefined {
  const properties = objectRecord(event.properties)
  const info = objectRecord(properties?.info)
  const extra = objectRecord(info?.extra)
  const parsed = SchedulerEventWakeReason.safeParse(extra?.wake_reason)
  return parsed.success ? parsed.data : undefined
}

function eventInfoID(event: EventEnvelope): string | undefined {
  const properties = objectRecord(event.properties)
  const info = objectRecord(properties?.info)
  return typeof info?.id === "string" ? info.id : undefined
}

function requireParentFire(fireID: string): EventJobFire {
  const parent = Database.use((db) => {
    const row = db.select().from(EventJobFireTable).where(eq(EventJobFireTable.id, fireID)).get()
    return row ? projectEventFireInTransaction(db, row, Date.now()) : undefined
  })
  if (!parent || parent.project_id !== Instance.project.id)
    throw new Error(`Event wake ${fireID} has no durable Event Job fire authority`)
  return parent
}

function causationFromParent(parent: EventJobFire): FireCausation {
  return {
    parentFireID: parent.id,
    ancestry: [...parent.causation_ancestry, { fireID: parent.id, jobID: parent.event_job_id }],
  }
}
