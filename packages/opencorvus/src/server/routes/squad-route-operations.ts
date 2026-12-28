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
import { squadRemovalDirectories } from "@/mission/squad-dependencies"
import { Session } from "@/session"
import z from "zod"
import { Auth } from "@/auth"
import { assertActiveProjectSession } from "../active-project-session"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { BASE_EXPERT_SQUAD_ID } from "@/expert-squad/builtin"
import { ExpertSquadIDSchema } from "@/expert-squad/id"
import { taskPackageRevisionForSession } from "@/engine/task-package-projection"
import { findDuplicateJsonObjectKey } from "../json-duplicate-key"
import { ExpertSquadPackageError, CatalogQuery, ReleasePayloadInput } from "./squad-route-contracts"

export async function resolvedCatalog(query: z.output<typeof CatalogQuery>) {
  if (query.sessionID !== undefined) await assertActiveProjectSession(query.sessionID)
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
      error instanceof ExpertSquadPackageManager.ExpertSquadPackageMutationConflictError ||
      error instanceof ExpertSquadPackageManager.ExpertSquadReplacementSkillMountConflictError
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

export async function assertReplacementSkillMountsCompatible(input: {
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  projectDirectory: string
  manifest: ExpertSquadRegistry.Manifest
}): Promise<void> {
  const directories = await squadRemovalDirectories({
    id: input.id,
    installationScope: input.installationScope,
    projectDirectory: input.projectDirectory,
    operation: "replace",
  })
  const conflicts: Array<{
    scope: "project" | "session"
    targetID: string
    agentID: string
    reason: "undeclared_agent" | "not_skill_mountable"
    skillRefs: string[]
  }> = []
  for (const directory of directories) {
    if (input.installationScope === "global") {
      const discovered = await ExpertSquadRegistry.discoverInstalledPackageIdentities(directory)
      if (discovered.some((entry) => entry.id === input.id && entry.location === "project")) continue
    }
    await Instance.provide({
      directory,
      fn: async () => {
        const projectConfig = await Config.getProject()
        for (const issue of PromptProfileResolver.findIncompatibleSkillMountsForManifest({
          expertSquadID: input.id,
          manifest: input.manifest,
          skillMounts: projectConfig.skill_mounts,
        })) {
          conflicts.push({ scope: "project", targetID: Instance.project.id, ...issue })
        }
        for (const session of Session.rootSessionsByID()) {
          if (taskPackageRevisionForSession(session.id)) continue
          const overlay = Config.parseStoredOverlay(session.metadata?.configOverlay)
          for (const issue of PromptProfileResolver.findIncompatibleSkillMountsForManifest({
            expertSquadID: input.id,
            manifest: input.manifest,
            skillMounts: overlay.skill_mounts,
          })) {
            conflicts.push({ scope: "session", targetID: session.id, ...issue })
          }
        }
      },
    })
  }
  if (conflicts.length === 0) return
  const summary = conflicts
    .map((item) => `${item.scope}:${item.targetID} agent ${item.agentID} (${item.skillRefs.join(", ")})`)
    .join("; ")
  throw new ExpertSquadPackageManager.ExpertSquadReplacementSkillMountConflictError({
    id: input.id,
    installationScope: input.installationScope,
    conflicts,
    message: `Cannot replace expert squad ${input.id} while existing skill_mounts reference incompatible agents: ${summary}. Clear or reassign those skill mounts before retrying.`,
  })
}

export async function replacePackageReferences(input: {
  id: string
  installationScope: ExpertSquadPackageLocations.InstallationScope
  replacementID: typeof BASE_EXPERT_SQUAD_ID
  projectDirectory: string
}): Promise<{ global: number; projects: number; sessions: number }> {
  const directories = await packageRoute(() => squadRemovalDirectories(input))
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
  for (const directory of directories) {
    const discovered = await ExpertSquadRegistry.discoverInstalledPackageIdentities(directory)
    const clearSkillMounts = !discovered.some(
      (entry) => entry.id === input.id && entry.location !== input.installationScope,
    )
    await Instance.provide({
      directory,
      fn: async () => {
        const projectConfig = await Config.getProject()
        const projectActiveMatches = PromptProfileConfigSchema.parse(projectConfig.prompt_profile).active === input.id
        const projectMountsMatch =
          clearSkillMounts &&
          Boolean(projectConfig.skill_mounts && Object.hasOwn(projectConfig.skill_mounts, input.id))
        if (projectActiveMatches || projectMountsMatch) {
          await Config.updateProjectPatchAtomic((current) => {
            const hasActive = current.prompt_profile?.active === input.id
            const hasMounts =
              clearSkillMounts && Boolean(current.skill_mounts && Object.hasOwn(current.skill_mounts, input.id))
            if (!hasActive && !hasMounts) return {}
            if (hasActive) replaced.projects++
            return {
              ...(hasActive ? { prompt_profile: { active: input.replacementID } } : {}),
              ...(hasMounts ? { skill_mounts: { [input.id]: null } } : {}),
            }
          })
        }
        for (const session of Session.rootSessionsByID()) {
          const overlay = Config.parseStoredOverlay(session.metadata?.configOverlay)
          const hasActive = overlay.prompt_profile?.active === input.id
          const hasMounts =
            clearSkillMounts && Boolean(overlay.skill_mounts && Object.hasOwn(overlay.skill_mounts, input.id))
          if (hasActive || hasMounts) {
            const updated = await Session.replaceRootPromptProfile(session.id, input.id, input.replacementID, {
              clearSkillMounts,
            })
            if (updated && hasActive) replaced.sessions++
          }
        }
      },
    })
  }
  return replaced
}

export async function assertEmptyJsonBody(
  input: {
    header: (name: string) => string | undefined
    text: () => Promise<string>
  },
  label = "Expert squad payload release",
) {
  const raw = (await input.text()).trim()
  if (raw.length === 0) return
  const duplicateKey = findDuplicateJsonObjectKey(raw)
  if (duplicateKey !== undefined) {
    throw new ExpertSquadPackageError({
      message: `${label} rejected duplicate JSON object key at "${duplicateKey}"`,
    })
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch (error) {
    throw new ExpertSquadPackageError(
      {
        message: `${label} requires an empty body or valid empty JSON object`,
      },
      { cause: error },
    )
  }
  const parsed = ReleasePayloadInput.safeParse(body)
  if (!parsed.success) {
    throw new ExpertSquadPackageError({
      message: `${label} does not accept request body fields`,
    })
  }
}
