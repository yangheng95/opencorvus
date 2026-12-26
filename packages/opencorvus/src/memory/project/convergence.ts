import { Database, eq, sql } from "@/storage/db"
import { MemoryFileTable } from "../memory.sql"
import { chunkID, insertEntry } from "../project-memory-entry"
import { documentFileID, documentChunkID, type DocumentEnvelope } from "./contracts"
import { storedEnvelope, envelopeInTransaction, writeEnvelope } from "./document-store"
import { inboxRows } from "./inbox"

/** Re-key deterministic pairs while source Sessions still identify their original Project. */
export function convergeProjectMemory(db: Database.TxOrDb, canonical: string, duplicates: string[]) {
  Database.requireActiveTransaction("convergeProjectMemory")
  function retire(file: string, oldChunk: string, nextChunk: string) {
    // Both identities belong to host-owned envelopes excluded by memory_fts v3.
    db.run(sql`DELETE FROM memory_fts WHERE chunk_id IN (${oldChunk}, ${nextChunk})`)
    db.delete(MemoryFileTable).where(eq(MemoryFileTable.id, file)).run()
  }
  const hasHistory = (doc: DocumentEnvelope) => Boolean(
    doc.revision || doc.markdown || doc.recentCoveredOccurrenceIDs.length || doc.consolidatedRollouts.length ||
    doc.notice || doc.droppedPendingCount,
  )
  for (const id of duplicates) {
    const source = storedEnvelope(db, id)
    if (source) {
      const target = storedEnvelope(db, canonical)
      if (source.organizerLease || target?.organizerLease) throw new Error("Project memory organization is pending")
      if (hasHistory(source)) {
        if (target && hasHistory(target))
          throw new Error("Conflicting Project memory documents")
        envelopeInTransaction(db, canonical)
        writeEnvelope(db, canonical, source)
      } else if (!target) envelopeInTransaction(db, canonical)
      retire(documentFileID(id), documentChunkID(id), documentChunkID(canonical))
    }
    const reference = `/attachment/${id}/`
    for (const { entry, fileID } of inboxRows(db, id)) {
      for (const item of [entry, ...entry.context]) for (const attachment of item.attachments) {
        if (attachment.reference.startsWith(reference))
          attachment.reference = `/attachment/${canonical}/` + attachment.reference.slice(reference.length)
      }
      const next = insertEntry(db, { ...entry, projectID: canonical })
      retire(fileID, chunkID(fileID), chunkID(next.fileID))
    }
  }
}
