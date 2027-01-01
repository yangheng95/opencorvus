import { Database, eq, sql } from "@/storage/db"
import { engineArtifactUsesTransportEnvelope } from "@/engine/artifact-catalog-metadata"
import { resourceIdentity } from "@/engine/artifact-resource-identity"
import { memoryIndexTextV1 } from "@/memory/search-text"
import { ArtifactSpaceEntryTable } from "./artifact-space.sql"
import { sessionFileSpaceEntryID, taskResourceSpaceEntryID } from "./classify"
import { emitArtifactSpaceChangedAfterCommit } from "./events"
import * as projection from "./projection"
export type { ToolAttachmentInput } from "./projection"

function upsertSpaceEntryInTransaction(
  db: Database.TxOrDb,
  values: typeof ArtifactSpaceEntryTable.$inferInsert,
): void {
  db.insert(ArtifactSpaceEntryTable).values(values)
    .onConflictDoUpdate({ target: ArtifactSpaceEntryTable.id, set: { ...values, subtitle_metrics_json: values.subtitle_metrics_json ?? null } })
    .run()

  const entryRow = db.all<{ rowid: number }>(
    sql`SELECT rowid FROM artifact_space_entry WHERE id = ${values.id} LIMIT 1`,
  )[0]
  if (entryRow) {
    db.run(sql`DELETE FROM artifact_space_fts WHERE rowid = ${entryRow.rowid}`)
    db.run(
      sql`INSERT INTO artifact_space_fts(rowid, title, subtitle, owner_title, search_text, entry_id, project_id)
          VALUES(
            ${entryRow.rowid},
            ${memoryIndexTextV1(values.title)},
            ${memoryIndexTextV1(values.subtitle ?? "")},
            ${memoryIndexTextV1(values.owner_title ?? "")},
            ${memoryIndexTextV1(values.search_text ?? "")},
            ${values.id},
            ${values.project_id}
          )`,
    )
  }

  emitArtifactSpaceChangedAfterCommit({
    projectID: values.project_id,
    directory: values.directory,
    entryID: values.id,
    action: "upserted",
  })
}

function liveWriter(db: Database.TxOrDb) {
  return (row: projection.SpaceEntry) => upsertSpaceEntryInTransaction(db, row)
}

export function syncInteractiveArtifactInTransaction(
  db: Database.TxOrDb, input: Parameters<typeof projection.syncInteractiveArtifactInTransaction>[1],
) {
  projection.syncInteractiveArtifactInTransaction(db, input, liveWriter(db))
}

export function syncToolOutcomeAttachmentsInTransaction(
  db: Database.TxOrDb, input: Parameters<typeof projection.syncToolOutcomeAttachmentsInTransaction>[1],
) {
  projection.syncToolOutcomeAttachmentsInTransaction(db, input, liveWriter(db))
}

export function syncAssistantFilePartInTransaction(
  db: Database.TxOrDb, input: Parameters<typeof projection.syncAssistantFilePartInTransaction>[1],
) {
  projection.syncAssistantFilePartInTransaction(db, input, liveWriter(db))
}

export function syncDeliveredSnapshotsInTransaction(db: Database.TxOrDb, messageID: string) {
  projection.syncDeliveredSnapshotsInTransaction(db, messageID, liveWriter(db))
}

export function syncMessageInTransaction(db: Database.TxOrDb, messageID: string) {
  projection.projectMessage(db, messageID, liveWriter(db))
}

export function syncTaskArtifactSnapshotInTransaction(
  db: Database.TxOrDb,
  input: Parameters<typeof projection.syncTaskArtifactSnapshotInTransaction>[1],
) {
  projection.syncTaskArtifactSnapshotInTransaction(db, input, liveWriter(db))
}

export function syncEngineArtifactInTransaction(
  db: Database.TxOrDb,
  input: Parameters<typeof projection.syncEngineArtifactInTransaction>[1] & { previousPayload?: unknown },
) {
  if (!engineArtifactUsesTransportEnvelope(input.kind)) return
  const updated = new Set<string>()
  projection.syncEngineArtifactInTransaction(db, input, row => {
    updated.add(row.id)
    upsertSpaceEntryInTransaction(db, row)
  })
  if (!input.previousPayload) return
  const owner = db.get<{ projectID: string }>(sql`SELECT project_id projectID FROM engine_task WHERE id=${input.taskID}`)
  if (!owner) return
  // Only a previously published identity can disappear in this patch. A
  // different envelope can still own it, including an imported snapshot.
  for (const { ref } of projection.taskResourceLocators(input.previousPayload, owner.projectID)) {
    const entryID = taskResourceSpaceEntryID(input.taskID, resourceIdentity(ref))
    if (updated.has(entryID)) continue
    if (!projection.syncEnvelopeResourceInTransaction(db, input.taskID, ref, liveWriter(db))) {
      const retainedByCatalog = projection.syncCatalogResourceEntryInTransaction(db, input.taskID, entryID, liveWriter(db))
      if (!retainedByCatalog) removeEntry(db, entryID)
    }
  }
}

export function removeSessionFilePartInTransaction(
  db: Database.TxOrDb,
  input: { messageID: string; partID: string; url?: string | null },
): void {
  const trimmedUrl = typeof input.url === "string" ? input.url.trim() : ""
  if (!trimmedUrl) return
  const entryID = sessionFileSpaceEntryID(input.messageID, `${input.partID}:${trimmedUrl}`)
  removeEntry(db, entryID)
}

function removeEntry(db: Database.TxOrDb, entryID: string) {
  const removed = db
    .delete(ArtifactSpaceEntryTable)
    .where(eq(ArtifactSpaceEntryTable.id, entryID))
    .returning({
      id: ArtifactSpaceEntryTable.id,
      projectID: ArtifactSpaceEntryTable.project_id,
      directory: ArtifactSpaceEntryTable.directory,
    })
    .get()
  if (!removed) return
  emitArtifactSpaceChangedAfterCommit({
    projectID: removed.projectID,
    directory: removed.directory,
    entryID: removed.id,
    action: "removed",
  })
}

export function notifyRemovedForMessageInTransaction(db: Database.TxOrDb, messageID: string): void {
  const existing = db
    .select({
      projectID: ArtifactSpaceEntryTable.project_id,
      directory: ArtifactSpaceEntryTable.directory,
    })
    .from(ArtifactSpaceEntryTable)
    .where(eq(ArtifactSpaceEntryTable.message_id, messageID))
    .limit(1)
    .get()
  if (!existing) return
  emitArtifactSpaceChangedAfterCommit({
    projectID: existing.projectID,
    directory: existing.directory,
    action: "removed",
  })
}

export function notifySessionArchiveChangedInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; projectID: string; directory: string },
): void {
  const existing = db.get<{ id: string }>(
    sql`SELECT id FROM artifact_space_entry
        WHERE session_id = ${input.sessionID} OR owner_id = ${input.sessionID}
        LIMIT 1`,
  )
  if (!existing) return
  emitArtifactSpaceChangedAfterCommit({
    projectID: input.projectID,
    directory: input.directory,
    action: "upserted",
  })
}

export function refreshSpaceOwner(db: Database.TxOrDb, ownerID: string, kind: "session" | "task", title: string) {
  const scope = kind === "task" ? sql`owner_kind='task'` : sql`owner_kind!='task'`
  for (const id of projection.spaceKeys(db, sql`
    SELECT rowid key, id FROM artifact_space_entry WHERE owner_id=${ownerID} AND ${scope}`)) {
    const row = db.select().from(ArtifactSpaceEntryTable).where(eq(ArtifactSpaceEntryTable.id, id)).get()!
    const prefix = projection.ownerSearchText(row.owner_title, "")
    const source = row.search_text.slice(prefix.length)
    upsertSpaceEntryInTransaction(db, {
      ...row, owner_title: title || ownerID, search_text: projection.ownerSearchText(title || ownerID, source),
    })
  }
}
