import { Database, sql, eq, and, inArray, asc } from "@/storage/db"
import { EngineTaskTable } from "@/engine/engine.sql"
import { SessionTable } from "@/session/session.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Entry, fileID, ProjectMemoryInvariantError } from "../project-memory-entry"
import { MemoryFileTable, MemoryChunkTable } from "../memory.sql"

function inboxOwners(db: Database.TxOrDb, kind: "task" | "session", ids: Set<string>) {
  const result = new Map<string, { projectID: string; deleted: number }>()
  if (ids.size === 0) return result
  const table = kind === "task" ? EngineTaskTable : SessionTable
  const rows = db.all<{ id: string; projectID: string; deleted: number }>(sql`
    SELECT owner.id, owner.project_id AS projectID, EXISTS (
      SELECT 1 FROM ${ProtocolEventTable} AS event
      WHERE event.aggregate_type = ${kind} AND event.aggregate_id = owner.id AND event.type = ${kind + ".deleted"}
    ) AS deleted
    FROM ${table} AS owner
    WHERE owner.id IN (SELECT value FROM json_each(${JSON.stringify([...ids])}))
  `)
  for (const row of rows) result.set(row.id, row)
  return result
}

export function inboxRows(db: Database.TxOrDb, projectID: string, occurrenceID?: string) {
  const candidates =
    occurrenceID === undefined
      ? undefined
      : Entry.shape.occurrenceKind.options.map((kind) => fileID(projectID, kind, occurrenceID))
  const taskIDs = new Set<string>()
  const sessionIDs = new Set<string>()
  const rows = db
    .select({ id: MemoryFileTable.id, content: MemoryChunkTable.content })
    .from(MemoryFileTable)
    .innerJoin(MemoryChunkTable, eq(MemoryChunkTable.file_id, MemoryFileTable.id))
    .where(
      and(
        eq(MemoryFileTable.project_id, projectID),
        eq(MemoryFileTable.kind, "user_message"),
        candidates && inArray(MemoryFileTable.id, candidates),
      ),
    )
    // Source clocks can tie or run behind an in-flight prefix. Compare only live insertions
    // within this read. Occurrence IDs, never row numbers, fence the subsequent commit.
    .orderBy(asc(sql<number>`${MemoryFileTable}.rowid`))
    .all()
    .map((row) => {
      const entry = Entry.parse(JSON.parse(row.content))
      if (entry.ownerKind === "task") taskIDs.add(entry.ownerID)
      else sessionIDs.add(entry.ownerID)
      if (entry.sessionID) sessionIDs.add(entry.sessionID)
      return { fileID: row.id, content: row.content, entry }
    })

  // Keep ownership and tombstones local to this read. Settlement checks the live inbox again.
  const tasks = inboxOwners(db, "task", taskIDs)
  const sessions = inboxOwners(db, "session", sessionIDs)
  return rows.map(({ fileID, content, entry }) => {
    const owner = (entry.ownerKind === "task" ? tasks : sessions).get(entry.ownerID)
    const source = entry.sessionID ? sessions.get(entry.sessionID) : undefined
    const { occurrenceID } = entry
    if (entry.projectID !== projectID)
      throw new ProjectMemoryInvariantError({
        message: `Project memory occurrence ${occurrenceID} has a conflicting source Project`,
        occurrenceID,
        fileID,
      })
    if (owner && owner.projectID !== projectID)
      throw new ProjectMemoryInvariantError({
        message: `Project memory occurrence ${occurrenceID} has a conflicting owner Project`,
        occurrenceID,
        fileID,
      })
    if (source && source.projectID !== projectID)
      throw new ProjectMemoryInvariantError({
        message: `Project memory occurrence ${occurrenceID} has a conflicting source Session Project`,
        occurrenceID,
        fileID,
      })
    return {
      fileID,
      content,
      entry,
      unresolved:
        entry.recovery?.ownerResolution === "unresolved" ||
        !owner ||
        Boolean(owner.deleted) ||
        Boolean(entry.sessionID && (!source || source.deleted)),
    }
  })
}

export function pendingRows(db: Database.TxOrDb, projectID: string) {
  return inboxRows(db, projectID).filter((row) => !row.unresolved)
}

export function pendingEntries(db: Database.TxOrDb, projectID: string) {
  return pendingRows(db, projectID).map((row) => row.entry)
}
