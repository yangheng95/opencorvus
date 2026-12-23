import { Database, sql } from "@/storage/db"
import { RsiBudgetLedger } from "./budget-ledger"
import { RsiOperationTable as Ops } from "./rsi.sql"
import { RsiDomainError, RsiOperationSchema, type RsiOperation } from "./types"

export type RsiOperationRow = typeof Ops.$inferSelect

function buildOperationView(
  op: RsiOperationRow,
  totals: { cost: number; pending: number },
  event?: { audit_id: string; seq: number },
): RsiOperation {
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

export function projectRsiOperation(db: Database.TxOrDb, op: RsiOperationRow): RsiOperation {
  const totals = RsiBudgetLedger.totals(db, { operationID: op.id })
  const event = db.get<{ audit_id: string; seq: number }>(
    sql`SELECT audit_id,seq FROM rsi_event WHERE op_id=${op.id} ORDER BY seq DESC LIMIT 1`,
  )
  return buildOperationView(op, totals, event)
}

export function projectRsiOperations(db: Database.TxOrDb, ops: readonly RsiOperationRow[]): RsiOperation[] {
  if (!ops.length) return []
  const ids = sql.join(
    ops.map((op) => sql`${op.id}`),
    sql`,`,
  )
  const budgetRows = db.all<{ op_id: string; cost: number; pending: number; invalid: number }>(sql`
    SELECT r.op_id,
      coalesce(sum(CASE WHEN r.state='opening' THEN r.cap_micro WHEN r.state='settled' THEN coalesce(u.micro,res.resolved_micro) ELSE 0 END),0) cost,
      coalesce(sum(CASE WHEN r.state IN ('held','sent','uncertain') THEN r.cap_micro ELSE 0 END),0) pending,
      count(*) FILTER(WHERE r.state='settled' AND coalesce(u.micro,res.resolved_micro) IS NULL) invalid
    FROM rsi_budget_reservation r
    LEFT JOIN rsi_usage_link u ON r.call_id=u.call_id
    LEFT JOIN rsi_budget_resolution res ON res.call_id=r.call_id AND res.kind='settle_uncertain'
    WHERE r.op_id IN (${ids})
    GROUP BY r.op_id`)
  const budgetByOp = new Map<string, { cost: number; pending: number }>()
  for (const row of budgetRows) {
    if (row.invalid) throw new RsiDomainError("budget_ledger_inconsistent")
    budgetByOp.set(row.op_id, { cost: row.cost, pending: row.pending })
  }
  const eventRows = db.all<{ op_id: string; audit_id: string; seq: number }>(sql`
    WITH ranked AS (
      SELECT op_id, audit_id, seq, row_number() OVER (PARTITION BY op_id ORDER BY seq DESC) rn
      FROM rsi_event
      WHERE op_id IN (${ids})
    )
    SELECT op_id, audit_id, seq FROM ranked WHERE rn = 1`)
  const eventByOp = new Map(eventRows.map((row) => [row.op_id, row]))
  return ops.map((op) => buildOperationView(op, budgetByOp.get(op.id) ?? { cost: 0, pending: 0 }, eventByOp.get(op.id)))
}
