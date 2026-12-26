import { and, eq, sql, type SQLWrapper } from "drizzle-orm"
import { ProtocolEventTable } from "@/protocol/protocol.sql"

export function sessionDeletionCondition(sessionID: string | SQLWrapper) {
  return and(
    eq(ProtocolEventTable.aggregate_type, "session"),
    sql`${ProtocolEventTable.aggregate_id} = ${sessionID}`,
    eq(ProtocolEventTable.type, "session.deleted"),
  )
}

/** Filter retained Session rows before projecting, sorting or limiting public reads. */
export function sessionNotDeletedSql(sessionID: SQLWrapper) {
  return sql`NOT EXISTS (SELECT 1 FROM ${ProtocolEventTable} WHERE ${sessionDeletionCondition(sessionID)})`
}
