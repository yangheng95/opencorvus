import { ProjectTable, belongsToRegisteredProject, registeredProject } from "@/project/project.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { Database, and, desc, eq } from "@/storage/db"

// Choose a durable owner before ordering. An evidence session can be the
// most recent session even after its temporary checkout has been released.
export function memorySession(db: Database.TxOrDb, id?: string) {
  return db
    .select({ id: SessionTable.id, directory: SessionTable.directory, projectID: SessionTable.project_id })
    .from(SessionTable)
    .where(
      and(
        id === undefined ? undefined : eq(SessionTable.id, id),
        belongsToRegisteredProject(SessionTable.project_id),
        sessionNotDeletedSql(SessionTable.id),
      ),
    )
    .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id))
    .limit(1)
    .get()
}

export function memoryDirectory(sessionID?: string) {
  return Database.use((db) => {
    if (sessionID) return memorySession(db, sessionID)?.directory
    return (
      memorySession(db)?.directory ??
      db
        .select({ worktree: ProjectTable.worktree })
        .from(ProjectTable)
        .where(registeredProject)
        .orderBy(desc(ProjectTable.time_updated))
        .limit(1)
        .get()?.worktree
    )
  })
}
