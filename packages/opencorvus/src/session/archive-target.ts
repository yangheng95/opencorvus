import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { type Database, eq } from "@/storage/db"
import { SessionTable } from "./session.sql"

export const SessionArchiveTimestamp = z.number().int().nonnegative()

export const ArchiveTargetChangedError = NamedError.create(
  "ArchiveTargetChangedError",
  z.object({ message: z.string(), expectedArchivedAt: z.number(), actualArchivedAt: z.number().nullable() }),
)

export function assertArchiveTarget(expectedArchivedAt: number | undefined, archived: number | null | undefined) {
  const actualArchivedAt = archived ?? null
  if (expectedArchivedAt !== undefined && actualArchivedAt !== expectedArchivedAt) {
    throw new ArchiveTargetChangedError({
      message: "The archive changed since confirmation. Review the current record before deleting it.",
      expectedArchivedAt,
      actualArchivedAt,
    })
  }
}

export function assertSessionArchiveTarget(db: Database.TxOrDb, sessionID: string, expectedArchivedAt?: number) {
  if (expectedArchivedAt === undefined) return
  const row = db
    .select({ archived: SessionTable.time_archived })
    .from(SessionTable)
    .where(eq(SessionTable.id, sessionID))
    .get()
  if (row) assertArchiveTarget(expectedArchivedAt, row.archived)
}
