import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Project } from "@/project/project"
import { EffectiveGenome, type ResolvedGenomeExpertSquad } from "./effective-genome"
import { GenomeTreeCache } from "./tree-cache"
import { RsiDomainError } from "./types"

function resolveProjectID(projectDirectory?: string): string | null {
  try {
    const active = ProjectInstanceContext.tryUse()
    if (active) {
      if (!projectDirectory) return active.project.id
      if (Project.samePath(active.directory, projectDirectory) || Project.samePath(active.project.worktree, projectDirectory)) {
        return active.project.id
      }
    }
    if (!projectDirectory) return null
    return Project.findByRegisteredDirectory(projectDirectory)?.project.id ?? null
  } catch {
    return null
  }
}

function hasActiveGenomeLayer(projectID: string | null): boolean {
  if (GenomeTreeCache.isFactoryMode()) return false
  const pin = GenomeTreeCache.currentPin()
  if (pin) {
    if (pin.replayRunID) return true
    if (pin.globalCommit !== "factory" || pin.projectCommit !== "factory") return true
  }
  const globalCommit = GenomeTreeCache.getPointerSync("global")?.activeCommit ?? "factory"
  if (globalCommit !== "factory") return true
  if (projectID) {
    const projectCommit = GenomeTreeCache.getPointerSync("project", projectID)?.activeCommit ?? "factory"
    if (projectCommit !== "factory") return true
  }
  return false
}

let registered = false

export function ensureGenomeExpertSquadBridge(): void {
  if (registered) return
  registered = true
  ExpertSquadRegistry.registerGenomeProvider({
    list({ projectDirectory, scope }): readonly ExpertSquadRegistry.GenomeExpertSquadProviderEntry[] {
      // The registry needs both installations before it applies project precedence.
      const projectID = scope === "global" ? null : resolveProjectID(projectDirectory)
      if (!hasActiveGenomeLayer(projectID)) return []
      try {
        const ambient = GenomeTreeCache.currentPin()
        const pin = scope === "global" && ambient && (!projectDirectory || ambient.projectID === resolveProjectID(projectDirectory))
          ? { ...ambient, projectID: null, projectCommit: "factory", projectActivationID: null }
          : undefined
        const squads = EffectiveGenome.resolveExpertSquads({ projectID, pin })
        return squads
          .filter((squad) => !scope || squad.source === scope)
          .map((squad) => ({
            id: squad.id,
            namespace: squad.namespace,
            scope: squad.source,
            files: squad.files,
          }))
      } catch {
        return []
      }
    },
    cacheIdentity(projectDirectory?: string): string {
      const projectID = resolveProjectID(projectDirectory)
      return GenomeTreeCache.cacheIdentity(projectID)
    },
  })
}

export async function verifyGenomeExpertSquadRuntimeLoad(squad: ResolvedGenomeExpertSquad): Promise<void> {
  try {
    const snapshot = await ExpertSquadRegistry.materializeEmbeddedPackageSnapshot({
      namespace: squad.namespace,
      id: squad.id,
      files: squad.files,
    })
    const loaded = await ExpertSquadRegistry.loadPackageRevisionSnapshot(snapshot.digest)
    if (loaded.id !== squad.id || loaded.namespace !== squad.namespace) {
      throw new Error(`Loaded Expert Squad identity ${loaded.namespace}/${loaded.id} mismatched ${squad.namespace}/${squad.id}`)
    }
  } catch (error) {
    throw new RsiDomainError(
      "invalid_genome",
      { affectedAssets: [`expert-squads/${squad.id}/expert-squad.jsonc`] },
      `Expert Squad ${squad.id} runtime smoke-load failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

ensureGenomeExpertSquadBridge()
