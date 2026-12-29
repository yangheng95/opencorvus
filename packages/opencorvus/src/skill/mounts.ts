import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { CapabilityRules } from "@/capability/rules"
import { harnessGrantedRefs } from "@/capability/harness-projection"
import { BrowserPreviewToolID, BrowserPreviewCaptureToolID } from "@/tool/browser-preview-tool-ids"
import { toolSwitchAllows } from "@/tool/execution-surface"
import { resolveTurnToolSwitches } from "@/agent/worker-turn-adapter"
import { runtimeOverrideLayers } from "@/agent/runtime-override"
import {
  sessionRuntimeFromNativeAgent,
  sessionRuntimeFromProjectedTemplate,
  type SessionAgentRuntime,
} from "@/agent/session-agent-runtime"
import { HostAgentRegistry } from "@/agent/host-agent-registry"
import { PromptProfile } from "@/agent/prompt-profile"
import { ExpertSquadIDSchema } from "@/expert-squad/id"
import { ExpertSquadVirtualWorkflowsSchema } from "@/expert-squad/protocol-schema"
import { Config } from "@/config/config"
import { SkillReadDiagnostics } from "./read-diagnostics"
import { EffectiveConfig } from "@/config/effective"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { compareCanonicalStrings } from "@/expert-squad/projection-hash"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import z from "zod"
import { DefaultSkillRefSchema, defaultSkillRefFromName } from "./default-skill-ref"
import { Skill } from "./skill"
import { SkillManager } from "./manager"
import { SkillMountAgentIDSchema } from "./mount-config"
import { skillDisabledReason, skillLoaderAvailable } from "./eligibility"
import { taskPackageRevisionForSession } from "@/engine/task-package-projection"
import { Identifier } from "@/id/id"
import { NamedError } from "@opencorvus-ai/util/error"

export namespace SkillMount {
  export const ExplicitSkillProjectionError = NamedError.create(
    "ExplicitSkillProjectionError",
    z.object({ message: z.string(), agentID: z.string(), skillName: z.string(), expertSquadID: z.string() }),
  )
  export const DisabledReason = z.enum([
    "skill_tool_unavailable",
    "permission_denied",
    "platform_incompatible",
    "missing_required_tool",
  ])
  export type DisabledReason = z.infer<typeof DisabledReason>

  export const MountedSkill = z
    .object({
      ref: z.string(),
      source: z.enum(["default", "package"]),
      authorities: z.array(z.enum(["manifest", "operator"])),
      name: z.string(),
      description: z.string(),
      location: z.string(),
      enabled: z.boolean(),
      reason: DisabledReason.optional(),
    })
    .strict()
  export type MountedSkill = z.infer<typeof MountedSkill>

  const ToolPrerequisite = z.strictObject({
    tool_id: z.string(),
    status: z.enum(["available", "not_projected", "permission_denied", "runtime_unavailable"]),
  })
  type ToolPrerequisite = z.infer<typeof ToolPrerequisite>

  export const AgentEntry = z
    .object({
      agent_id: z.string(),
      base_role: z.string(),
      label: z.string(),
      description: z.string().optional(),
      /**
       * `package` agents come from the active manifest. `platform` agents — currently
       * `universal-build` — are dispatchable by the scheduler without being declared by any package,
       * so they never appeared here while still being able to own real mutations.
       */
      capability_owner: z.enum(["package", "platform"]),
      skill_mountable: z.boolean(),
      skill_tool_available: z.boolean(),
      projected_tool_ids: z.array(z.string()),
      stage: z.strictObject({
        dispatch_adapter_id: z.enum(DispatchAdapterContractRegistry.ids),
        tools: z.array(z.strictObject({
          tool_id: z.string(),
          permission_bearing: z.boolean(),
          binding: z.enum(["declared", "bound", "unbound"]),
        })),
      }).optional(),
      browser_visible_report: z.strictObject({
        preview: ToolPrerequisite,
        capture: ToolPrerequisite,
      }).describe("Conditional checks for browser-visible delivery. The renderer starts and captures the preview and the reviewer independently captures it. Other deliverables do not require these tools."),
    })
    .strict()
  export type AgentEntry = z.infer<typeof AgentEntry>

  export const PoolSkill = SkillManager.Installed.safeExtend({
    ref: z.string(),
    projection_source: z.enum(["default", "package"]),
  }).strict()
  export type PoolSkill = z.infer<typeof PoolSkill>

  export const MatrixRelation = z
    .object({
      expert_squad_id: z.string(),
      agent_id: z.string(),
      base_role: z.string(),
      ref: z.string(),
      source: z.enum(["default", "package"]),
      name: z.string(),
      manifest_grant: z.boolean(),
      project_override: z.boolean().nullable(),
      session_override: z.boolean().nullable(),
      effective: z.boolean(),
      enabled: z.boolean().nullable(),
      eligible: z.boolean().describe("Whether this role could use the Skill if granted. An unselected grant has enabled=null."),
      prerequisites: z.array(ToolPrerequisite).describe("Skill loader and required tools in this role's projection and runtime configuration."),
      reason: DisabledReason.optional(),
    })
    .strict()
  export type MatrixRelation = z.infer<typeof MatrixRelation>

  export const MatrixRow = z
    .object({
      agent_id: z.string(),
      base_role: z.string(),
      grants: z.array(MatrixRelation),
    })
    .strict()
  export type MatrixRow = z.infer<typeof MatrixRow>

  export const MatrixQuery = z.strictObject({
    sessionID: Identifier.schema("session").optional(),
    expertSquadID: ExpertSquadIDSchema.optional(),
    refresh: z
      .literal("true")
      .optional()
      .transform((value) => value === "true"),
  })
  export type MatrixQuery = z.infer<typeof MatrixQuery>

  export const Matrix = z
    .object({
      scope: z.enum(["project", "session"]),
      active_profile: z.string(),
      projection_hash: z.string(),
      projected_tool_ids: z.array(z.string()),
      projected_agents: z.array(z.string()),
      disabled_default_mcp_servers: z.array(z.string()).min(1).optional(),
      virtual_workflows: ExpertSquadVirtualWorkflowsSchema,
      selector_skill_names: z.array(z.string()),
      production_skill_names: z.array(z.string()),
      projected_skill_names: z.array(z.string()),
      skills: z.array(PoolSkill),
      agents: z.array(AgentEntry),
      matrix: z.array(MatrixRow),
      unmounted_count: z.number().int().nonnegative(),
    })
    .strict()
  export type Matrix = z.infer<typeof Matrix>

  const MutationFields = {
    expertSquadID: ExpertSquadIDSchema,
    agentID: SkillMountAgentIDSchema,
    defaultSkillRef: DefaultSkillRefSchema,
    override: z.boolean().nullable(),
  }

  export const SetOverrideInput = z.discriminatedUnion("scope", [
    z.object({ scope: z.literal("project"), ...MutationFields }).strict(),
    z.object({ scope: z.literal("session"), sessionID: z.string().min(1), ...MutationFields }).strict(),
  ])

  export const BatchMountInput = z
    .object({
      expertSquadID: ExpertSquadIDSchema.optional(),
      defaultSkillRef: DefaultSkillRefSchema,
      override: z.boolean().nullable(),
    })
    .strict()
    .meta({ ref: "SkillBatchMountInput" })
  export type BatchMountInput = z.infer<typeof BatchMountInput>

  export type ResolvedSkill = MountedSkill & {
    skill: Skill.Info
  }

  export type ResolvedAgentSkillSurface = {
    family: "production"
    tool_id: "skill"
    agent: string
    base_role: string
    scope: "project" | "session"
    tool_available: boolean
    unmounted_pool_count: number
    active_profile: string
    projection_hash: string
    projected_tool_ids: string[]
    projected_agents: string[]
    selector_skill_names: string[]
    production_skill_names: string[]
    projected_skill_names: string[]
    skills: ResolvedSkill[]
  }

  type ProjectedAgent = PromptProfileResolver.ResolvedProjectedAgent
  type ProjectedScheduler = PromptProfileResolver.ResolvedProjectedScheduler
  type ProjectedSkillOwner = ProjectedAgent | ProjectedScheduler
  type RuntimeProjectedSkillOwnerIdentity = ProjectedSkillOwner["identity"] & { expertSquadID: string }

  function exactProjectedOwner(
    projection: PromptProfileResolver.ResolvedSkillProjection,
    agentID: string,
  ): ProjectedSkillOwner {
    if (agentID === "orchestrator") return projection.projectedScheduler
    const projected = [...projection.schedulerOnlyAgents, ...projection.projectedAgents].find(
      (candidate) => candidate.identity.agentID === agentID,
    )
    if (!projected) {
      throw new Error(
        `Active expert squad ${projection.expertSquadID} does not project skill owner ${JSON.stringify(agentID)}.`,
      )
    }
    return projected
  }

  function booleanLeaf(root: unknown, keys: readonly string[]): boolean | undefined {
    let current = root
    for (const key of keys) {
      if (!current || typeof current !== "object" || Array.isArray(current)) return undefined
      current = (current as Record<string, unknown>)[key]
    }
    return typeof current === "boolean" ? current : undefined
  }

  function recordNode(root: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
    let current = root
    for (const key of keys) {
      if (!current || typeof current !== "object" || Array.isArray(current)) return undefined
      current = (current as Record<string, unknown>)[key]
    }
    return current && typeof current === "object" && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : undefined
  }

  function grantMapForAgent(
    projection: PromptProfileResolver.ResolvedSkillProjection,
    agentID: string,
  ): Map<string, PromptProfileResolver.ProductionSkillGrant> {
    const grants = new Map<string, PromptProfileResolver.ProductionSkillGrant>()
    for (const grant of projection.productionSkills) {
      if (!grant.agentIDs.includes(agentID)) continue
      if (grants.has(grant.ref)) {
        throw new Error(
          `Active expert squad ${projection.expertSquadID} agent ${agentID} has duplicate effective skill ref ${grant.ref}.`,
        )
      }
      grants.set(grant.ref, grant)
    }
    return grants
  }

  export function agentCanUseSkillTool(input: {
    runtime: SessionAgentRuntime
    projectedToolIDs: ReadonlySet<string>
    availableToolNames?: ReadonlySet<string>
  }): boolean {
    return skillLoaderAvailable({
      runtime: input.runtime,
      toolID: "skill",
      allowedToolIDs: input.projectedToolIDs,
      availableToolNames: input.availableToolNames,
    })
  }

  export async function resolve(input: {
    identity: RuntimeProjectedSkillOwnerIdentity
    runtime: SessionAgentRuntime
    scope: "project" | "session"
    projectDirectory: string
    skillProjection: PromptProfileResolver.ResolvedSkillProjection
    availableToolNames?: Iterable<string>
    explicitSkillNames?: Iterable<string>
    activeSkillNames?: Iterable<string>
    skillPolicy?: Config.Info["skill_policy"]
  }): Promise<ResolvedAgentSkillSurface> {
    if (input.identity.expertSquadID !== input.skillProjection.expertSquadID) {
      throw new Error(
        `Runtime skill owner ${input.identity.agentID} belongs to expert squad ${input.identity.expertSquadID}, not active projection ${input.skillProjection.expertSquadID}.`,
      )
    }
    if (!input.projectDirectory.trim()) throw new Error("Skill resolution requires an explicit project directory.")
    const projected = exactProjectedOwner(input.skillProjection, input.identity.agentID)
    if (
      projected.identity.baseRole !== input.identity.baseRole ||
      projected.identity.sessionKind !== input.identity.sessionKind ||
      projected.identity.projectionHash !== input.identity.projectionHash
    ) {
      throw new Error(
        `Projected skill owner ${input.identity.agentID} runtime identity does not match the active resolved projection.`,
      )
    }
    if (
      "dispatchAdapterID" in projected.identity &&
      (!("dispatchAdapterID" in input.identity) ||
        projected.identity.dispatchAdapterID !== input.identity.dispatchAdapterID)
    ) {
      throw new Error(
        `Projected skill owner ${input.identity.agentID} runtime dispatch adapter does not match the active resolved projection.`,
      )
    }
    const projectedToolIDs = new Set(projected.projectedToolIDs)
    const availableToolNames = input.availableToolNames ? new Set(input.availableToolNames) : undefined
    const toolAvailable = agentCanUseSkillTool({
      runtime: input.runtime,
      projectedToolIDs,
      availableToolNames,
    })
    const grants = grantMapForAgent(input.skillProjection, input.identity.agentID)
    const explicitSkillNames = new Set(input.explicitSkillNames ?? [])
    const grantedSkillNames = new Set([...grants.values()].map((grant) => grant.skill.name))
    for (const skillName of explicitSkillNames) {
      if (grantedSkillNames.has(skillName)) continue
      throw new ExplicitSkillProjectionError({
        message: `Task agent ${input.identity.agentID} explicitly references unprojected Skill ${skillName} in Expert Squad ${input.skillProjection.expertSquadID}.`,
        agentID: input.identity.agentID,
        skillName,
        expertSquadID: input.skillProjection.expertSquadID,
      })
    }
    const activeSkillNames = input.activeSkillNames
      ? new Set([...input.activeSkillNames, ...explicitSkillNames])
      : explicitSkillNames.size > 0
        ? explicitSkillNames
        : undefined
    const skillPolicy = input.skillPolicy ?? (await Config.getGlobal()).skill_policy
    const skills = [...grants.values()]
      .filter((grant) => !activeSkillNames || activeSkillNames.has(grant.skill.name))
      .sort((left, right) => compareCanonicalStrings(left.ref, right.ref))
      .map((grant) => {
        const reason = skillDisabledReason({
          skill: grant.skill,
          runtime: input.runtime,
          allowedToolIDs: projectedToolIDs,
          toolAvailable,
          availableToolNames,
          skillPolicy,
        })
        return {
          ref: grant.ref,
          source: grant.source,
          authorities: [grant.authority],
          name: grant.skill.name,
          description: grant.skill.description,
          location: grant.skill.location,
          enabled: reason === undefined,
          ...(reason ? { reason } : {}),
          skill: grant.skill,
        } satisfies ResolvedSkill
      })
    const grantedDefaultRefs = new Set(
      [...grants.values()].filter((grant) => grant.source === "default").map((grant) => grant.ref),
    )

    return {
      family: "production",
      tool_id: "skill",
      agent: input.identity.agentID,
      base_role: projected.identity.baseRole,
      scope: input.scope,
      tool_available: toolAvailable,
      unmounted_pool_count: input.skillProjection.skillInventory.filter(
        (skill) => !grantedDefaultRefs.has(defaultSkillRefFromName(skill.name)),
      ).length,
      active_profile: input.skillProjection.expertSquadID,
      projection_hash: input.skillProjection.projectionHash,
      projected_tool_ids: [...projected.projectedToolIDs],
      projected_agents: [...input.skillProjection.projectedAgentIDs],
      selector_skill_names: [...input.skillProjection.selectorSkillNames],
      production_skill_names: [...input.skillProjection.productionSkillNames],
      projected_skill_names: [...input.skillProjection.projectedSkillNames],
      skills,
    }
  }

  function poolSkill(skill: Skill.Info, ref: string, projectionSource: "default" | "package"): PoolSkill {
    const candidate = skill as Skill.Info & Partial<z.infer<typeof SkillManager.Installed>>
    return PoolSkill.parse({
      ...skill,
      ref,
      projection_source: projectionSource,
      dir: candidate.dir,
      source_type: candidate.source_type ?? (skill.builtin ? "builtin" : "unknown"),
      source: candidate.source,
      trust: candidate.trust ?? (skill.builtin ? "builtin" : "local"),
      risk:
        candidate.risk ??
        (skill.bundle
          ? Skill.bundleRisk(skill.bundle)
          : {
              level: "low",
              has_scripts: false,
              has_agents: false,
              has_references: false,
              has_templates: false,
            }),
      recommended_policy: candidate.recommended_policy ?? "deny",
      policy: candidate.policy ?? "deny",
      managed: candidate.managed ?? false,
      writable: candidate.writable ?? false,
    })
  }

  function relationsForAgent(input: {
    projection: PromptProfileResolver.ResolvedSkillProjection
    projected: ProjectedSkillOwner
    runtime: SessionAgentRuntime
    projectConfig: Config.Info
    sessionOverlay?: Config.Overlay
    effectiveConfig: Config.Info
    projectedToolIDs: ReadonlySet<string>
    availableToolNames: ReadonlySet<string>
    prerequisite: (toolID: string) => ToolPrerequisite
    toolAvailable: boolean
  }): MatrixRelation[] {
    const { projection, projected } = input
    const agentID = projected.identity.agentID
    const effectiveGrants = grantMapForAgent(projection, agentID)
    const manifestRefs = new Set(
      projection.productionSkills
        .filter((grant) => grant.authority === "manifest" && grant.agentIDs.includes(agentID))
        .map((grant) => grant.ref),
    )
    const refs = new Set(projection.skillInventory.map((skill) => defaultSkillRefFromName(skill.name)))
    for (const ref of effectiveGrants.keys()) refs.add(ref)
    const projectAgentOverrides = input.projectConfig.skill_mounts?.[projection.expertSquadID]?.[agentID]
    for (const ref of Object.keys(projectAgentOverrides ?? {})) refs.add(ref)
    const sessionAgentOverrides = recordNode(input.sessionOverlay?.skill_mounts, [projection.expertSquadID, agentID])
    for (const ref of Object.keys(sessionAgentOverrides ?? {})) refs.add(ref)
    const inventoryByRef = new Map(
      projection.skillInventory.map((skill) => [defaultSkillRefFromName(skill.name), skill]),
    )
    return [...refs].sort(compareCanonicalStrings).map((ref) => {
      const grant = effectiveGrants.get(ref)
      const skill = grant?.skill ?? inventoryByRef.get(ref)
      if (!skill) {
        throw new Error(`Active expert squad ${projection.expertSquadID} relation ${ref} has no resolved skill.`)
      }
      const projectOverride = booleanLeaf(input.projectConfig.skill_mounts, [projection.expertSquadID, agentID, ref])
      const sessionOverride = booleanLeaf(input.sessionOverlay?.skill_mounts, [projection.expertSquadID, agentID, ref])
      const effectiveOverride = booleanLeaf(input.effectiveConfig.skill_mounts, [
        projection.expertSquadID,
        agentID,
        ref,
      ])
      const manifestGrant = manifestRefs.has(ref)
      const effective = manifestGrant || effectiveOverride === true
      if (effective !== Boolean(grant)) {
        throw new Error(
          `Active expert squad ${projection.expertSquadID} agent ${agentID} relation ${ref} disagrees with its resolved production grant.`,
        )
      }
      const reason = skillDisabledReason({
        skill,
        runtime: input.runtime,
        allowedToolIDs: input.projectedToolIDs,
        toolAvailable: input.toolAvailable,
        availableToolNames: input.availableToolNames,
        skillPolicy: input.effectiveConfig.skill_policy,
      })
      return {
        expert_squad_id: projection.expertSquadID,
        agent_id: agentID,
        base_role: projected.identity.baseRole,
        ref,
        source: grant?.source ?? "default",
        name: skill.name,
        manifest_grant: manifestGrant,
        project_override: projectOverride ?? null,
        session_override: sessionOverride ?? null,
        effective,
        enabled: effective ? reason === undefined : null,
        eligible: reason === undefined,
        prerequisites: [...new Set(["skill", ...skill.required_tools])].map(input.prerequisite),
        ...(reason ? { reason } : {}),
      }
    })
  }

  export async function matrix(input?: {
    sessionID?: string
    refresh?: boolean
    expertSquadID?: string
  }): Promise<Matrix> {
    if (input?.refresh) {
      await SkillManager.refreshDiscoveryState()
      const { ExpertSquadRegistry } = await import("@/expert-squad/registry")
      await ExpertSquadRegistry.clearInventoryProjections()
    }
    const catalog = await SkillReadDiagnostics.phase("matrix.config", () => EffectiveConfig.catalog(input?.sessionID))
    return projectMatrix(catalog, input)
  }

  async function projectMatrix(
    catalog: Omit<Awaited<ReturnType<typeof EffectiveConfig.catalog>>, "owner">,
    input?: { sessionID?: string; expertSquadID?: string },
  ): Promise<Matrix> {
    const { effectiveConfig, projectConfig, projectDirectory, sessionOverlay } = catalog
    const scope = input?.sessionID ? "session" : "project"
    const packageRevision = input?.sessionID ? taskPackageRevisionForSession(input.sessionID) : undefined
    const activeExpertSquadID = packageRevision?.id ?? PromptProfile.activeID(effectiveConfig)
    if (input?.sessionID && input.expertSquadID && input.expertSquadID !== activeExpertSquadID) {
      throw new PromptProfileResolver.SkillMountReferenceError({
        expertSquadID: input.expertSquadID,
        activeExpertSquadID,
        reason: "session_squad_mismatch",
        message: `Session skill mount matrix targets expert squad ${input.expertSquadID}, but the session is active on ${activeExpertSquadID}.`,
      })
    }
    const projectionExpertSquadID = input?.expertSquadID ?? activeExpertSquadID
    const projectionConfig: Config.Info =
      projectionExpertSquadID === activeExpertSquadID
        ? effectiveConfig
        : { ...effectiveConfig, prompt_profile: { active: projectionExpertSquadID } }
    const installed = await SkillReadDiagnostics.phase("matrix.inventory", () => SkillManager.installed())
    const projection = await SkillReadDiagnostics.phase("matrix.projection", () =>
      PromptProfileResolver.resolveSkillProjection({
        projectDirectory,
        config: projectionConfig,
        defaultSkills: installed,
        packageRevision,
      }),
    )
    const rows: MatrixRow[] = []
    const agents: AgentEntry[] = []
    const scheduler = projection.projectedScheduler
    const schedulerRuntime = sessionRuntimeFromNativeAgent(
      await SkillReadDiagnostics.phase("matrix.registry", () =>
        HostAgentRegistry.get("orchestrator", { config: projectionConfig }),
      ),
    )
    const { builtInToolProviderState } = await import("@/tool/global-tools")
    const session = input?.sessionID ? await Session.get(input.sessionID) : undefined
    const installedContract = session
      ? (await import("@/session/runtime-contract")).SessionRuntimeContractStore.get(session.id)
      : undefined
    return SkillReadDiagnostics.phase("matrix.assembly", () => {
      function addRole(projected: ProjectedSkillOwner, role: SessionAgentRuntime, mountable: boolean) {
        const { identity } = projected
        // Never attribute one occurrence's private factories or switches to
        // another role, even when two workers share the same base template.
        const contract =
          installedContract?.identity.expertSquadID === projection.expertSquadID &&
          installedContract.identity.agentID === identity.agentID &&
          installedContract.identity.projectionHash === identity.projectionHash
            ? installedContract
            : undefined
        const execution = contract && "runtime" in contract ? contract.runtime : role
        const runtime = { ...execution, permission: CapabilityRules.merge(execution.permission, session?.permission) }
        const projectedToolIDs = new Set(projected.projectedToolIDs)
        const switches = contract && resolveTurnToolSwitches({
          sessionID: contract.identity.sessionID, runtimeContract: contract, fallbackSwitches: undefined,
        })
        const grants = contract && new Set(harnessGrantedRefs(contract.harnessGrants, "execute")
          .filter(ref => ref.kind === "tool" || ref.kind === "mcp_tool").map(ref => ref.local_ref))
        const availableToolNames = new Set(projected.projectedToolIDs.filter(id =>
          (!grants || grants.has(id)) && toolSwitchAllows(id, switches) &&
          builtInToolProviderState(id, projectionConfig) !== "unavailable"))
        const denied = CapabilityRules.disabled(projected.projectedToolIDs, runtime.permission)
        const prerequisite = (tool_id: string): ToolPrerequisite => ({
          tool_id,
          status: !projectedToolIDs.has(tool_id) ? "not_projected"
            : denied.has(tool_id) ? "permission_denied"
            : availableToolNames.has(tool_id) ? "available" : "runtime_unavailable",
        })
        const toolAvailable = agentCanUseSkillTool({ runtime, projectedToolIDs, availableToolNames })
        agents.push({
          agent_id: identity.agentID,
          base_role: identity.baseRole,
          label: projected.label,
          ...(projected.description ? { description: projected.description } : {}),
          capability_owner: "capabilityOwner" in projected ? projected.capabilityOwner : "package",
          skill_mountable: mountable,
          skill_tool_available: toolAvailable,
          projected_tool_ids: [...projected.projectedToolIDs],
          ...("dispatchAdapterID" in identity ? {
            stage: DispatchAdapterContractRegistry.stageDiagnostics(identity.dispatchAdapterID, contract?.resources.tools),
          } : {}),
          browser_visible_report: {
            preview: prerequisite(BrowserPreviewToolID),
            capture: prerequisite(BrowserPreviewCaptureToolID),
          },
        })
        rows.push({
          agent_id: identity.agentID,
          base_role: identity.baseRole,
          grants: relationsForAgent({
            projection, projected, runtime, projectConfig, sessionOverlay, effectiveConfig,
            projectedToolIDs, toolAvailable, availableToolNames, prerequisite,
          }),
        })
      }
      addRole(scheduler, schedulerRuntime, true)
      // Scheduler-only agents first: `PromptProfileResolver` already resolves their production Skill
      // grants and `resolve()` already serves their turn surface, but omitting them here meant an
      // operator could not mount a Skill onto the one worker an Advanced Task most often dispatches
      // directly, and any audit reading this matrix silently reported full coverage without them.
      for (const projected of [...projection.schedulerOnlyAgents, ...projection.projectedAgents]) {
        const template = RuntimeTemplateRegistry.get(projected.identity.baseRole)
        const overrides = runtimeOverrideLayers(effectiveConfig, {
          expertSquadID: projection.expertSquadID,
          agentID: projected.identity.agentID,
          baseRole: projected.identity.baseRole,
        })
        const runtime = sessionRuntimeFromProjectedTemplate({
          template,
          templateOverride: overrides.template,
          projectedAgentOverride: overrides.projectedAgent,
        })
        addRole(projected, runtime, template.skillMountable)
      }
      const poolByRef = new Map<string, PoolSkill>()
      for (const skill of installed) {
        const ref = defaultSkillRefFromName(skill.name)
        poolByRef.set(ref, poolSkill(skill, ref, "default"))
      }
      for (const grant of projection.productionSkills) {
        if (grant.source !== "package" || poolByRef.has(grant.ref)) continue
        poolByRef.set(grant.ref, poolSkill(grant.skill, grant.ref, "package"))
      }
      const skills = [...poolByRef.values()].sort((left, right) => compareCanonicalStrings(left.ref, right.ref))
      const effectiveRefs = new Set(
        rows.flatMap((row) => row.grants.filter((grant) => grant.effective).map((grant) => grant.ref)),
      )
      return Matrix.parse({
        scope,
        active_profile: projection.expertSquadID,
        projection_hash: projection.projectionHash,
        projected_tool_ids: projection.projectedToolIDs,
        projected_agents: projection.projectedAgentIDs,
        ...(projection.disabledDefaultMcpServers.length > 0
          ? { disabled_default_mcp_servers: projection.disabledDefaultMcpServers }
          : {}),
        virtual_workflows: projection.projectedScheduler.virtualWorkflows,
        selector_skill_names: projection.selectorSkillNames,
        production_skill_names: projection.productionSkillNames,
        projected_skill_names: projection.projectedSkillNames,
        skills,
        agents,
        matrix: rows,
        unmounted_count: skills.filter(
          (skill) => skill.projection_source === "default" && !effectiveRefs.has(skill.ref),
        ).length,
      })
    })
  }

  function assertOverrideTarget(
    candidate: Matrix,
    input: z.infer<typeof SetOverrideInput>,
    options?: { allowUninstalledClear?: boolean },
  ): void {
    const agent = candidate.agents.find((entry) => entry.agent_id === input.agentID)
    if (!agent) {
      throw new SkillManager.SelectionError({
        name: input.defaultSkillRef,
        reason: "not_writable",
        message: `Skill mount agent ${input.agentID} is not projected by expert squad ${input.expertSquadID}.`,
      })
    }
    if (!agent.skill_mountable) {
      throw new SkillManager.SelectionError({
        name: input.defaultSkillRef,
        reason: "not_writable",
        message: `Agent ${input.agentID} does not allow operator Skill mounts.`,
      })
    }
    if (
      !options?.allowUninstalledClear &&
      !candidate.skills.some((skill) => skill.ref === input.defaultSkillRef && skill.projection_source === "default")
    ) {
      throw new SkillManager.SelectionError({
        name: input.defaultSkillRef,
        reason: "not_installed",
        message: `Default Skill ${input.defaultSkillRef} is not installed in this project.`,
      })
    }
  }

  export async function setOverride(raw: z.input<typeof SetOverrideInput>): Promise<Matrix> {
    const input = SetOverrideInput.parse(raw)
    const patch = {
      skill_mounts: {
        [input.expertSquadID]: {
          [input.agentID]: {
            [input.defaultSkillRef]: input.override,
          },
        },
      },
    }
    let validated!: Matrix
    let hadExistingOverride = false
    const validate = async (projectConfig: Config.Info, effectiveConfig = projectConfig, sessionOverlay?: Config.Overlay) => {
      const active = PromptProfile.activeID(effectiveConfig)
      if (input.scope === "session" && input.expertSquadID !== active) {
        throw new SkillManager.SelectionError({
          name: input.defaultSkillRef,
          reason: "not_writable",
          message: `Skill mount mutation targets expert squad ${input.expertSquadID}, but scope session is active on ${active}.`,
        })
      }
      validated = await projectMatrix(
        { projectConfig, effectiveConfig, sessionOverlay, projectDirectory: Instance.project.worktree },
        input,
      )
      assertOverrideTarget(validated, input, {
        allowUninstalledClear: input.override === null && hadExistingOverride,
      })
    }
    if (input.scope === "project") {
      const currentProjectPatch = await Config.getProject()
      hadExistingOverride =
        booleanLeaf(currentProjectPatch.skill_mounts, [input.expertSquadID, input.agentID, input.defaultSkillRef]) !== undefined
      await Config.updateProjectPatch(patch, validate)
    } else {
      await Instance.provide({
        directory: await EffectiveConfig.capabilityProjectDirectory({ sessionID: input.sessionID }),
        fn: async () => {
          const currentCatalog = await EffectiveConfig.catalog(input.sessionID)
          hadExistingOverride =
            booleanLeaf(currentCatalog.sessionOverlay?.skill_mounts, [input.expertSquadID, input.agentID, input.defaultSkillRef]) !== undefined
          await Session.mergeConfigOverlayInProject(
            { sessionID: input.sessionID, projectID: Instance.project.id, patch: Config.Overlay.parse(patch) },
            validate,
          )
        },
      })
    }
    return validated
  }

  export async function mountDefaultSkillToSquad(raw: z.input<typeof BatchMountInput>): Promise<Matrix> {
    const input = BatchMountInput.parse(raw)
    if (input.override === null) {
      const currentProjectPatch = await Config.getProject()
      const currentCatalog = await EffectiveConfig.catalog()
      const targetSquadID = input.expertSquadID ?? PromptProfile.activeID(currentCatalog.effectiveConfig)
      const squadMounts = currentProjectPatch.skill_mounts?.[targetSquadID] ?? {}
      const agentPatches: Record<string, Record<string, boolean | null>> = {}
      for (const [agentID, mounts] of Object.entries(squadMounts)) {
        if (mounts && input.defaultSkillRef in mounts) {
          agentPatches[agentID] = { [input.defaultSkillRef]: null }
        }
      }
      if (Object.keys(agentPatches).length === 0) {
        return matrix({ expertSquadID: targetSquadID })
      }
      let validated!: Matrix
      await Config.updateProjectPatch(
        { skill_mounts: { [targetSquadID]: agentPatches } },
        async (projectConfig, effectiveConfig = projectConfig) => {
          validated = await projectMatrix(
            { projectConfig, effectiveConfig, sessionOverlay: undefined, projectDirectory: Instance.project.worktree },
            { expertSquadID: targetSquadID },
          )
        },
      )
      return validated
    }
    const current = await matrix({ expertSquadID: input.expertSquadID })
    const targetSquadID = input.expertSquadID ?? current.active_profile
    const targetSkill = current.skills.find(
      (skill) => skill.ref === input.defaultSkillRef && skill.projection_source === "default",
    )
    if (!targetSkill) {
      throw new SkillManager.SelectionError({
        name: input.defaultSkillRef,
        reason: "not_installed",
        message: `Default Skill ${input.defaultSkillRef} is not installed in this project.`,
      })
    }
    const eligibleAgents = current.agents.filter((agent) => {
      if (!agent.skill_mountable) return false
      if (input.override !== true) return true
      if (!agent.skill_tool_available) return false
      const toolSet = new Set(agent.projected_tool_ids)
      return targetSkill.required_tools.every((toolID) => toolSet.has(toolID))
    })
    if (eligibleAgents.length === 0) {
      return current
    }
    const agentPatches: Record<string, Record<string, boolean | null>> = {}
    for (const agent of eligibleAgents) {
      agentPatches[agent.agent_id] = { [input.defaultSkillRef]: input.override }
    }
    const patch = {
      skill_mounts: {
        [targetSquadID]: agentPatches,
      },
    }
    let validated!: Matrix
    await Config.updateProjectPatch(patch, async (projectConfig, effectiveConfig = projectConfig) => {
      validated = await projectMatrix(
        { projectConfig, effectiveConfig, sessionOverlay: undefined, projectDirectory: Instance.project.worktree },
        { expertSquadID: targetSquadID },
      )
    })
    return validated
  }
}
