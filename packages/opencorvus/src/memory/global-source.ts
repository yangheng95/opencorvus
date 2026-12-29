import { existsSync } from "node:fs"
import { Global } from "@/global"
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
    if (sessionID) {
      const explicit = memorySession(db, sessionID)?.directory
      if (explicit && existsSync(explicit)) return explicit
    }
    const recentSessions = db
      .select({ directory: SessionTable.directory })
      .from(SessionTable)
      .where(and(belongsToRegisteredProject(SessionTable.project_id), sessionNotDeletedSql(SessionTable.id)))
      .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id))
      .limit(16)
      .all()
    for (const row of recentSessions) {
      if (row.directory && existsSync(row.directory)) return row.directory
    }
    const recentProjects = db
      .select({ worktree: ProjectTable.worktree })
      .from(ProjectTable)
      .where(registeredProject)
      .orderBy(desc(ProjectTable.time_updated))
      .limit(16)
      .all()
    for (const row of recentProjects) {
      if (row.worktree && existsSync(row.worktree)) return row.worktree
    }
    return Global.Path.home
  })
}
