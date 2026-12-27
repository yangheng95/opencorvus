import { isRecord } from "@opencorvus-ai/util/is-record"
import { samePath } from "@/project/project-identity"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-predicate"
import { Database, and, eq } from "@/storage/db"

export function dependentMissionIDsForExpertSquad(input: {
  expertSquadID: string
  directories: readonly string[]
}): string[] {
  if (input.directories.length === 0) return []
  return Database.use((db) =>
    db
      .select({ id: SessionTable.id, directory: SessionTable.directory, metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(and(eq(SessionTable.kind, "mission"), sessionNotDeletedSql(SessionTable.id)))
      .all()
      .filter((row) => input.directories.some((directory) => samePath(directory, row.directory)))
      .flatMap((row) => {
        const mission = isRecord(row.metadata?.mission) ? row.metadata.mission : undefined
        const visibleSquads = Array.isArray(mission?.visibleExpertSquadIDs) ? mission.visibleExpertSquadIDs : undefined
        if (!visibleSquads || !visibleSquads.includes(input.expertSquadID)) return []
        return [typeof mission?.id === "string" && mission.id ? mission.id : row.id]
      }),
  )
}
