import { ExpertSquadRegistry } from "@/expert-squad/registry"
import type { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import { ProjectTable, registeredProject } from "@/project/project.sql"
import { mapBounded } from "@/util/queue"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { samePath } from "@/project/project-identity"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-predicate"
import { Database, and, eq } from "@/storage/db"

function dependentMissionIDsForExpertSquad(input: {
  expertSquadID: string
  directories: readonly string[]
}): string[] {
  if (input.directories.length === 0) return []
  return Database.use((db) =>
    db
      .select({ id: SessionTable.id, directory: ProjectTable.worktree, metadata: SessionTable.metadata })
      .from(SessionTable)
      .innerJoin(ProjectTable, eq(ProjectTable.id, SessionTable.project_id))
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
/** Installation scope follows the owning worktree, including Missions in child execution directories. */
export async function squadRemovalDirectories(input: {
  id: string
  projectDirectory: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  operation?: "uninstall" | "replace"
}) {
  const directories = [input.projectDirectory]
  if (input.installationScope === "global") {
    const projects = Database.use(db => db.select({ directory: ProjectTable.worktree })
      .from(ProjectTable).where(registeredProject).all())
    for (const { directory } of projects) {
      if (!directories.some(current => samePath(current, directory))) directories.push(directory)
    }
  }
  const affected = input.installationScope === "project" ? directories : (await mapBounded(directories, 8, async directory => {
    const installed = await ExpertSquadRegistry.discoverInstalledPackageIdentities(directory)
    return installed.some(entry => entry.id === input.id && entry.location === "project") ? undefined : directory
  })).filter((directory): directory is string => directory !== undefined)
  const held = dependentMissionIDsForExpertSquad({ expertSquadID: input.id, directories: affected })
  if (held.length) {
    if (input.operation === "replace") {
      throw new Error(
        `Cannot replace expert squad ${JSON.stringify(input.id)} because Mission(s) ${held.join(", ")} require it in their held visible catalog.`,
      )
    }
    throw new Error(`Cannot uninstall expert squad ${JSON.stringify(input.id)} because Mission(s) ${held.join(", ")} require it in their held visible catalog. Delete those Mission(s) before uninstalling.`)
  }
  return affected
}
