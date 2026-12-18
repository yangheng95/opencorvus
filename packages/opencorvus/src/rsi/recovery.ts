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
import { RsiDomainError } from "./types"
import { pruneOrphanReferences } from "./genome-repo"
import { RsiAuditLog } from "./audit-log"
export namespace RsiRecovery {
  export async function scan(resume: (op: Operation) => Promise<void>) {
    const keys = Database.use((db) =>
      db.all<{ scope_key: string; repo_path: string }>(sql`SELECT scope_key,repo_path FROM rsi_genome_pointer`),
    )
    for (const { scope_key: key, repo_path } of keys) {
      try {
        const queued = await withRsiLease("recover", key, async (fence) =>
          Database.immediateTransaction((db) => {
            assertControlLeaseInTransaction(db, fence)
            const pending: Operation[] = []
            for (const op of db
              .select()
              .from(Ops)
              .where(
                sql`scope_key=${key} AND state IN ('queued','running','cancelling','reconciling') AND due_ms<=${Date.now()}`,
              )
              .all()) {
              const targetID = "rsi:operation:" + op.id
              const owner = activeControlLeaseInTransaction(db, "lifecycle", targetID, Date.now())
              if (owner) {
                const evidence = op.result?.owner as RuntimeProcessOccurrenceInfo | undefined
                if (
                  !evidence ||
                  evidence.occurrenceID !== owner.lease.owner_occurrence_id ||
                  observeRuntimeProcessOccurrence(evidence) !== "dead_or_reused"
                )
                  continue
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
              const plan = db.get<{ id: string }>(
                sql`SELECT id FROM rsi_evaluation_plan WHERE op_id=${op.id} AND purpose='publication' AND state IN ('sealed','running','draining')`,
              )
              if (plan) {
                const interrupted = db.all<{ id: string; pair_id: string; arm: string; rep: number; attempt: number }>(
                  sql`SELECT * FROM rsi_capsule_run WHERE plan_id=${plan.id} AND state='running'`,
                )
                const cancelled = op.state === "cancelling"
                const resumeAllowed = !cancelled && !bill.open && op.commit_sha && op.basis && op.result?.proposal
                for (const row of interrupted) {
                  db.run(
                    sql`UPDATE rsi_capsule_run SET state=${cancelled ? "cancelled" : "infra"}, ended_ms=${Date.now()},evidence_ref='{"reason":"interrupted"}' WHERE id=${row.id}`,
                  )
                  if (resumeAllowed && row.attempt === 1)
                    db.run(
                      sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state) VALUES(${crypto.randomUUID()},${plan.id},${row.pair_id},${row.arm},${row.rep},2,'queued')`,
                    )
                }
                if (resumeAllowed) {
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
                const terminal = cancelled ? "cancelled" : "infra"
                db.run(
                  sql`UPDATE rsi_capsule_run SET state=${terminal},ended_ms=${Date.now()} WHERE plan_id=${plan.id} AND state='queued'`,
                )
                db.run(sql`UPDATE rsi_evaluation_plan SET state=${terminal} WHERE id=${plan.id}`)
              }
              if (op.state === "reconciling") {
                if (!bill.open)
                  Store.finish(db, op, op.phase === "cancelled" ? "cancelled" : "failed", String(op.result?.reasonCode))
              } else if (
                op.state === "running" &&
                op.phase === "preparing" &&
                !bill.open &&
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
              } else Store.interrupt(db, op, new RsiDomainError("provider_unavailable"))
            }
            pruneOrphanReferences(db, key, repo_path)
            assertControlLeaseInTransaction(db, fence)
            return pending
          }),
        )
        for (const op of queued) await resume(op)
      } catch (error) {
        if (!(error instanceof RsiDomainError && error.code === "lease_busy")) throw error
      }
    }
  }
  export async function replay() {
    let seq = 0
    for (;;) {
      const page = Store.events(seq, 100)
      for (const event of page) {
        seq = event.seq
        if (!event.operationID) continue
        const op = Database.use((db) => Store.row(db, event.operationID!))
        if (Number(op.result?.notifiedThrough ?? 0) < seq) await RsiAuditLog.publishAfterCommit(event.audit, op.id, seq)
      }
      if (page.length < 100) return
    }
  }
}
