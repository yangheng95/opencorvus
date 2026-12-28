import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, NotFoundError } from "@/storage/db"
import { sessionDeletionCondition } from "./retention-predicate"
export { sessionNotDeletedSql } from "./retention-predicate"

export function sessionDeletionEventIDInTransaction(db: Database.TxOrDb, sessionID: string) {
  return db.select({ id: ProtocolEventTable.id }).from(ProtocolEventTable)
    .where(sessionDeletionCondition(sessionID)).get()?.id
}

export function sessionDeletionEventID(sessionID: string) {
  return Database.use((db) => sessionDeletionEventIDInTransaction(db, sessionID))
}

export function sessionDeletedInTransaction(db: Database.TxOrDb, sessionID: string): boolean {
  return sessionDeletionEventIDInTransaction(db, sessionID) !== undefined
}

/** A prepared worker may read its input before its first row is committed. */
export function assertSessionNotDeleted(sessionID: string) {
  if (Database.use((db) => sessionDeletedInTransaction(db, sessionID))) {
    throw new NotFoundError({ message: `Session not found: ${sessionID}` })
  }
}
