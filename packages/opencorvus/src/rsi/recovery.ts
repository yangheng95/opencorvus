import { daemonLimits, KernelLimits } from "./kernel-limits"
import {
  activeControlLeaseInTransaction,
  assertControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
} from "@/engine/control-lease"
import { observeRuntimeProcessOccurrence, type RuntimeProcessOccurrenceInfo } from "@/runtime/process-occurrence"
import { Database, eq, sql } from "@/storage/db"
import { RsiOperationTable as Ops } from "./rsi.sql"
import { RsiOperationStore as Store, withRsiLease, type Operation } from "./operation-store"
import { RsiBudgetLedger as Ledger } from "./budget-ledger"
import { EvaluationPlan, type Run } from "./evaluation-plan"
import { RsiDomainError } from "./types"
import { deleteCandidateReferences, findUnretainedCandidateReferences, listCandidateReferences } from "./genome-repo"
export namespace RsiRecovery {
  export async function collectRecoverable(signal?: AbortSignal) {
    const failures: { scopeKey: string; error: unknown }[] = []
    let nextWakeAt: number | undefined
    function wakeAt(at: number) {
      nextWakeAt = Math.min(nextWakeAt ?? Infinity, at)
    }
    const keys = Database.immediateTransaction((db) => {
      if (signal?.aborted) return []
      Store.settleUnavailableScopes(db)
      return db.all<{ scope_key: string; repo_path: string }>(sql`SELECT scope_key,repo_path FROM rsi_genome_pointer`)
    })
    const ready: Operation[] = []
    for (const { scope_key: key, repo_path } of keys) {
      if (signal?.aborted) break
      try {
        const queued = await withRsiLease("recover", key, async (fence) => {
          const pending = Database.immediateTransaction((db) => {
            assertControlLeaseInTransaction(db, fence)
            if (!db.get(sql`SELECT 1 FROM rsi_genome_pointer WHERE scope_key=${key} AND repo_path=${repo_path}`))
              return []
            const pending: Operation[] = []
            const now = Date.now()
            const reviewExpiry = Store.reconcileStagedReview(db, key, now)
            if (reviewExpiry !== undefined) wakeAt(reviewExpiry)
            const future = db.get<{ due: number | null }>(sql`SELECT min(due_ms) due FROM rsi_operation
              WHERE scope_key=${key} AND state IN ('queued','running','cancelling','reconciling') AND due_ms>${now}`)
            if (future?.due) wakeAt(future.due)
            for (const op of db
              .select()
              .from(Ops)
              .where(
                sql`scope_key=${key} AND state IN ('queued','running','cancelling','reconciling') AND due_ms<=${now}`,
              )
              .all()) {
              const targetID = "rsi:operation:" + op.id
              const owner = activeControlLeaseInTransaction(db, "lifecycle", targetID, Date.now())
              const evidence = op.result?.owner as RuntimeProcessOccurrenceInfo | undefined
              // A preflight directory names the operation, not the attempt.
              // Do not replace a live attempt's ownership on lease expiry.
              if (
                !owner &&
                op.request.mode === "qualify" &&
                evidence &&
                op.result?.settledAttempt !== op.attempt &&
                observeRuntimeProcessOccurrence(evidence) !== "dead_or_reused"
              ) {
                wakeAt(now + daemonLimits.maintenanceRetryMs)
                continue
              }
              if (owner) {
                if (
                  !evidence ||
                  evidence.occurrenceID !== owner.lease.owner_occurrence_id ||
                  observeRuntimeProcessOccurrence(evidence) !== "dead_or_reused"
                ) {
                  wakeAt(owner.lease.expires_at)
                  continue
                }
                releaseControlLeaseInTransaction(db, {
                  target: "lifecycle",
                  targetID,
                  leaseID: owner.lease.id,
                  ownerOccurrenceID: evidence.occurrenceID,
                  now: Date.now(),
                })
              }
              if (op.state === "queued") {
                pending.push(op)
                continue
              }
              const bill = Ledger.reconcile(db, op.id)
              const purpose =
                op.request.mode === "qualify"
                  ? "qualification"
                  : op.request.mode === "ablate"
                    ? "ablation"
                    : "publication"
              const plan = db.get<{ id: string; state: string }>(
                sql`SELECT id,state FROM rsi_evaluation_plan WHERE op_id=${op.id} AND purpose=${purpose}`,
              )
              const active = plan && ["sealed", "running", "draining"].includes(plan.state)
              if (
                op.state === "running" &&
                plan &&
                (active || purpose !== "publication") &&
                (purpose !== "publication" || (op.commit_sha && op.basis && op.result?.proposal))
              ) {
                const interrupted = db.all<Run>(
                  sql`SELECT * FROM rsi_capsule_run WHERE plan_id=${plan.id} AND state='running'`,
                )
                const exhausted = interrupted.some((row) => row.attempt >= KernelLimits.maxAttempts)
                for (const row of interrupted) {
                  const costMicro = Ledger.totals(db, { runID: row.id }).cost
                  EvaluationPlan.recordAttempt(
                    db,
                    row.id,
                    { result: "infra", reason: "operation_interrupted" },
                    costMicro,
                  )
                  if (!exhausted && !bill.blocking) EvaluationPlan.retry(db, plan.id, row)
                }
                if (!exhausted && !bill.blocking) {
                  pending.push(
                    db
                      .update(Ops)
                      .set({ state: "queued", lease_id: null, phase: "resume_evaluation", updated_ms: Date.now() })
                      .where(eq(Ops.id, op.id))
                      .returning()
                      .get(),
                  )
                  continue
                }
                Store.interrupt(db, op, new RsiDomainError("operation_interrupted"))
                continue
              }
              if (op.state === "reconciling") {
                if (bill.blocking) wakeAt(now + daemonLimits.maintenanceRetryMs)
                else
                  Store.finish(db, op, op.phase === "cancelled" ? "cancelled" : "failed", String(op.result?.reasonCode))
              } else if (
                op.state === "running" &&
                op.phase === "preparing" &&
                !bill.blocking &&
                !db.get(sql`SELECT 1 FROM rsi_budget_reservation WHERE op_id=${op.id} AND state!='released'`)
              ) {
                pending.push(
                  db
                    .update(Ops)
                    .set({ state: "queued", lease_id: null, phase: "recovered", updated_ms: Date.now() })
                    .where(eq(Ops.id, op.id))
                    .returning()
                    .get(),
                )
              } else Store.interrupt(db, op, new RsiDomainError("operation_interrupted"))
            }
            assertControlLeaseInTransaction(db, fence)
            return pending
          })
          // Run Git ref enumeration and batched deletion outside SQLite's write lock
          // while keeping the scope's recovery fence active.
          try {
            const candidateRefs = listCandidateReferences(repo_path)
            if (candidateRefs.length) {
              const orphan = Database.transaction((db) => {
                assertControlLeaseInTransaction(db, fence)
                if (!db.get(sql`SELECT 1 FROM rsi_genome_pointer WHERE scope_key=${key} AND repo_path=${repo_path}`))
                  return []
                return findUnretainedCandidateReferences(db, key, candidateRefs)
              })
              deleteCandidateReferences(repo_path, orphan)
            }
          } catch (error) {
            failures.push({ scopeKey: key, error })
            wakeAt(Date.now() + daemonLimits.maintenanceRetryMs)
          }
          return pending
        })
        ready.push(...queued)
      } catch (error) {
        if (error instanceof RsiDomainError && error.code === "lease_busy") {
          try {
            const owner = Database.use((db) =>
              activeControlLeaseInTransaction(db, "lifecycle", "rsi:recover:" + key, Date.now()),
            )
            wakeAt(owner?.lease.expires_at ?? Date.now() + daemonLimits.maintenanceRetryMs)
          } catch (cause) {
            failures.push({ scopeKey: key, error: cause })
          }
        } else failures.push({ scopeKey: key, error })
      }
    }
    return { ready, failures, nextWakeAt }
  }

  export async function scan(resume: (op: Operation) => Promise<void>) {
    const { ready, failures } = await collectRecoverable()
    // Start every independently fenced owner before awaiting long plans. A
    // running plan may depend on capacity held by a later recovered scope.
    const results = await Promise.allSettled(ready.map(async (op) => resume(op)))
    const errors = results.flatMap((result) =>
      result.status === "rejected" && !(result.reason instanceof RsiDomainError && result.reason.code === "lease_busy")
        ? [result.reason]
        : [],
    )
    errors.push(...failures.map((failure) => failure.error))
    if (errors.length) throw new AggregateError(errors, "RSI recovery failed")
  }
}
