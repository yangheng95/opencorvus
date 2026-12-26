import { currentSessionMember } from "@/engine/dispatch-members"
import z from "zod"
import { Identifier } from "../id/id"
import { Database, NotFoundError, eq, and, sql } from "../storage/db"
import { SessionTable } from "./session.sql"
import { fn } from "@opencorvus-ai/util/fn"
import { sessionNotDeletedSql } from "./retention-read"
import { sessionAncestorIDsSql } from "./tree-sql"
import { fromRow, type Info } from "./session-model"

const MAX_PARENT_HOPS = 64

export function assertParentHops(sessionID: string, hops: number) {
  if (hops > MAX_PARENT_HOPS) throw new Error(`Session parent chain for ${sessionID} exceeds ${MAX_PARENT_HOPS} hops`)
}

export const SessionProjectInput = z.object({
  sessionID: Identifier.schema("session"),
  projectID: z.string().min(1),
})

function liveLineage(db: Database.TxOrDb, sessionID: string, projectID?: string): Info[] {
  const rows = db.select().from(SessionTable).where(and(
    sql`${SessionTable.id} IN (${sessionAncestorIDsSql(sessionID, MAX_PARENT_HOPS + 1)})`,
    sessionNotDeletedSql(SessionTable.id),
  )).all()
  const byID = new Map(rows.map(row => [row.id, row]))
  const owner = projectID ?? byID.get(sessionID)?.project_id
  const lineage: Info[] = []
  let current = sessionID
  for (;;) {
    assertParentHops(sessionID, lineage.length)
    const row = byID.get(current)
    if (!row || row.project_id !== owner) throw new NotFoundError({ message: `Session not found: ${current}` })
    lineage.push(fromRow(row))
    if (!row.parent_id) return lineage
    current = row.parent_id
  }
}

export function lineageInProjectInTransaction(db: Database.TxOrDb, input: z.output<typeof SessionProjectInput>) {
  return liveLineage(db, input.sessionID, input.projectID)
}

export const getRoot = fn(Identifier.schema("session"), async (sessionID) =>
  Database.use(db => liveLineage(db, sessionID).at(-1)!),
)

export function readLiveInTransaction(db: Database.TxOrDb, input: { sessionID: string; projectID?: string }): Info {
  const { sessionID, projectID } = input
  const row = db.select().from(SessionTable).where(and(
    eq(SessionTable.id, sessionID),
    projectID === undefined ? undefined : eq(SessionTable.project_id, projectID),
    sessionNotDeletedSql(SessionTable.id),
  )).get()
  if (!row) throw new NotFoundError({ message: `Session not found: ${sessionID}` })
  const session = fromRow(row)
  const member = row.parent_id && currentSessionMember(db, sessionID)
  if (member) session.metadata = { ...session.metadata, dynamicMember: member }
  return session
}

export const getInProject = fn(SessionProjectInput, async (input) =>
  Database.use((db) => readLiveInTransaction(db, input)),
)

export const assertLineageInProject = fn(SessionProjectInput, async (input) =>
  Database.use(db => lineageInProjectInTransaction(db, input)[0]!),
)

export const get = fn(Identifier.schema("session"), async (sessionID) =>
  Database.use((db) => readLiveInTransaction(db, { sessionID })),
)
