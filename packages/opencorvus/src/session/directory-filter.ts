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

export function samePhysicalOrLexicalDirectory(candidate: string, rawDirectory: string): boolean {
  const resolved = Filesystem.resolve(rawDirectory)
  const resolvedPhysical = physicalDirectory(rawDirectory)
  return (
    Project.samePath(candidate, resolved) ||
    Project.samePath(physicalDirectory(candidate), resolvedPhysical)
  )
}

export function matchingStoredDirectories(candidates: Iterable<string>, rawDirectory: string): string[] {
  const resolved = Filesystem.resolve(rawDirectory)
  const resolvedPhysical = physicalDirectory(rawDirectory)
  const matched: string[] = []
  for (const candidate of candidates) {
    if (
      Project.samePath(candidate, resolved) ||
      Project.samePath(physicalDirectory(candidate), resolvedPhysical)
    ) {
      matched.push(candidate)
    }
  }
  return matched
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
  const values = matchingStoredDirectories(
    db
      .selectDistinct({ directory: SessionTable.directory })
      .from(SessionTable)
      .where(projectID ? eq(SessionTable.project_id, projectID) : undefined)
      .all()
      .map((row) => row.directory),
    trimmed,
  )
  return inArray(SessionTable.directory, values)
}
