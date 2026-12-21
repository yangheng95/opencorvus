import { controlLeaseAuthorityInTransaction, isActiveControlLease } from "@/engine/control-lease"
import { EngineControlActivationLeaseTable } from "@/engine/engine.sql"
import { Database, and, count, desc, eq, sql } from "@/storage/db"
import { ProtocolDeliveryReceiptTable, ProtocolInboxTable } from "./protocol.sql"
import { ProtocolDeliveryReceipt, type ProtocolInboxDeliveryResult, type ProtocolInboxStatus } from "./schema"

export type ProtocolDeliveryRow = typeof ProtocolInboxTable.$inferSelect & {
  status: ProtocolInboxStatus
  lease_owner: string | null
  lease_until: number | null
  attempt: number
  last_error: string | null
  delivery_result: ProtocolInboxDeliveryResult | null
  time_completed: number | null
  time_updated: number
}

export function projectProtocolDeliveryInTransaction(db: Database.TxOrDb, row: typeof ProtocolInboxTable.$inferSelect, now = Date.now()): ProtocolDeliveryRow {
  const receipts = ProtocolDeliveryReceiptTable
  const leases = EngineControlActivationLeaseTable
  // The unique terminal receipt is final regardless of a retry's wall time.
  const latest = db.select({ receipt: receipts.receipt, time_created: receipts.time_created })
    .from(receipts).where(eq(receipts.inbox_id, row.id))
    .orderBy(desc(sql`json_extract(${receipts.receipt}, '$.kind') <> 'retry_wait'`), desc(receipts.time_created), desc(receipts.id))
    .limit(1).get()
  const latestReceipt = latest && ProtocolDeliveryReceipt.parse(latest.receipt)
  const terminal = latestReceipt && latestReceipt.kind !== "retry_wait" ? latestReceipt : null
  const attempt = db.select({ total: count() }).from(leases)
    .where(and(eq(leases.target, "protocol_delivery"), eq(leases.target_id, row.id))).get()!.total
  const authority = controlLeaseAuthorityInTransaction(db, "protocol_delivery", row.id)
  const lease = authority?.lease
  const status = terminal ? terminal.kind === "dead_letter" ? "dead_letter" : "delivered"
    : authority && isActiveControlLease(authority, now) ? "leased" : "pending"
  return {
    ...row,
    visible_at: latestReceipt?.kind === "retry_wait" ? latestReceipt.visible_at : row.visible_at,
    status,
    lease_owner: lease?.owner_occurrence_id ?? null,
    lease_until: lease?.expires_at ?? null,
    attempt,
    last_error: latestReceipt?.kind === "retry_wait" ? latestReceipt.error : latestReceipt?.kind === "dead_letter" ? latestReceipt.message : null,
    delivery_result: terminal,
    time_completed: terminal ? (latest?.time_created ?? null) : null,
    time_updated: latest?.time_created ?? lease?.time_activated ?? row.time_created,
  }
}
