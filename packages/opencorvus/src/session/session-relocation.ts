import { isDeepStrictEqual } from "node:util"
import { Database, eq, and } from "../storage/db"
import { SessionTable } from "./session.sql"
import { Project } from "../project/project"
import path from "path"
import { Filesystem } from "@/util/filesystem"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"

function relocatedDirectory(value: string, source: string, destination: string): string {
  if (!Filesystem.contains(source, value)) return value
  return path.join(destination, path.relative(source, value))
}

export function relocatedMetadata(
  metadata: Record<string, unknown> | null,
  source: string,
  destination: string,
): Record<string, unknown> | null {
  if (!metadata) return metadata
  let next: Record<string, unknown> | undefined
  const mission = metadata.mission
  if (mission && typeof mission === "object" && !Array.isArray(mission)) {
    const cwd = (mission as Record<string, unknown>).cwd
    if (typeof cwd === "string" && Filesystem.contains(source, cwd)) {
      next = {
        ...metadata,
        mission: {
          ...(mission as Record<string, unknown>),
          cwd: relocatedDirectory(cwd, source, destination),
        },
      }
    }
  }
  const createIntent = (next ?? metadata).__opencorvusCreateIntent
  if (createIntent && typeof createIntent === "object" && !Array.isArray(createIntent)) {
    const dir = (createIntent as Record<string, unknown>).directory
    if (typeof dir === "string" && Filesystem.contains(source, dir)) {
      next = {
        ...(next ?? metadata),
        __opencorvusCreateIntent: {
          ...(createIntent as Record<string, unknown>),
          directory: relocatedDirectory(dir, source, destination),
        },
      }
    }
  }
  return next ?? metadata
}

export function relocateProject(
  input: {
    projectID: string
    sourceDirectory: string
    destinationDirectory: string
  },
  db: Database.TxOrDb,
) {
  const rows = db.select().from(SessionTable).where(eq(SessionTable.project_id, input.projectID)).all()
  const updatedAt = Date.now()
  for (const row of rows) {
    assertSessionDeletionAdmissionInTransaction(db, row.id)
    db.update(SessionTable)
      .set({
        directory: relocatedDirectory(row.directory, input.sourceDirectory, input.destinationDirectory),
        metadata: relocatedMetadata(row.metadata, input.sourceDirectory, input.destinationDirectory),
        time_updated: updatedAt,
      })
      .where(eq(SessionTable.id, row.id))
      .run()
  }
}

export type ProjectRelocationSnapshot = Array<{
  id: string
  directory: string
  metadata: Record<string, unknown> | null
  timeUpdated: number
}>

/** Restore exactly the session fields changed by Project relocation. The
 * current rows must still be the deterministic forward projection, so this
 * rollback never overwrites a concurrent session mutation. */
export function restoreProjectRelocation(
  input: {
    projectID: string
    sourceDirectory: string
    destinationDirectory: string
    snapshot: ProjectRelocationSnapshot
  },
  db: Database.TxOrDb,
): void {
  const current = db
    .select({
      id: SessionTable.id,
      directory: SessionTable.directory,
      metadata: SessionTable.metadata,
    })
    .from(SessionTable)
    .where(eq(SessionTable.project_id, input.projectID))
    .all()
  if (current.length !== input.snapshot.length) {
    throw new Error(`Project session rollback fence rejected ${input.projectID}: session set changed`)
  }
  const byID = new Map(current.map((row) => [row.id, row]))
  for (const before of input.snapshot) {
    const row = byID.get(before.id)
    const expectedDirectory = relocatedDirectory(before.directory, input.sourceDirectory, input.destinationDirectory)
    const expectedMetadata = relocatedMetadata(before.metadata, input.sourceDirectory, input.destinationDirectory)
    if (
      !row ||
      !Project.samePath(row.directory, expectedDirectory) ||
      !isDeepStrictEqual(row.metadata, expectedMetadata)
    ) {
      throw new Error(`Project session rollback fence rejected ${input.projectID}: session ${before.id} changed`)
    }
  }
  for (const before of input.snapshot) {
    assertSessionDeletionAdmissionInTransaction(db, before.id)
    db.update(SessionTable)
      .set({ directory: before.directory, metadata: before.metadata, time_updated: before.timeUpdated })
      .where(and(eq(SessionTable.id, before.id), eq(SessionTable.project_id, input.projectID)))
      .run()
  }
}
