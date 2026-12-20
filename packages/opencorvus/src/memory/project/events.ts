import {
  OrganizationRequested,
  NoticeChanged,
  DEFAULT_DOCUMENT_TOKEN_LIMIT,
  documentFileID,
  documentChunkID,
} from "./contracts"
import { BusPublicationOutboxTable, BusPublicationOwnerTable } from "@/bus/bus.sql"
import { sql, Database, desc, eq, and, gt, lte } from "@/storage/db"
import { ProjectTable } from "@/project/project.sql"
import { fileID, Entry, chunkID } from "../project-memory-entry"

export const Event = { OrganizationRequested, NoticeChanged }
export const filename = "MEMORY.MD" as const
export const scope = "project" as const
export const documentTokenLimit = DEFAULT_DOCUMENT_TOKEN_LIMIT

// The notice and its publication commit together. A local bus delivery
// and an external database wake may both cover the same publication.
export function createNoticeReader() {
  const publication = BusPublicationOutboxTable
  const owner = BusPublicationOwnerTable
  const row = sql<number>`${publication}.rowid`
  const tip = () =>
    Database.use(
      (db) => db.select({ position: row }).from(publication).orderBy(desc(row)).limit(1).get()?.position ?? 0,
    )
  let position = tip()
  const epoch = Database.physicalConnectionEpoch()
  return () => {
    if (Database.physicalConnectionEpoch() !== epoch) throw new Error("Project memory stream database changed")
    const end = tip()
    if (end < position) throw new Error("Project memory publication cursor invalidated")
    if (end === position) return []
    const changes = Database.use((db) =>
      db
        .select({ projectID: publication.project_id, sequence: sql<number>`max(${publication.time_created})` })
        .from(publication)
        .innerJoin(owner, eq(publication.occurrence_id, owner.occurrence_id))
        .innerJoin(
          ProjectTable,
          and(eq(ProjectTable.id, publication.project_id), eq(ProjectTable.generation, owner.project_generation)),
        )
        .where(and(gt(row, position), lte(row, end), eq(publication.event_type, NoticeChanged.type)))
        .groupBy(publication.project_id)
        .all(),
    )
    position = end
    return changes
  }
}

export const TestHooks = {
  userFile: fileID,
  userChunk: (projectID: string, kind: Entry["occurrenceKind"], occurrenceID: string) =>
    chunkID(fileID(projectID, kind, occurrenceID)),
  documentFile: documentFileID,
  documentChunk: documentChunkID,
}
