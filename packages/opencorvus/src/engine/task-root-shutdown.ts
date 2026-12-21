import { SessionTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { findTask } from "./store"
import {
  latestTaskIngressInTransaction,
  taskIngressWithoutDisposition,
  taskStopCoversIngress,
  taskStopBoundaryInTransaction,
} from "./task-stop-fence"
import { listTaskSessionIDsInTransaction } from "./task-session-tree"
import { taskHasDispatchObligationInTransaction } from "./dispatch-recovery-candidates"
import { recordTaskInfrastructureErrorInTransaction } from "./persist"
import { persistTaskRootIngressInTransaction } from "./task-ingress-acceptance"

/** Waiting alone is not a recovery obligation. A new ingress would supersede
 * the wait. Capture the exact frontier before yielding to physical cleanup. */
export function shutdownFrontierInTransaction(db: Database.TxOrDb, taskID: string) {
  const stop = taskStopBoundaryInTransaction(db, taskID)
  const latest = latestTaskIngressInTransaction(db, taskID)
  if (!stop || !latest || taskStopCoversIngress(stop, { executionEpoch: latest.epoch, sequence: latest.sequence })) return
  const open = latestTaskIngressInTransaction(db, taskID, taskIngressWithoutDisposition())
  if (open && !taskStopCoversIngress(stop, { executionEpoch: open.epoch, sequence: open.sequence })) return latest.id
  if (taskHasDispatchObligationInTransaction(db, taskID)) return latest.id
}

export function persistProcessShutdownRecoveryHandoffs(input: {
  tasks: Array<{ taskID: string; ownedSessionIDs: string[]; frontierID: string | undefined }>
  reason: string
  now?: number
}): Array<{ taskID: string; recoveryFactID: string; wakeID: string }> {
  const now = input.now ?? Date.now()
  return Database.immediateTransaction((db) =>
    input.tasks.flatMap((item) => {
      const task = findTask(item.taskID)
      if (!task || task.time_archived != null || !item.frontierID || !item.ownedSessionIDs.length) return []
      // Physical Prompt cleanup can outlive Task execution. Only an active
      // occurrence admits a new recovery input; cancellation and terminal
      // conversations retain their existing durable authorities. The caller
      // still cancels and awaits every physical owner in all lifecycle states.
      if (shutdownFrontierInTransaction(db, task.id) !== item.frontierID) return []
      const sessions = new Set(listTaskSessionIDsInTransaction(db, task.id))
      // Write the exact current context consumed by the single strict reader.
      // A predecessor payload belongs to an incompatible database epoch.
      const affectedSubjects = item.ownedSessionIDs.toSorted().flatMap((sessionID) => {
        if (!sessions.has(sessionID)) return []
        const session = db
          .select({ timeCreated: SessionTable.time_created })
          .from(SessionTable)
          .where(eq(SessionTable.id, sessionID))
          .get()
        if (!session) return []
        return [
          {
            kind: "affected_created_session" as const,
            session_id: sessionID,
            session_created_at: session.timeCreated,
          },
        ]
      })
      if (affectedSubjects.length === 0) return []
      const recoveryFactID = recordTaskInfrastructureErrorInTransaction(db, {
        taskID: item.taskID,
        component: "process-recovery",
        operation: "handoff-process-owned-task-execution",
        reason: input.reason,
        context: {
          schema_version: 1,
          origin: "process_shutdown",
          physical_evidence: { kind: "unmanaged_process_cause_unknown", reason: input.reason },
          affected_subjects: affectedSubjects,
        },
        now,
      })
      const wakeID = persistTaskRootIngressInTransaction(
        db,
        task,
        { processRecovery: { recoveryFactID } },
        { recoveryFactID },
        now,
      )
      return [{ taskID: item.taskID, recoveryFactID, wakeID }]
    }),
  )
}
