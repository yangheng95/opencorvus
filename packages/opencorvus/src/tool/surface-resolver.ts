import z from "zod"
import {
  asSchema,
  tool,
  type Tool as AITool,
  type ToolExecutionOptions,
} from "ai"
import { Identifier } from "@/id/id"
import { Message } from "@/session/message"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import { Session } from "@/session"
import type { Provider } from "@/provider/provider"
import { Instance } from "@/project/instance"
import { Shell } from "@/shell/shell"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { artifactSnapshotSourceForRuntimeContract } from "@/build/merge-back-publication-authority"
import { EffectiveConfig } from "@/config/effective"
import { ConversationCapability } from "@/conversation/capability"
import { AgentRoleContract } from "@/agent/role-contract"
import { Plugin } from "@/plugin"
import { ToolRegistry } from "@/tool/registry"
import { getBuiltinToolManifest } from "@/tool/tool-manifest"
import { MCP } from "@/mcp"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { mcpToolProviderKind } from "@/mcp/provider-kind"
import type { SessionProcessor } from "@/session/processor"
import { MissionSkillTool, SkillTool } from "@/tool/skill"
import type { Tool } from "@/tool/tool"
import {
  admitProviderToolName,
  ProviderToolNameCollisionError,
  type ProviderToolNameOwner,
} from "@/tool/provider-name-authority"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { PermissionAuthority } from "@/permission/authority"
import { assertNativeTaskToolBinding, nativeTaskToolBindingOf } from "@/tool/native-task-tool-binding"
import { bindProjectedTaskToolRuntime, projectedTaskToolRuntimeBindingOf } from "@/tool/task-tool-execution-scope"
import { projectedMcpToolMetadata } from "@/tool/projected-task-tool-runtime-binding"
import type { ResolvedSkillSurface } from "@/skill/surface"
import { skillLoaderAvailable } from "@/skill/eligibility"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { CapabilityRules } from "@/capability/rules"
import { capabilityRef, CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { SessionStatus } from "@/session/status"
import { Truncate } from "@/tool/truncation"
import {
  applyToolExecutionPolicy,
  bindReadOnlySurfaceTools,
  createToolExecutionSurface,
  visibleExecutionToolIDs,
  type ReadOnlySurfaceBridgedTool,
  type ToolExecutionSurface,
} from "@/tool/execution-surface"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { cloneToolInputForPersistence, redactToolDiagnosticValue, toolResultFileParts } from "@/tool/result-attachment-materialization"
import { ToolLiveMetadataSink } from "@/tool/live-metadata-sink"
import { assertToolExecutionDeadline, type ToolExecutionDeadline } from "@/tool/execution-deadline"
import type { Config } from "@/config/config"
import { normalizeToolInput } from "@/session/tool-input-norm"
import {
  assertSessionLoopRuntimeContract,
  sessionRuntimeToolOwner,
  SessionRuntimeContractStore,
  type SessionRuntimeContract,
} from "@/session/runtime-contract"
import {
  createMcpAppToolLifecycle,
  mcpAppAuthorityForRuntimeTool,
  type McpAppToolLifecycleController,
} from "@/interactive-artifact/mcp-app-lifecycle"
import { visibleMentionDirectiveRanges } from "@opencorvus-ai/transport-protocol"
import {
  bindHarnessProjection,
  harnessGrantedRefs,
  type HarnessGrantSet,
  type HarnessProjection,
} from "@/capability/harness-projection"
import type { LiveCapabilityCatalog } from "@/capability/catalog-binding"
import { RuntimeCapabilityCatalog } from "@/tool/capability-runtime-catalog"
import {
  CAPABILITY_REVEAL_OWNER_EXTRA_KEY,
  CapabilityRevealAuthorizationError,
  capabilityRevealOccurrenceParts,
  createCapabilityRevealOwner,
  exactLiveCapabilityDescriptor,
  hasExecutableCapabilityGrant,
  normalizedProviderToolDefinition,
  persistedPriorSessionRevealedCapabilities,
  type CapabilityRevealOwner,
  type MissionCapabilitySearchAuthority,
} from "@/capability/reveal-owner"
import {
  CAPABILITY_REVEAL_MAX_ACTIVE_REFS,
  CAPABILITY_SEARCH_INITIAL_MAX_CHARS,
  CAPABILITY_SEARCH_INITIAL_MAX_TOKENS,
  capabilityRevealBaseDefinitions,
  carriedToolUsage,
  createTurnCapabilityProjection,
  foldCapabilityRevealReceipts,
  priorSessionRevealedCapabilities,
  providerToolDefinitionChars,
  providerToolDefinitionDigest,
  providerToolDefinitionTokens,
  type PriorSessionRevealedCapability,
  type TurnCapabilityProjectionV3,
} from "@/capability/reveal-receipt"
import { CAPABILITY_SEARCH_TOOL_ID } from "@/tool/capability-search"
import { routineToolRefs } from "@/capability/routine-tools"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { sameExpertSquadPackageRevision } from "@/expert-squad/package-revision"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { resolvePinnedTaskSchedulerTurnProjection } from "@/engine/task-package-projection"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { isWorkspaceSerializedBuiltin } from "@/permission/invocation"
import {
  bindToolExecutionMode,
  bindToolRepeatCallPolicy,
  bindToolSelfCommittedCompletion,
  copyToolCoordinationBindings,
  ToolTurnExecutionCoordinator,
  toolDecisionDeclarationOf,
  toolExecutionModeOf,
  type ToolExecutionModeDeclaration,
  type ToolRepeatCallPolicyResolver,
} from "@/tool/execution-mode"
import { internalStageToolBindingOf, stageToolMaterializerBindingOf } from "@/agent/stage-tool-materializer"
import { Log } from "@/util/log"
import {
  dispatchPostToolFailureHook,
  finalizeStandardToolResult,
  runWithMcpAppFailureGuard,
  triggerToolBeforeHook,
} from "./dispatcher"
import {
  prepareProviderTool,
  providerBoundInputSchema,
  ToolInputSchemaError,
  type ProviderToolSource,
} from "./provider-tool"

export { prepareProviderTool, providerBoundInputSchema, ToolInputSchemaError, type ProviderToolSource }

const log = Log.create({ service: "tool.surface-resolver" })

interface ResolvedToolSurfaceState {
  coordinator: ToolTurnExecutionCoordinator
  coordinatedTools: WeakSet<object>
  providerToolNameOwners: Map<string, ProviderToolNameOwner>
  skillSurface?: ResolvedSkillSurface
  skillFinalizer?: (availableToolNames: Iterable<string>) => Promise<ResolvedSkillSurface | undefined>
  capabilityProjection?: TurnCapabilityProjectionV3
  routine?: { permanentRefs: readonly CapabilityRef[]; visibleToolIDs: readonly string[] }
}

const resolvedToolSurfaces = new WeakMap<Record<string, AITool>, ResolvedToolSurfaceState>()

export function visibleChatSkillNames(messages: readonly Message.WithParts[]): string[] {
  const names = new Set<string>()
  for (const message of messages) {
    if (message.info.role !== "user") continue
    for (const part of message.parts) {
      if (part.type !== "text" || (part.source !== undefined && part.source !== "user")) continue
      for (const directive of visibleMentionDirectiveRanges(part.text)) {
        if (directive.kind === "skill") names.add(directive.value)
      }
    }
  }
  return [...names]
}

export function toolExecutionExtra(input: { messageExtra?: Record<string, unknown>; model: Provider.Model }) {
  const { taskID: _untrustedTaskID, ...messageExtra } = input.messageExtra ?? {}
  return {
    ...messageExtra,
    model: input.model,
  }
}

export async function finalizeResolvedToolSkillSurface(
  tools: Record<string, AITool>,
  availableToolNames: Iterable<string>,
) {
  const surface = resolvedToolSurfaces.get(tools)
  if (!surface?.skillFinalizer) return surface?.skillSurface
  return await surface.skillFinalizer(availableToolNames)
}

export function skillSurfaceForResolvedTools(tools: Record<string, AITool>) {
  return resolvedToolSurfaces.get(tools)?.skillSurface
}

export function capabilityProjectionForResolvedTools(tools: Record<string, AITool>) {
  return resolvedToolSurfaces.get(tools)?.capabilityProjection
}

export function routineSurfaceForResolvedTools(tools: Record<string, AITool>) {
  const routine = resolvedToolSurfaces.get(tools)?.routine
  if (!routine) throw new Error("Resolved tool surface is missing its routine definitions")
  return routine
}

export function executionCoordinatorForResolvedTools(tools: Record<string, AITool>) {
  return resolvedToolSurfaces.get(tools)?.coordinator
}

export function bindReservedProviderTool(
  tools: Record<string, AITool>,
  name: string,
  owner: ProviderToolNameOwner,
  value: AITool,
): void {
  const owners = resolvedToolSurfaces.get(tools)?.providerToolNameOwners
  if (!owners) throw new Error("Resolved Tool surface is missing its Provider name authority")
  admitProviderToolName(owners, name, owner)
  tools[name] = value
}

export function coordinateResolvedToolExecutionSurface(tools: Record<string, AITool>): void {
  const surface = resolvedToolSurfaces.get(tools)
  if (!surface) throw new Error("Resolved Tool surface is missing its execution coordinator")
  for (const [name, current] of Object.entries(tools)) {
    if (surface.coordinatedTools.has(current as object)) continue
    const execute = current.execute
    if (!execute) continue
    const declaration = toolDecisionDeclarationOf(current as object)
    const coordinated = {
      ...current,
      execute(args: unknown, options: ToolExecutionOptions<Record<string, unknown>>) {
        const mode = toolExecutionModeOf(current as object, args)
        const decision = declaration
          ? {
              command: declaration.command,
              ...(declaration.allowMultipleSameCommand
                ? { allowMultipleSameCommand: true }
                : {}),
              ...(declaration.completionCommits
                ? { completionCommits: (result: unknown) => declaration.completionCommits!(args, result) }
                : {}),
              commits: (() => {
                try {
                  return declaration.commits(args)
                } catch {
                  return false
                }
              })(),
            }
          : undefined
        return surface.coordinator.run(mode, () => execute(args, options), decision)
      },
    } as AITool
    copyToolCoordinationBindings(current as object, coordinated as object)
    MCP.copyAppToolBinding(current as object, coordinated as object)
    surface.coordinatedTools.add(coordinated as object)
    tools[name] = coordinated
  }
}

export interface TurnToolSurfaceCache {
  sessionRevealed?: { occurrenceID: string; capabilities: readonly PriorSessionRevealedCapability[] }
  baseToolsKey?: string
  baseTools?: Awaited<ReturnType<typeof ToolRegistry.exactRuntimeTools>>
  skillSurfaceKey?: string
  skillSurface?: {
    surface: ResolvedSkillSurface
    tool: Awaited<ReturnType<typeof resolveSkillTool>>["tool"]
  }
  clear(): void
}

export function createTurnToolSurfaceCache(): TurnToolSurfaceCache {
  return {
    clear() {
      this.sessionRevealed = undefined
      this.baseToolsKey = undefined
      this.baseTools = undefined
      this.skillSurfaceKey = undefined
      this.skillSurface = undefined
    },
  }
}

function isSkillLoader(id: string) {
  return id === SkillTool.id || id === MissionSkillTool.id
}

async function resolveSkillTool(input: {
  agent: SessionAgentRuntime
  agentID: string
  sessionKind: string
  config: Config.Info
  runtimeContract?: SessionRuntimeContract
  availableToolNames: Iterable<string>
  explicitSkillNames?: Iterable<string>
  activeSkillNames?: Iterable<string>
}) {
  const skillRuntime = input.agent
  let surface: ResolvedSkillSurface
  const runtimeIdentity = input.runtimeContract?.identity
  if (runtimeIdentity) {
    const { SkillMount } = await import("@/skill/mounts")
    const skillProjection = input.runtimeContract?.skillProjection
    if (!skillProjection) {
      throw new Error(`Projected skill owner ${runtimeIdentity.agentID} is missing its turn-owned skill projection.`)
    }
    const projectDirectory = input.runtimeContract?.projectDirectory
    if (!projectDirectory) {
      throw new Error(`Projected skill owner ${runtimeIdentity.agentID} is missing its project directory.`)
    }
    surface = await SkillMount.resolve({
      identity: runtimeIdentity,
      runtime: skillRuntime,
      scope: "session",
      projectDirectory,
      skillProjection,
      availableToolNames: input.availableToolNames,
      explicitSkillNames: input.explicitSkillNames,
      activeSkillNames: input.activeSkillNames,
    })
  } else if (input.agentID === "mission") {
    const { MissionSkillRuntime } = await import("@/mission-skill/runtime")
    surface = await MissionSkillRuntime.resolve({
      agentID: input.agentID,
      sessionKind: input.sessionKind,
      runtime: skillRuntime,
      scope: "session",
      availableToolNames: input.availableToolNames,
      activeSkillNames: input.activeSkillNames,
    })
  } else if (ConversationCapability.isAgentID(input.agentID)) {
    surface = await ConversationCapability.resolveSkillSurface({
      agentID: input.agentID,
      config: input.config,
      runtime: skillRuntime,
      scope: "session",
      availableToolNames: input.availableToolNames,
      explicitSkillNames: input.explicitSkillNames,
      activeSkillNames: input.activeSkillNames,
    })
  } else {
    if ([...(input.activeSkillNames ?? []), ...(input.explicitSkillNames ?? [])].length) {
      throw new Error(`Native ${input.agentID} has no Skill catalog owner for the requested Skill scope.`)
    }
    surface = {
      family: "production",
      tool_id: "skill",
      agent: input.agentID,
      base_role: input.agentID,
      scope: "session",
      unmounted_pool_count: 0,
      skills: [],
      tool_available: skillLoaderAvailable({
        runtime: skillRuntime,
        toolID: "skill",
        allowedToolIDs: AgentToolPool.visibleToolIDs(skillRuntime.tools),
        availableToolNames: new Set(input.availableToolNames),
      }),
    }
  }
  const loader = surface.family === "mission" ? MissionSkillTool : SkillTool
  const skillTool = await loader.init({ config: input.config, skillSurface: surface })
  const output = {
    description: skillTool.description,
    parameters: skillTool.parameters,
  }
  await Plugin.trigger("tool.definition", { toolID: loader.id }, output)
  return {
    surface,
    tool: {
      id: loader.id,
      ...skillTool,
      description: output.description,
      parameters: output.parameters,
    },
  }
}

function wrapExtraTool(
  name: string,
  raw: AITool,
  ctx: {
    sessionID: string
    messageID: string
    executionSurface: () => ToolExecutionSurface
    ensureToolPart: (
      toolCallID: string,
      toolName: string,
      toolInput: Record<string, unknown>,
    ) => Promise<Message.ToolPart>
    mcpAppLifecycle?: ReturnType<typeof createMcpAppToolLifecycle>
  },
): AITool {
  const original = raw as AITool & { execute?: (...args: any[]) => any }
  if (!original.execute) return raw
  const execute = original.execute
  const mcpAuthorityBinding = MCP.toolAuthorityBinding(raw as object)
  const assertExactMcpCurrent = MCP.exactToolAssertion(raw as object)
  const stageMaterializerBinding = stageToolMaterializerBindingOf(raw as object)
  const internalStageBinding = internalStageToolBindingOf(raw as object)
  const nativeTaskBinding = nativeTaskToolBindingOf(raw as object)
  if (internalStageBinding) {
    const runtimeIdentity = SessionRuntimeContractStore.get(ctx.sessionID)?.identity
    const runtimeAdapterID =
      runtimeIdentity?.identityKind === "projected-worker" ? runtimeIdentity.dispatchAdapterID : undefined
    if (
      runtimeAdapterID !== internalStageBinding.adapterID ||
      internalStageBinding.toolName !== name ||
      DispatchAdapterContractRegistry.permissionBearingStageToolIDSet(internalStageBinding.adapterID).has(name)
    ) {
      throw new Error(`Internal stage Tool ${name} has an invalid dispatch-adapter effect binding`)
    }
  }
  let projectedBinding = projectedTaskToolRuntimeBindingOf(raw as object)
  const runtimeContract = SessionRuntimeContractStore.get(ctx.sessionID)
  if (nativeTaskBinding) {
    if (
      !runtimeContract ||
      mcpAuthorityBinding ||
      ctx.mcpAppLifecycle ||
      projectedBinding ||
      stageMaterializerBinding ||
      internalStageBinding
    ) {
      throw new Error(`Native Task Tool ${name} requires one unambiguous Core runtime owner`)
    }
    assertNativeTaskToolBinding(nativeTaskBinding, {
      taskID: runtimeContract.identity.taskID,
      sessionID: ctx.sessionID,
      toolName: name,
    })
    if (runtimeContract.identity.sessionID !== ctx.sessionID) {
      throw new Error(`Native Task Tool ${name} runtime Session does not match its execution owner`)
    }
  }
  if (
    !mcpAuthorityBinding &&
    !projectedBinding &&
    !nativeTaskBinding &&
    runtimeContract
  ) {
    const ownerKind = sessionRuntimeToolOwner(runtimeContract)?.kind(name)
    if (ownerKind) {
      const bound = bindProjectedTaskToolRuntime(
        { ...(raw as object) },
        {
          taskID: runtimeContract.identity.taskID,
          projectDirectory: runtimeContract.projectDirectory,
          ownerKind: "projected-worker",
          expertSquadID: runtimeContract.identity.expertSquadID,
          packageRevision: runtimeContract.identity.packageRevision,
          agentID: runtimeContract.identity.agentID,
          projectionHash: runtimeContract.identity.projectionHash,
          providerKind: "package-tool",
          toolRef: name,
          providerName: name,
          runtimeToolID: name,
        },
      )
      projectedBinding = projectedTaskToolRuntimeBindingOf(bound)
    }
  }
  if (
    !mcpAuthorityBinding &&
    !projectedBinding &&
    !stageMaterializerBinding &&
    !internalStageBinding &&
    !nativeTaskBinding
  ) {
    throw new Error(`Projected Tool ${name} is missing its immutable authorization binding`)
  }
  const wrappedTool = {
    ...(raw as any),
    async execute(args: unknown, options: unknown) {
      const toolCallID = typeof (options as any)?.toolCallId === "string" ? (options as any).toolCallId : undefined
      if (!toolCallID) throw new Error(`${name}: tool execution requires a tool call ID.`)
      const normalizedInput = normalizeToolInput(args)
      const toolInput = normalizedInput.ok ? normalizedInput.value : {}
      const toolPart = await ctx.ensureToolPart(toolCallID, name, toolInput)
      const mcpMetadata = projectedBinding && projectedMcpToolMetadata(projectedBinding)
      if (mcpMetadata) {
        await Session.appendToolProgress({
          sessionID: ctx.sessionID,
          messageID: toolPart.messageID,
          partID: toolPart.id,
          metadata: {
            ...("metadata" in toolPart.state ? toolPart.state.metadata : undefined),
            ...mcpMetadata,
          },
        })
      }
      const invocationIdentity = {
        projectID: Instance.project.id,
        sessionID: ctx.sessionID,
        messageID: ctx.messageID,
        toolCallID,
        toolPartID: toolPart.id,
        providerName: name,
        providerKind: ctx.mcpAppLifecycle
          ? ("mcp_app" as const)
          : nativeTaskBinding
            ? nativeTaskBinding.providerKind
            : internalStageBinding
              ? ("internal" as const)
              : ("projected" as const),
        providerID:
          mcpAuthorityBinding?.serverID ??
          stageMaterializerBinding?.id ??
          projectedBinding?.providerName ??
          internalStageBinding?.toolName ??
          name,
        providerDigest: mcpAuthorityBinding
          ? `${mcpAuthorityBinding.configDigest}:${mcpAuthorityBinding.toolDigest}`
          : stageMaterializerBinding
            ? `${stageMaterializerBinding.revision}:${stageMaterializerBinding.inputSha256}`
            : projectedBinding
              ? `${projectedBinding.projectionHash}:${projectedBinding.mcpServerConfigSHA256 ?? projectedBinding.packageRevision.packageDigest}`
              : undefined,
        requiresMcpExecutionContext: Boolean(mcpAuthorityBinding),
        args: toolInput,
      }
      const signal = (options as { abortSignal?: AbortSignal } | undefined)?.abortSignal
      return runWithMcpAppFailureGuard({
        tool: name,
        sessionID: ctx.sessionID,
        callID: toolCallID,
        args: toolInput,
        abortSignal: signal,
        assertExactMcpCurrent,
        mcpAppLifecycle: ctx.mcpAppLifecycle,
        async execute() {
          const result = await withTaskToolInvocation(invocationIdentity, ctx.executionSurface(), (invocationAuthority) =>
            execute(args, {
              ...(options && typeof options === "object" ? (options as Record<string, unknown>) : {}),
              opencorvus: {
                ...invocationIdentity,
                visibleToolName: name,
                invocationAuthority,
              },
            }),
            signal,
          )
          const rawMcpResult = result && typeof result === "object" ? MCP.appToolResult(result as object) : undefined
          if (ctx.mcpAppLifecycle) {
            if (!rawMcpResult) throw new Error(`${name}: scoped MCP App tool did not retain its protocol result`)
            await ctx.mcpAppLifecycle.complete(toolCallID, toolInput, rawMcpResult)
          }
          return finalizeStandardToolResult({
            projectID: invocationIdentity.projectID,
            sessionID: ctx.sessionID,
            messageID: ctx.messageID,
            tool: name,
            callID: toolCallID,
            args: toolInput,
            rawResult: normalizeToolResult(result),
            runAfterHook: false,
            preserveUnsetFields: true,
          })
        },
      })
    },
  } as AITool
  copyToolCoordinationBindings(raw as object, wrappedTool as object)
  return wrappedTool
}

function extractSyncJsonSchema(schemaSource: unknown): Record<string, unknown> | undefined {
  if (!schemaSource) return undefined
  try {
    const raw = asSchema(schemaSource as never).jsonSchema
    if (raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as { then?: unknown }).then !== "function") {
      return raw as Record<string, unknown>
    }
  } catch {
    // Non-standard schema wrapper; omit introspection schema gracefully.
  }
  return undefined
}

export type ResolveToolSurfaceInput = {
  agent: SessionAgentRuntime
  agentID: string
  model: Provider.Model
  session: Session.Info
  tools?: Record<string, boolean>
  includeMcpTools?: boolean
  processor: SessionProcessor.Info
  extra?: Record<string, unknown>
  messages: Message.WithParts[]
  config: Config.Info
  harnessGrants: HarnessGrantSet
  liveCatalog?: LiveCapabilityCatalog
  occurrenceID: string
  committedDecision?: string
  committedDecisionAllowsMultiple?: boolean
  reservedProviderTools?: readonly { name: string; owner: ProviderToolNameOwner; tool: AITool }[]
  prompt: Tool.Context["prompt"]
  resolveLiveGrants?: () => Promise<{ grants: HarnessGrantSet; config: Config.Info }>
  resolveMissionSearchAuthority?: (sessionID: string) => Promise<MissionCapabilitySearchAuthority>
  /** Optional occurrence-scoped, revision-keyed cache avoiding redundant ToolRegistry/Skill re-init on unchanged consecutive steps. */
  surfaceCache?: TurnToolSurfaceCache
}

function sessionRevealedCarryForward(input: ResolveToolSurfaceInput): readonly PriorSessionRevealedCapability[] {
  const cached = input.surfaceCache?.sessionRevealed
  if (cached?.occurrenceID === input.occurrenceID) return cached.capabilities
  const persisted = persistedPriorSessionRevealedCapabilities({
    sessionID: input.session.id,
    agentID: input.agentID,
    occurrenceID: input.occurrenceID,
  })
  const inMemory = priorSessionRevealedCapabilities({
    messages: input.messages,
    sessionID: input.session.id,
    agentID: input.agentID,
    occurrenceID: input.occurrenceID,
  })
  const merged = new Map<string, PriorSessionRevealedCapability>()
  for (const item of [...persisted, ...inMemory]) {
    const key = CapabilityRefCodec.encode(item.executableRef)
    if (!merged.has(key)) merged.set(key, item)
  }
  const capabilities = [...merged.values()]
  if (input.surfaceCache) {
    input.surfaceCache.sessionRevealed = { occurrenceID: input.occurrenceID, capabilities }
  }
  return capabilities
}

export async function resolveToolSurface(input: ResolveToolSurfaceInput): Promise<Record<string, AITool>> {
  using _ = log.time("resolveToolSurface")
  const tools: Record<string, AITool> = {}
  const providerToolNameOwners = new Map<string, ProviderToolNameOwner>()
  const surfaceState: ResolvedToolSurfaceState = {
    coordinator: new ToolTurnExecutionCoordinator({
      committedDecision: input.committedDecision,
      committedDecisionAllowsMultiple: input.committedDecisionAllowsMultiple,
    }),
    coordinatedTools: new WeakSet<object>(),
    providerToolNameOwners,
  }
  resolvedToolSurfaces.set(tools, surfaceState)
  const toolSources = new Map<string, ProviderToolSource>()
  for (const reservation of input.reservedProviderTools ?? []) {
    admitProviderToolName(providerToolNameOwners, reservation.name, reservation.owner)
  }

  const executionPermission = CapabilityRules.merge(input.agent.permission, input.session.permission)
  const runtimeContract = SessionRuntimeContractStore.get(input.session.id)
  assertSessionLoopRuntimeContract(runtimeContract, `ToolSurfaceResolver ${input.session.id}`)
  const executionAuthority = await resolveSessionExecutionAuthority({
    sessionID: input.session.id,
    projectID: Instance.project.id,
    expected: runtimeContract?.identity
      ? { kind: "task", taskID: runtimeContract.identity.taskID }
      : { kind: "conversation" },
  })
  const artifactSnapshotSource = runtimeContract
    ? artifactSnapshotSourceForRuntimeContract(runtimeContract)
    : "current_task_project"

  const computeLiveCatalog = async (
    grants: HarnessGrantSet,
    liveConfig: Config.Info,
  ): Promise<{ catalog: LiveCapabilityCatalog; harness: HarnessProjection; visibleToolIDs: string[] }> => {
    const execRefs = harnessGrantedRefs(grants, "execute")
    const projRegIDs = await ToolRegistry.projectableRuntimeToolIDs(
      { modelID: input.model.api.id, providerID: input.model.providerID },
      input.agent,
      liveConfig,
      execRefs.filter((ref) => ref.kind === "tool" && ref.owner_ref === "tool-registry").map((ref) => ref.local_ref),
    )
    const visibleToolIDs = visibleExecutionToolIDs({
      toolIDs: [
        ...new Set([
          ...projRegIDs,
          ...execRefs.filter((ref) => ref.owner_ref !== "tool-registry").map((ref) => ref.local_ref),
        ]),
      ],
      permission: executionPermission,
      switches: input.tools,
    })
    const catalog = await RuntimeCapabilityCatalog.snapshot({
      config: liveConfig,
      sessionID: input.session.id,
      agentID: input.agentID,
      executionToolIDs: visibleToolIDs,
      harnessGrants: grants,
      permission: executionPermission,
      toolSwitches: input.tools,
    })
    const harness = bindHarnessProjection(grants, { catalogRevision: catalog.snapshot.catalog_revision })
    return { catalog, harness, visibleToolIDs }
  }

  const initialLive = input.liveCatalog
    ? await (async () => {
        const executeRefs = harnessGrantedRefs(input.harnessGrants, "execute")
        const registryToolIDs: string[] = []
        const externalToolIDs: string[] = []
        for (const ref of executeRefs) {
          if (ref.owner_ref === "tool-registry") {
            if (ref.kind === "tool") registryToolIDs.push(ref.local_ref)
          } else {
            externalToolIDs.push(ref.local_ref)
          }
        }
        const projectableIDs = await ToolRegistry.projectableRuntimeToolIDs(
          { modelID: input.model.api.id, providerID: input.model.providerID },
          input.agent,
          input.config,
          registryToolIDs,
        )
        return {
          catalog: input.liveCatalog!,
          harness: bindHarnessProjection(input.harnessGrants, {
            catalogRevision: input.liveCatalog!.snapshot.catalog_revision,
          }),
          visibleToolIDs: visibleExecutionToolIDs({
            toolIDs: [...projectableIDs, ...externalToolIDs],
            permission: executionPermission,
            switches: input.tools,
          }),
        }
      })()
    : await computeLiveCatalog(input.harnessGrants, input.config)

  let currentCatalog = initialLive.catalog
  const executionHarnessProjection = initialLive.harness
  const visibleOccurrenceToolIDs = initialLive.visibleToolIDs

  let capabilityRevealOwner: CapabilityRevealOwner | undefined
  let turnCapabilityProjection: TurnCapabilityProjectionV3 | undefined

  const registerMcpAppLifecycle = (toolName: string, candidate: McpAppToolLifecycleController) =>
    input.processor.registerMcpAppToolLifecycle(toolName, candidate)

  const readOnlyDynamicSurfaceTools = new Map<string, ReadOnlySurfaceBridgedTool>()

  const buildExecutionSurface = () => {
    const surface = createToolExecutionSurface({
      toolIDs: Object.keys(tools),
      switches: input.tools,
      permission: executionPermission,
      harnessProjection: executionHarnessProjection,
      capabilityProjection: turnCapabilityProjection,
      permissionLayers: {
        agent: input.agent.permission,
        session: input.session.permission,
      },
    })
    if (readOnlyDynamicSurfaceTools.size > 0) {
      bindReadOnlySurfaceTools(surface, readOnlyDynamicSurfaceTools.values())
    }
    return surface
  }

  const buildToolContext = (
    args: any,
    options: ToolExecutionOptions<Record<string, unknown>>,
    invocation?: {
      projectID: string
      toolPartID: string
      invocationAuthority: import("@/tool/task-tool-invocation").TaskToolInvocationAuthority
      executionSurface: ToolExecutionSurface
      persistedInput: unknown
    },
  ): Tool.Context => {
    const metadataSink = new ToolLiveMetadataSink<{ title?: string; metadata?: Record<string, any> }>(async (value) => {
      const match = input.processor.partFromToolCall(options.toolCallId)
      if (!match || match.state.status !== "running") return
      const progress = await Session.appendToolProgress({
        sessionID: input.session.id,
        messageID: match.messageID,
        partID: match.id,
        title: value.title,
        metadata: value.metadata,
      })
      if (progress.persisted) SessionStatus.observeActivity(input.session.id)
    })
    return {
      sessionID: input.session.id,
      abort: options.abortSignal!,
      messageID: input.processor.message.id,
      callID: options.toolCallId,
      extra: {
        ...toolExecutionExtra({ messageExtra: input.extra, model: input.model }),
        liveMetadataSink: metadataSink,
        toolExecutionDeadlineObserver: async (deadline: ToolExecutionDeadline): Promise<AsyncDisposable> => {
          assertToolExecutionDeadline(deadline)
          const match = input.processor.partFromToolCall(options.toolCallId)
          if (!match || match.state.status !== "running")
            throw new Error("Execution deadline requires a running Tool Part")
          await Session.appendToolProgress({
            sessionID: input.session.id,
            messageID: match.messageID,
            partID: match.id,
            metadata: {
              ...match.state.metadata,
              execution_deadline: {
                deadline_at: deadline.deadlineAt,
                settlement_deadline_at: deadline.settlementDeadlineAt,
              },
            },
          })
          const hold = input.processor.holdToolExecutionDeadline(options.toolCallId, deadline)
          return {
            async [Symbol.asyncDispose]() {
              hold[Symbol.dispose]()
            },
          }
        },
        ...(invocation
          ? {
              projectID: invocation.projectID,
              toolPartID: invocation.toolPartID,
              invocationAuthority: invocation.invocationAuthority,
            }
          : {}),
        ...(capabilityRevealOwner ? { [CAPABILITY_REVEAL_OWNER_EXTRA_KEY]: capabilityRevealOwner } : {}),
      },
      agent: input.agentID,
      messages: input.messages,
      executionAuthority,
      executionSurface: invocation?.executionSurface ?? buildExecutionSurface(),
      prompt: input.prompt,
      metadata(value) {
        metadataSink.update(redactToolDiagnosticValue(value))
      },
    }
  }

  const prepareRegistryTool = (
    item: {
      id: string
      description: string
      parameters: z.ZodType
      execute: Tool.Info["init"] extends (...args: any[]) => Promise<infer Result>
        ? Result extends { execute: infer Execute }
          ? Execute
          : never
        : never
      executionMode?: ToolExecutionModeDeclaration
      repeatCallPolicy?: ToolRepeatCallPolicyResolver
      selfCommittedCompletion?: boolean
    },
  ) => {
    let permissionProviderDigest: string | undefined
    // Project the same bridge contract that run_script enforces. Keep it on
    // the prepared definition so accounting and replay see the exact wording.
    let description = item.description
    if (item.id !== "run_script" && baseRegistryToolsByID.has("run_script")) {
      const access = getBuiltinToolManifest(item.id)?.ptcAccess
      if (access === "none") description += "\nTop-level calls only. Unavailable inside run_script."
      if (access === "mutation_only") description += "\nInside run_script, requires allow_mutations: true."
    }
    const registryTool = tool({
      id: item.id as any,
      description,
      inputSchema: item.parameters as any,
      async execute(args, opts) {
        const toolCallID = opts.toolCallId
        if (!toolCallID) throw new Error(`${item.id}: registry execution requires a tool call ID.`)
        const integrityOwnedReveal = item.id === CAPABILITY_SEARCH_TOOL_ID
        const effectiveArgs = await triggerToolBeforeHook({
          tool: item.id,
          sessionID: input.session.id,
          callID: toolCallID,
          args,
          skip: integrityOwnedReveal,
        })
        const normalizedInput = normalizeToolInput(effectiveArgs)
        const projectID = Instance.project.id
        const persistedInput = cloneToolInputForPersistence(normalizedInput.ok ? normalizedInput.value : {})
        const toolPart = await input.processor.ensureToolPart(toolCallID, item.id, persistedInput)
        if (!permissionProviderDigest) {
          throw new Error(`${item.id}: registry permission Provider authority was not materialized.`)
        }
        const executionSurface = buildExecutionSurface()
        const invocationIdentity = {
          projectID,
          sessionID: input.session.id,
          messageID: input.processor.message.id,
          toolCallID,
          toolPartID: toolPart.id,
          providerName: item.id,
          providerKind: "builtin" as const,
          providerID: item.id,
          providerDigest: permissionProviderDigest,
          args: normalizedInput.ok ? normalizedInput.value : {},
        }
        return withTaskToolInvocation(invocationIdentity, executionSurface, async (invocationAuthority) => {
          const ctx = buildToolContext(effectiveArgs, opts, {
            projectID,
            toolPartID: toolPart.id,
            invocationAuthority,
            executionSurface,
            persistedInput,
          })
          const liveMetadataSink = ctx.extra?.liveMetadataSink as
            | ToolLiveMetadataSink<{ title?: string; metadata?: Record<string, any> }>
            | undefined
          let rawResult: Awaited<ReturnType<typeof item.execute>>
          try {
            rawResult = await item.execute(effectiveArgs, ctx)
            await liveMetadataSink?.close()
          } catch (primaryError) {
            const finalError = integrityOwnedReveal
              ? primaryError
              : await dispatchPostToolFailureHook({
                  tool: item.id,
                  sessionID: ctx.sessionID,
                  callID: ctx.callID ?? toolCallID,
                  args: effectiveArgs,
                  error: primaryError,
                  abortSignal: ctx.abort,
                })
            try {
              await liveMetadataSink?.close()
            } catch (metadataError) {
              throw new AggregateError(
                [finalError, metadataError],
                `${item.id}: tool execution and live metadata persistence both failed`,
              )
            }
            throw finalError
          }
          return finalizeStandardToolResult({
            projectID,
            sessionID: ctx.sessionID,
            messageID: input.processor.message.id,
            tool: item.id,
            callID: ctx.callID ?? toolCallID,
            args: effectiveArgs,
            rawResult,
            runAfterHook: !integrityOwnedReveal,
          })
        }, opts.abortSignal)
      },
    })
    const preparedRegistryTool = prepareProviderTool({
      name: item.id,
      source: "registry",
      model: input.model,
      tool: registryTool,
    })
    permissionProviderDigest = canonicalDigestSource("registry-permission-provider-authority-v2", {
      definition_digest: providerToolDefinitionDigest(normalizedProviderToolDefinition(item.id, preparedRegistryTool)),
      owner_revision: executionHarnessProjection.owner_revision,
      local_ref: item.id,
    }).sha256
    bindToolExecutionMode(
      preparedRegistryTool as object,
      item.executionMode ?? ((args) => (isWorkspaceSerializedBuiltin(item.id, args) ? "serialized" : "ordinary")),
    )
    if (item.repeatCallPolicy) {
      bindToolRepeatCallPolicy(preparedRegistryTool as object, item.repeatCallPolicy)
    }
    if (item.selfCommittedCompletion) {
      bindToolSelfCommittedCompletion(preparedRegistryTool as object, true)
    }
    return preparedRegistryTool
  }

  const mountRegistryTool = (name: string, prepared: AITool, options?: { declaredRuntimeFinalization?: boolean }) => {
    admitProviderToolName(providerToolNameOwners, name, { source: "registry", ref: name }, options)
    tools[name] = prepared
    toolSources.set(name, "registry")
    return prepared
  }

  const runtimeToolOwner = sessionRuntimeToolOwner(runtimeContract)
  const extras: Record<string, AITool> = {}
  let resolvedTaskCapability:
    | Promise<PromptProfileResolver.ResolvedSchedulerCapability | PromptProfileResolver.ResolvedWorkerCapability>
    | undefined
  const taskCapability = async () => {
    if (!runtimeContract) return undefined
    resolvedTaskCapability ??= (async () => {
      const capabilityProjectDirectory = await EffectiveConfig.capabilityProjectDirectory({
        sessionID: input.session.id,
      })
      if (runtimeContract.identity.identityKind === "projected-scheduler") {
        const projection = await resolvePinnedTaskSchedulerTurnProjection({
          taskID: runtimeContract.identity.taskID,
          projectDirectory: capabilityProjectDirectory,
          config: input.config,
        })
        const capability = projection.schedulerCapability
        if (
          capability.identity.projectionHash !== runtimeContract.identity.projectionHash ||
          !sameExpertSquadPackageRevision(capability.packageRevision, runtimeContract.identity.packageRevision)
        ) {
          throw new Error(`Projected scheduler capability changed inside occurrence ${input.occurrenceID}.`)
        }
        return capability
      }
      const projection = await PromptProfileResolver.resolveWorkerTurnProjection({
        config: input.config,
        projectDirectory: capabilityProjectDirectory,
        agentID: runtimeContract.identity.agentID,
        packageRevision: runtimeContract.identity.packageRevision,
      })
      const capability = projection.workerCapability
      if (
        capability.identity.projectionHash !== runtimeContract.identity.projectionHash ||
        !sameExpertSquadPackageRevision(capability.packageRevision, runtimeContract.identity.packageRevision)
      ) {
        throw new Error(`Projected worker capability changed inside occurrence ${input.occurrenceID}.`)
      }
      return capability
    })()
    return resolvedTaskCapability
  }

  const materializeExactProjectedExtension = async (providerName: string): Promise<AITool | undefined> => {
    if (!runtimeContract) return undefined
    const capability = await taskCapability()
    if (!capability) return undefined
    const owner = runtimeContract.resources?.mcp
    if (!owner) throw new Error(`Projected capability ${providerName} has no scoped MCP/resource owner.`)
    return await PromptProfileResolver.exactProjectedExtensionTool({
      capability,
      providerName,
      runtimeTools: extras,
      taskID: runtimeContract.identity.taskID,
      projectDirectory: runtimeContract.projectDirectory,
      toolDirectory: input.session.directory,
      connectionOwner: owner,
    })
  }

  const projectedRegistryToolIDs = runtimeContract
    ? new Set(
        harnessGrantedRefs(runtimeContract.harnessGrants, "execute")
          .filter((ref) => ref.kind === "tool" && ref.owner_ref === "tool-registry")
          .map((ref) => ref.local_ref),
      )
    : undefined

  const includeMcpTools = runtimeContract?.includeMcpTools !== false && input.includeMcpTools !== false
  const defaultMcpProcessAuthority =
    executionAuthority.kind === "task"
      ? MCP.taskProcessAuthority(executionAuthority.taskID, executionAuthority.directory)
      : MCP.hostProcessAuthority(executionAuthority.directory)

  const materializeLiveMcp = async (ref: CapabilityRef, catalog: LiveCapabilityCatalog): Promise<AITool> => {
    if (ref.kind !== "mcp_tool") throw new Error(`MCP materializer received ${ref.kind}.`)
    if (!includeMcpTools) throw new Error(`MCP Tool ${CapabilityRefCodec.encode(ref)} is disabled for this session.`)
    if (ref.owner_ref.startsWith("host-session-mcp:")) {
      const encoded = CapabilityRefCodec.encode(ref)
      const parent = catalog.mcpToolParentBindings.find(
        (binding) => CapabilityRefCodec.encode(binding.tool_ref) === encoded,
      )
      const currentOwner = HostSessionMcpRuntime.catalogSnapshots(input.session.id).find(
        (snapshot) => HostSessionMcpRuntime.catalogOwnerRef(snapshot.owner.owner_id) === ref.owner_ref,
      )
      if (!currentOwner?.tool_bindings[ref.local_ref] && parent) {
        await HostSessionMcpRuntime.ensureCatalog(input.config, input.session.id, [parent.server_ref.local_ref])
      }
      return (await HostSessionMcpRuntime.exactTool(input.config, input.session.id, ref.local_ref)) as AITool
    }
    if (ref.owner_ref === "mcp-config") {
      const observed = await MCP.observedCatalogSnapshot(input.config)
      const binding = observed.tool_bindings[ref.local_ref]
      if (!binding) throw new Error(`MCP Catalog has no live binding for ${CapabilityRefCodec.encode(ref)}.`)
      return (await MCP.exactCatalogTool({
        config: input.config,
        binding,
        processAuthority: defaultMcpProcessAuthority,
      })) as AITool
    }
    throw new Error(`MCP Tool ${CapabilityRefCodec.encode(ref)} has no live materializer.`)
  }

  const bindMcpTool = (key: string, item: AITool): AITool | undefined => {
    const execute = item.execute
    if (!execute) return undefined
    const mcpAppBinding = MCP.appToolBinding(item)
    const mcpAuthorityBinding = MCP.toolAuthorityBinding(item)
    const assertExactMcpCurrent = MCP.exactToolAssertion(item)
    if (!mcpAuthorityBinding) {
      throw new Error(`MCP Tool ${key} is missing its authorization binding`)
    }
    admitProviderToolName(providerToolNameOwners, key, {
      source: "mcp",
      ref: `${mcpAuthorityBinding.serverID}:${mcpAuthorityBinding.configDigest}:${mcpAuthorityBinding.toolDigest}`,
    })
    const mcpAppLifecycle = mcpAppBinding
      ? registerMcpAppLifecycle(
          key,
          createMcpAppToolLifecycle({
            sessionID: input.session.id,
            messageID: input.processor.message.id,
            binding: mcpAppBinding,
            authority: mcpAppAuthorityForRuntimeTool(item),
          }),
        )
      : undefined
    const mcpProviderKind = mcpToolProviderKind({
      serverID: mcpAuthorityBinding.serverID,
      isMcpApp: Boolean(mcpAppLifecycle),
    })
    const mcpTool = {
      ...(item as any),
      async execute(args: any, opts: ToolExecutionOptions<Record<string, unknown>>) {
        const effectiveArgs = await triggerToolBeforeHook({
          tool: key,
          sessionID: input.session.id,
          callID: opts.toolCallId,
          args,
        })
        const ctx = buildToolContext(effectiveArgs, opts)
        const normalizedInput = normalizeToolInput(effectiveArgs)
        const persistedInput = cloneToolInputForPersistence(normalizedInput.ok ? normalizedInput.value : {})
        const toolPart = await input.processor.ensureToolPart(opts.toolCallId, key, persistedInput)
        const invocationIdentity = {
          projectID: Instance.project.id,
          sessionID: input.session.id,
          messageID: input.processor.message.id,
          toolCallID: opts.toolCallId,
          toolPartID: toolPart.id,
          providerName: key,
          providerKind: mcpProviderKind,
          providerID: mcpAuthorityBinding.serverID,
          providerDigest: `${mcpAuthorityBinding.configDigest}:${mcpAuthorityBinding.toolDigest}`,
          args: persistedInput,
        }
        return withTaskToolInvocation(invocationIdentity, ctx.executionSurface, () =>
          runWithMcpAppFailureGuard({
            tool: key,
            sessionID: ctx.sessionID,
            callID: opts.toolCallId,
            args: effectiveArgs,
            abortSignal: opts.abortSignal,
            assertExactMcpCurrent,
            mcpAppLifecycle,
            async execute() {
              const result = await execute(effectiveArgs, opts)
              await Plugin.trigger(
                "tool.execute.after",
                { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId, args: effectiveArgs },
                result,
              )
              await mcpAppLifecycle?.complete(opts.toolCallId, effectiveArgs, result)
              const materialized = await materializeMcpToolResult({
                projectID: Instance.project.id,
                result,
              })
              const truncated = await Truncate.output(
                materialized.text,
                { sessionID: ctx.sessionID, executionAuthority },
                ctx.executionSurface,
              )
              return {
                title: "",
                metadata: {
                  ...materialized.metadata,
                  truncated: truncated.truncated,
                  ...(truncated.truncated && truncated.outputPath ? { outputPath: truncated.outputPath } : {}),
                },
                output: truncated.content,
                attachments: toolResultFileParts(materialized.attachments, {
                  sessionID: ctx.sessionID,
                  messageID: input.processor.message.id,
                }),
                content: result.content,
              }
            },
          }),
          opts.abortSignal,
        )
      },
    } as AITool
    const prepared = prepareProviderTool({ name: key, source: "mcp", model: input.model, tool: mcpTool })
    tools[key] = prepared
    toolSources.set(key, "mcp")
    if (!mcpAppLifecycle) {
      const mcpInputSchema = extractSyncJsonSchema((item as { inputSchema?: unknown }).inputSchema)
      readOnlyDynamicSurfaceTools.set(key, {
        name: key,
        source: "mcp",
        readonly: mcpAuthorityBinding.readOnlyHint === true,
        description: typeof item.description === "string" ? item.description : undefined,
        ...(mcpInputSchema ? { inputSchema: mcpInputSchema } : {}),
        async invoke(rawArgs, bridgedCallID, abort) {
          const effectiveArgs = await triggerToolBeforeHook({
            tool: key,
            sessionID: input.session.id,
            callID: bridgedCallID,
            args: rawArgs,
          })
          const normalizedInput = normalizeToolInput(effectiveArgs)
          const persistedInput = cloneToolInputForPersistence(normalizedInput.ok ? normalizedInput.value : {})
          if (assertExactMcpCurrent) {
            await assertExactMcpCurrent()
          }
          const runMcp = async () =>
            execute(effectiveArgs, {
              toolCallId: bridgedCallID,
              messages: [],
              abortSignal: abort,
              context: undefined,
            })
          const result = await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: input.session.id,
              messageID: input.processor.message.id,
              toolCallID: bridgedCallID,
              providerKind: mcpProviderKind,
              providerID: mcpAuthorityBinding.serverID,
              providerDigest: `${mcpAuthorityBinding.configDigest}:${mcpAuthorityBinding.toolDigest}`,
              toolName: key,
              args: persistedInput,
            },
            runMcp,
            abort,
          )
          await Plugin.trigger(
            "tool.execute.after",
            { tool: key, sessionID: input.session.id, callID: bridgedCallID, args: effectiveArgs },
            result,
          )
          const materialized = await materializeMcpToolResult({
            projectID: Instance.project.id,
            result,
          })
          // This binding feeds run_script. Only its final result is a model
          // preview, so preserve the intermediate text for parsing.
          return {
            title: key,
            output: materialized.text,
            metadata: { ...materialized.metadata, truncated: false },
            attachments: toolResultFileParts(materialized.attachments, {
              sessionID: input.session.id,
              messageID: input.processor.message.id,
            }),
          }
        },
      })
    }
    return prepared
  }

  const bindExtraTool = (name: string, extraTool: AITool): AITool => {
    const mcpAppBinding = MCP.appToolBinding(extraTool as object)
    const mcpAppLifecycle = mcpAppBinding
      ? registerMcpAppLifecycle(
          name,
          createMcpAppToolLifecycle({
            sessionID: input.session.id,
            messageID: input.processor.message.id,
            binding: mcpAppBinding,
            authority: mcpAppAuthorityForRuntimeTool(extraTool as object),
          }),
        )
      : undefined
    const wrapped = wrapExtraTool(name, extraTool, {
      sessionID: input.session.id,
      messageID: input.processor.message.id,
      executionSurface: buildExecutionSurface,
      ensureToolPart: (toolCallID, toolName, toolInput) => input.processor.ensureToolPart(toolCallID, toolName, toolInput),
      mcpAppLifecycle,
    })
    const declaredStageShadow = runtimeToolOwner?.kind(name) === "stage"
    admitProviderToolName(
      providerToolNameOwners,
      name,
      {
        source: declaredStageShadow ? "stage" : "projected",
        ref: `${runtimeContract?.identity.agentID ?? input.agentID}:${name}`,
      },
      { declaredRuntimeShadow: true },
    )
    const prepared = prepareProviderTool({ name, source: "extra", model: input.model, tool: wrapped })
    tools[name] = prepared
    toolSources.set(name, "extra")
    return prepared
  }

  // Phase A: Immutable permanent base tools in deterministic canonical order.
  const explicitProductionSkillNames = visibleChatSkillNames(input.messages)
  const runtimeProfile = Plugin.activeRuntimeProfile()
  const permanentRefs = routineToolRefs({
    harness: executionHarnessProjection,
    visibleToolIDs: visibleOccurrenceToolIDs,
    model: input.model,
    runtimeProfile,
  })
  const routineRegistryIDs = permanentRefs
    .filter((ref) => ref.owner_ref === "tool-registry" && !isSkillLoader(ref.local_ref))
    .map((ref) => ref.local_ref)
  const excludedProfileTools = new Set(runtimeProfile.toolSurface.excludeTools ?? [])
  const visibleOccurrenceToolIDSet = new Set(visibleOccurrenceToolIDs)
  const routineRegistryIDSet = new Set(routineRegistryIDs)
  const sessionContinuedCapabilities: PriorSessionRevealedCapability[] = []
  if (routineRegistryIDSet.has(CAPABILITY_SEARCH_TOOL_ID)) {
    for (const entry of sessionRevealedCarryForward(input)) {
      if (isSkillLoader(entry.providerName)) continue
      if (routineRegistryIDSet.has(entry.providerName)) continue
      if (excludedProfileTools.has(entry.providerName)) continue
      if (!visibleExecutionToolIDs({
        toolIDs: [entry.providerName], permission: executionPermission, switches: input.tools,
      }).length) continue
      if (!hasExecutableCapabilityGrant(currentCatalog, executionHarnessProjection, entry.requestedRef, entry.executableRef)) {
        continue
      }
      if (
        entry.executableRef.kind === "tool" &&
        entry.executableRef.owner_ref === "tool-registry" &&
        (!visibleOccurrenceToolIDSet.has(entry.executableRef.local_ref) ||
          (projectedRegistryToolIDs && !projectedRegistryToolIDs.has(entry.executableRef.local_ref)))
      ) {
        continue
      }
      sessionContinuedCapabilities.push(entry)
    }
  }
  const continuedRegistryToolIDs = sessionContinuedCapabilities
    .filter((entry) => entry.executableRef.kind === "tool" && entry.executableRef.owner_ref === "tool-registry")
    .map((entry) => entry.executableRef.local_ref)
  const baseRegistryToolIDs = [...routineRegistryIDs, ...continuedRegistryToolIDs]
  const baseToolsCacheKey = input.surfaceCache
    ? JSON.stringify([
        input.occurrenceID,
        currentCatalog.snapshot.catalog_revision,
        executionHarnessProjection.projection_hash,
        input.model.providerID,
        input.model.api.id,
        input.model.api.npm,
        input.agentID,
        artifactSnapshotSource,
        baseRegistryToolIDs.includes("bash") ? Shell.forTool(Instance.directory, input.config) : undefined,
        baseRegistryToolIDs,
      ])
    : undefined
  const baseRegistryTools =
    input.surfaceCache && baseToolsCacheKey && input.surfaceCache.baseToolsKey === baseToolsCacheKey && input.surfaceCache.baseTools
      ? input.surfaceCache.baseTools
      : await ToolRegistry.exactRuntimeTools(
          { modelID: input.model.api.id, providerID: input.model.providerID },
          input.agent,
          input.agentID,
          input.config,
          baseRegistryToolIDs,
          { artifactSnapshotSource },
        )
  if (input.surfaceCache && baseToolsCacheKey && input.surfaceCache.baseToolsKey !== baseToolsCacheKey) {
    input.surfaceCache.baseToolsKey = baseToolsCacheKey
    input.surfaceCache.baseTools = baseRegistryTools
  }
  const baseRegistryToolsByID = new Map(baseRegistryTools.map((item) => [item.id, item]))
  const searchRegistryTool = baseRegistryToolsByID.get(CAPABILITY_SEARCH_TOOL_ID)
  let searchDefinition: ReturnType<typeof normalizedProviderToolDefinition> | undefined
  if (searchRegistryTool) {
    const preparedSearchTool = mountRegistryTool(searchRegistryTool.id, prepareRegistryTool(searchRegistryTool))
    searchDefinition = normalizedProviderToolDefinition(CAPABILITY_SEARCH_TOOL_ID, preparedSearchTool)
    const searchPayloadChars = providerToolDefinitionChars(searchDefinition)
    const searchPayloadTokens = providerToolDefinitionTokens(searchDefinition)
    if (
      searchPayloadChars > CAPABILITY_SEARCH_INITIAL_MAX_CHARS ||
      searchPayloadTokens > CAPABILITY_SEARCH_INITIAL_MAX_TOKENS
    ) {
      throw new Error(
        `Initial capability_search payload is ${searchPayloadChars} chars/${searchPayloadTokens} estimated tokens; maximum is ${CAPABILITY_SEARCH_INITIAL_MAX_CHARS}/${CAPABILITY_SEARCH_INITIAL_MAX_TOKENS}.`,
      )
    }
  }

  const routineRegistryTools = routineRegistryIDs
    .filter((toolID) => toolID !== CAPABILITY_SEARCH_TOOL_ID)
    .flatMap((toolID) => {
      const item = baseRegistryToolsByID.get(toolID)
      if (!item) return []
      return [{ toolID, tool: mountRegistryTool(toolID, prepareRegistryTool(item)) }]
    })

  const routineProjectedDefinitions: ReturnType<typeof normalizedProviderToolDefinition>[] = []
  for (const ref of permanentRefs.filter((ref) => ref.owner_ref !== "tool-registry" && !isSkillLoader(ref.local_ref))) {
    const owned = await runtimeToolOwner?.exact(ref.local_ref)
    if (!owned) continue
    extras[ref.local_ref] = owned
    const prepared = bindExtraTool(ref.local_ref, owned)
    routineProjectedDefinitions.push(normalizedProviderToolDefinition(ref.local_ref, prepared))
  }

  const exactSkillNameFromCatalog = (catalog: LiveCapabilityCatalog, ref: CapabilityRef): string => {
    const { behavior } = exactLiveCapabilityDescriptor(catalog, ref)
    if (
      (ref.kind === "skill" && behavior.kind === "open_skill") ||
      (ref.kind === "mission_skill" && behavior.kind === "open_mission_skill")
    ) {
      return behavior.name
    }
    throw new Error(`Skill capability ${CapabilityRefCodec.encode(ref)} has no exact matching loader behavior.`)
  }

  let cachedSkillGrantSnapshot:
    | {
        catalog: LiveCapabilityCatalog
        projection: HarnessProjection
        eligibilityGrantToolIDs: readonly string[]
        permitted: { production: string[]; mission: string[] }
      }
    | undefined

  const skillGrantSnapshotForCurrent = () => {
    if (
      cachedSkillGrantSnapshot &&
      cachedSkillGrantSnapshot.catalog === currentCatalog &&
      cachedSkillGrantSnapshot.projection === executionHarnessProjection
    ) {
      return cachedSkillGrantSnapshot
    }
    const grantedRefs = harnessGrantedRefs(executionHarnessProjection, "execute")
    const grantedToolIDs: string[] = []
    const production: string[] = []
    const mission: string[] = []
    for (const ref of grantedRefs) {
      if (ref.kind === "tool" || ref.kind === "mcp_tool") {
        grantedToolIDs.push(ref.local_ref)
      } else if (ref.kind === "skill" || ref.kind === "mission_skill") {
        try {
          const name = exactSkillNameFromCatalog(currentCatalog, ref)
          if (ref.kind === "skill") production.push(name)
          else mission.push(name)
        } catch {
          continue
        }
      }
    }
    const eligibilityGrantToolIDs = visibleExecutionToolIDs({
      toolIDs: grantedToolIDs,
      permission: executionPermission,
      switches: input.tools,
    })
    cachedSkillGrantSnapshot = {
      catalog: currentCatalog,
      projection: executionHarnessProjection,
      eligibilityGrantToolIDs,
      permitted: { production, mission },
    }
    return cachedSkillGrantSnapshot
  }

  const finalizeSkillSurface = async (availableToolNames: Iterable<string>) => {
    const providerToolNameSet = new Set(
      visibleExecutionToolIDs({
        toolIDs: [...availableToolNames],
        permission: executionPermission,
        switches: input.tools,
      }),
    )
    const grantSnapshot = skillGrantSnapshotForCurrent()
    const eligibilityToolNameSet = new Set(grantSnapshot.eligibilityGrantToolIDs)
    for (const name of providerToolNameSet) eligibilityToolNameSet.add(name)
    const skillRuntime = { ...input.agent, permission: executionPermission }
    const nativeMissionSurface = !runtimeContract?.identity && input.agentID === "mission"
    const activeSkillNames = nativeMissionSurface ? grantSnapshot.permitted.mission : grantSnapshot.permitted.production
    const skillSurfaceCacheKey = input.surfaceCache
      ? JSON.stringify([
          input.occurrenceID,
          currentCatalog.snapshot.catalog_revision,
          executionHarnessProjection.projection_hash,
          input.agentID,
          input.session.kind,
          [...eligibilityToolNameSet].sort(),
          explicitProductionSkillNames,
          activeSkillNames,
        ])
      : undefined
    const resolved =
      input.surfaceCache &&
      skillSurfaceCacheKey &&
      input.surfaceCache.skillSurfaceKey === skillSurfaceCacheKey &&
      input.surfaceCache.skillSurface
        ? input.surfaceCache.skillSurface
        : await resolveSkillTool({
            agent: skillRuntime,
            agentID: input.agentID,
            sessionKind: input.session.kind,
            config: input.config,
            runtimeContract,
            availableToolNames: eligibilityToolNameSet,
            explicitSkillNames: explicitProductionSkillNames,
            activeSkillNames,
          })
    if (input.surfaceCache && skillSurfaceCacheKey && input.surfaceCache.skillSurfaceKey !== skillSurfaceCacheKey) {
      input.surfaceCache.skillSurfaceKey = skillSurfaceCacheKey
      input.surfaceCache.skillSurface = resolved
    }
    const { surface, tool: resolvedSkillTool } = resolved
    const loaderID = resolvedSkillTool.id
    const loaderExposed = surface.tool_available && providerToolNameSet.has(loaderID)
    surfaceState.skillSurface = loaderExposed ? surface : { ...surface, tool_available: false }
    delete tools[loaderID === SkillTool.id ? MissionSkillTool.id : SkillTool.id]
    if (loaderExposed) {
      mountRegistryTool(loaderID, prepareRegistryTool(resolvedSkillTool), { declaredRuntimeFinalization: Boolean(runtimeContract?.identity) })
    } else {
      delete tools[loaderID]
    }
    return surfaceState.skillSurface
  }
  surfaceState.skillFinalizer = finalizeSkillSurface

  const initialToolNames = new Set(Object.keys(tools))
  for (const ref of permanentRefs) if (isSkillLoader(ref.local_ref)) initialToolNames.add(ref.local_ref)
  await finalizeSkillSurface(initialToolNames)

  const permanentSkillToolID = permanentRefs.find((ref) => isSkillLoader(ref.local_ref))?.local_ref
  const permanentSkillNormalizedDefinition =
    permanentSkillToolID && tools[permanentSkillToolID]
      ? normalizedProviderToolDefinition(permanentSkillToolID, tools[permanentSkillToolID]!)
      : undefined

  // Replay both earlier and current turns in activation order. Only carry-over
  // needs admission here. Current receipts have already spent their allowance.
  const continuedTools: ReturnType<typeof normalizedProviderToolDefinition>[] = []
  const continuedRefs: CapabilityRef[] = []
  const continuedExecutableRefs: Record<string, string> = {}
  let used: ReturnType<typeof carriedToolUsage>
  const mountRevealed = async (
    name: string,
    ref: CapabilityRef,
    registry: typeof baseRegistryToolsByID,
    carried?: CapabilityRef,
  ) => {
    if (Object.hasOwn(tools, name)) return
    const mount = (source: ProviderToolSource, tool: AITool, bind: () => AITool | undefined) => {
      if (!carried) return bind()
      const prepared = source === "registry" ? tool : prepareProviderTool({ name, source, model: input.model, tool })
      const definition = normalizedProviderToolDefinition(name, prepared)
      const next = carriedToolUsage(carried, definition, used)
      if (!next || !bind()) return
      used = next
      continuedTools.push(definition)
      continuedRefs.push(carried)
      continuedExecutableRefs[name] = CapabilityRefCodec.encode(ref)
    }
    try {
      if (ref.kind === "tool" && ref.owner_ref === "tool-registry") {
        if (projectedRegistryToolIDs && !projectedRegistryToolIDs.has(ref.local_ref)) return
        const item = registry.get(ref.local_ref)
        if (!item) return
        const prepared = prepareRegistryTool(item)
        mount("registry", prepared, () => mountRegistryTool(item.id, prepared))
        return
      }
      const extra = (await runtimeToolOwner?.exact(name)) ?? (await materializeExactProjectedExtension(name))
      if (extra) {
        mount("extra", extra, () => {
          const prepared = bindExtraTool(name, extra)
          extras[name] = extra
          return prepared
        })
      } else if (ref.kind === "mcp_tool") {
        const raw = await materializeLiveMcp(ref, currentCatalog)
        mount("mcp", raw, () => bindMcpTool(ref.local_ref, raw))
      }
    } catch (error) {
      log.warn("skipping unavailable revealed capability during live surface resolution", {
        sessionID: input.session.id,
        providerName: name,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  for (const entry of sessionContinuedCapabilities) {
    if (continuedTools.length >= CAPABILITY_REVEAL_MAX_ACTIVE_REFS) break
    await mountRevealed(entry.providerName, entry.executableRef, baseRegistryToolsByID, entry.requestedRef)
  }

  const searchBaseDefinition = capabilityRevealBaseDefinitions(
    [
      ...(searchDefinition ? [searchDefinition] : []),
      ...routineRegistryTools.map(({ toolID, tool: prepared }) => normalizedProviderToolDefinition(toolID, prepared)),
      ...routineProjectedDefinitions,
      ...(permanentSkillNormalizedDefinition ? [permanentSkillNormalizedDefinition] : []),
      ...continuedTools,
      ...(input.reservedProviderTools ?? []).map((reservation) =>
        normalizedProviderToolDefinition(reservation.name, reservation.tool),
      ),
    ],
    continuedExecutableRefs,
  )

  // Phase B: Fold monotonic reveal receipts (when capability_search is active on the surface)
  // and append active extensions in exact activation order.
  const occurrenceRevealParts = searchDefinition
    ? await capabilityRevealOccurrenceParts({
        sessionID: input.session.id,
        occurrenceID: input.occurrenceID,
      })
    : []
  const revealState = foldCapabilityRevealReceipts({
    occurrenceID: input.occurrenceID,
    parts: occurrenceRevealParts,
    baseDefinition: searchBaseDefinition,
  })
  turnCapabilityProjection = createTurnCapabilityProjection({
    occurrenceID: input.occurrenceID,
    harnessProjectionHash: executionHarnessProjection.projection_hash,
    catalogRevision: currentCatalog.snapshot.catalog_revision,
    state: revealState,
    permanentRefs: [...permanentRefs, ...continuedRefs],
  })
  surfaceState.capabilityProjection = turnCapabilityProjection
  surfaceState.routine = {
    permanentRefs: permanentRefs.filter((ref) => Object.hasOwn(tools, ref.local_ref)),
    visibleToolIDs: visibleOccurrenceToolIDs.filter((name) => !excludedProfileTools.has(name)),
  }

  const activeRegistryIDs = revealState.definitions
    .filter(
      (activation) =>
        activation.executable_ref.kind === "tool" &&
        activation.executable_ref.owner_ref === "tool-registry" &&
        !Object.hasOwn(tools, activation.provider_name),
    )
    .map((activation) => activation.executable_ref.local_ref)
  const activeRegistryByID = new Map(
    (
      await ToolRegistry.exactRuntimeTools(
        { modelID: input.model.api.id, providerID: input.model.providerID },
        input.agent,
        input.agentID,
        input.config,
        [...new Set(activeRegistryIDs)],
        { artifactSnapshotSource },
      )
    ).map((item) => [item.id, item]),
  )

  for (const activation of revealState.definitions) {
    await mountRevealed(activation.provider_name, activation.executable_ref, activeRegistryByID)
  }

  applyToolExecutionPolicy({
    tools,
    permission: executionPermission,
    switches: input.tools,
  })

  // Phase C: Bind live CapabilityRevealOwner for subsequent capability_search calls.
  const materializedCandidates: Record<string, AITool> = { ...tools }
  const materializeRevealCandidate = async (
    requestedRef: CapabilityRef,
    executableRef: CapabilityRef,
    catalog: LiveCapabilityCatalog,
  ) => {
    currentCatalog = catalog
    const providerName = executableRef.local_ref
    let executable = materializedCandidates[providerName]
    let source = toolSources.get(providerName)

    if (requestedRef.kind === "skill" || requestedRef.kind === "mission_skill") {
      const candidateNames = new Set(Object.keys(tools))
      candidateNames.add(providerName)
      const selectedName = exactSkillNameFromCatalog(catalog, requestedRef)
      const surface = await finalizeSkillSurface(candidateNames)
      if (!surface?.tool_available || !surface.skills.some((skill) => skill.name === selectedName && skill.enabled)) {
        throw new CapabilityRevealAuthorizationError(
          "execution_not_granted",
          `Current execution projection does not permit Skill ${selectedName} through ${providerName}.`,
        )
      }
      executable = tools[providerName]
      source = toolSources.get(providerName)
      if (executable) materializedCandidates[providerName] = executable
    }
    if (!executable) {
      const owned = await runtimeToolOwner?.exact(providerName)
      if (owned) {
        executable = prepareProviderTool({ name: providerName, source: "extra", model: input.model, tool: owned })
        source = "extra"
        materializedCandidates[providerName] = executable
      }
    }
    if (!executable && executableRef.kind === "tool" && executableRef.owner_ref === "tool-registry") {
      const [registryCandidate] = await ToolRegistry.exactRuntimeTools(
        { modelID: input.model.api.id, providerID: input.model.providerID },
        input.agent,
        input.agentID,
        input.config,
        [providerName],
        { artifactSnapshotSource },
      )
      if (registryCandidate) {
        executable = prepareRegistryTool(registryCandidate)
        source = "registry"
        materializedCandidates[providerName] = executable
      }
    }
    if (!executable && executableRef.kind === "tool" && executableRef.owner_ref !== "tool-registry") {
      const projected = await materializeExactProjectedExtension(providerName)
      if (projected) {
        executable = prepareProviderTool({ name: providerName, source: "extra", model: input.model, tool: projected })
        source = "extra"
        materializedCandidates[providerName] = executable
      }
    }
    if (!executable && Object.hasOwn(extras, providerName)) {
      executable = prepareProviderTool({
        name: providerName,
        source: "extra",
        model: input.model,
        tool: extras[providerName]!,
      })
      source = "extra"
      materializedCandidates[providerName] = executable
    }
    if (!executable && executableRef.kind === "mcp_tool") {
      const projected = await materializeExactProjectedExtension(providerName)
      if (projected) {
        executable = prepareProviderTool({ name: providerName, source: "extra", model: input.model, tool: projected })
        source = "extra"
      } else {
        const rawMcp = await materializeLiveMcp(executableRef, catalog)
        executable = prepareProviderTool({ name: providerName, source: "mcp", model: input.model, tool: rawMcp })
        source = "mcp"
      }
      materializedCandidates[providerName] = executable
    }
    if (!executable) {
      throw new Error(
        `Capability ${requestedRef.local_ref} resolves to ${providerName}, which is absent from the materialized owner surface.`,
      )
    }
    if (!source) throw new Error(`Capability executable ${providerName} has no exact Tool source binding.`)
    const reservedOwner = providerToolNameOwners.get(providerName)
    if (reservedOwner?.source === "structured") {
      const mcpAuthority = MCP.toolAuthorityBinding(executable as object)
      const stageAuthority = stageToolMaterializerBindingOf(executable as object)
      const incomingOwner: ProviderToolNameOwner =
        source === "registry"
          ? { source: "registry", ref: providerName }
          : source === "mcp"
            ? {
                source: "mcp",
                ref: mcpAuthority
                  ? `${mcpAuthority.serverID}:${mcpAuthority.configDigest}:${mcpAuthority.toolDigest}`
                  : providerName,
              }
            : {
                source: stageAuthority ? "stage" : "projected",
                ref: `${runtimeContract?.identity.agentID ?? input.agentID}:${providerName}`,
              }
      throw new ProviderToolNameCollisionError(providerName, reservedOwner, incomingOwner)
    }
    return { providerName, executableRef, tool: executable }
  }

  capabilityRevealOwner = createCapabilityRevealOwner({
    projectID: Instance.project.id,
    model: input.model,
    occurrenceID: input.occurrenceID,
    baseDefinition: searchBaseDefinition,
    loadLiveCatalog: async () => {
      const liveSource = input.resolveLiveGrants
        ? await input.resolveLiveGrants()
        : { grants: input.harnessGrants, config: input.config }
      const refreshed = await computeLiveCatalog(liveSource.grants, liveSource.config)
      currentCatalog = refreshed.catalog
      return { catalog: refreshed.catalog, harness: refreshed.harness }
    },
    resolveMissionSearchAuthority: input.resolveMissionSearchAuthority,
    materialize: materializeRevealCandidate,
  })

  // Phase D: Coordinate execution surface and wrap skill finalizer idempotently.
  coordinateResolvedToolExecutionSurface(tools)
  const finalizeWithCoordination = surfaceState.skillFinalizer
  if (finalizeWithCoordination) {
    surfaceState.skillFinalizer = async (availableToolNames) => {
      const surface = await finalizeWithCoordination(availableToolNames)
      coordinateResolvedToolExecutionSurface(tools)
      return surface
    }
  }
  return tools
}
