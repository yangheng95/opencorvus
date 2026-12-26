import { type FireExecution, runtimeState, log } from "./runtime-state"
import { deterministicAutomationID } from "../automation-identity"
import { Session } from "@/session"
import { Database, NotFoundError, eq } from "@/storage/db"
import { ownedControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { AutomationRunningConflictError } from "./contracts"
import { ensureAutomationFireInTransaction, settleAutomationFireAttemptReservedInTransaction } from "./attempts"
import { AutomationRunReceiptTable, AutomationRunTable } from "../automation.sql"
import { latestAutomationDefinitionInTransaction, projectAutomationRunInTransaction } from "../automation-projection"
import { appendAutomationTombstoneInTransaction } from "./tombstone"
import { Identifier } from "@/id/id"
import { schedulerMissionReservationInTransaction } from "../mission-reservation"
import { ProjectTable } from "@/project/project.sql"
import { missionDispositionForAutomationRun, settleDelayedDisposition } from "./dispositions"
import { schedulerProjectDisposition } from "../project-owner"
import { executeDelayedWake, operatorStoppedTarget, assertAutomationRunProjectOwner } from "./wake"
import { MissionExecutionWakeClosedError, MissionExecutionWakeNotOpenedError } from "@/mission/execution-closure"
import { MissionSchedulerOccurrenceClosedError } from "@/protocol/delivery"

export async function executeDelay({ job, owner, fire, inactivityFence }: FireExecution): Promise<string> {
  const { id: fireID, scheduled_due_at: scheduledDue } = fire
  const executionSignal = inactivityFence.signal
  const runID = deterministicAutomationID("atr", fireID, "delay")
  if (!job.session_id) throw new Error(`Session delay ${job.id} has no Session target`)
  const targetSession = await Session.get(job.session_id).catch((error) => {
    if (error instanceof NotFoundError) return undefined
    throw error
  })
  if (!targetSession) {
    Database.immediateTransaction((db) => {
      const { lease, now } = ownedControlLeaseInTransaction(db, "automation", job.id, owner)
      if (!lease) {
        throw new AutomationRunningConflictError({
          message: `Automation ${job.id} lost its lease before deleted-target settlement`,
          automationID: job.id,
        })
      }
      ensureAutomationFireInTransaction(db, {
        job,
        fireID,
        scheduledDueAt: scheduledDue,
        now,
        origin: fire.origin,
      })
      settleAutomationFireAttemptReservedInTransaction(db, job, now)
      db.insert(AutomationRunTable)
        .values({
          id: runID,
          automation_revision_id: job.revision_id,
          fire_id: fireID,
          started_at: now,
        })
        .onConflictDoNothing()
        .run()
      const projected = projectAutomationRunInTransaction(
        db,
        db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()!,
      )
      const latest = latestAutomationDefinitionInTransaction(db, job.id)
      if (latest?.id === job.revision_id) appendAutomationTombstoneInTransaction(db, latest, now)
      if (projected.outcome === "running" || projected.outcome === "retry_wait") {
        db.insert(AutomationRunReceiptTable)
          .values({
            id: Identifier.ascending("automation"),
            run_id: runID,
            outcome: "disposition",
            disposition: "target_deleted",
            time_created: now,
          })
          .run()
      }
      releaseControlLeaseInTransaction(db, {
        target: "automation",
        targetID: job.id,
        leaseID: lease.id,
        ownerOccurrenceID: owner,
        now,
      })
    })
    return fireID
  }
  Database.immediateTransaction((db) => {
    const { lease, now } = ownedControlLeaseInTransaction(db, "automation", job.id, owner)
    if (!lease) {
      throw new AutomationRunningConflictError({
        message: `Automation ${job.id} lost its lease before delay reservation`,
        automationID: job.id,
      })
    }
    ensureAutomationFireInTransaction(db, {
      job,
      fireID,
      scheduledDueAt: scheduledDue,
      now,
      origin: fire.origin,
    })
    settleAutomationFireAttemptReservedInTransaction(db, job, now)
    const reservation = schedulerMissionReservationInTransaction(db, job.session_id)
    if (reservation.kind === "mission_not_opened") {
      throw new MissionExecutionWakeNotOpenedError({
        missionID: reservation.missionID,
        sessionID: job.session_id!,
        message: `Mission Session ${job.session_id} has not been opened for execution`,
      })
    }
    const inserted = db
      .insert(AutomationRunTable)
      .values({
        id: runID,
        automation_revision_id: job.revision_id,
        fire_id: fireID,
        target_project_id: targetSession.projectID,
        target_project_generation: db
          .select({ generation: ProjectTable.generation })
          .from(ProjectTable)
          .where(eq(ProjectTable.id, targetSession.projectID))
          .get()?.generation,
        mission_opened_event_id: reservation.openedEventID,
        mission_disposition: reservation.disposition,
        mission_closure_event_id: reservation.closureEventID,
        started_at: now,
      })
      .onConflictDoNothing()
      .returning()
      .get()
    if (inserted && reservation.kind === "mission_closed") {
      const latest = latestAutomationDefinitionInTransaction(db, job.id)
      if (!latest || latest.id !== job.revision_id) {
        throw new AutomationRunningConflictError({
          message: `Automation ${job.id} definition changed before terminal Mission reservation`,
          automationID: job.id,
        })
      }
      appendAutomationTombstoneInTransaction(db, latest, now)
      db.insert(AutomationRunReceiptTable)
        .values({
          id: Identifier.ascending("automation"),
          run_id: runID,
          outcome: "disposition",
          disposition: "mission_closed",
          closure_event_id: reservation.closureEventID,
          time_created: now,
        })
        .run()
      releaseControlLeaseInTransaction(db, {
        target: "automation",
        targetID: job.id,
        leaseID: lease.id,
        ownerOccurrenceID: owner,
        now,
      })
    }
  })
  await runtimeState.afterRunReservationForTest?.({ runIDs: [runID] })
  const reserved = Database.use((db) =>
    db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get(),
  )
  if (!reserved) throw new Error(`Automation delay run ${runID} was not reserved`)
  const missionDisposition = missionDispositionForAutomationRun(reserved)
  if (missionDisposition?.kind === "mission_closed") {
    settleDelayedDisposition(job, runID, owner, missionDisposition.closureEventID)
    return fireID
  }
  const run = Database.use((db) => projectAutomationRunInTransaction(db, reserved))
  const ownerDisposition = Database.use((db) =>
    schedulerProjectDisposition(db, {
      projectID: run.project_id,
      generation: run.target_project_generation,
    }),
  )
  if (ownerDisposition) {
    settleDelayedDisposition(job, runID, owner, null, ownerDisposition)
    return fireID
  }
  inactivityFence.touch("delayed wake dispatch")
  let outcome: Awaited<ReturnType<typeof executeDelayedWake>>
  try {
    outcome = await executeDelayedWake(job, fireID, runID, owner, executionSignal, inactivityFence)
  } catch (error) {
    const ownerDisposition = Database.use((db) =>
      schedulerProjectDisposition(db, {
        projectID: run.project_id,
        generation: run.target_project_generation,
      }),
    )
    if (ownerDisposition) {
      settleDelayedDisposition(job, runID, owner, null, ownerDisposition)
      return fireID
    }
    if (operatorStoppedTarget(error, job.session_id)) {
      settleDelayedDisposition(job, runID, owner, null, "superseded")
      return fireID
    }
    const missionAdmissionRejected =
      MissionExecutionWakeClosedError.isInstance(error) ||
      MissionExecutionWakeNotOpenedError.isInstance(error) ||
      MissionSchedulerOccurrenceClosedError.isInstance(error)
    const disposition = missionAdmissionRejected ? missionDispositionForAutomationRun(reserved) : undefined
    if (disposition?.kind !== "mission_closed") throw error
    settleDelayedDisposition(job, runID, owner, disposition.closureEventID)
    return fireID
  }
  // One terminal transaction: the succeeded receipt, the one-shot
  // tombstone and the end of this fire's lease are the same fact, so a
  // lost fence must leave none of them behind.
  Database.immediateTransaction((db) => {
    assertAutomationRunProjectOwner(db, run, false)
    const { lease, now: completedAt } = ownedControlLeaseInTransaction(db, "automation", job.id, owner)
    if (!lease) {
      throw new AutomationRunningConflictError({
        message: `Automation ${job.id} lost its execution lease before one-shot completion`,
        automationID: job.id,
      })
    }
    const existing = db
      .select()
      .from(AutomationRunReceiptTable)
      .where(eq(AutomationRunReceiptTable.run_id, runID))
      .all()
      .find((receipt) => receipt.outcome === "succeeded")
    const latest = latestAutomationDefinitionInTransaction(db, job.id)
    if (!latest || latest.id !== job.revision_id) {
      throw new AutomationRunningConflictError({
        message: `Automation ${job.id} definition changed before one-shot completion`,
        automationID: job.id,
      })
    }
    appendAutomationTombstoneInTransaction(db, latest, completedAt)
    if (!existing)
      db.insert(AutomationRunReceiptTable)
        .values({
          id: Identifier.ascending("automation"),
          run_id: runID,
          outcome: "succeeded",
          time_created: completedAt,
        })
        .run()
    releaseControlLeaseInTransaction(db, {
      target: "automation",
      targetID: job.id,
      leaseID: lease.id,
      ownerOccurrenceID: owner,
      now: completedAt,
    })
  })
  log.info("automation triggered session wake", {
    jobId: job.id,
    fireID,
    ...outcome,
    nextRun: "completed",
  })
  return fireID
}
