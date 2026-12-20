import z from "zod"
import { type PromptProfileConfig } from "@/agent/prompt-profile"
import { type ProjectedWorkerIdentity } from "@/agent/projected-worker-identity"
import { type ProjectedSchedulerIdentity } from "@/agent/projected-scheduler-identity"
import { Config } from "@/config/config"
import type { ExpertSquadPackageRevision } from "@/expert-squad/package-revision"
import { Skill } from "@/skill/skill"
import { getLoadedBuiltInPackages } from "../builtin"
import { ExpertSquadRegistry } from "../registry"
import { type MaterializedExpertSquadCapabilities } from "../capability-grants"
import { type SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { NamedError } from "@opencorvus-ai/util/error"

export type ConfigLike = {
  model?: Config.Info["model"]
  prompt_profile?: PromptProfileConfig
  skill_mounts?: Config.Info["skill_mounts"]
  mcp?: Config.Info["mcp"]
  assistant?: Config.Info["assistant"]
  experimental?: Config.Info["experimental"]
  runtime_templates?: Config.Info["runtime_templates"]
  expert_squads?: Config.Info["expert_squads"]
}

export const PromptProfileNotFoundError = NamedError.create(
  "PromptProfileNotFoundError",
  z.object({ message: z.string(), profileID: z.string(), scope: z.enum(["project", "global"]) }),
)

export type ResolvedPackageRevision = ExpertSquadPackageRevision

export interface ProjectScope {
  projectDirectory?: string
}

export interface ExpertSquadCatalogInput {
  config: ConfigLike
  projectActive: string
  sessionOverride: string | null
  scope: { kind: "project"; directory: string } | { kind: "session"; directory: string; sessionID: string }
  defaultSkills?: Skill.Info[]
  packageRevision?: ExpertSquadPackageRevision
}

export interface ResolvedComposeInput {
  taskID: string
  base: string
  userAppend?: string | null
  projectDirectory: string
  capability: ResolvedSchedulerCapability | ResolvedWorkerCapability
}

export interface ProfileIDInput extends ProjectScope {
  profileID: string
  config: ConfigLike
  scope?: "project" | "global"
}

export interface SchedulerCapabilityInput extends ProjectScope {
  config: ConfigLike
  scope?: "project" | "global"
  defaultSkills?: Skill.Info[]
  packageRevision?: ExpertSquadPackageRevision
  reconcileEvolutionMutations?: boolean
}

export type ProductionSkillGrant =
  | {
      kind: "production"
      authority: "manifest" | "operator"
      source: "default"
      ref: string
      agentIDs: string[]
      skill: Skill.Info
    }
  | {
      kind: "production"
      authority: "manifest"
      source: "package"
      ref: string
      agentIDs: string[]
      skill: Skill.Info
      snapshot: ExpertSquadRegistry.PackageSkillSnapshot
    }

export type PreparedPackageTool =
  ExpertSquadRegistry.LoadedPackage["packageToolBundles"] extends ReadonlyMap<string, infer Prepared> ? Prepared : never

export interface ResolvedProviderRef {
  ref: string
  providerName: string
}

export interface ResolvedPackageTool extends ResolvedProviderRef {
  prepared: PreparedPackageTool
  configuration?: ExpertSquadRegistry.LoadedPackage["manifest"]["configuration"]
  installationScope: "project" | "global"
  namespace: string
}

export interface ResolvedPackageMcpRef extends ResolvedProviderRef {
  prepared: ExpertSquadRegistry.PreparedPackageMcpCapability
}

export interface ResolvedDefaultMcpProjection {
  defaultMcpTools: ResolvedProviderRef[]
  defaultMcpPrompts: ResolvedProviderRef[]
  defaultMcpResources: ResolvedProviderRef[]
  defaultMcpServers: Record<string, Config.Mcp>
  disabledDefaultMcpServers: string[]
}

export type CapabilityProjectionPurpose = "execution" | "inspection"

export interface ResolvedSchedulerCapability extends ResolvedDefaultMcpProjection {
  expertSquadID: string
  packageRevision: ResolvedPackageRevision
  identity: ProjectedSchedulerIdentity
  builtIn: boolean
  projectionHash: string
  scheduler: ExpertSquadRegistry.SchedulerProjection
  grants: MaterializedExpertSquadCapabilities
  virtualWorkflows: ExpertSquadRegistry.VirtualWorkflows
  builtInToolIDs: string[]
  defaultTools: ResolvedProviderRef[]
  packageTools: ResolvedPackageTool[]
  globalMcpTimeout?: number
  packageMcpTools: ResolvedPackageMcpRef[]
  packageMcpPrompts: ResolvedPackageMcpRef[]
  packageMcpResources: ResolvedPackageMcpRef[]
  productionSkills: ProductionSkillGrant[]
  readmeContent: string
  promptOverlay?: string
  includeMcpTools: false
}

export interface WorkerCapabilityInput extends ProjectScope {
  config: ConfigLike
  agentID: string
  defaultSkills?: Skill.Info[]
  packageRevision?: ExpertSquadPackageRevision
}

export interface ResolvedWorkerCapability extends ResolvedDefaultMcpProjection {
  expertSquadID: string
  packageRevision: ResolvedPackageRevision
  identity: ProjectedWorkerIdentity
  builtIn: boolean
  capabilityOwner: "package" | "platform"
  projection: ExpertSquadRegistry.AgentProjection
  grants: MaterializedExpertSquadCapabilities
  builtInToolIDs: string[]
  defaultTools: ResolvedProviderRef[]
  packageTools: ResolvedPackageTool[]
  globalMcpTimeout?: number
  packageMcpTools: ResolvedPackageMcpRef[]
  packageMcpPrompts: ResolvedPackageMcpRef[]
  packageMcpResources: ResolvedPackageMcpRef[]
  productionSkills: ProductionSkillGrant[]
  promptOverlay?: string
  runtime: SessionAgentRuntime
  promptLayers: {
    templateAppend?: string
    projectedAgentAppend?: string
  }
  includeMcpTools: false
}

export interface ResolvedWorkerTurnProjection {
  workerCapability: ResolvedWorkerCapability
  skillProjection: ResolvedSkillProjection
}

export interface ResolvedSchedulerTurnProjection {
  schedulerCapability: ResolvedSchedulerCapability
  skillProjection: ResolvedSkillProjection
}

export interface ResolvedProjectedAgent {
  identity: ProjectedWorkerIdentity
  packageRevision: ResolvedPackageRevision
  virtualWorkflows: ExpertSquadRegistry.VirtualWorkflows
  capabilityOwner: "package" | "platform"
  label: string
  description?: string
  builtInToolIDs: string[]
  projectedToolIDs: string[]
  packageToolDescriptions: Readonly<Record<string, string>>
}

export interface ResolvedProjectedScheduler {
  identity: ProjectedSchedulerIdentity
  label: string
  description?: string
  virtualWorkflows: ExpertSquadRegistry.VirtualWorkflows
  builtInToolIDs: string[]
  projectedToolIDs: string[]
  packageToolDescriptions: Readonly<Record<string, string>>
}

export interface SkillProjectionInput extends ProjectScope {
  config: ConfigLike
  defaultSkills?: Skill.Info[]
  packageRevision?: ExpertSquadPackageRevision
}

export interface ResolvedSkillProjection {
  expertSquadID: string
  builtIn: boolean
  projectionHash: string
  projectedToolIDs: string[]
  disabledDefaultMcpServers: string[]
  projectedAgentIDs: string[]
  projectedScheduler: ResolvedProjectedScheduler
  projectedAgents: ResolvedProjectedAgent[]
  schedulerOnlyAgents: ResolvedProjectedAgent[]
  selectorSkillNames: string[]
  productionSkillNames: string[]
  projectedSkillNames: string[]
  productionSkills: ProductionSkillGrant[]
  skillInventory: Skill.Info[]
}

export type BuiltInPackage = ReturnType<typeof getLoadedBuiltInPackages>[number]

export type PackageMcpRefInventory = Pick<
  ExpertSquadRegistry.LoadedPackage,
  "packageMcpDeclarations" | "packageMcpTools" | "packageMcpPrompts" | "packageMcpResources"
>

export type ActiveProfilePackage =
  | {
      profileID: string
      builtIn: true
      pkg: ExpertSquadRegistry.LoadedPackage
    }
  | {
      profileID: string
      builtIn: false
      pkg: ExpertSquadRegistry.LoadedPackage
    }

export interface SkillMountProfilePackage {
  profileID: string
  builtIn: boolean
  pkg: Pick<ExpertSquadRegistry.CatalogPackage, "id" | "manifest">
}

export interface CapabilityResolutionContext {
  active: ActiveProfilePackage
  projectID: string | null
  defaultSkills: Skill.Info[]
  defaultSkillsByName: ReadonlyMap<string, Skill.Info>
}

export interface ResolvedPackageCapabilitySet {
  context: CapabilityResolutionContext
  scheduler: ResolvedSchedulerCapability
  workers: ResolvedWorkerCapability[]
  schedulerOnlyWorkers: ResolvedWorkerCapability[]
}
