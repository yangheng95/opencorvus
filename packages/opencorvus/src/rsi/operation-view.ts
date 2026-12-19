import { Database, sql } from "@/storage/db"
import { RsiBudgetLedger } from "./budget-ledger"
import { RsiOperationTable as Ops } from "./rsi.sql"
import { RsiOperationSchema, type RsiOperation } from "./types"

export type RsiOperationRow = typeof Ops.$inferSelect

export function projectRsiOperation(db: Database.TxOrDb, op: RsiOperationRow): RsiOperation {
  const totals = RsiBudgetLedger.totals(db, { operationID: op.id })
  const event = db.get<{ audit_id: string; seq: number }>(
    sql`SELECT audit_id,seq FROM rsi_event WHERE op_id=${op.id} ORDER BY seq DESC LIMIT 1`,
  )
  return RsiOperationSchema.parse({
    operationID: op.id,
    scopeKey: op.scope_key,
    correlationID: op.correlation_id,
    state: op.state,
    phase: op.phase,
    reasonCode: op.result?.reasonCode ?? op.phase,
    candidateCommit: op.commit_sha,
    activationID: op.state === "activated" ? op.id : null,
    auditID: event?.audit_id ?? null,
    eventSeq: event?.seq ?? null,
    costMicro: totals.cost,
    pendingMicro: totals.pending,
    evidence: op.basis,
    evaluation: op.result?.evaluation
      ? { ...(op.result.evaluation as Record<string, unknown>), meta: op.result.meta }
      : null,
  })
}
