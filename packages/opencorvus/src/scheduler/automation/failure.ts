import { MAX_BACKOFF_MS, runtimeState, MAX_FIRE_ATTEMPTS, log } from "./runtime-state"
import {
  latestAutomationDefinitionInTransaction,
  projectAutomationRunsInTransaction,
  type AutomationRow,
} from "../automation-projection"
import { Database, and, eq, sql } from "@/storage/db"
import { MessageTable } from "@/session/session.sql"
import { automationWakeIdentity } from "./target-identity"
import { activeControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
import {
  AutomationFireAttemptReceiptTable,
  AutomationFireTable,
  AutomationRunReceiptTable,
  AutomationRunTable,
} from "../automation.sql"
import {
  deferAutomationFireFrontierInTransaction,
  ensureScheduledAutomationFireFrontierInTransaction,
  restoreScheduledAutomationFireFrontierInTransaction,
} from "../automation-fire-frontier"
import { Recurrence } from "../recurrence"
import { AutomationRunningConflictError, publishAutomationExecutionChange } from "./contracts"
import { appendAutomationTombstoneInTransaction } from "./tombstone"
import { Identifier } from "@/id/id"
import { MissionExecutionWakeNotOpenedError } from "@/mission/execution-closure"

export function automationRetryAt(step: number, now: number): number {
  return now + Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(step, 30))
}

export async function fail(
  job: AutomationRow,
  owner: string,
  err: unknown,
  executionStartedAt?: number,
): Promise<boolean> {
  await runtimeState.failurePersistenceHookForTest?.("before")
  const step = Math.max(job.failure_count + 1, job.attempt_ordinal)
  const msg = err instanceof Error ? err.message : String(err)
  const terminal = step >= MAX_FIRE_ATTEMPTS || err instanceof MissionExecutionWakeNotOpenedError

  const { finalized, retryAt } = Recurrence.withSuccessor(
    terminal ? job.recurrence : null,
    Date.now(),
    read => Database.immediateTransaction((tx) => {
      const now = Date.now()
      const retryAt = terminal ? null : automationRetryAt(step, now)
      return { finalized: settleFailureInTransaction(tx, job, owner, msg, retryAt, now, read, executionStartedAt), retryAt }
    }),
  )
  if (!finalized) return false
  log.error("automation execution failed", {
    jobId: job.id,
    error: msg,
    ...(retryAt === null ? { exhausted: true } : { retryAt: new Date(retryAt).toISOString() }),
  })
  await runtimeState.failurePersistenceHookForTest?.("after")
  return true
}

export function settleFailureInTransaction(
  tx: Database.TxOrDb,
  job: AutomationRow,
  owner: string,
  msg: string,
  retryAt: number | null,
  now: number,
  read: (at: number) => number | null,
  executionStartedAt?: number,
): boolean {
  const lease = activeControlLeaseInTransaction(tx, "automation", job.id, now)?.lease
  if (!lease || lease.owner_occurrence_id !== owner) return false
  const fire = job.pending_fire_id
    ? tx.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, job.pending_fire_id)).get()
    : undefined
  if (retryAt !== null && fire) {
    deferAutomationFireFrontierInTransaction(tx, {
      definitionID: job.id,
      fireID: fire.id,
      availableAt: retryAt,
    })
  } else if (job.kind === "recurring" && job.recurrence) {
    const latest = latestAutomationDefinitionInTransaction(tx, job.id)
    if (fire?.origin === "scheduled" && latest?.id === job.revision_id && latest.status === "active") {
      ensureScheduledAutomationFireFrontierInTransaction(
        tx,
        latest,
        read(Math.max(fire.scheduled_due_at, now)),
        now,
      )
    } else if (fire && latest?.id === job.revision_id) {
      restoreScheduledAutomationFireFrontierInTransaction(tx, latest)
    }
  } else if (job.kind === "delay") {
    const latest = latestAutomationDefinitionInTransaction(tx, job.id)
    if (!latest || latest.id !== job.revision_id) {
      throw new AutomationRunningConflictError({
        message: `Automation ${job.id} definition changed before terminal attempt settlement`,
        automationID: job.id,
      })
    }
    appendAutomationTombstoneInTransaction(tx, latest, now)
  }
  appendAutomationFailureReceipts(tx, job, msg, retryAt, now, executionStartedAt)
  // The failure receipt owns the retry time; keeping the lease past it
  // would silently replace that retry time with the lease duration.
  releaseControlLeaseInTransaction(tx, {
    target: "automation",
    targetID: job.id,
    leaseID: lease.id,
    ownerOccurrenceID: owner,
    now,
  })
  if (job.kind === "recurring") publishAutomationExecutionChange(job.id)
  return true
}

function appendAutomationFailureReceipts(
  db: Database.TxOrDb,
  job: AutomationRow,
  message: string,
  retryAt: number | null,
  now: number,
  executionStartedAt?: number,
): void {
  if (!job.attempt_id) throw new Error(`Automation ${job.id} failure has no physical fire attempt`)
  const attemptReceipt = db
    .select()
    .from(AutomationFireAttemptReceiptTable)
    .where(eq(AutomationFireAttemptReceiptTable.attempt_id, job.attempt_id))
    .get()
  if (!attemptReceipt) {
    db.insert(AutomationFireAttemptReceiptTable)
      .values({
        attempt_id: job.attempt_id,
        outcome: retryAt === null ? "failed" : "retry_wait",
        retry_at: retryAt,
        error: message,
        time_created: now,
      })
      .run()
    return
  }
  if (attemptReceipt.outcome !== "reserved") return
  if (!job.pending_fire_id) throw new Error(`Automation attempt ${job.attempt_id} has no Fire identity`)
  const projectedRuns = projectAutomationRunsInTransaction(
    db,
    db.select().from(AutomationRunTable).where(eq(AutomationRunTable.fire_id, job.pending_fire_id)).all(),
  )
  const runs = projectedRuns.filter((run) => run.outcome === "running" || run.outcome === "retry_wait")
  if (runs.length === 0) {
    if (executionStartedAt !== undefined && projectedRuns.some((run) => run.started_at === executionStartedAt)) return
    throw new Error(`Reserved Automation attempt ${job.attempt_id} has no target occurrence to settle`)
  }
  for (const run of runs) {
    db.insert(AutomationRunReceiptTable)
      .values({
        id: Identifier.ascending("automation"),
        run_id: run.id,
        outcome: retryAt === null ? "failed" : "retry_wait",
        retry_at: retryAt,
        error: message,
        time_created: now,
      })
      .run()
    if (retryAt === null) {
      const { messageID: wakeMessageID } = automationWakeIdentity({
        fireID: run.fire_id, runID: run.id, sessionID: run.session_id,
      })
      db.run(sql`
        UPDATE ${MessageTable}
        SET data = json_remove(${MessageTable.data}, '$.pendingDelivery')
        WHERE ${MessageTable.id} = ${wakeMessageID}
          AND ${MessageTable.session_id} = ${run.session_id}
          AND json_extract(${MessageTable.data}, '$.pendingDelivery') = 1
      `)
    }
  }
}
