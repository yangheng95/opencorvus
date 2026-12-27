import { AgentRoleContract } from "@/agent/role-contract"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { ProjectedWorkerIdentitySchema } from "@/agent/projected-worker-identity"
import { ProjectedSchedulerIdentitySchema } from "@/agent/projected-scheduler-identity"
import { UNIVERSAL_BUILD_AGENT_ID } from "@/agent/universal-build"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { ProjectionHashDomain, canonicalProjectionHash, compareCanonicalStrings } from "../projection-hash"
import { ExpertSquadRegistry } from "../registry"
import { materializeExpertSquadCapabilities } from "../capability-grants"
import { runtimeOverrideLayers } from "@/agent/runtime-override"
import { sessionRuntimeFromProjectedTemplate } from "@/agent/session-agent-runtime"
import { configuredProjectedWorkerModelRef } from "@/agent/model"
import {
  type CapabilityResolutionContext,
  type ConfigLike,
  type CapabilityProjectionPurpose,
  type ResolvedSchedulerCapability,
  type SchedulerCapabilityInput,
  type ResolvedPackageRevision,
  type ResolvedWorkerCapability,
  type WorkerCapabilityInput,
  type ResolvedPackageCapabilitySet,
} from "./contract"
import {
  expandedSchedulerBuiltInToolIDs,
  resolvedProviderRefs,
  assertProjectableSchedulerDefaultHostTools,
  assertDefaultToolsDoNotRepeatBuiltIns,
  resolvedPackageTools,
  resolveDefaultMcpProjection,
  resolvedPackageMcpRefs,
  effectivePackageMcpRefs,
  workerProjectionForAgentID,
  expandedWorkerBuiltInToolIDs,
  assertProjectableDefaultHostTools,
} from "./projection"
import {
  defaultToolProviderName,
  packageMcpToolProviderName,
  packageMcpPromptProviderName,
  packageMcpResourceProviderName,
  capabilityProjectionPayload,
} from "./digest"
import { effectiveProductionSkillGrants } from "./skills"
import { freezeResolvedProjection, resolvedPackageRevision, capabilityResolutionContext } from "./package"

async function resolveSchedulerCapabilityForContext(
  context: CapabilityResolutionContext,
  config: ConfigLike,
  purpose: CapabilityProjectionPurpose,
): Promise<ResolvedSchedulerCapability> {
  const active = context.active
  const scheduler = active.pkg.manifest.capability_projection.scheduler
  const schedulerContract = AgentRoleContract.get("orchestrator")
  if (schedulerContract.sessionKind === null) {
    throw new Error("orchestrator role contract requires a session kind")
  }
  const grants = materializeExpertSquadCapabilities({
    manifest: active.pkg.manifest,
    projection: scheduler,
    runtime: { kind: "scheduler" },
    context: "capability_projection.scheduler",
  })
  const builtInToolIDs = expandedSchedulerBuiltInToolIDs(grants)
  const defaultTools = resolvedProviderRefs(
    grants.defaultToolRefs,
    defaultToolProviderName,
    "capability_projection.scheduler.capability_refs",
  )
  assertProjectableSchedulerDefaultHostTools(defaultTools, "capability_projection.scheduler")
  assertDefaultToolsDoNotRepeatBuiltIns(builtInToolIDs, defaultTools, "capability_projection.scheduler")
  const packageTools = resolvedPackageTools(active, active.builtIn ? [] : grants.packageToolRefs)
  const defaultMcp = resolveDefaultMcpProjection(
    config,
    grants,
    "capability_projection.scheduler.capability_refs",
    purpose,
  )
  const { defaultMcpTools, defaultMcpPrompts, defaultMcpResources, defaultMcpServers } = defaultMcp
  const globalMcpTimeout = config.experimental?.mcp_timeout
  const packageMcpTools = resolvedPackageMcpRefs(
    active,
    effectivePackageMcpRefs({
      active,
      grants,
      kind: "tool",
      context: "capability_projection.scheduler",
    }),
    "tool",
    packageMcpToolProviderName,
    "capability_projection.scheduler.capability_refs",
  )
  const packageMcpPrompts = resolvedPackageMcpRefs(
    active,
    effectivePackageMcpRefs({
      active,
      grants,
      kind: "prompt",
      context: "capability_projection.scheduler",
    }),
    "prompt",
    packageMcpPromptProviderName,
    "capability_projection.scheduler.capability_refs",
  )
  const packageMcpResources = resolvedPackageMcpRefs(
    active,
    effectivePackageMcpRefs({
      active,
      grants,
      kind: "resource",
      context: "capability_projection.scheduler",
    }),
    "resource",
    packageMcpResourceProviderName,
    "capability_projection.scheduler.capability_refs",
  )
  const productionSkills = effectiveProductionSkillGrants(context, grants, "orchestrator", config)
  const promptOverlay = active.pkg.promptProfile.agents.orchestrator
  const readmeContent = active.pkg.readmeContent
  const projectionHash = canonicalProjectionHash(
    ProjectionHashDomain.scheduler,
    capabilityProjectionPayload({
      expertSquadID: active.pkg.id,
      agentID: "orchestrator",
      baseRole: "orchestrator",
      sessionKind: schedulerContract.sessionKind,
      dispatchAdapterID: null,
      runtimeTemplateABIVersion: null,
      dispatchAdapterABIVersion: null,
      corePromptSeed: undefined,
      label: active.pkg.promptProfile.label,
      description: active.pkg.promptProfile.description ?? null,
      promptOverlay,
      readmeContent,
      builtInToolIDs,
      defaultTools,
      packageTools,
      defaultMcpTools,
      defaultMcpPrompts,
      defaultMcpResources,
      defaultMcpServers,
      packageMcpTools,
      packageMcpPrompts,
      packageMcpResources,
      productionSkills,
      globalMcpTimeout,
      virtualWorkflows: active.pkg.manifest.capability_projection.virtual_workflows ?? {},
    }),
  )
  const identity = ProjectedSchedulerIdentitySchema.parse({
    agentID: "orchestrator",
    baseRole: "orchestrator",
    sessionKind: schedulerContract.sessionKind,
    projectionHash,
  })
  return freezeResolvedProjection<ResolvedSchedulerCapability>({
    expertSquadID: active.pkg.id,
    packageRevision: resolvedPackageRevision(context),
    identity,
    builtIn: active.builtIn,
    projectionHash,
    scheduler,
    grants,
    virtualWorkflows: active.pkg.manifest.capability_projection.virtual_workflows ?? {},
    builtInToolIDs,
    defaultTools,
    packageTools,
    ...defaultMcp,
    globalMcpTimeout,
    packageMcpTools,
    packageMcpPrompts,
    packageMcpResources,
    productionSkills,
    readmeContent,
    ...(promptOverlay ? { promptOverlay } : {}),
    includeMcpTools: false,
  })
}

export async function resolveSchedulerCapability(
  input: SchedulerCapabilityInput,
): Promise<ResolvedSchedulerCapability> {
  const context = await capabilityResolutionContext(input)
  return resolveSchedulerCapabilityForContext(context, input.config, "execution")
}

/** Resolve and materialize the exact immutable package revision selected by
 * the effective active profile. Callers cannot provide scope, path, version,
 * or digest; Registry and the effective catalog remain the only authority. */
export async function resolveActivePackageRevision(
  input: Omit<SchedulerCapabilityInput, "packageRevision">,
): Promise<ResolvedPackageRevision> {
  return resolvedPackageRevision(await capabilityResolutionContext(input))
}

/** Resolve an exact already-materialized external revision without changing
 * the installed catalog. The active package supplies only the immutable
 * logical identity and installation scope; the requested digest supplies
 * the complete runtime bytes and version. */
export async function resolveExternalPackageRevisionSnapshot(input: {
  activeRevision: ResolvedPackageRevision
  expectedPackageDigest: string
}): Promise<ResolvedPackageRevision> {
  if (input.activeRevision.scope === "built_in") {
    throw new Error(`Built-in expert squad ${input.activeRevision.id} cannot bind an unpublished revision`)
  }
  const loaded = await ExpertSquadRegistry.loadPackageRevisionSnapshot(input.expectedPackageDigest)
  if (loaded.id !== input.activeRevision.id || loaded.namespace !== input.activeRevision.namespace) {
    throw new ExpertSquadRegistry.ExternalExpertSquadPackageRevisionUnavailableError({
      reason: "identity_mismatch",
      expectedPackageDigest: input.expectedPackageDigest,
      message:
        `Expert squad revision ${input.expectedPackageDigest} has identity ${loaded.namespace}/${loaded.id}, ` +
        `expected ${input.activeRevision.namespace}/${input.activeRevision.id}`,
    })
  }
  return {
    scope: input.activeRevision.scope,
    projectID: input.activeRevision.projectID,
    namespace: loaded.namespace,
    id: loaded.id,
    version: loaded.version,
    packageDigest: loaded.packageDigest,
  }
}

async function resolveWorkerCapabilityForContext(input: {
  context: CapabilityResolutionContext
  config: ConfigLike
  agentID: string
  purpose: CapabilityProjectionPurpose
}): Promise<ResolvedWorkerCapability> {
  const active = input.context.active
  const projectionEntry = workerProjectionForAgentID(active, input.agentID)
  if (!projectionEntry) {
    throw new Error(
      `Active expert squad ${JSON.stringify(active.profileID)} does not define a projection for agent ${input.agentID}`,
    )
  }
  const { agentID, baseRole, projection } = projectionEntry
  const capabilityOwner = agentID === UNIVERSAL_BUILD_AGENT_ID ? "platform" : "package"
  const template = RuntimeTemplateRegistry.get(baseRole)
  const adapter = DispatchAdapterContractRegistry.get(template.dispatchAdapterID)
  const runtimeOverrides = runtimeOverrideLayers(input.config, {
    expertSquadID: active.pkg.id,
    agentID,
    baseRole,
    capabilityOwner,
  })
  const runtime = sessionRuntimeFromProjectedTemplate({
    template,
    templateOverride: runtimeOverrides.template,
    projectedAgentOverride: runtimeOverrides.projectedAgent,
    model: configuredProjectedWorkerModelRef(input.config, {
      expertSquadID: active.pkg.id,
      agentID,
      baseRole,
      capabilityOwner,
    }),
  })
  const context =
    capabilityOwner === "platform"
      ? `platform.scheduler_capabilities.${agentID}`
      : `capability_projection.agents.${agentID}`
  const grants = materializeExpertSquadCapabilities({
    manifest: active.pkg.manifest,
    projection,
    runtime: { kind: "worker", baseRole },
    context,
  })
  const builtInToolIDs = expandedWorkerBuiltInToolIDs(baseRole, grants)
  const defaultTools = resolvedProviderRefs(
    grants.defaultToolRefs,
    defaultToolProviderName,
    `${context}.capability_refs`,
  )
  assertProjectableDefaultHostTools(defaultTools, baseRole, context)
  assertDefaultToolsDoNotRepeatBuiltIns(builtInToolIDs, defaultTools, context)
  const packageTools = resolvedPackageTools(active, active.builtIn ? [] : grants.packageToolRefs)
  const defaultMcp = resolveDefaultMcpProjection(input.config, grants, `${context}.capability_refs`, input.purpose)
  const { defaultMcpTools, defaultMcpPrompts, defaultMcpResources, defaultMcpServers } = defaultMcp
  const globalMcpTimeout = input.config.experimental?.mcp_timeout
  const packageMcpTools = resolvedPackageMcpRefs(
    active,
    effectivePackageMcpRefs({ active, grants, kind: "tool", context }),
    "tool",
    packageMcpToolProviderName,
    `${context}.capability_refs`,
  )
  const packageMcpPrompts = resolvedPackageMcpRefs(
    active,
    effectivePackageMcpRefs({ active, grants, kind: "prompt", context }),
    "prompt",
    packageMcpPromptProviderName,
    `${context}.capability_refs`,
  )
  const packageMcpResources = resolvedPackageMcpRefs(
    active,
    effectivePackageMcpRefs({ active, grants, kind: "resource", context }),
    "resource",
    packageMcpResourceProviderName,
    `${context}.capability_refs`,
  )
  const productionSkills = effectiveProductionSkillGrants(input.context, grants, agentID, input.config)
  const promptOverlay = capabilityOwner === "platform" ? undefined : active.pkg.promptProfile.agents[agentID]
  const workerProjectionHash = canonicalProjectionHash(
    ProjectionHashDomain.worker,
    capabilityProjectionPayload({
      expertSquadID: active.pkg.id,
      agentID,
      baseRole,
      sessionKind: adapter.sessionKind,
      dispatchAdapterID: template.dispatchAdapterID,
      runtimeTemplateABIVersion: template.templateABIVersion,
      dispatchAdapterABIVersion: adapter.abiVersion,
      corePromptSeed: template.corePromptSeed,
      templateRuntimeOverride: runtimeOverrides.template,
      projectedAgentRuntimeOverride: runtimeOverrides.projectedAgent,
      label: projection.label,
      description: projection.description ?? null,
      promptOverlay,
      readmeContent: undefined,
      builtInToolIDs,
      defaultTools,
      packageTools,
      defaultMcpTools,
      defaultMcpPrompts,
      defaultMcpResources,
      defaultMcpServers,
      packageMcpTools,
      packageMcpPrompts,
      packageMcpResources,
      productionSkills,
      globalMcpTimeout,
      virtualWorkflows: null,
    }),
  )
  const identity = ProjectedWorkerIdentitySchema.parse({
    agentID,
    baseRole,
    sessionKind: adapter.sessionKind,
    dispatchAdapterID: template.dispatchAdapterID,
    runtimeTemplateABIVersion: template.templateABIVersion,
    dispatchAdapterABIVersion: adapter.abiVersion,
    projectionHash: workerProjectionHash,
  })
  return freezeResolvedProjection<ResolvedWorkerCapability>({
    expertSquadID: active.pkg.id,
    packageRevision: resolvedPackageRevision(input.context),
    identity,
    builtIn: active.builtIn,
    capabilityOwner,
    projection,
    grants,
    builtInToolIDs,
    defaultTools,
    packageTools,
    ...defaultMcp,
    globalMcpTimeout,
    packageMcpTools,
    packageMcpPrompts,
    packageMcpResources,
    productionSkills,
    ...(promptOverlay ? { promptOverlay } : {}),
    runtime,
    promptLayers: {
      ...(runtimeOverrides.template?.prompt_append ? { templateAppend: runtimeOverrides.template.prompt_append } : {}),
      ...(runtimeOverrides.projectedAgent?.prompt_append
        ? { projectedAgentAppend: runtimeOverrides.projectedAgent.prompt_append }
        : {}),
    },
    includeMcpTools: false,
  })
}

export async function resolveWorkerCapability(input: WorkerCapabilityInput): Promise<ResolvedWorkerCapability> {
  const context = await capabilityResolutionContext(input)
  return resolveWorkerCapabilityForContext({
    context,
    config: input.config,
    agentID: input.agentID,
    purpose: "execution",
  })
}

export async function resolvePackageCapabilitySet(
  context: CapabilityResolutionContext,
  config: ConfigLike,
  purpose: CapabilityProjectionPurpose,
): Promise<ResolvedPackageCapabilitySet> {
  const agentIDs = ExpertSquadRegistry.agentProjectionEntries(context.active.pkg.manifest)
    .map((entry) => entry.agentID)
    .sort(compareCanonicalStrings)
  const [scheduler, universalBuild, ...workers] = await Promise.all([
    resolveSchedulerCapabilityForContext(context, config, purpose),
    resolveWorkerCapabilityForContext({ context, config, agentID: UNIVERSAL_BUILD_AGENT_ID, purpose }),
    ...agentIDs.map((agentID) => resolveWorkerCapabilityForContext({ context, config, agentID, purpose })),
  ])
  return { context, scheduler, workers, schedulerOnlyWorkers: [universalBuild] }
}
