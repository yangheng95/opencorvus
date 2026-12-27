import { isRecord } from "@opencorvus-ai/util/is-record"
import { mapBounded } from "@/util/queue"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import {
  ExpertSquadCatalogCursorInvalidError,
  ExpertSquadCatalogRevisionConflictError,
} from "@/expert-squad/catalog-cursor"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { PromptProfile, PromptProfileConfigSchema } from "@/agent/prompt-profile"
import { Instance } from "@/project/instance"
import { samePath } from "@/project/project-identity"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-predicate"
import { Database, and, eq } from "@/storage/db"
import z from "zod"
import { Auth } from "@/auth"
import { assertActiveProjectSession } from "../active-project-session"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { Project } from "@/project/project"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { BASE_EXPERT_SQUAD_ID } from "@/expert-squad/builtin"
import { ExpertSquadIDSchema } from "@/expert-squad/id"
import { taskPackageRevisionForSession } from "@/engine/task-package-projection"
import { ExpertSquadPackageError, CatalogQuery, ReleasePayloadInput } from "./squad-route-contracts"

export async function resolvedCatalog(query: z.output<typeof CatalogQuery>) {
  if (query.sessionID) await assertActiveProjectSession(query.sessionID)
  const { projectConfig, effectiveConfig, projectDirectory, sessionOverlay, owner } = await EffectiveConfig.catalog(
    query.sessionID,
  )
  return PromptProfileResolver.catalog({
    config: effectiveConfig,
    projectActive: PromptProfile.activeID(projectConfig),
    sessionOverride: sessionOverlay?.prompt_profile?.active ?? null,
    scope: owner
      ? { kind: "session", directory: projectDirectory, sessionID: owner.id }
      : { kind: "project", directory: projectDirectory },
    packageRevision: owner ? taskPackageRevisionForSession(owner.id) : undefined,
  })
}

export async function packageRoute<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (Auth.findReadError(error)) throw error
    if (
      error instanceof ExpertSquadPackageError ||
      error instanceof ExpertSquadCatalogCursorInvalidError ||
      error instanceof ExpertSquadCatalogRevisionConflictError ||
      error instanceof ExpertSquadPackageManager.ExpertSquadPackageMutationConflictError
    ) {
      throw error
    }
    throw new ExpertSquadPackageError(
      {
        message: error instanceof Error ? error.message : String(error),
      },
      { cause: error },
    )
  }
}

export async function packageConfiguration(input: {
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
}) {
  const parsedID = ExpertSquadIDSchema.parse(input.id)
  const entry = (await ExpertSquadRegistry.discoverInstalledPackageIdentities(Instance.project.worktree)).find(
    (candidate) => candidate.id === parsedID && candidate.location === input.installationScope,
  )
  if (!entry) throw new Error(`Unknown ${input.installationScope} expert squad installation ${parsedID}`)
  const loaded = await ExpertSquadRegistry.loadCatalogPackage(entry.root)
  if (!loaded.manifest.configuration) throw new Error(`Expert squad ${parsedID} does not declare configuration`)
  return {
    identity: {
      installationScope: input.installationScope,
      projectID: input.installationScope === "project" ? Instance.project.id : null,
      namespace: entry.namespace,
      id: parsedID,
    },
    configuration: loaded.manifest.configuration,
  }
}

export async function replacePackageReferences(input: {
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  replacementID: typeof BASE_EXPERT_SQUAD_ID
  projectDirectory: string
}): Promise<{ global: number; projects: number; sessions: number }> {
  const replaced = { global: 0, projects: 0, sessions: 0 }
  if (input.installationScope === "global") {
    const global = await Config.getGlobal()
    if (PromptProfileConfigSchema.parse(global.prompt_profile).active === input.id) {
      await updateGlobalConfigPatchAtomic((current) => {
        if (current.prompt_profile.active !== input.id) return {}
        replaced.global++
        return { prompt_profile: { active: input.replacementID } }
      })
    }
  }
  const registeredProjects = [...Project.list()]
  if (!registeredProjects.some((project) => project.id === Instance.project.id)) {
    registeredProjects.push(Instance.project)
  }
  const projectTargets =
    input.installationScope === "project"
      ? [{ directory: input.projectDirectory, localOverride: false }]
      : await mapBounded(registeredProjects, 8, async (project) => {
          const localOverride = (await ExpertSquadRegistry.discoverInstalledPackageIdentities(project.worktree)).some(
            (identity) => identity.id === input.id && identity.location === "project",
          )
          return { directory: project.worktree, localOverride }
        })
  const affectedDirectories = projectTargets.filter((target) => !target.localOverride).map((target) => target.directory)
  // Mission visible expert squad catalogs are immutable launch history. Block
  // uninstall when any non-deleted Mission in the affected scope(s) holds this
  // package so active or resumable Missions cannot be stranded on next wake.
  const dependentMissionIDs = Database.use((db) =>
    db
      .select({ id: SessionTable.id, directory: SessionTable.directory, metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(and(eq(SessionTable.kind, "mission"), sessionNotDeletedSql(SessionTable.id)))
      .all()
      .filter((row) => affectedDirectories.some((directory) => samePath(directory, row.directory)))
      .flatMap((row) => {
        const mission = isRecord(row.metadata?.mission) ? row.metadata.mission : undefined
        const visibleSquads = Array.isArray(mission?.visibleExpertSquadIDs) ? mission.visibleExpertSquadIDs : undefined
        if (!visibleSquads || !visibleSquads.includes(input.id)) return []
        return [typeof mission?.id === "string" && mission.id ? mission.id : row.id]
      }),
  )
  if (dependentMissionIDs.length > 0) {
    throw new ExpertSquadPackageError({
      message: `Cannot uninstall expert squad ${JSON.stringify(input.id)} because Mission(s) ${dependentMissionIDs.join(", ")} require it in their held visible catalog. Delete those Mission(s) before uninstalling.`,
    })
  }
  for (const target of projectTargets) {
    if (target.localOverride) continue
    await Instance.provide({
      directory: target.directory,
      fn: async () => {
        const projectConfig = await Config.getProject()
        if (PromptProfileConfigSchema.parse(projectConfig.prompt_profile).active === input.id) {
          await Config.updateProjectPatchAtomic((current) => {
            if (current.prompt_profile?.active !== input.id) return {}
            replaced.projects++
            return { prompt_profile: { active: input.replacementID } }
          })
        }
        for (const session of Session.rootSessionsByID()) {
          if (Config.parseStoredOverlay(session.metadata?.configOverlay).prompt_profile?.active === input.id) {
            if (await Session.replaceRootPromptProfile(session.id, input.id, input.replacementID)) replaced.sessions++
          }
        }
      },
    })
  }
  return replaced
}

export async function assertEmptyJsonBody(input: {
  header: (name: string) => string | undefined
  json: () => Promise<unknown>
}) {
  const contentType = input.header("content-type") ?? ""
  if (!contentType.toLowerCase().includes("application/json")) return
  let body: unknown
  try {
    body = await input.json()
  } catch (error) {
    throw new ExpertSquadPackageError(
      {
        message: "Expert squad payload release requires valid JSON when the content type is application/json",
      },
      { cause: error },
    )
  }
  const parsed = ReleasePayloadInput.safeParse(body)
  if (!parsed.success) {
    throw new ExpertSquadPackageError({
      message: "Expert squad payload release does not accept request body fields",
    })
  }
}
