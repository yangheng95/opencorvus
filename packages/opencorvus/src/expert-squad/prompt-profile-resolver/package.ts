import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { PromptProfile, PromptProfileIDSchema } from "@/agent/prompt-profile"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { UNIVERSAL_BUILD_AGENT_ID, UNIVERSAL_BUILD_DESCRIPTION, UNIVERSAL_BUILD_LABEL } from "@/agent/universal-build"
import { Config } from "@/config/config"
import type { ExpertSquadPackageRevision } from "@/expert-squad/package-revision"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Skill } from "@/skill/skill"
import { defaultSkillNameFromRef } from "@/skill/default-skill-ref"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { joinAll } from "@/util/queue"
import { builtInPackageSources, getLoadedBuiltInPackages } from "../builtin"
import { compareCanonicalStrings } from "../projection-hash"
import { ExpertSquadRegistry } from "../registry"
import { PlatformCapabilitySetRegistry } from "@/agent/platform-capability-sets"
import { CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import {
  type CapabilityResolutionContext,
  type ResolvedPackageRevision,
  type SchedulerCapabilityInput,
  PromptProfileNotFoundError,
  type ActiveProfilePackage,
  type SkillMountProfilePackage,
  type ConfigLike,
} from "./contract"

export function resolvedPackageRevision(context: CapabilityResolutionContext): ResolvedPackageRevision {
  const active = context.active
  if (!active.builtIn && !active.pkg.installationScope) {
    throw new Error(`Active external expert squad ${active.profileID} is missing installation scope.`)
  }
  return {
    scope: active.builtIn ? "built_in" : active.pkg.installationScope!,
    projectID: active.builtIn || active.pkg.installationScope === "global" ? null : context.projectID,
    namespace: active.pkg.namespace,
    id: active.pkg.id,
    version: active.pkg.version,
    packageDigest: active.pkg.packageDigest,
  }
}

export const universalBuildProjection: ExpertSquadRegistry.AgentProjection = Object.freeze({
  label: UNIVERSAL_BUILD_LABEL,
  description: UNIVERSAL_BUILD_DESCRIPTION,
  base_role: "build",
  capability_refs: [
    CapabilityRefCodec.encode(PlatformCapabilitySetRegistry.baseRef({ kind: "worker", baseRole: "build" })),
  ],
})

export function freezeResolvedProjection<T>(value: T, seen = new WeakSet<object>()): T {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return value
  const object = value as object
  if (Object.isFrozen(object) || seen.has(object)) return value
  seen.add(object)
  for (const key of Reflect.ownKeys(object)) {
    freezeResolvedProjection((object as Record<PropertyKey, unknown>)[key], seen)
  }
  return Object.freeze(value)
}

function builtInPackage(id: string) {
  return getLoadedBuiltInPackages().find((pkg) => pkg.id === id)
}

function builtInCollisionMessage(id: string) {
  return `External expert squad package id ${JSON.stringify(id)} collides with a built-in expert squad id.`
}

export async function discoverAvailableExternalPackages(projectDirectory?: string, reconcileEvolutionMutations = true) {
  const project = projectDirectory
    ? await ExpertSquadRegistry.discoverAvailable(projectDirectory, { reconcileEvolutionMutations })
    : undefined
  const result = project ?? (await ExpertSquadRegistry.discoverGlobalAvailable())
  const issues = [...result.issues]
  // The registry already resolved project precedence and quarantined duplicate identities.
  // Report each physical collision once, including a shadowed global installation.
  const installations = (project?.installations ?? result.items).filter((entry) => {
    if (!builtInPackage(entry.id)) return true
    issues.push({
      phase: "identity.duplicate",
      location: entry.root,
      namespace: entry.namespace,
      id: entry.id,
      message: builtInCollisionMessage(entry.id),
    })
    return false
  })
  const items = project ? project.items.filter((entry) => !builtInPackage(entry.id)) : installations
  return { items, installations, issues, warnings: project?.warnings ?? [] }
}

const PromptProfilePackageCorruptError = NamedError.create(
  "PromptProfilePackageCorruptError",
  z.object({
    message: z.string(),
    profileID: z.string(),
    scope: z.enum(["project", "global"]),
    location: z.string().optional(),
  }),
)

/** Resolve a live selection once. A pinned Task uses its recorded snapshot instead. */
export async function requireProfile(input: SchedulerCapabilityInput, profileID: string) {
  PromptProfileIDSchema.parse(profileID)
  const directory = input.scope === "global" ? undefined : input.projectDirectory
  const discovered =
    directory || input.scope === "global"
      ? await discoverAvailableExternalPackages(directory, input.reconcileEvolutionMutations)
      : undefined
  const builtIn = builtInPackage(profileID)
  if (builtIn) {
    if (discovered?.issues.some((issue) => issue.id === profileID)) {
      throw new PromptProfilePackageCorruptError({
        message: builtInCollisionMessage(profileID),
        profileID,
        scope: input.scope ?? "project",
      })
    }
    return { builtIn: true as const, pkg: builtIn }
  }

  const entry = discovered?.items.find((candidate) => candidate.id === profileID)
  if (!entry) {
    const issue = discovered?.issues.find((candidate) => candidate.id === profileID)
    if (issue) {
      throw new PromptProfilePackageCorruptError({
        message: issue.message,
        profileID,
        scope: input.scope ?? "project",
        location: issue.location,
      })
    }
    throw new PromptProfileNotFoundError({
      message: `Unknown prompt profile ${JSON.stringify(profileID)}`,
      profileID,
      scope: input.scope ?? "project",
    })
  }
  let loaded: ExpertSquadRegistry.LoadedPackage
  try {
    loaded = await ExpertSquadRegistry.loadPackage(entry.root)
  } catch (error) {
    // Disk contents disagreed with cached discovery; invalidate so inventory-status
    // and diagnostics immediately project the current issue instead of stale zero counts.
    await ExpertSquadRegistry.clearInventoryProjections()
    const refreshed =
      directory || input.scope === "global"
        ? await discoverAvailableExternalPackages(directory, false).catch(() => undefined)
        : undefined
    const refreshedIssue = refreshed?.issues.find((candidate) => candidate.id === profileID)
    throw new PromptProfilePackageCorruptError(
      {
        message: refreshedIssue?.message ?? (error instanceof Error ? error.message : String(error)),
        profileID,
        scope: input.scope ?? "project",
        location: refreshedIssue?.location ?? entry.root,
      },
      { cause: error },
    )
  }
  if (loaded.id !== profileID) {
    await ExpertSquadRegistry.clearInventoryProjections()
    const scope = input.scope === "global" ? "global " : ""
    throw new PromptProfilePackageCorruptError({
      message: `Discovered ${scope}expert squad ${JSON.stringify(profileID)} loaded mismatched manifest id ${JSON.stringify(loaded.id)}.`,
      profileID,
      scope: input.scope ?? "project",
      location: entry.root,
    })
  }
  return { builtIn: false as const, pkg: { ...loaded, installationScope: entry.installationScope } }
}

async function loadBuiltInRuntimePackage(profileID: string): Promise<ExpertSquadRegistry.LoadedPackage> {
  const source = builtInPackageSources.find((candidate) => candidate.id === profileID)
  if (!source) throw new Error(`Built-in expert squad source is missing: ${profileID}`)
  const snapshot = await ExpertSquadRegistry.materializeEmbeddedPackageSnapshot(source)
  const loaded = await ExpertSquadRegistry.loadPackageRevisionSnapshot(snapshot.digest)
  if (loaded.id !== profileID) {
    throw new Error(
      `Built-in expert squad ${JSON.stringify(profileID)} loaded mismatched manifest id ${JSON.stringify(loaded.id)}.`,
    )
  }
  return loaded
}

export async function packageForActiveProfile(input: SchedulerCapabilityInput): Promise<ActiveProfilePackage> {
  if (input.packageRevision) {
    const revision = input.packageRevision
    const loaded = await ExpertSquadRegistry.loadPackageRevisionSnapshot(revision.packageDigest)
    if (
      loaded.id !== revision.id ||
      loaded.namespace !== revision.namespace ||
      loaded.version !== revision.version ||
      loaded.packageDigest !== revision.packageDigest
    ) {
      throw new Error(`Pinned expert squad package revision ${revision.packageDigest} does not match its binding`)
    }
    if (revision.scope === "built_in") {
      return { profileID: revision.id, builtIn: true, pkg: loaded }
    }
    return {
      profileID: revision.id,
      builtIn: false,
      pkg: { ...loaded, installationScope: revision.scope },
    }
  }
  const profileID = PromptProfile.activeID(input.config)
  const selected = await requireProfile(input, profileID)
  if (selected.builtIn) return { profileID, builtIn: true, pkg: await loadBuiltInRuntimePackage(profileID) }
  return { profileID, ...selected }
}

export function skillInventoryByName(skills: Skill.Info[]): ReadonlyMap<string, Skill.Info> {
  const result = new Map<string, Skill.Info>()
  for (const skill of skills) {
    if (result.has(skill.name)) throw new Error(`Default skill inventory repeats name ${JSON.stringify(skill.name)}.`)
    result.set(skill.name, skill)
  }
  return result
}

export const SkillMountReferenceError = NamedError.create(
  "SkillMountReferenceError",
  z.object({
    expertSquadID: z.string(),
    activeExpertSquadID: z.string().optional(),
    agentID: z.string().optional(),
    defaultSkillRef: z.string().optional(),
    reason: z.enum([
      "unknown_squad",
      "undeclared_agent",
      "not_skill_mountable",
      "missing_default_skill",
      "builtin_collision",
      "manifest_mismatch",
      "session_squad_mismatch",
    ]),
    message: z.string(),
  }),
)

export interface SkillMountManifestIncompatibility {
  agentID: string
  reason: "undeclared_agent" | "not_skill_mountable"
  skillRefs: string[]
}

export function findIncompatibleSkillMountsForManifest(input: {
  expertSquadID: string
  manifest: ExpertSquadRegistry.Manifest
  skillMounts: Config.Info["skill_mounts"] | Config.Overlay["skill_mounts"]
}): SkillMountManifestIncompatibility[] {
  const mounts = input.skillMounts?.[input.expertSquadID]
  if (!mounts) return []
  const projections = new Map(
    ExpertSquadRegistry.agentProjectionEntries(input.manifest).map((entry) => [entry.agentID, entry]),
  )
  const conflicts: SkillMountManifestIncompatibility[] = []
  for (const [agentID, overrides] of Object.entries(mounts)) {
    if (!overrides) continue
    const skillRefs = Object.entries(overrides)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([ref]) => ref)
      .sort(compareCanonicalStrings)
    if (skillRefs.length === 0) continue
    const baseRole =
      agentID === "orchestrator"
        ? "orchestrator"
        : agentID === UNIVERSAL_BUILD_AGENT_ID
          ? universalBuildProjection.base_role
          : projections.get(agentID)?.baseRole
    if (!baseRole) {
      conflicts.push({ agentID, reason: "undeclared_agent", skillRefs })
      continue
    }
    const skillMountable = baseRole === "orchestrator" ? true : RuntimeTemplateRegistry.get(baseRole).skillMountable
    if (!skillMountable) {
      conflicts.push({ agentID, reason: "not_skill_mountable", skillRefs })
    }
  }
  return conflicts
}

function assertPackageSkillMounts(input: {
  active: SkillMountProfilePackage
  defaultSkillsByName: ReadonlyMap<string, Skill.Info>
  skillMounts: Config.Info["skill_mounts"]
}): void {
  const mounts = input.skillMounts?.[input.active.profileID]
  if (!mounts) return
  const projections = new Map(
    ExpertSquadRegistry.agentProjectionEntries(input.active.pkg.manifest).map((entry) => [entry.agentID, entry]),
  )
  for (const [agentID, overrides] of Object.entries(mounts)) {
    // `universal-build` is dispatchable by every scheduler without being declared by a package, so
    // an operator mount naming it is valid even though no manifest projects it.
    const baseRole =
      agentID === "orchestrator"
        ? "orchestrator"
        : agentID === UNIVERSAL_BUILD_AGENT_ID
          ? universalBuildProjection.base_role
          : projections.get(agentID)?.baseRole
    if (!baseRole) {
      throw new SkillMountReferenceError({
        expertSquadID: input.active.profileID,
        agentID,
        reason: "undeclared_agent",
        message: `Expert squad ${input.active.profileID} skill_mounts references undeclared dynamic agent ${JSON.stringify(agentID)}.`,
      })
    }
    const skillMountable = baseRole === "orchestrator" ? true : RuntimeTemplateRegistry.get(baseRole).skillMountable
    if (!skillMountable) {
      throw new SkillMountReferenceError({
        expertSquadID: input.active.profileID,
        agentID,
        reason: "not_skill_mountable",
        message: `Expert squad ${input.active.profileID} agent ${agentID} uses base role ${baseRole}, which does not allow operator skill mounts.`,
      })
    }
    for (const ref of Object.keys(overrides)) {
      const name = defaultSkillNameFromRef(ref)
      if (!input.defaultSkillsByName.has(name)) {
        throw new SkillMountReferenceError({
          expertSquadID: input.active.profileID,
          agentID,
          defaultSkillRef: ref,
          reason: "missing_default_skill",
          message: `Expert squad ${input.active.profileID} agent ${agentID} skill_mounts references missing default skill ${ref}.`,
        })
      }
    }
  }
}

export async function assertSkillMountConfig(input: {
  projectDirectory: string
  config: ConfigLike
  defaultSkills?: Skill.Info[]
  packageRevision?: ExpertSquadPackageRevision
}): Promise<void> {
  let defaultSkills = input.defaultSkills
  if (!defaultSkills) {
    // Full runtime preparation already holds the owning identity during capability preflight.
    const instance = Instance.current()
    defaultSkills =
      instance && Project.samePath(instance.directory, input.projectDirectory)
        ? await Skill.all()
        : await Instance.provideProjectIdentity({ directory: input.projectDirectory, fn: () => Skill.all() })
  }
  const defaultSkillsByName = skillInventoryByName(defaultSkills)
  const discovered = await discoverAvailableExternalPackages(input.projectDirectory)
  const projectEntriesByID = new Map(discovered.items.map((entry) => [entry.id, entry]))
  for (const expertSquadID of Object.keys(input.config.skill_mounts ?? {}).sort(compareCanonicalStrings)) {
    ExpertSquadRegistry.parseID(expertSquadID)
    const builtIn = builtInPackage(expertSquadID)
    const projectEntry = projectEntriesByID.get(expertSquadID)
    const pinned =
      input.packageRevision?.id === expertSquadID
        ? await ExpertSquadRegistry.loadPackageRevisionSnapshot(input.packageRevision.packageDigest)
        : undefined
    if (builtIn && !pinned && discovered.issues.some((issue) => issue.id === expertSquadID)) {
      throw new SkillMountReferenceError({
        expertSquadID,
        reason: "builtin_collision",
        message: builtInCollisionMessage(expertSquadID),
      })
    }
    const active: SkillMountProfilePackage = pinned
      ? {
          profileID: expertSquadID,
          builtIn: input.packageRevision!.scope === "built_in",
          pkg: {
            ...pinned,
            ...(input.packageRevision!.scope === "built_in" ? {} : { installationScope: input.packageRevision!.scope }),
          },
        }
      : builtIn
        ? { profileID: expertSquadID, builtIn: true, pkg: builtIn }
        : projectEntry
          ? {
              profileID: expertSquadID,
              builtIn: false,
              pkg: projectEntry,
            }
          : (() => {
              throw new SkillMountReferenceError({
                expertSquadID,
                reason: "unknown_squad",
                message: `skill_mounts references unknown expert squad ${JSON.stringify(expertSquadID)}.`,
              })
            })()
    if (active.pkg.id !== expertSquadID) {
      throw new SkillMountReferenceError({
        expertSquadID,
        reason: "manifest_mismatch",
        message: `Discovered expert squad ${JSON.stringify(expertSquadID)} loaded mismatched manifest id ${JSON.stringify(active.pkg.id)}.`,
      })
    }
    assertPackageSkillMounts({
      active,
      defaultSkillsByName,
      skillMounts: input.config.skill_mounts,
    })
  }
}

export async function capabilityResolutionContext(
  input: SchedulerCapabilityInput,
): Promise<CapabilityResolutionContext> {
  const withProjectIdentity = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    if (!input.projectDirectory) return await fn()
    const instance = Instance.current()
    if (instance && Project.samePath(instance.directory, input.projectDirectory)) return await fn()
    return await Instance.provideProjectIdentity({ directory: input.projectDirectory, fn })
  }
  const loadDefaultSkills = () => {
    if (input.defaultSkills !== undefined) return Promise.resolve(input.defaultSkills)
    return withProjectIdentity(() => Skill.all())
  }
  const [active, defaultSkills] = await joinAll([
    SkillReadDiagnostics.phase("projection.package", () => packageForActiveProfile(input)),
    SkillReadDiagnostics.phase("projection.skills", loadDefaultSkills),
  ])
  const projectID =
    !active.builtIn && active.pkg.installationScope === "project"
      ? await withProjectIdentity(() => Instance.project.id)
      : null
  const context = {
    active,
    projectID,
    defaultSkills,
    defaultSkillsByName: skillInventoryByName(defaultSkills),
  }
  if (input.packageRevision) {
    const resolvedRevision = resolvedPackageRevision(context)
    if (
      resolvedRevision.scope !== input.packageRevision.scope ||
      resolvedRevision.projectID !== input.packageRevision.projectID ||
      resolvedRevision.namespace !== input.packageRevision.namespace ||
      resolvedRevision.id !== input.packageRevision.id ||
      resolvedRevision.version !== input.packageRevision.version ||
      resolvedRevision.packageDigest !== input.packageRevision.packageDigest
    ) {
      throw new Error(
        `Resolved expert squad package revision does not match Task binding ${input.packageRevision.packageDigest}`,
      )
    }
  }
  assertPackageSkillMounts({
    active: context.active,
    defaultSkillsByName: context.defaultSkillsByName,
    skillMounts: input.config.skill_mounts,
  })
  return context
}
