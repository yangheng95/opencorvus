import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { getLoadedBuiltInPackages } from "../builtin"
import {
  ProjectionHashDomain,
  canonicalProjectionHash,
  canonicalStringSet,
  compareCanonicalStrings,
} from "../projection-hash"
import { ExpertSquadRegistry } from "../registry"
import {
  type WorkerCapabilityInput,
  type ResolvedWorkerTurnProjection,
  type SchedulerCapabilityInput,
  type ResolvedSchedulerTurnProjection,
  type CapabilityResolutionContext,
  type ConfigLike,
  type ResolvedPackageCapabilitySet,
  type ResolvedSkillProjection,
  type ResolvedWorkerCapability,
  type ResolvedProjectedAgent,
  type ResolvedProjectedScheduler,
  type SkillProjectionInput,
} from "./contract"
import { capabilityResolutionContext, freezeResolvedProjection, discoverAvailableExternalPackages } from "./package"
import { resolvePackageCapabilitySet } from "./resolve"
import { mergeProductionSkillGrants, selectorSkillName, cloneProductionSkill } from "./skills"
import { activeProjectedSchedulerToolIDs } from "./projection"
import { canonicalProductionSkillGrant } from "./digest"

export async function resolveWorkerTurnProjection(input: WorkerCapabilityInput): Promise<ResolvedWorkerTurnProjection> {
  const context = await capabilityResolutionContext(input)
  const capabilitySet = await resolvePackageCapabilitySet(context, input.config, "execution")
  const workerCapability = [...capabilitySet.schedulerOnlyWorkers, ...capabilitySet.workers].find(
    (worker) => worker.identity.agentID === input.agentID,
  )
  if (!workerCapability) {
    throw new Error(
      `Active expert squad ${JSON.stringify(context.active.profileID)} does not define a projection for agent ${input.agentID}`,
    )
  }
  const skillProjection = await resolveSkillProjectionForContext({
    context,
    config: input.config,
    projectDirectory: input.projectDirectory,
    capabilitySet,
  })
  return freezeResolvedProjection({ workerCapability, skillProjection })
}

export async function resolveSchedulerTurnProjection(
  input: SchedulerCapabilityInput,
): Promise<ResolvedSchedulerTurnProjection> {
  const context = await capabilityResolutionContext(input)
  const capabilitySet = await resolvePackageCapabilitySet(context, input.config, "execution")
  const skillProjection = await resolveSkillProjectionForContext({
    context,
    config: input.config,
    projectDirectory: input.projectDirectory,
    capabilitySet,
  })
  return freezeResolvedProjection({ schedulerCapability: capabilitySet.scheduler, skillProjection })
}

export async function resolveSkillProjectionForContext(input: {
  context: CapabilityResolutionContext
  config: ConfigLike
  projectDirectory?: string
  projectSelectorPackages?: ExpertSquadRegistry.CatalogDeclaration[]
  capabilitySet?: ResolvedPackageCapabilitySet
}): Promise<ResolvedSkillProjection> {
  const active = input.context.active
  const capabilitySet =
    input.capabilitySet ??
    (await SkillReadDiagnostics.phase("projection.capabilities", () =>
      resolvePackageCapabilitySet(input.context, input.config, "inspection"),
    ))
  const schedulerCapability = capabilitySet.scheduler
  const workerCapabilities = capabilitySet.workers
  const schedulerOnlyWorkerCapabilities = capabilitySet.schedulerOnlyWorkers
  const capabilities = [schedulerCapability, ...schedulerOnlyWorkerCapabilities, ...workerCapabilities]
  const productionSkills = mergeProductionSkillGrants(active.pkg.id, capabilities)
  const disabledDefaultMcpServers = [...new Set(capabilities.flatMap((role) => role.disabledDefaultMcpServers))].sort(
    compareCanonicalStrings,
  )
  const external =
    input.projectSelectorPackages ??
    (await SkillReadDiagnostics.phase("projection.selectors", async () =>
      input.projectDirectory ? (await discoverAvailableExternalPackages(input.projectDirectory)).items : [],
    ))
  const selectorSkillNames = [...getLoadedBuiltInPackages(), ...external]
    .map((pkg) => pkg.id)
    .filter((id) => id !== active.profileID)
    .sort(compareCanonicalStrings)
    .map(selectorSkillName)
  const productionSkillNames = canonicalStringSet(
    [...new Set(productionSkills.map((grant) => grant.skill.name))],
    `active expert squad ${active.pkg.id}.productionSkillNames`,
  )
  const projectAgent = (workerCapability: ResolvedWorkerCapability): ResolvedProjectedAgent => {
    const projectedToolIDs = canonicalStringSet(
      [
        ...workerCapability.builtInToolIDs,
        ...workerCapability.defaultTools.map((entry) => entry.providerName),
        ...workerCapability.packageTools.map((entry) => entry.providerName),
        ...workerCapability.defaultMcpTools.map((entry) => entry.providerName),
        ...workerCapability.packageMcpTools.map((entry) => entry.providerName),
      ],
      `active expert squad ${active.pkg.id} agent ${workerCapability.identity.agentID}.projectedToolIDs`,
    )
    return {
      identity: workerCapability.identity,
      packageRevision: workerCapability.packageRevision,
      virtualWorkflows: schedulerCapability.virtualWorkflows,
      capabilityOwner: workerCapability.capabilityOwner,
      label: workerCapability.projection.label,
      ...(workerCapability.projection.description ? { description: workerCapability.projection.description } : {}),
      builtInToolIDs: [...workerCapability.builtInToolIDs],
      projectedToolIDs,
      packageToolDescriptions: Object.fromEntries(
        workerCapability.packageTools.map((entry) => [entry.providerName, entry.prepared.definition.description]),
      ),
    }
  }
  const projectedAgents = workerCapabilities.map(projectAgent)
  const schedulerOnlyAgents = schedulerOnlyWorkerCapabilities.map(projectAgent)
  const projectedScheduler: ResolvedProjectedScheduler = {
    identity: schedulerCapability.identity,
    label: active.pkg.promptProfile.label,
    ...(active.pkg.promptProfile.description ? { description: active.pkg.promptProfile.description } : {}),
    virtualWorkflows: schedulerCapability.virtualWorkflows,
    builtInToolIDs: [...schedulerCapability.builtInToolIDs],
    projectedToolIDs: activeProjectedSchedulerToolIDs(schedulerCapability),
    packageToolDescriptions: Object.fromEntries(
      schedulerCapability.packageTools.map((entry) => [entry.providerName, entry.prepared.definition.description]),
    ),
  }
  // Both summaries cover the same rows as SkillMounts.matrix, including scheduler-only workers.
  const matrixMembers = [projectedScheduler, ...schedulerOnlyAgents, ...projectedAgents]
  const projectedAgentIDs = canonicalStringSet(
    matrixMembers.map((member) => member.identity.agentID),
    `active expert squad ${active.pkg.id}.agentIDs`,
  )
  const projectedToolIDs = [...new Set(matrixMembers.flatMap((member) => member.projectedToolIDs))].sort(
    compareCanonicalStrings,
  )
  return freezeResolvedProjection<ResolvedSkillProjection>({
    expertSquadID: schedulerCapability.expertSquadID,
    builtIn: schedulerCapability.builtIn,
    projectionHash: canonicalProjectionHash(ProjectionHashDomain.productionSkills, {
      expert_squad_id: schedulerCapability.expertSquadID,
      grants: productionSkills.map(canonicalProductionSkillGrant),
    }),
    projectedToolIDs,
    disabledDefaultMcpServers,
    projectedAgentIDs,
    projectedScheduler,
    projectedAgents,
    schedulerOnlyAgents,
    selectorSkillNames,
    productionSkillNames,
    projectedSkillNames: [...productionSkillNames],
    productionSkills,
    skillInventory: input.context.defaultSkills.map(cloneProductionSkill),
  })
}

export async function resolveSkillProjection(input: SkillProjectionInput): Promise<ResolvedSkillProjection> {
  const context = await capabilityResolutionContext(input)
  return resolveSkillProjectionForContext({
    context,
    config: input.config,
    projectDirectory: input.projectDirectory,
  })
}
