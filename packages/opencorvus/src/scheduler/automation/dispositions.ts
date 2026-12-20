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
import { currentControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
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

export function settleDelayedDisposition(
  job: AutomationRow,
  runID: string,
  owner: string,
  closureEventID: string | null,
  disposition: NonNullable<AutomationRunRow["disposition"]> = "mission_closed",
): void {
  const now = Date.now()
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
    const lease = currentControlLeaseInTransaction(db, "automation", job.id)
    if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= now) {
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
