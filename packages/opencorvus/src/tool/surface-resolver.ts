import {
  type ResolvedToolSurfaceState,
  resolvedToolSurfaces,
  visibleChatSkillNames,
  coordinateResolvedToolExecutionSurface,
  type TurnToolSurfaceCache,
  isSkillLoader,
  resolveSkillTool,
} from "./resolved-surface-state"
import { scriptInputJsonSchema } from "@/provider/tool-execution-input"
import type { Tool as AITool, ToolExecutionOptions } from "ai"
import { Message } from "@/session/message"
import { Session } from "@/session"
import type { Provider } from "@/provider/provider"
import { protocolCapabilities } from "@/provider/protocol-resolver"
import { Instance } from "@/project/instance"
import { Shell } from "@/shell/shell"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { McpAppResultFields } from "@/interactive-artifact/schema"
import { artifactSnapshotSourceForRuntimeContract } from "@/build/merge-back-publication-authority"
import { EffectiveConfig } from "@/config/effective"
import { ConversationCapability } from "@/conversation/capability"
import { Plugin } from "@/plugin"
import { ToolRegistry } from "@/tool/registry"
import { MCP } from "@/mcp"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { mcpToolProviderKind } from "@/mcp/provider-kind"
import type { SessionProcessor } from "@/session/processor"
import { MissionSkillTool, SkillTool } from "@/tool/skill"
import type { Tool } from "@/tool/tool"
import { admitProviderToolName, ProviderToolNameCollisionError, type ProviderToolNameOwner } from "@/tool/provider-name-authority"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { PermissionAuthority } from "@/permission/authority"
import { CapabilityRules } from "@/capability/rules"
import { CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { Truncate } from "@/tool/truncation"
import {
  applyToolExecutionPolicy,
  bindSurfaceTools,
  createToolExecutionSurface,
  visibleExecutionToolIDs,
  type SurfaceBridgedTool,
} from "@/tool/execution-surface"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { toolResultFileParts } from "@/tool/result-attachment-materialization"
import type { Config } from "@/config/config"
import { sessionRuntimeToolOwner, SessionRuntimeContractStore } from "@/session/runtime-contract"
import { createMcpAppToolLifecycle, mcpAppAuthorityForRuntimeTool } from "@/interactive-artifact/mcp-app-lifecycle"
import { bindHarnessProjection, harnessGrantedRefs, type HarnessGrantSet, type HarnessProjection } from "@/capability/harness-projection"
import type { LiveCapabilityCatalog } from "@/capability/catalog-binding"
import { RuntimeCapabilityCatalog } from "@/tool/capability-runtime-catalog"
import {
  CapabilityRevealAuthorizationError,
  capabilityRevealOccurrenceParts,
  createCapabilityRevealOwner,
  exactLiveCapabilityDescriptor,
  canReplayCapability,
  normalizedProviderToolDefinition,
  persistedPriorSessionRevealedCapabilities,
  type CapabilityRevealOwner,
  type MissionCapabilitySearchAuthority,
} from "@/capability/reveal-owner"
import {
  CAPABILITY_REVEAL_MAX_ACTIVE_REFS,
  CAPABILITY_SEARCH_INITIAL_MAX_CHARS,
  CAPABILITY_SEARCH_INITIAL_MAX_TOKENS,
  summarizeToolMeasurements,
  carriedToolUsage,
  createTurnCapabilityProjection,
  activatedCapability,
  capabilityRevealState,
  readCapabilityRevealReceipts,
  type ActivatedCapability,
  measureToolDefinition,
  type MeasuredToolDefinition,
  type PriorSessionRevealedCapability,
  type TurnCapabilityProjectionV3,
} from "@/capability/reveal-receipt"
import { CAPABILITY_SEARCH_TOOL_ID } from "@/tool/capability-search"
import { routineToolRefs } from "@/capability/routine-tools"
import { sameExpertSquadPackageRevision } from "@/expert-squad/package-revision"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { resolvePinnedTaskSchedulerTurnProjection } from "@/engine/task-package-projection"
import { resolveSessionExecutionAuthority, runtimeExecutionOwner } from "@/engine/task-session-lineage"
import { ToolTurnExecutionCoordinator } from "@/tool/execution-mode"
import { Log } from "@/util/log"
import { runWithMcpAppFailureGuard, triggerToolBeforeHook } from "./dispatcher"
import { prepareProviderTool, providerBoundInputSchema } from "./provider-tool"
import { wrapExtraTool } from "./surface-extra"
import { createRegistryPreparation } from "./surface-registry"
export {
  visibleChatSkillNames,
  toolExecutionExtra,
  finalizeResolvedToolSkillSurface,
  skillSurfaceForResolvedTools,
  capabilityProjectionForResolvedTools,
  routineSurfaceForResolvedTools,
  executionCoordinatorForResolvedTools,
  bindReservedProviderTool,
  coordinateResolvedToolExecutionSurface,
  type TurnToolSurfaceCache,
  createTurnToolSurfaceCache,
} from "./resolved-surface-state"

export { prepareProviderTool, providerBoundInputSchema }

const log = Log.create({ service: "tool.surface-resolver" })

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

export async function projectExecutionToolIDs(input: {
  agent: SessionAgentRuntime
  model: Provider.Model
  config: Config.Info
  grants: HarnessGrantSet
  permission: CapabilityRules.Ruleset
  switches?: Record<string, boolean>
}) {
  const registryIDs: string[] = []
  const externalIDs: string[] = []
  for (const ref of harnessGrantedRefs(input.grants, "execute")) {
    if (ref.kind === "mcp_tool" || (ref.kind === "tool" && ref.owner_ref !== "tool-registry")) {
      externalIDs.push(ref.local_ref)
    } else if (ref.kind === "tool") {
      registryIDs.push(ref.local_ref)
    }
  }
  const projectable = await ToolRegistry.projectableRuntimeToolIDs(
    { modelID: input.model.api.id, providerID: input.model.providerID },
    input.agent,
    input.config,
    registryIDs,
  )
  return visibleExecutionToolIDs({
    toolIDs: [...new Set([...projectable, ...externalIDs])],
    permission: input.permission,
    switches: input.switches,
  })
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
  for (const reservation of input.reservedProviderTools ?? []) {
    admitProviderToolName(providerToolNameOwners, reservation.name, reservation.owner)
  }

  const executionPermission = CapabilityRules.merge(input.agent.permission, input.session.permission)
  const runtimeContract = SessionRuntimeContractStore.get(input.session.id)
  const executionAuthority = await resolveSessionExecutionAuthority({
    sessionID: input.session.id,
    projectID: Instance.project.id,
    expected: runtimeExecutionOwner(runtimeContract?.identity),
  })
  const artifactSnapshotSource = runtimeContract
    ? artifactSnapshotSourceForRuntimeContract(runtimeContract)
    : "current_task_project"

  const computeLiveCatalog = async (
    grants: HarnessGrantSet,
    liveConfig: Config.Info,
  ) => {
    const visibleToolIDs = await projectExecutionToolIDs({
      agent: input.agent,
      config: liveConfig,
      grants,
      model: input.model,
      permission: executionPermission,
      switches: input.tools,
    })
    const catalog = await RuntimeCapabilityCatalog.snapshot({
      config: liveConfig,
      sessionID: input.session.id,
      agentID: input.agentID,
      executionToolIDs: visibleToolIDs,
      missionAgent: input.agent,
      harnessGrants: grants,
      permission: executionPermission,
      toolSwitches: input.tools,
    })
    const harness = bindHarnessProjection(catalog.missionGrants ?? grants, { catalogRevision: catalog.snapshot.catalog_revision })
    return { catalog, harness, visibleToolIDs }
  }

  const initialLive = await computeLiveCatalog(input.harnessGrants, input.config)

  let currentCatalog: LiveCapabilityCatalog & Pick<typeof initialLive.catalog, "missionSurface"> = initialLive.catalog
  const executionHarnessProjection = initialLive.harness
  const visibleOccurrenceToolIDs = initialLive.visibleToolIDs

  let capabilityRevealOwner: CapabilityRevealOwner | undefined
  let turnCapabilityProjection: TurnCapabilityProjectionV3 | undefined

  const createAppLifecycle = (item: AITool) => {
    const binding = MCP.appToolBinding(item)
    if (binding) return createMcpAppToolLifecycle({
      sessionID: input.session.id,
      messageID: input.processor.message.id,
      binding,
      authority: mcpAppAuthorityForRuntimeTool(item),
    })
  }

  const dynamicSurfaceTools = new Map<string, SurfaceBridgedTool>()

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
    if (dynamicSurfaceTools.size > 0) {
      bindSurfaceTools(surface, dynamicSurfaceTools.values())
    }
    return surface
  }

  const { prepareInvocation, prepareRegistryTool } = createRegistryPreparation(
    input, surfaceState, executionAuthority, executionHarnessProjection, buildExecutionSurface,
    () => capabilityRevealOwner, () => baseRegistryToolsByID.has("run_script"), log,
    protocolCapabilities(input.model).tools.nativeComputer,
  )

  const mountRegistryTool = (name: string, prepared: AITool, options?: { declaredRuntimeFinalization?: boolean }) => {
    admitProviderToolName(providerToolNameOwners, name, { source: "registry", ref: name }, options)
    tools[name] = prepared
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

  const mcpProviderBinding = (key: string, item: AITool) => {
    const authority = MCP.toolAuthorityBinding(item)
    if (!authority) throw new Error(`MCP Tool ${key} is missing its authorization binding`)
    const owner: ProviderToolNameOwner = {
      source: "mcp",
      ref: `${authority.serverID}:${authority.configDigest}:${authority.toolDigest}`,
    }
    return { authority, owner }
  }

  const prepareMcpTool = (key: string, item: AITool) => {
    const execute = item.execute
    if (!execute) return
    const { authority: mcpAuthorityBinding, owner } = mcpProviderBinding(key, item)
    const assertExactMcpCurrent = MCP.exactToolAssertion(item)
    let mcpAppLifecycle = createAppLifecycle(item)
    const mcpProviderKind = mcpToolProviderKind({
      serverID: mcpAuthorityBinding.serverID,
      isMcpApp: Boolean(mcpAppLifecycle),
    })
    const mcpTool = {
      ...item,
      async execute(args: Record<string, unknown>, opts: ToolExecutionOptions<Record<string, unknown>>) {
        const { effectiveArgs, toolPart } = await prepareInvocation(key, opts, args)
        const executionSurface = buildExecutionSurface()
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
          args: effectiveArgs,
        }
        return withTaskToolInvocation(invocationIdentity, executionSurface, () =>
          runWithMcpAppFailureGuard({
            tool: key,
            sessionID: input.session.id,
            callID: opts.toolCallId,
            args: effectiveArgs,
            abortSignal: opts.abortSignal,
            assertExactMcpCurrent,
            mcpAppLifecycle,
            async execute() {
              const result = await execute(effectiveArgs, opts)
              await Plugin.trigger(
                "tool.execute.after",
                { tool: key, sessionID: input.session.id, callID: opts.toolCallId, args: effectiveArgs, abortSignal: opts.abortSignal },
                result,
              )
              const materialized = await materializeMcpToolResult({
                projectID: Instance.project.id,
                result,
                signal: opts.abortSignal,
              })
              const truncated = await Truncate.output(
                materialized.text,
                { sessionID: input.session.id, executionAuthority },
                executionSurface,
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
                  sessionID: input.session.id,
                  messageID: input.processor.message.id,
                }),
                ...(mcpAppLifecycle ? McpAppResultFields.parse(result) : { content: result.content }),
              }
            },
          }),
          opts.abortSignal,
        )
      },
    } as AITool
    const prepared = prepareProviderTool({ name: key, source: "mcp", model: input.model, tool: mcpTool })
    const mount = () => {
      admitProviderToolName(providerToolNameOwners, key, owner)
      if (mcpAppLifecycle) mcpAppLifecycle = input.processor.registerMcpAppToolLifecycle(key, mcpAppLifecycle)
      tools[key] = prepared
      if (mcpAppLifecycle) return
      const mcpInputSchema = scriptInputJsonSchema((item as { inputSchema?: unknown }).inputSchema)
      dynamicSurfaceTools.set(key, {
        name: key,
        source: "mcp",
        readonly: mcpAuthorityBinding.readOnlyHint === true,
        description: typeof item.description === "string" ? item.description : undefined,
        ...(mcpInputSchema ? { inputSchema: mcpInputSchema } : {}),
        async invoke(rawArgs, bridgedCallID, abort) {
          const hook = { tool: key, sessionID: input.session.id, callID: bridgedCallID, abortSignal: abort }
          const args = await triggerToolBeforeHook({ ...hook, args: rawArgs })
          return runWithMcpAppFailureGuard({
            ...hook, args, assertExactMcpCurrent,
            execute: async () => {
              const projectID = Instance.project.id
              const messageID = input.processor.message.id
              const result = await PermissionAuthority.authorizeAndExecute(
                {
                  projectID, sessionID: hook.sessionID, messageID, toolCallID: bridgedCallID,
                  providerKind: mcpProviderKind,
                  providerID: mcpAuthorityBinding.serverID,
                  providerDigest: `${mcpAuthorityBinding.configDigest}:${mcpAuthorityBinding.toolDigest}`,
                  toolName: key, args,
                },
                async () => execute(args, { toolCallId: bridgedCallID, messages: [], abortSignal: abort, context: undefined }),
                abort,
              )
              await Plugin.trigger("tool.execute.after", { ...hook, args }, result)
              // Preserve the complete intermediate text for the script to parse.
              const materialized = await materializeMcpToolResult({ projectID, result, signal: abort })
              return {
                title: key,
                output: materialized.text,
                metadata: { ...materialized.metadata, truncated: false },
                attachments: toolResultFileParts(materialized.attachments, { sessionID: hook.sessionID, messageID }),
              }
            },
          })
        },
      })
    }
    return { tool: prepared, mount }
  }

  const extraProviderOwner = (name: string): ProviderToolNameOwner => ({
    source: runtimeToolOwner?.kind(name) === "stage" ? "stage" : "projected",
    ref: `${runtimeContract?.identity.agentID ?? input.agentID}:${name}`,
  })

  const prepareExtraTool = (name: string, extraTool: AITool) => {
    const ctx: Parameters<typeof wrapExtraTool>[2] = {
      sessionID: input.session.id,
      messageID: input.processor.message.id,
      executionSurface: buildExecutionSurface,
      ensureToolPart: (toolCallID, toolName, toolInput) => input.processor.ensureToolPart(toolCallID, toolName, toolInput),
      mcpAppLifecycle: createAppLifecycle(extraTool),
    }
    const wrapped = wrapExtraTool(name, extraTool, ctx)
    const prepared = prepareProviderTool({ name, source: "extra", model: input.model, tool: wrapped })
    const mount = () => {
      admitProviderToolName(providerToolNameOwners, name, extraProviderOwner(name), { declaredRuntimeShadow: true })
      if (ctx.mcpAppLifecycle) ctx.mcpAppLifecycle = input.processor.registerMcpAppToolLifecycle(name, ctx.mcpAppLifecycle)
      tools[name] = prepared
      extras[name] = extraTool
    }
    return { tool: prepared, mount }
  }

  // Phase A: Immutable permanent base tools in deterministic canonical order.
  const explicitProductionSkillNames = runtimeContract?.identity || ConversationCapability.isAgentID(input.agentID)
    ? visibleChatSkillNames(input.messages, runtimeContract?.identity ? undefined : input.processor.message)
    : []
  const runtimeProfile = Plugin.activeRuntimeProfile()
  const permanentRefs = routineToolRefs({
    harness: executionHarnessProjection,
    visibleToolIDs: visibleOccurrenceToolIDs,
    runtimeProfile,
  })
  const routineRegistryIDs = permanentRefs
    .filter((ref) => ref.owner_ref === "tool-registry" && !isSkillLoader(ref.local_ref))
    .map((ref) => ref.local_ref)
  const excludedProfileTools = new Set(runtimeProfile.toolSurface.excludeTools ?? [])
  const visibleOccurrenceToolIDSet = new Set(visibleOccurrenceToolIDs)
  const routineRegistryIDSet = new Set(routineRegistryIDs)
  const canRestore = ({ requestedRef, executableRef, providerName }: PriorSessionRevealedCapability) => {
    if (executableRef.kind === "tool" && executableRef.owner_ref === "tool-registry") {
      if (!visibleOccurrenceToolIDSet.has(providerName) || (projectedRegistryToolIDs && !projectedRegistryToolIDs.has(providerName))) {
        return false
      }
    } else if (!visibleExecutionToolIDs({
      toolIDs: [providerName], permission: executionPermission, switches: input.tools,
    }).length) return false
    return canReplayCapability(currentCatalog, executionHarnessProjection, requestedRef, executableRef, providerName)
  }
  const searchEnabled = routineRegistryIDSet.has(CAPABILITY_SEARCH_TOOL_ID)
  const sessionContinuedCapabilities = searchEnabled
    ? persistedPriorSessionRevealedCapabilities({
        sessionID: input.session.id,
        agentID: input.agentID,
        occurrenceID: input.occurrenceID,
        cache: input.surfaceCache?.searchReceipts,
      }).filter((entry) =>
        !isSkillLoader(entry.providerName) && !routineRegistryIDSet.has(entry.providerName) &&
        !excludedProfileTools.has(entry.providerName) && canRestore(entry))
    : []
  const receipts = searchEnabled ? readCapabilityRevealReceipts({
    occurrenceID: input.occurrenceID,
    parts: capabilityRevealOccurrenceParts({ sessionID: input.session.id, occurrenceID: input.occurrenceID }),
  }) : []
  const currentReveals = receipts
    .flatMap((receipt) => receipt.activated)
    .map(({ requested_ref, executable_ref, provider_name }) => ({
      requestedRef: requested_ref, executableRef: executable_ref, providerName: provider_name,
    }))
    .filter(canRestore)
  const restoredRegistryIDs = [...sessionContinuedCapabilities, ...currentReveals]
    .filter(({ executableRef }) => executableRef.kind === "tool" && executableRef.owner_ref === "tool-registry")
    .map((entry) => entry.executableRef.local_ref)
  const baseRegistryToolIDs = [...new Set([...routineRegistryIDs, ...restoredRegistryIDs])]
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
  const baseMeasurements: MeasuredToolDefinition[] = []
  const mountRoutineRegistryTool = (id: string) => {
    const item = baseRegistryToolsByID.get(id)
    if (!item) return
    const { tool, metrics } = prepareRegistryTool(item)
    mountRegistryTool(id, tool)
    baseMeasurements.push(metrics)
    return metrics
  }
  const search = searchEnabled && mountRoutineRegistryTool(CAPABILITY_SEARCH_TOOL_ID)
  if (search && (search.chars > CAPABILITY_SEARCH_INITIAL_MAX_CHARS || search.tokens > CAPABILITY_SEARCH_INITIAL_MAX_TOKENS)) {
    throw new Error(
      `Initial capability_search payload is ${search.chars} chars/${search.tokens} estimated tokens; maximum is ${CAPABILITY_SEARCH_INITIAL_MAX_CHARS}/${CAPABILITY_SEARCH_INITIAL_MAX_TOKENS}.`,
    )
  }
  for (const id of routineRegistryIDs) {
    if (id !== CAPABILITY_SEARCH_TOOL_ID) mountRoutineRegistryTool(id)
  }

  for (const ref of permanentRefs.filter((ref) => ref.owner_ref !== "tool-registry" && !isSkillLoader(ref.local_ref))) {
    const owned = await runtimeToolOwner?.exact(ref.local_ref)
    if (!owned) continue
    const { tool, mount } = prepareExtraTool(ref.local_ref, owned)
    mount()
    baseMeasurements.push(measureToolDefinition(normalizedProviderToolDefinition(ref.local_ref, tool)))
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

  const finalizeSkillSurface = async (availableToolNames: Iterable<string>, initialBase?: MeasuredToolDefinition[]) => {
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
            missionSurface: currentCatalog.missionSurface,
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
      const { tool, metrics } = prepareRegistryTool(resolvedSkillTool)
      mountRegistryTool(loaderID, tool, { declaredRuntimeFinalization: Boolean(runtimeContract?.identity) })
      initialBase?.push(metrics)
    } else {
      delete tools[loaderID]
    }
    return surfaceState.skillSurface
  }
  surfaceState.skillFinalizer = finalizeSkillSurface

  const initialToolNames = new Set(Object.keys(tools))
  for (const ref of permanentRefs) if (isSkillLoader(ref.local_ref)) initialToolNames.add(ref.local_ref)
  await finalizeSkillSurface(initialToolNames, baseMeasurements)

  // Restored tools share one allowance and one binding path, in activation order.
  const continuedRefs: CapabilityRef[] = []
  const continuedExecutableRefs: Record<string, string> = {}
  let used: ReturnType<typeof carriedToolUsage>
  const mountedPermanent = permanentRefs.filter((ref) => Object.hasOwn(tools, ref.local_ref))
  const bound = new Map(mountedPermanent.map((ref) => [ref.local_ref, CapabilityRefCodec.encode(ref)]))
  const mountRevealed = async ({ providerName: name, requestedRef, executableRef: ref }: PriorSessionRevealedCapability) => {
    const encoded = CapabilityRefCodec.encode(ref)
    if (Object.hasOwn(tools, name)) {
      return bound.get(name) === encoded ? normalizedProviderToolDefinition(name, tools[name]!) : undefined
    }
    const admit = ({ tool, mount }: { tool: AITool; mount: () => void }) => {
      const definition = normalizedProviderToolDefinition(name, tool)
      const next = carriedToolUsage(requestedRef, definition, used)
      if (!next) return
      mount()
      used = next
      bound.set(name, encoded)
      return definition
    }
    try {
      if (ref.kind === "tool" && ref.owner_ref === "tool-registry") {
        const item = baseRegistryToolsByID.get(ref.local_ref)
        if (!item) return
        const { tool } = prepareRegistryTool(item)
        return admit({ tool, mount: () => mountRegistryTool(item.id, tool) })
      }
      const extra = (await runtimeToolOwner?.exact(name)) ?? (await materializeExactProjectedExtension(name))
      if (extra) return admit(prepareExtraTool(name, extra))
      if (ref.kind === "mcp_tool") {
        const prepared = prepareMcpTool(name, await materializeLiveMcp(ref, currentCatalog))
        if (prepared) return admit(prepared)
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
    if (continuedRefs.length >= CAPABILITY_REVEAL_MAX_ACTIVE_REFS) break
    if (Object.hasOwn(tools, entry.providerName)) continue
    const definition = await mountRevealed(entry)
    if (!definition) continue
    baseMeasurements.push(measureToolDefinition(definition))
    continuedRefs.push(entry.requestedRef)
    continuedExecutableRefs[entry.providerName] = CapabilityRefCodec.encode(entry.executableRef)
  }

  for (const { name, tool } of input.reservedProviderTools ?? []) {
    baseMeasurements.push(measureToolDefinition(normalizedProviderToolDefinition(name, tool)))
  }
  const searchBaseDefinition = summarizeToolMeasurements(baseMeasurements, continuedExecutableRefs)

  // Phase B: A receipt preserves the original request. Its active definition
  // and cost come from the tool actually bound for this step.
  const active = new Map<string, ActivatedCapability>()
  for (const entry of currentReveals) {
    if (active.size >= CAPABILITY_REVEAL_MAX_ACTIVE_REFS) break
    const key = CapabilityRefCodec.encode(entry.requestedRef)
    if (active.has(key)) continue
    const definition = await mountRevealed(entry)
    if (definition) active.set(key, activatedCapability(entry.requestedRef, entry.executableRef, definition))
  }
  const revealState = capabilityRevealState(receipts, searchBaseDefinition, active)
  turnCapabilityProjection = createTurnCapabilityProjection({
    occurrenceID: input.occurrenceID,
    harnessProjectionHash: executionHarnessProjection.projection_hash,
    catalogRevision: currentCatalog.snapshot.catalog_revision,
    state: revealState,
    permanentRefs: [...mountedPermanent, ...continuedRefs],
  })
  surfaceState.capabilityProjection = turnCapabilityProjection
  surfaceState.routine = {
    catalog: initialLive.catalog,
    permanentRefs: mountedPermanent,
    visibleToolIDs: visibleOccurrenceToolIDs.filter((name) => !excludedProfileTools.has(name)),
    explicitSkillNames: explicitProductionSkillNames,
  }

  applyToolExecutionPolicy({
    tools,
    permission: executionPermission,
    switches: input.tools,
  })

  // Phase C: Bind live CapabilityRevealOwner for subsequent capability_search calls.
  const materializeRevealCandidate = async (
    requestedRef: CapabilityRef,
    executableRef: CapabilityRef,
    catalog: LiveCapabilityCatalog,
  ) => {
    currentCatalog = catalog
    const providerName = executableRef.local_ref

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
    }

    // A later search in this batch may select the same leaf against a new catalog.
    // Only mounted tools have a binding on this surface.
    const owner = providerToolNameOwners.get(providerName)
    if (owner && owner.source !== "structured" && Object.hasOwn(tools, providerName)) {
      return { providerName, executableRef, tool: tools[providerName]! }
    }

    const candidate = (tool: AITool, incoming: ProviderToolNameOwner) => {
      if (owner?.source === "structured") throw new ProviderToolNameCollisionError(providerName, owner, incoming)
      return { providerName, executableRef, tool }
    }
    const registry = executableRef.kind === "tool" && executableRef.owner_ref === "tool-registry"
    const extra = (await runtimeToolOwner?.exact(providerName)) ??
      (registry ? undefined : await materializeExactProjectedExtension(providerName))
    if (extra) {
      return candidate(
        prepareProviderTool({ name: providerName, source: "extra", model: input.model, tool: extra }),
        extraProviderOwner(providerName),
      )
    }
    if (registry) {
      const [item] = await ToolRegistry.exactRuntimeTools(
        { modelID: input.model.api.id, providerID: input.model.providerID },
        input.agent,
        input.agentID,
        input.config,
        [providerName],
        { artifactSnapshotSource },
      )
      if (item) return candidate(prepareRegistryTool(item).tool, { source: "registry", ref: providerName })
    }
    if (executableRef.kind === "mcp_tool") {
      const raw = await materializeLiveMcp(executableRef, catalog)
      return candidate(
        prepareProviderTool({ name: providerName, source: "mcp", model: input.model, tool: raw }),
        mcpProviderBinding(providerName, raw).owner,
      )
    }
    throw new Error(
      `Capability ${requestedRef.local_ref} resolves to ${providerName}, which is absent from the materialized owner surface.`,
    )
  }

  capabilityRevealOwner = createCapabilityRevealOwner({
    occurrenceID: input.occurrenceID,
    initialState: revealState,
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
