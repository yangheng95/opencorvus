import fs from "node:fs"
import { Project } from "../project/project"
import { Filesystem } from "../util/filesystem"
import { eq, inArray, type Database, type SQL } from "../storage/db"
import { SessionTable } from "./session.sql"

function physicalDirectory(directory: string): string {
  const resolved = Filesystem.resolve(directory)
  try {
    return Filesystem.resolve(fs.realpathSync.native(resolved))
  } catch {
    return resolved
  }
}

/** Match lexical and physical symlink/junction directory variants through the
 * existing Project primitive (while still separating distinct Git worktrees),
 * then bind actual saved values before the caller's ordering and pagination.
 * The caller owns the read transaction shared with its final query. */
export function sessionDirectoryFilterCondition(
  db: Database.TxOrDb,
  directory?: string,
  projectID?: string,
): SQL | undefined {
  const trimmed = directory?.trim()
  if (!trimmed) return undefined
  const resolved = Filesystem.resolve(trimmed)
  const resolvedPhysical = physicalDirectory(trimmed)
  const values = db.selectDistinct({ directory: SessionTable.directory })
    .from(SessionTable)
    .where(projectID ? eq(SessionTable.project_id, projectID) : undefined)
    .all()
    .filter(
      (row) =>
        Project.samePath(row.directory, resolved) ||
        Project.samePath(physicalDirectory(row.directory), resolvedPhysical),
    )
    .map((row) => row.directory)
  return inArray(SessionTable.directory, values)
}
