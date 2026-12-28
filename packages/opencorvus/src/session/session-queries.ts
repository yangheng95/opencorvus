import { unicodeCaseInsensitiveGlob } from "@opencorvus-ai/util/unicode-search"
import { Identifier } from "../id/id"
import { Database, eq, and, asc, gte, isNull, desc, inArray, or, sql } from "../storage/db"
import type { SQL } from "../storage/db"
import { SessionTable } from "./session.sql"
import { ProjectTable, belongsToRegisteredProject } from "../project/project.sql"
import { sessionDirectoryFilterCondition } from "./directory-filter"
import { Instance } from "../project/instance"
import { fn } from "@opencorvus-ai/util/fn"
import { SessionStatus as SessionStatusLifecycle } from "./status"
import { sessionNotDeletedSql } from "./retention-read"
import { fromRow, type ProjectInfo } from "./session-model"

export function statusInProject(projectID: string): Record<string, SessionStatusLifecycle.Info> {
  const statuses = SessionStatusLifecycle.list()
  const ids = Object.keys(statuses)
  if (ids.length === 0) return {}
  const sessions = Database.use((db) =>
    db.select({ id: SessionTable.id }).from(SessionTable)
      .where(and(eq(SessionTable.project_id, projectID), inArray(SessionTable.id, ids), sessionNotDeletedSql(SessionTable.id)))
      .all(),
  )
  return Object.fromEntries(sessions.map((session) => [session.id, statuses[session.id]!]))
}

/** Stable keyset walk. Updating an overlay changes time_updated but never the session ID. */
export function* rootSessionsByID() {
  const projectID = Instance.project.id
  let after: string | undefined
  const pageSize = 256
  for (;;) {
    const rows = Database.transaction((db) =>
      db
        .select()
        .from(SessionTable)
        .where(
          and(
            eq(SessionTable.project_id, projectID),
            isNull(SessionTable.parent_id),
            sessionNotDeletedSql(SessionTable.id),
            after === undefined ? undefined : sql`${SessionTable.id} > ${after}`,
          ),
        )
        .orderBy(asc(SessionTable.id))
        .limit(pageSize)
        .all(),
    )
    for (const row of rows) yield fromRow(row)
    if (rows.length < pageSize) return
    after = rows.at(-1)!.id
  }
}

export function literalSessionSearchCondition(search: string, field: SQL = sql`${SessionTable.title}`): SQL {
  return sql`${field} GLOB ${unicodeCaseInsensitiveGlob(search.trim())}`
}

/** Shared search predicate for session lists advertising title, ID, and directory matching. */
export function literalSessionFieldsSearchCondition(
  search: string,
  fields: readonly SQL[] = [sql`${SessionTable.title}`, sql`${SessionTable.id}`, sql`${SessionTable.directory}`],
): SQL {
  const glob = unicodeCaseInsensitiveGlob(search.trim())
  return or(...fields.map((field) => sql`${field} GLOB ${glob}`))!
}

export function* list(input?: {
  directory?: string
  roots?: boolean
  start?: number
  search?: string
  limit?: number
  archived?: boolean
}) {
  const project = Instance.project
  const conditions = [eq(SessionTable.project_id, project.id), sessionNotDeletedSql(SessionTable.id)]

  if (input?.roots) {
    conditions.push(isNull(SessionTable.parent_id))
  }
  if (input?.start) {
    conditions.push(gte(SessionTable.time_updated, input.start))
  }
  const searchTerm = input?.search?.trim()
  if (searchTerm) {
    conditions.push(literalSessionSearchCondition(searchTerm))
  }
  if (input?.archived === false) {
    conditions.push(isNull(SessionTable.time_archived))
  }

  const limit = input?.limit ?? 100

  const rows = Database.transaction((db) =>
    db
      .select()
      .from(SessionTable)
      .where(and(...conditions, sessionDirectoryFilterCondition(db, input?.directory, project.id)))
      .orderBy(desc(SessionTable.time_updated))
      .limit(limit)
      .all(),
  )
  for (const row of rows) {
    yield fromRow(row)
  }
}

export function* listGlobal(input?: {
  directory?: string
  roots?: boolean
  start?: number
  cursorUpdated?: number
  cursorSessionID?: string
  search?: string
  limit?: number
  archived?: boolean
}) {
  const conditions: SQL[] = [
    sessionNotDeletedSql(SessionTable.id),
    belongsToRegisteredProject(SessionTable.project_id),
  ]

  if (input?.roots) {
    conditions.push(isNull(SessionTable.parent_id))
  }
  if (input?.start) {
    conditions.push(gte(SessionTable.time_updated, input.start))
  }
  if ((input?.cursorUpdated === undefined) !== (input?.cursorSessionID === undefined)) {
    throw new Error("Session.listGlobal requires cursorUpdated and cursorSessionID together")
  }
  if (input?.cursorUpdated !== undefined && input.cursorSessionID) {
    const cursorUpdated = input.cursorUpdated
    const cursorSessionID = input.cursorSessionID
    conditions.push(
      or(
        sql`${SessionTable.time_updated} < ${cursorUpdated}`,
        sql`${SessionTable.time_updated} = ${cursorUpdated} AND ${SessionTable.id} < ${cursorSessionID}`,
      )!,
    )
  }
  const searchTerm = input?.search?.trim()
  if (searchTerm) {
    conditions.push(literalSessionFieldsSearchCondition(searchTerm))
  }
  if (!input?.archived) {
    conditions.push(isNull(SessionTable.time_archived))
  }

  const limit = input?.limit ?? 100

  const rows = Database.transaction((db) => {
    const directoryCondition = sessionDirectoryFilterCondition(db, input?.directory)
    if (directoryCondition) conditions.push(directoryCondition)
    return db.select().from(SessionTable).where(and(...conditions))
      .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id)).limit(limit).all()
  })

  const ids = [...new Set(rows.map((row) => row.project_id))]
  const projects = new Map<string, ProjectInfo>()

  if (ids.length > 0) {
    const items = Database.use((db) =>
      db
        .select({ id: ProjectTable.id, name: ProjectTable.name, worktree: ProjectTable.worktree })
        .from(ProjectTable)
        .where(inArray(ProjectTable.id, ids))
        .all(),
    )
    for (const item of items) {
      projects.set(item.id, {
        id: item.id,
        name: item.name ?? undefined,
        worktree: item.worktree,
      })
    }
  }

  for (const row of rows) {
    const project = projects.get(row.project_id) ?? null
    yield { ...fromRow(row), project }
  }
}

/** Task activation and side history must select the same retained conversation. */
export function latestOrchestrator(db: Database.TxOrDb, parentID: string) {
  const row = db.select().from(SessionTable).where(and(
    eq(SessionTable.project_id, Instance.project.id),
    eq(SessionTable.parent_id, parentID),
    eq(SessionTable.kind, "orchestrator"),
    sessionNotDeletedSql(SessionTable.id),
  )).orderBy(desc(SessionTable.time_created), desc(SessionTable.id)).limit(1).get()
  return row && fromRow(row)
}

export const children = fn(Identifier.schema("session"), async (parentID) => {
  const project = Instance.project
  const rows = Database.use((db) =>
    db
      .select()
      .from(SessionTable)
      .where(and(eq(SessionTable.project_id, project.id), eq(SessionTable.parent_id, parentID), sessionNotDeletedSql(SessionTable.id)))
      .all(),
  )
  return rows.map(fromRow)
})
