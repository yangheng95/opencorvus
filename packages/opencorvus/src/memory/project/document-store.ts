import { Database, eq, and } from "@/storage/db"
import { ProjectTable } from "@/project/project.sql"
import { documentFileID, documentChunkID, DocumentEnvelope, initialEnvelope } from "./contracts"
import { MemoryFileTable, MemoryChunkTable } from "../memory.sql"
import { assertFileOwnership, assertChunkOwnership } from "../project-memory-entry"

export function storedEnvelope(db: Database.TxOrDb, projectID: string): DocumentEnvelope | undefined {
  const id = documentFileID(projectID)
  const cid = documentChunkID(projectID)
  const file = db.select().from(MemoryFileTable).where(eq(MemoryFileTable.id, id)).get()
  const chunk = db.select().from(MemoryChunkTable).where(eq(MemoryChunkTable.id, cid)).get()
  assertFileOwnership(file, {
    id,
    projectID,
    source: "reflection",
    kind: "project_context",
    key: "project-memory-document",
    occurrenceID: "project-context",
  })
  assertChunkOwnership(chunk, { id: cid, fileID: id, projectID, occurrenceID: "project-context" })
  if (chunk) return DocumentEnvelope.parse(JSON.parse(chunk.content))
}

export function envelopeInTransaction(db: Database.TxOrDb, projectID: string): DocumentEnvelope {
  const current = storedEnvelope(db, projectID)
  if (current) return current
  const id = documentFileID(projectID)
  const cid = documentChunkID(projectID)
  const envelope = initialEnvelope()
  const content = JSON.stringify(envelope)
  db.insert(MemoryFileTable)
    .values({
      id,
      project_id: projectID,
      title: "Project MEMORY.MD",
      source: "reflection",
      kind: "project_context",
      key: "project-memory-document",
      importance: 100,
      confidence: 100,
      time_created: envelope.timeCreated,
      time_updated: envelope.timeUpdated,
    })
    .onConflictDoNothing()
    .run()
  db.insert(MemoryChunkTable)
    .values({
      id: cid,
      file_id: id,
      project_id: projectID,
      content,
      token_count: 0,
      time_created: envelope.timeCreated,
      time_updated: envelope.timeUpdated,
    })
    .onConflictDoNothing()
    .run()
  const stored = db
    .select({ content: MemoryChunkTable.content })
    .from(MemoryChunkTable)
    .where(eq(MemoryChunkTable.id, cid))
    .get()
  if (!stored) throw new Error(`Project MEMORY.MD envelope could not be initialized for ${projectID}`)
  return DocumentEnvelope.parse(JSON.parse(stored.content))
}

/** Keep established documents on a read snapshot. Only first access needs
 * a writer, and the creator must check again after acquiring that reservation.
 * Passive reads for unregistered Projects return a transient empty envelope
 * without inserting into SQLite. */
export function withDocument<T>(projectID: string, select: (db: Database.TxOrDb, envelope: DocumentEnvelope) => T): T {
  const existing = Database.transaction((db) => {
    const envelope = storedEnvelope(db, projectID)
    if (envelope) return { value: select(db, envelope) }
    const registered = db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, projectID)).get()
    if (!registered) return { value: select(db, initialEnvelope()) }
  })
  if (existing) return existing.value
  return Database.immediateTransaction((db) => {
    const registered = db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, projectID)).get()
    if (!registered) return { value: select(db, initialEnvelope()) }
    return { value: select(db, envelopeInTransaction(db, projectID)) }
  }).value
}

export function writeEnvelope(db: Database.TxOrDb, projectID: string, envelope: DocumentEnvelope) {
  const parsed = DocumentEnvelope.parse(envelope)
  db.update(MemoryChunkTable)
    .set({ content: JSON.stringify(parsed), token_count: parsed.tokenCount, time_updated: parsed.timeUpdated })
    .where(and(eq(MemoryChunkTable.id, documentChunkID(projectID)), eq(MemoryChunkTable.project_id, projectID)))
    .run()
  db.update(MemoryFileTable)
    .set({ time_updated: parsed.timeUpdated })
    .where(and(eq(MemoryFileTable.id, documentFileID(projectID)), eq(MemoryFileTable.project_id, projectID)))
    .run()
}
