import { Identifier } from "../id/id"
import { Database, NotFoundError, eq, and, inArray } from "../storage/db"
import { SessionTable } from "./session.sql"
import { Instance } from "../project/instance"
import { fn } from "@opencorvus-ai/util/fn"
import { sessionDeletedInTransaction, sessionNotDeletedSql } from "./retention-read"
import { sessionChildrenPageSql, TREE_QUERY_PAGE_SIZE } from "./tree-sql"
import { listDirectSessionForkRows } from "./fork-lineage"
import * as model from "./session-model"
import * as SessionOwnership from "./ownership-reader"

export const deletedInTransaction = sessionDeletedInTransaction

export const fromRow = model.fromRow

export const Info = model.Info
export type Info = model.Info

export const getInProject = SessionOwnership.getInProject

export const forks = fn(Identifier.schema("session"), async (sourceSessionID) => {
  const project = Instance.project
  await getInProject({ sessionID: sourceSessionID, projectID: project.id })
  const rows = Database.use((db) =>
    listDirectSessionForkRows(db, {
      sourceSessionID,
      projectID: project.id,
    }),
  )
  return rows.map(fromRow)
})

// Flat list of session IDs in the subtree rooted at `sessionID`, parent
// first then descendants. Lives here as the single source for "walk the
// session tree" — callers that need to cancel/abort/cleanup every session
// under a parent must use this instead of rolling their own recursion
// (rule 8 single source, rule 9 shared abstraction). Previously duplicated
// as private `sessionTree` helpers in engine/writer.ts and task-api/index.ts.
export function treeInProjectInTransaction(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    projectID: string
    includeDeletedRoot?: boolean
    observePage?: (page: { stage: "children" | "task_owner" | "delete"; inputCount: number; rowCount: number }) => void
  },
): string[] {
  const root = db
    .select({ id: SessionTable.id })
    .from(SessionTable)
    .where(and(eq(SessionTable.id, input.sessionID), eq(SessionTable.project_id, input.projectID)))
    .get()
  if (!root || (!input.includeDeletedRoot && deletedInTransaction(db, input.sessionID))) {
    throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
  }
  const ids: string[] = [input.sessionID]
  const seen = new Set(ids)
  for (let offset = 0; offset < ids.length;) {
    const parentIDs = ids.slice(offset, offset + TREE_QUERY_PAGE_SIZE)
    offset += parentIDs.length
    let cursor: { timeCreated: number; id: string } | undefined
    while (true) {
      const children = db.all<{ id: string; timeCreated: number }>(
        sessionChildrenPageSql(input.projectID, parentIDs, cursor),
      )
      input.observePage?.({ stage: "children", inputCount: parentIDs.length, rowCount: children.length })
      for (const child of children) {
        const childID = child.id
        if (seen.has(childID)) throw new Error(`Session tree cycle detected at ${childID}`)
        seen.add(childID)
        ids.push(childID)
      }
      if (children.length < TREE_QUERY_PAGE_SIZE) break
      const last = children.at(-1)!
      cursor = { timeCreated: last.timeCreated, id: last.id }
    }
  }
  return ids
}

export const treeInProject = fn(SessionOwnership.SessionProjectInput, async ({ sessionID, projectID }) => {
  return Database.use((db) => treeInProjectInTransaction(db, { sessionID, projectID }))
})

/** Retained history belongs to the physical tree, but cannot own a live prompt. */
export function promptSessionsInTransaction(db: Database.TxOrDb, sessionIDs: readonly string[]) {
  const promptSessions: Pick<Info, "id" | "directory">[] = []
  for (let offset = 0; offset < sessionIDs.length; offset += TREE_QUERY_PAGE_SIZE) {
    const ids = sessionIDs.slice(offset, offset + TREE_QUERY_PAGE_SIZE)
    const rows = db.select({ id: SessionTable.id, directory: SessionTable.directory })
      .from(SessionTable)
      .where(and(inArray(SessionTable.id, ids), sessionNotDeletedSql(SessionTable.id)))
      .all()
    const byID = new Map(rows.map(row => [row.id, row]))
    for (const id of ids) {
      const session = byID.get(id)
      if (session) promptSessions.push(session)
    }
  }
  return promptSessions
}

export const promptTreeInProject = fn(SessionOwnership.SessionProjectInput, input => Database.transaction(db => {
  const sessionIDs = treeInProjectInTransaction(db, input)
  return { sessionIDs, promptSessions: promptSessionsInTransaction(db, sessionIDs) }
}))
