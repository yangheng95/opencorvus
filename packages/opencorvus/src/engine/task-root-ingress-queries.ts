import {
  Database,
  and,
  asc,
  eq,
  sql,
} from "@/storage/db"
import { EngineTaskRootIngressTable } from "./engine.sql"
import { latestTaskIngressInTransaction, taskIngressWithoutDisposition } from "./task-stop-fence"
import { taskRootIngressFactsInTransaction } from "./task-root-fact-store"
import { reduceTaskRootIngressFacts, taskRootIngressSemanticAttemptIDs, taskRootIngressSemanticTurnIDs } from "./task-root-ingress-reducer"
import { readTaskRootIngressEvidence } from "./task-ingress-evidence"

/** A goal can follow a settled reply or stop. FIFO release on its own also
 * includes failures that still require the original recovery or operator. */
export type TaskRootIngressContinuationInspection =
  | { status: "ready"; frontier: string }
  | { status: "waiting" }
  | { status: "blocked"; ingressID: string; reason: string }

export function inspectTaskRootIngressContinuation(
  taskID: string,
  now = Date.now(),
): TaskRootIngressContinuationInspection {
  const settled = ["resolved", "terminal_inapplicable"] as const
  const unconfirmed = taskIngressWithoutDisposition(settled)
  return Database.transaction((db) => {
    const latest = latestTaskIngressInTransaction(db, taskID)
    if (!latest) return { status: "ready", frontier: "start" }
    let candidate = latestTaskIngressInTransaction(db, taskID, unconfirmed)
    while (candidate) {
      const facts = taskRootIngressFactsInTransaction(db, candidate.id, readTaskRootIngressEvidence)
      const projection = reduceTaskRootIngressFacts(facts, now)
      if (projection.state === "exhausted") {
        return {
          status: "blocked",
          ingressID: candidate.id,
          reason: `task_root_ingress_exhausted: ${projection.reason}`,
        }
      }
      if (projection.state === "host_fault") {
        return {
          status: "blocked",
          ingressID: candidate.id,
          reason: `task_root_ingress_host_fault: ${projection.reason}`,
        }
      }
      if (!settled.some((state) => state === projection.state)) return { status: "waiting" }
      const ingress = EngineTaskRootIngressTable
      candidate = latestTaskIngressInTransaction(db, taskID, and(
        unconfirmed,
        sql`(${ingress.execution_epoch}, ${ingress.sequence}) < (${candidate.epoch}, ${candidate.sequence})`,
      ))
    }
    return { status: "ready", frontier: latest.id }
  })
}

export function taskRootIngressContinuationFrontier(taskID: string, now = Date.now()) {
  const inspection = inspectTaskRootIngressContinuation(taskID, now)
  return inspection.status === "ready" ? inspection.frontier : undefined
}

export function taskRootIngressDebugProjection(taskID: string, now = Date.now()) {
  return Database.transaction((db) =>
    db
      .select()
      .from(EngineTaskRootIngressTable)
      .where(eq(EngineTaskRootIngressTable.task_id, taskID))
      .orderBy(
        asc(EngineTaskRootIngressTable.execution_epoch),
        asc(EngineTaskRootIngressTable.sequence),
        asc(EngineTaskRootIngressTable.id),
      )
      .all()
      .map((ingress) => {
        const facts = taskRootIngressFactsInTransaction(db, ingress.id, readTaskRootIngressEvidence)
        return {
          ingressID: ingress.id,
          source: ingress.source,
          sourceID: ingress.source_id,
          executionEpoch: ingress.execution_epoch,
          sequence: ingress.sequence,
          acceptedAt: ingress.time_accepted,
          activationIDs: facts.leases.map((lease) => lease.id),
          activations: facts.leases.map((lease) => ({
            activationID: lease.id,
            ownerOccurrenceID: lease.ownerOccurrenceID,
            activatedAt: lease.timeActivated,
            expiresAt: lease.expiresAt,
          })),
          semanticTurnIDs: taskRootIngressSemanticTurnIDs(facts),
          semanticAttemptIDs: taskRootIngressSemanticAttemptIDs(facts),
          decisions: facts.decisions.map((decision) => ({
            receiptID: decision.id,
            assistantMessageID: decision.assistantMessageID,
            command: decision.command,
          })),
          projection: reduceTaskRootIngressFacts(facts, now),
        }
      }),
  )
}
