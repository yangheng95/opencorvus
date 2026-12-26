import {
  type FireExecution,
  runtimeState,
  executionPermits,
  acquireExecutionPermit,
  MAX_FIRE_ATTEMPTS,
  log,
} from "./runtime-state"
import { executionTargets, type ExecutionTarget } from "./targets"
import { deterministicAutomationID } from "../automation-identity"
import { automationTargetIdentity } from "./target-identity"
import { Database, eq, inArray } from "@/storage/db"
import { ownedControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { AutomationRunningConflictError, publishAutomationExecutionChange } from "./contracts"
import { ensureAutomationFireInTransaction, settleAutomationFireAttemptReservedInTransaction } from "./attempts"
import { AutomationRunReceiptTable, AutomationRunTable } from "../automation.sql"
import { schedulerMissionReservationInTransaction } from "../mission-reservation"
import { schedulerProjectDisposition } from "../project-owner"
import { GlobalCreationAllocation } from "@/project/global-creation-allocation"
import { Identifier } from "@/id/id"
import { latestAutomationDefinitionInTransaction, projectAutomationRunInTransaction } from "../automation-projection"
import {
  deferAutomationFireFrontierInTransaction,
  ensureScheduledAutomationFireFrontierInTransaction,
  restoreScheduledAutomationFireFrontierInTransaction,
} from "../automation-fire-frontier"
import { Recurrence } from "../recurrence"
import { MissionSchedulerOccurrenceClosedError, type MissionSchedulerOccurrenceDisposition } from "@/protocol/delivery"
import {
  assertAutomationRunProjectOwner,
  findAutomationWake,
  resumeAutomationWake,
  executePublicWake,
  isPermanentWakeFailure,
  operatorStoppedTarget,
} from "./wake"
import { settledWork } from "@/util/queue"
import { missionDispositionForAutomationRun } from "./dispositions"
import { MissionExecutionWakeClosedError, MissionExecutionWakeNotOpenedError } from "@/mission/execution-closure"
import { automationRetryAt } from "./failure"

export async function executeRecurring(
  { job, owner, fire, inactivityFence }: FireExecution,
  takePermit: () => (() => void) | undefined,
): Promise<string> {
  const { id: fireID, scheduled_due_at: scheduledDue } = fire
  const reschedule = fire.origin === "scheduled"
  if (!job.recurrence) throw new Error(`Automation ${job.id} has no recurrence rule`)
  inactivityFence.touch("target resolution")
  const targets = await executionTargets(job, fireID)
  const runIDs = targets.map((target) => deterministicAutomationID("atr", fireID, automationTargetIdentity(target)))
  await runtimeState.beforeRunReservationForTest?.()
  const advance = <T>(run: (read: (at: number) => number | null) => T) =>
    Recurrence.withSuccessor(reschedule ? job.recurrence : null, Math.max(scheduledDue, Date.now()), run)
  const terminalAtReservation = advance(read => Database.immediateTransaction((db) => {
    const { lease, now } = ownedControlLeaseInTransaction(db, "automation", job.id, owner)
    if (!lease) {
      throw new AutomationRunningConflictError({
        message: `Automation ${job.id} lost its execution lease before fire reservation`,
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
    const terminalReceipts: (typeof AutomationRunReceiptTable.$inferInsert)[] = []
    targets.forEach((target, index) => {
      const reservation = schedulerMissionReservationInTransaction(db, target.sessionID)
      if (reservation.kind === "mission_not_opened") {
        throw new MissionExecutionWakeNotOpenedError({
          missionID: reservation.missionID,
          sessionID: target.sessionID!,
          message: `Mission Session ${target.sessionID} has not been opened for execution`,
        })
      }
      const ownerDisposition =
        target.disposition ??
        schedulerProjectDisposition(db, {
          projectID: target.projectID,
          generation: target.generation ?? null,
        })
      const inserted = db
        .insert(AutomationRunTable)
        .values({
          id: runIDs[index],
          automation_revision_id: job.revision_id,
          fire_id: fireID,
          target_project_id: target.projectID,
          target_project_generation: target.generation,
          mission_opened_event_id: reservation.openedEventID,
          mission_disposition: reservation.disposition,
          mission_closure_event_id: reservation.closureEventID,
          started_at: now,
        })
        .onConflictDoNothing()
        .returning()
        .get()
      if (inserted && target.allocation)
        GlobalCreationAllocation.acceptInTransaction(db, {
          allocationID: target.allocation.id,
          kind: "automation_run",
          projectID: target.projectID!,
          targetID: inserted.id,
          acceptedAt: now,
        })
      if (inserted && reservation.kind === "mission_closed") {
        terminalReceipts.push({
          id: Identifier.ascending("automation"),
          run_id: inserted.id,
          outcome: "disposition",
          disposition: "mission_closed",
          closure_event_id: reservation.closureEventID,
          time_created: now,
        })
      }
      if (inserted && ownerDisposition && reservation.kind !== "mission_closed") {
        terminalReceipts.push({
          id: Identifier.ascending("automation"),
          run_id: inserted.id,
          outcome: "disposition",
          disposition: ownerDisposition,
          time_created: now,
        })
      }
    })
    const plannedTerminalRunIDs = new Set(terminalReceipts.map((receipt) => receipt.run_id))
    const reserved = runIDs.map((runID) =>
      db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get(),
    )
    const existingTerminalRuns = new Map(
      reserved
        .filter((run): run is NonNullable<typeof run> => !!run && !plannedTerminalRunIDs.has(run.id))
        .map((run) => [run.id, projectAutomationRunInTransaction(db, run)] as const),
    )
    const allTerminal =
      targets.length > 0 &&
      reserved.length === targets.length &&
      reserved.every(
        (run) =>
          run &&
          (plannedTerminalRunIDs.has(run.id) ||
            existingTerminalRuns.get(run.id)?.outcome === "succeeded" ||
            existingTerminalRuns.get(run.id)?.outcome === "failed" ||
            existingTerminalRuns.get(run.id)?.outcome === "disposition"),
      )
    if (allTerminal) {
      const latest = latestAutomationDefinitionInTransaction(db, job.id)
      if (!latest || latest.id !== job.revision_id) {
        throw new AutomationRunningConflictError({
          message: `Automation ${job.id} definition changed before terminal reservation frontier settlement`,
          automationID: job.id,
        })
      }
      if (reschedule) {
        const completedAt = Math.max(now, ...[...existingTerminalRuns.values()].map((run) => run.completed_at ?? now))
        ensureScheduledAutomationFireFrontierInTransaction(
          db,
          latest,
          read(Math.max(scheduledDue, completedAt)),
          completedAt,
        )
      } else {
        restoreScheduledAutomationFireFrontierInTransaction(db, latest)
      }
    }
    if (terminalReceipts.length > 0) db.insert(AutomationRunReceiptTable).values(terminalReceipts).run()
    if (allTerminal) {
      releaseControlLeaseInTransaction(db, {
        target: "automation",
        targetID: job.id,
        leaseID: lease.id,
        ownerOccurrenceID: owner,
        now,
      })
      publishAutomationExecutionChange(job.id)
      return true
    }
    return false
  }))
  await runtimeState.afterRunReservationForTest?.({ runIDs })
  if (terminalAtReservation) return fireID
  inactivityFence.touch("target occurrences reserved")
  const reservedRuns = new Map(
    Database.use((db) =>
      db
        .select()
        .from(AutomationRunTable)
        .where(inArray(AutomationRunTable.id, runIDs))
        .all()
        .map((run) => projectAutomationRunInTransaction(db, run)),
    ).map((run) => [run.id, run] as const),
  )
  type TargetResult =
    | { kind: "already_failed" }
    | { kind: "succeeded"; sessionID: string }
    | { kind: "target_deleted" }
    | { kind: "owner_unresolved" }
    | { kind: "superseded" }
    | Extract<MissionSchedulerOccurrenceDisposition, { kind: "mission_closed" }>
  const completionLease = (tx: Database.TxOrDb) => {
    const { lease, now: committedAt } = ownedControlLeaseInTransaction(tx, "automation", job.id, owner)
    if (!lease) {
      throw new AutomationRunningConflictError({
        message: `Automation ${job.id} lost its execution lease before completion`,
        automationID: job.id,
      })
    }
    return { lease, committedAt }
  }
  const recordResult = (
    tx: Database.TxOrDb,
    index: number,
    result: PromiseSettledResult<TargetResult>,
    committedAt: number,
    retryAt: number | null,
  ) => {
    const runID = runIDs[index]!
    const persisted = tx.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()
    if (!persisted || persisted.fire_id !== fireID || persisted.automation_revision_id !== job.revision_id)
      throw new Error(`Automation run ${runID} was not reserved by this Fire`)
    const prior = projectAutomationRunInTransaction(tx, persisted)
    if (prior.outcome !== "running" && prior.outcome !== "retry_wait") return
    const value = result.status === "fulfilled" ? result.value : undefined
    if (value?.kind === "already_failed") throw new Error(`Automation run ${runID} lost its terminal receipt`)
    if (value?.kind === "succeeded") assertAutomationRunProjectOwner(tx, prior, false)
    tx.insert(AutomationRunReceiptTable)
      .values({
        id: Identifier.ascending("automation"),
        run_id: runID,
        outcome: value
          ? value.kind === "succeeded"
            ? "succeeded"
            : "disposition"
          : retryAt === null
            ? "failed"
            : "retry_wait",
        disposition: value && value.kind !== "succeeded" ? value.kind : null,
        closure_event_id: value?.kind === "mission_closed" ? value.closureEventID : null,
        retry_at: value ? null : retryAt,
        error:
          result.status === "rejected"
            ? result.reason instanceof Error
              ? result.reason.message
              : String(result.reason)
            : null,
        time_created: committedAt,
      })
      .run()
  }
  const outstanding = new Set(
    [...reservedRuns.values()]
      .filter((run) => run.outcome === "running" || run.outcome === "retry_wait")
      .map((run) => run.id),
  )
  const deferred = new Map<number, PromiseSettledResult<TargetResult>>()
  await inactivityFence.runDelegated("target execution", () =>
    settledWork<ExecutionTarget, TargetResult>({
      concurrency: executionPermits.limit,
      items: targets,
      onSettled(result, index) {
        if (!outstanding.delete(runIDs[index]!)) {
          if (result.status === "rejected") throw result.reason
          return
        }
        // The final pending member advances the Fire frontier atomically.
        // Retry times also belong to that transaction, after all peers settle.
        if (!outstanding.size || result.status === "rejected") {
          deferred.set(index, result)
          return
        }
        Database.immediateTransaction((tx) => {
          const { committedAt: now } = completionLease(tx)
          recordResult(tx, index, result, now, null)
          publishAutomationExecutionChange(job.id)
        })
      },
      run: async (target, index) => {
        using targetFence = inactivityFence.child("Automation target " + runIDs[index], "execution permit")
        const release = (index === 0 ? takePermit() : undefined) ?? (await acquireExecutionPermit(targetFence.signal))
        targetFence.touch("wake admission")
        const reserved = reservedRuns.get(runIDs[index]!)
        try {
          if (reserved?.outcome === "failed") return { kind: "already_failed" as const }
          if (reserved?.outcome === "succeeded") {
            if (!reserved.session_id)
              throw new Error(`Succeeded Automation run ${reserved.id} has no Session authority`)
            return { kind: "succeeded" as const, sessionID: reserved.session_id }
          }
          if (reserved?.outcome === "disposition") {
            if (
              reserved.disposition === "target_deleted" ||
              reserved.disposition === "owner_unresolved" ||
              reserved.disposition === "superseded"
            )
              return { kind: reserved.disposition }
            if (reserved.disposition !== "mission_closed" || !reserved.closure_event_id) {
              throw new Error(`Automation run ${reserved.id} has an invalid terminal disposition`)
            }
            const exact = missionDispositionForAutomationRun(reserved)
            if (exact?.kind !== "mission_closed" || exact.closureEventID !== reserved.closure_event_id) {
              throw new Error(`Automation run ${reserved.id} has a conflicting Mission closure disposition`)
            }
            return exact
          }
          if (!reserved) throw new Error(`Automation run ${runIDs[index]} was not reserved`)
          const ownerDisposition = Database.use((db) =>
            schedulerProjectDisposition(db, {
              projectID: reserved.project_id,
              generation: reserved.target_project_generation,
            }),
          )
          if (ownerDisposition) return { kind: ownerDisposition }
          const missionDisposition = missionDispositionForAutomationRun(reserved)
          if (missionDisposition?.kind === "mission_closed") return missionDisposition
          const existing = findAutomationWake(job.id, fireID, target)
          if (existing) {
            return {
              kind: "succeeded" as const,
              sessionID: await resumeAutomationWake(existing, targetFence, reserved.id, job.id, fireID, owner),
            }
          }
          return {
            kind: "succeeded" as const,
            ...(await executePublicWake(job, target, fireID, runIDs[index]!, owner, targetFence.signal, targetFence)),
          }
        } catch (error) {
          const ownerDisposition = reserved
            ? Database.use((db) =>
                schedulerProjectDisposition(db, {
                  projectID: reserved.project_id,
                  generation: reserved.target_project_generation,
                }),
              )
            : undefined
          if (ownerDisposition) return { kind: ownerDisposition }
          const missionAdmissionRejected =
            MissionExecutionWakeClosedError.isInstance(error) ||
            MissionExecutionWakeNotOpenedError.isInstance(error) ||
            MissionSchedulerOccurrenceClosedError.isInstance(error)
          if (missionAdmissionRejected && reserved) {
            const disposition = missionDispositionForAutomationRun(reserved)
            if (disposition?.kind === "mission_closed") return disposition
          }
          if (reserved && operatorStoppedTarget(error, reserved.session_id)) return { kind: "superseded" as const }
          throw error
        } finally {
          release()
        }
      },
    }),
  )
  const failures = [...deferred.values()].filter((result) => result.status === "rejected")
  const retryable = new Set(failures.filter(result => !isPermanentWakeFailure(result.reason)))
  const exhausted = Math.max(job.failure_count + 1, job.attempt_ordinal) >= MAX_FIRE_ATTEMPTS
  inactivityFence.touch("durable fire settlement")
  const { retryAt, nextRun } = advance(read => Database.immediateTransaction((tx) => {
    const { lease, committedAt } = completionLease(tx)
    const retryAt = retryable.size && !exhausted ? automationRetryAt(job.failure_count + 1, committedAt) : null
    const nextRun = retryAt
      ? retryAt
      : reschedule
        ? read(Math.max(scheduledDue, committedAt))
        : job.next_run
    if (retryAt) {
      deferAutomationFireFrontierInTransaction(tx, {
        definitionID: job.id,
        fireID,
        availableAt: retryAt,
      })
    } else if (reschedule) {
      const latest = latestAutomationDefinitionInTransaction(tx, job.id)
      if (!latest || latest.id !== job.revision_id) {
        throw new AutomationRunningConflictError({
          message: `Automation ${job.id} definition changed before successor publication`,
          automationID: job.id,
        })
      }
      ensureScheduledAutomationFireFrontierInTransaction(tx, latest, nextRun, committedAt)
    } else if (job.kind === "recurring") {
      const latest = latestAutomationDefinitionInTransaction(tx, job.id)
      if (!latest || latest.id !== job.revision_id) {
        throw new AutomationRunningConflictError({
          message: `Automation ${job.id} definition changed before manual frontier restoration`,
          automationID: job.id,
        })
      }
      restoreScheduledAutomationFireFrontierInTransaction(tx, latest)
    }
    deferred.forEach((result, index) => recordResult(tx, index, result, committedAt,
      result.status === "rejected" && retryable.has(result) ? retryAt : null))
    // This fire is settled. Its lease ends with the receipts that settle
    // it, so the recorded retry time — or the next recurrence — is the
    // only thing deferring the target, and an immediately following
    // update, delete or manual rerun is not refused by a dead owner.
    releaseControlLeaseInTransaction(tx, {
      target: "automation",
      targetID: job.id,
      leaseID: lease.id,
      ownerOccurrenceID: owner,
      now: committedAt,
    })
    publishAutomationExecutionChange(job.id)
    return { retryAt, nextRun }
  }))
  log.info("automation fire completed", {
    jobId: job.id,
    fireID,
    targets: targets.length,
    failures: failures.length,
    nextRun: nextRun === null ? null : new Date(nextRun).toISOString(),
    ...(retryAt ? { retryAt: new Date(retryAt).toISOString() } : {}),
  })
  return fireID
}
