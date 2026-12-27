import {
  latestAutomationDefinitionInTransaction,
  projectAutomationRunInTransaction,
  type AutomationRunRow,
  type AutomationRow,
} from "../automation-projection"
import { AutomationRunReceiptTable, AutomationRunTable } from "../automation.sql"
import { missionSchedulerOccurrenceDisposition, type MissionSchedulerOccurrenceDisposition } from "@/protocol/delivery"
import { Database, and, eq } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { schedulerProjectDisposition } from "../project-owner"
import { ownedControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { AutomationRunningConflictError } from "./contracts"
import { appendAutomationTombstoneInTransaction } from "./tombstone"
import { Identifier } from "@/id/id"

export function missionDispositionForAutomationRun(
  run: AutomationRunRow | typeof AutomationRunTable.$inferSelect,
): MissionSchedulerOccurrenceDisposition | undefined {
  const projected = "session_id" in run ? run : Database.use((db) => projectAutomationRunInTransaction(db, run))
  if (!projected.session_id) return undefined
  const mission = Database.use((db) =>
    db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(and(eq(SessionTable.id, projected.session_id!), eq(SessionTable.kind, "mission")))
      .get(),
  )
  if (!mission) return undefined
  if (projected.mission_disposition === "mission_closed" && projected.mission_closure_event_id) {
    return {
      kind: "mission_closed",
      openedEventID: null,
      closureEventID: projected.mission_closure_event_id,
    }
  }
  return missionSchedulerOccurrenceDisposition({
    sessionID: mission.id,
    openedEventID: projected.mission_opened_event_id,
  })
}

/** Re-read the reserved occurrence before dispatch and after a failed wake.
 * Project/global runs create their own Session, so only a Session target
 * must already exist. A Mission closure carries the more specific receipt. */
export function reservedTargetDisposition(run: AutomationRunRow) {
  const mission = missionDispositionForAutomationRun(run)
  if (mission?.kind === "mission_closed") return mission
  return Database.use(db => {
    if (run.target_scope === "session" && run.session_id) {
      const target = db
        .select({
          projectID: SessionTable.project_id,
          kind: SessionTable.kind,
          timeArchived: SessionTable.time_archived,
        })
        .from(SessionTable)
        .where(and(eq(SessionTable.id, run.session_id), sessionNotDeletedSql(SessionTable.id)))
        .get()
      if (
        !target ||
        target.kind === "root" ||
        target.timeArchived !== null ||
        (run.project_id && target.projectID !== run.project_id)
      ) {
        return { kind: "target_deleted" as const }
      }
    }
    const kind = schedulerProjectDisposition(db, {
      projectID: run.project_id, generation: run.target_project_generation,
    })
    if (kind) return { kind }
  })
}

export function settleDelayedDisposition(
  job: AutomationRow,
  runID: string,
  owner: string,
  closureEventID: string | null,
  disposition: NonNullable<AutomationRunRow["disposition"]> = "mission_closed",
): void {
  Database.immediateTransaction((db) => {
    const existing = db
      .select()
      .from(AutomationRunReceiptTable)
      .where(eq(AutomationRunReceiptTable.run_id, runID))
      .all()
      .find((receipt) => receipt.outcome !== "retry_wait")
    if (existing) {
      if (
        existing.outcome !== "disposition" ||
        existing.disposition !== disposition ||
        existing.closure_event_id !== closureEventID
      ) {
        throw new Error(`Automation run ${runID} conflicts with its terminal disposition`)
      }
      return
    }
    const { lease, now } = ownedControlLeaseInTransaction(db, "automation", job.id, owner)
    if (!lease) {
      throw new AutomationRunningConflictError({
        message: `Automation ${job.id} lost its lease before terminal disposition`,
        automationID: job.id,
      })
    }
    const latest = latestAutomationDefinitionInTransaction(db, job.id)
    if (!latest || latest.id !== job.revision_id) {
      throw new AutomationRunningConflictError({
        message: `Automation ${job.id} definition changed before terminal disposition`,
        automationID: job.id,
      })
    }
    appendAutomationTombstoneInTransaction(db, latest, now)
    db.insert(AutomationRunReceiptTable)
      .values({
        id: Identifier.ascending("automation"),
        run_id: runID,
        outcome: "disposition",
        disposition,
        closure_event_id: closureEventID,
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
  })
}
