import { ProjectTable } from "@/project/project.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, NotFoundError, and, eq } from "@/storage/db"
import { SessionTable } from "./session.sql"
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

/** True only while the Session and its exact owning Project generation remain committed and undeleted. */
export function sessionExistsInProjectGenerationInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  projectID: string,
  projectGeneration: string,
): boolean {
  if (sessionDeletionEventIDInTransaction(db, sessionID) !== undefined) return false
  const row = db
    .select({ id: SessionTable.id })
    .from(SessionTable)
    .innerJoin(ProjectTable, eq(ProjectTable.id, SessionTable.project_id))
    .where(
      and(
        eq(SessionTable.id, sessionID),
        eq(SessionTable.project_id, projectID),
        eq(ProjectTable.generation, projectGeneration),
      ),
    )
    .get()
  return row !== undefined
}

export function sessionExistsInProjectGeneration(
  sessionID: string,
  projectID: string,
  projectGeneration: string,
): boolean {
  return Database.use((db) =>
    sessionExistsInProjectGenerationInTransaction(db, sessionID, projectID, projectGeneration),
  )
}

/** A prepared worker may read its input before its first row is committed. */
export function assertSessionNotDeleted(sessionID: string) {
  if (Database.use((db) => sessionDeletedInTransaction(db, sessionID))) {
    throw new NotFoundError({ message: `Session not found: ${sessionID}` })
  }
}
