import z from "zod"
import {
  asSchema,
  InvalidToolInputError,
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
import { AttachmentStore } from "@/storage/attachment-store"
import { materializeMcpToolResult, materializedMcpAttachmentsToFileParts } from "@/mcp/materialize"
import { ProviderSchema } from "@/provider/schema"
import { artifactSnapshotSourceForRuntimeContract } from "@/build/merge-back-publication-authority"
import { EffectiveConfig } from "@/config/effective"
import { ConversationCapability } from "@/conversation/capability"
import { Plugin } from "@/plugin"
import { ToolRegistry } from "@/tool/registry"
import { MCP } from "@/mcp"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { browserMcpPermissionKeyOf } from "@/mcp/browser/permission-plan"
import { computerMcpPermissionKeyOf } from "@/mcp/computer/permission-plan"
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
import {
  cloneToolInputForPersistence,
  materializeToolResultInlineAttachments,
  redactToolDiagnosticValue,
} from "@/tool/result-attachment-materialization"
import { ToolLiveMetadataSink } from "@/tool/live-metadata-sink"
import { assertToolExecutionDeadline, type ToolExecutionDeadline } from "@/tool/execution-deadline"
import type { Config } from "@/config/config"
import { decodeDataUrlBase64Bytes } from "@/session/text-mime"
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
  normalizedProviderToolDefinition,
  type CapabilityRevealOwner,
  type MissionCapabilitySearchAuthority,
} from "@/capability/reveal-owner"
import {
  CAPABILITY_SEARCH_INITIAL_MAX_CHARS,
  CAPABILITY_SEARCH_INITIAL_MAX_TOKENS,
  capabilityRevealBaseDefinitions,
  createTurnCapabilityProjection,
  foldCapabilityRevealReceipts,
  providerToolDefinitionChars,
  providerToolDefinitionDigest,
  providerToolDefinitionTokens,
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
import { assertToolResultControlPreserved, toolResultControl } from "@/session/tool-result-control"
import { isWorkspaceSerializedBuiltin } from "@/permission/invocation"
import {
  bindToolExecutionMode,
  bindToolRepeatCallPolicy,
  copyToolCoordinationBindings,
  ToolTurnExecutionCoordinator,
  toolDecisionDeclarationOf,
  toolExecutionModeOf,
  type ToolExecutionModeDeclaration,
  type ToolRepeatCallPolicyResolver,
} from "@/tool/execution-mode"
import { internalStageToolBindingOf, stageToolMaterializerBindingOf } from "@/agent/stage-tool-materializer"
import { Log } from "@/util/log"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"

const log = Log.create({ service: "tool.surface-resolver" })

export type ProviderToolSource = "registry" | "mcp" | "extra" | "structured"

export class ToolInputSchemaError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "ToolInputSchemaError"
  }
}

const resolvedToolSkillSurfaces = new WeakMap<Record<string, AITool>, ResolvedSkillSurface>()
const resolvedToolSkillFinalizers = new WeakMap<
  Record<string, AITool>,
  (availableToolNames: Iterable<string>) => Promise<ResolvedSkillSurface | undefined>
>()
const resolvedProviderToolNameOwners = new WeakMap<Record<string, AITool>, Map<string, ProviderToolNameOwner>>()
const resolvedTurnCapabilityProjections = new WeakMap<Record<string, AITool>, TurnCapabilityProjectionV3>()
const resolvedPermanentToolRefs = new WeakMap<Record<string, AITool>, readonly CapabilityRef[]>()
const resolvedToolExecutionSurfaces = new WeakMap<
  Record<string, AITool>,
  {
    coordinator: ToolTurnExecutionCoordinator
    coordinatedTools: WeakSet<object>
  }
>()

export function visibleChatSkillNames(messages: readonly Message.WithParts[]): string[] {
  const currentUserMessage = messages.findLast((message) => message.info.role === "user")
  if (!currentUserMessage) return []
  const names = new Set<string>()
  for (const part of currentUserMessage.parts) {
    if (part.type !== "text" || (part.source !== undefined && part.source !== "user")) continue
    for (const directive of visibleMentionDirectiveRanges(part.text)) {
      if (directive.kind === "skill") names.add(directive.value)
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
  const finalize = resolvedToolSkillFinalizers.get(tools)
  if (!finalize) return resolvedToolSkillSurfaces.get(tools)
  return await finalize(availableToolNames)
}

export function skillSurfaceForResolvedTools(tools: Record<string, AITool>) {
  return resolvedToolSkillSurfaces.get(tools)
}

export function capabilityProjectionForResolvedTools(tools: Record<string, AITool>) {
  return resolvedTurnCapabilityProjections.get(tools)
}

export function permanentToolRefsForResolvedTools(tools: Record<string, AITool>) {
  return resolvedPermanentToolRefs.get(tools)
}

export function executionCoordinatorForResolvedTools(tools: Record<string, AITool>) {
  return resolvedToolExecutionSurfaces.get(tools)?.coordinator
}

export function bindReservedProviderTool(
  tools: Record<string, AITool>,
  name: string,
  owner: ProviderToolNameOwner,
  value: AITool,
): void {
  const owners = resolvedProviderToolNameOwners.get(tools)
  if (!owners) throw new Error("Resolved Tool surface is missing its Provider name authority")
  admitProviderToolName(owners, name, owner)
  tools[name] = value
}

export function coordinateResolvedToolExecutionSurface(tools: Record<string, AITool>): void {
  const surface = resolvedToolExecutionSurfaces.get(tools)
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

function stringifyToolInput(args: unknown): string {
  try {
    return JSON.stringify(args) ?? String(args)
  } catch {
    return String(args)
  }
}

function invalidProviderToolInput(toolName: string, args: unknown, cause: unknown): InvalidToolInputError {
  return new InvalidToolInputError({
    toolName,
    toolInput: stringifyToolInput(args),
    cause,
  })
}

function materializeProviderToolInput(
  toolName: string,
  model: Provider.Model,
  inputSchema: unknown,
  args: unknown,
): unknown {
  try {
    return ProviderSchema.materializeInput(model, inputSchema, args)
  } catch (err) {
    throw invalidProviderToolInput(toolName, args, err)
  }
}

async function materializeProviderToolExecutionInput(input: {
  name: string
  model: Provider.Model
  inputSchema: unknown
  args: unknown
}): Promise<unknown> {
  type ValidationResult = { success: true; value: unknown } | { success: false; error: unknown }
  const schema = asSchema(input.inputSchema as never) as {
    validate?: (args: unknown) => Promise<ValidationResult>
  }
  const args = materializeProviderToolInput(input.name, input.model, input.inputSchema, input.args)
  if (typeof schema.validate !== "function") return args

  let result: ValidationResult
  try {
    result = await schema.validate(args)
  } catch (err) {
    throw invalidProviderToolInput(input.name, args, err)
  }
  if (result.success) return result.value
  throw invalidProviderToolInput(input.name, args, result.error)
}

const providerBoundSchemaCache = new WeakMap<
  object,
  Map<string, ReturnType<typeof ProviderSchema.input>>
>()
const MAX_MODEL_VARIANTS_PER_SCHEMA = 32

export interface TurnToolSurfaceCache {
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
      this.baseToolsKey = undefined
      this.baseTools = undefined
      this.skillSurfaceKey = undefined
      this.skillSurface = undefined
    },
  }
}

export function providerBoundInputSchema(input: {
  name: string
  source: ProviderToolSource
  model: Provider.Model
  inputSchema: unknown
}) {
  if (input.inputSchema === undefined || input.inputSchema === null) {
    throw new ToolInputSchemaError(`tool ${input.name} from ${input.source} is missing inputSchema`)
  }
  const cacheKey = `${input.model.providerID}\0${input.model.api.id}\0${input.model.api.npm}`
  const schemaObj = typeof input.inputSchema === "object" ? (input.inputSchema as object) : undefined
  if (schemaObj) {
    const existing = providerBoundSchemaCache.get(schemaObj)?.get(cacheKey)
    if (existing !== undefined) return existing
  }
  try {
    const resolved = ProviderSchema.input(input.model, input.inputSchema)
    if (schemaObj) {
      let byModel = providerBoundSchemaCache.get(schemaObj)
      if (!byModel) {
        byModel = new Map()
        providerBoundSchemaCache.set(schemaObj, byModel)
      }
      byModel.set(cacheKey, resolved)
      while (byModel.size > MAX_MODEL_VARIANTS_PER_SCHEMA) {
        const oldest = byModel.keys().next().value
        if (!oldest) break
        byModel.delete(oldest)
      }
    }
    return resolved
  } catch (err) {
    throw new ToolInputSchemaError(
      `tool ${input.name} from ${input.source} has invalid inputSchema: ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err instanceof Error ? err : undefined },
    )
  }
}

export function prepareProviderTool(input: {
  name: string
  source: ProviderToolSource
  model: Provider.Model
  tool: AITool
}): AITool {
  type ToolWithExecution = AITool & {
    inputSchema?: unknown
    toModelOutput?: unknown
    execute?: (...args: any[]) => any
  }
  const raw = input.tool as ToolWithExecution
  const execute = raw.execute
  const prepared = {
    ...(input.tool as any),
    inputSchema: providerBoundInputSchema({
      name: input.name,
      source: input.source,
      model: input.model,
      inputSchema: raw.inputSchema,
    }),
    ...(typeof execute === "function"
      ? {
          async execute(args: unknown, options: ToolExecutionOptions<Record<string, unknown>>) {
            const materializedArgs = await materializeProviderToolExecutionInput({
              name: input.name,
              model: input.model,
              inputSchema: raw.inputSchema,
              args,
            })
            return execute(materializedArgs, options)
          },
        }
      : {}),
    ...(typeof raw.toModelOutput === "function"
      ? {}
      : {
          toModelOutput: (args: unknown) => Message.toolResultToModelOutput(args, input.model),
        }),
  } as AITool
  copyToolCoordinationBindings(input.tool as object, prepared as object)
  MCP.copyAppToolBinding(input.tool as object, prepared as object)
  if (log.enabled("DEBUG")) {
    const schemaPayload = asSchema((prepared as { inputSchema?: unknown }).inputSchema as never).jsonSchema
    const rootType =
      schemaPayload && typeof schemaPayload === "object" && "type" in schemaPayload
        ? (schemaPayload as { type?: unknown }).type
        : undefined
    log.debug("prepared provider tool schema", {
      source: input.source,
      tool: input.name,
      rootType,
      schemaChars: JSON.stringify(schemaPayload ?? {}).length,
    })
  }
  return prepared
}

export async function materializeToolResultAttachments(attachments: unknown): Promise<unknown> {
  if (!Array.isArray(attachments)) return attachments
  return Promise.all(
    attachments.map(async (attachment: unknown) => {
      if (!attachment || typeof attachment !== "object" || Array.isArray(attachment)) return attachment
      const file = attachment as Record<string, unknown>
      if (typeof file.url !== "string" || typeof file.mime !== "string") return attachment
      if (!file.url.startsWith("data:")) return attachment
      const bytes = decodeDataUrlBase64Bytes(
        file.url,
        `ToolSurfaceResolver.materializeToolResultAttachments ${typeof file.filename === "string" ? file.filename : file.mime}`,
      )
      const ref = await AttachmentStore.write(
        Instance.project.id,
        bytes,
        file.mime,
        typeof file.filename === "string" ? file.filename : undefined,
      )
      return {
        ...file,
        url: ref.url,
        mime: ref.mime,
      }
    }),
  )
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
  const browserPermissionKey = browserMcpPermissionKeyOf(raw)
  const computerPermissionKey = computerMcpPermissionKeyOf(raw)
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
      browserPermissionKey ||
      computerPermissionKey ||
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
    !browserPermissionKey &&
    !computerPermissionKey &&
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
    !browserPermissionKey &&
    !computerPermissionKey &&
    !mcpAuthorityBinding &&
    !projectedBinding &&
    !stageMaterializerBinding &&
    !internalStageBinding &&
    !nativeTaskBinding
  ) {
    throw new Error(`Projected Tool ${name} is missing its immutable authorization binding`)
  }
  const stampParts = (input: unknown): unknown => {
    if (!input || !Array.isArray(input)) return input
    return input.map((part: any) => ({
      ...part,
      id: typeof part?.id === "string" && part.id.length > 0 ? part.id : Identifier.ascending("part"),
      sessionID: ctx.sessionID,
      messageID: ctx.messageID,
    }))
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
        providerKind: browserPermissionKey
          ? ("browser" as const)
          : computerPermissionKey
            ? ("computer" as const)
            : ctx.mcpAppLifecycle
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
      const executeProjectedTool = () =>
        withTaskToolInvocation(invocationIdentity, ctx.executionSurface(), (invocationAuthority) =>
          execute(args, {
            ...(options && typeof options === "object" ? (options as Record<string, unknown>) : {}),
            opencorvus: {
              ...invocationIdentity,
              visibleToolName: name,
              invocationAuthority,
            },
          }),
        )
      if (assertExactMcpCurrent) {
        try {
          await assertExactMcpCurrent()
        } catch (error) {
          if (ctx.mcpAppLifecycle?.started(toolCallID)) {
            await ctx.mcpAppLifecycle.fail(toolCallID, toolInput, error)
          }
          throw error
        }
      }
      try {
        await ctx.mcpAppLifecycle?.input(toolCallID, toolInput)
        const result = await executeProjectedTool()
        const rawMcpResult = result && typeof result === "object" ? MCP.appToolResult(result as object) : undefined
        if (ctx.mcpAppLifecycle) {
          if (!rawMcpResult) throw new Error(`${name}: scoped MCP App tool did not retain its protocol result`)
          await ctx.mcpAppLifecycle.complete(toolCallID, toolInput, rawMcpResult)
        }
        const normalized = await materializeToolResultInlineAttachments({
          projectID: invocationIdentity.projectID,
          value: normalizeToolResult(result),
        })
        const materializedAttachments = await materializeToolResultAttachments(normalized.attachments)
        return {
          ...normalized,
          ...(materializedAttachments !== undefined ? { attachments: stampParts(materializedAttachments) } : {}),
          ...(normalized.display !== undefined ? { display: stampParts(normalized.display) } : {}),
        }
      } catch (error) {
        const signal = (options as { abortSignal?: AbortSignal } | undefined)?.abortSignal
        if (ctx.mcpAppLifecycle) {
          if (signal?.aborted) {
            await ctx.mcpAppLifecycle.cancel(toolCallID, toolInput, "Tool execution cancelled")
          } else {
            await ctx.mcpAppLifecycle.fail(toolCallID, toolInput, error)
          }
        }
        throw await dispatchPostToolFailureHook({
          tool: name,
          sessionID: ctx.sessionID,
          callID: toolCallID,
          args: toolInput,
          error,
          abortSignal: signal,
        })
      }
    },
  } as AITool
  copyToolCoordinationBindings(raw as object, wrappedTool as object)
  return wrappedTool
}

const NON_ENRICHABLE_TOOL_ERROR_NAMES = new Set([
  "AbortError",
  "ExecutionCancellationError",
  "McpCatalogBindingStaleError",
  "PermissionRejectedError",
  "PermissionDeniedError",
  "PermissionApprovalRequiredError",
  "CapabilityRevealAuthorizationError",
])

async function dispatchPostToolFailureHook(input: {
  tool: string
  sessionID: string
  callID: string
  args: unknown
  error: unknown
  abortSignal?: AbortSignal
}): Promise<unknown> {
  if (input.abortSignal?.aborted || isExecutionCancellationError(input.error)) {
    return input.error
  }
  const errorName =
    input.error && typeof input.error === "object" && "name" in input.error
      ? String((input.error as { name?: unknown }).name)
      : ""
  const primaryMessage = input.error instanceof Error ? input.error.message : String(input.error)
  const failureOutput: { output: string; feedback: string[] } = {
    output: primaryMessage,
    feedback: [],
  }
  try {
    await Plugin.dispatchLifecycleHook({
      name: "tool.execute.failure",
      projectDir: Instance.directory,
      input: {
        tool: input.tool,
        sessionID: input.sessionID,
        callID: input.callID,
        args: input.args,
        error: primaryMessage,
      },
      output: failureOutput,
    })
  } catch (hookError) {
    log.warn("PostToolUseFailure hook failed; preserving original tool error", {
      tool: input.tool,
      sessionID: input.sessionID,
      callID: input.callID,
      error: hookError instanceof Error ? hookError.message : String(hookError),
    })
    return input.error
  }

  let enrichedMessage = failureOutput.output
  if (enrichedMessage === primaryMessage && failureOutput.feedback.length > 0) {
    enrichedMessage = `${primaryMessage}\n\n${failureOutput.feedback.join("\n\n")}`
  }
  if (enrichedMessage === primaryMessage || NON_ENRICHABLE_TOOL_ERROR_NAMES.has(errorName)) {
    return input.error
  }

  if (input.error instanceof Error) {
    const wrapped = new Error(enrichedMessage, { cause: input.error })
    wrapped.name = input.error.name
    if (input.error.stack) wrapped.stack = input.error.stack
    return wrapped
  }
  return new Error(enrichedMessage, { cause: input.error })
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
  reservedProviderTools?: readonly { name: string; owner: ProviderToolNameOwner; tool: AITool }[]
  prompt: Tool.Context["prompt"]
  resolveLiveGrants?: () => Promise<{ grants: HarnessGrantSet; config: Config.Info }>
  resolveMissionSearchAuthority?: (sessionID: string) => Promise<MissionCapabilitySearchAuthority>
  /** Optional occurrence-scoped, revision-keyed cache avoiding redundant ToolRegistry/Skill re-init on unchanged consecutive steps. */
  surfaceCache?: TurnToolSurfaceCache
}

export async function resolveToolSurface(input: ResolveToolSurfaceInput): Promise<Record<string, AITool>> {
  using _ = log.time("resolveToolSurface")
  const tools: Record<string, AITool> = {}
  resolvedToolExecutionSurfaces.set(tools, {
    coordinator: new ToolTurnExecutionCoordinator({
      committedDecision: input.committedDecision,
    }),
    coordinatedTools: new WeakSet<object>(),
  })
  const toolSources = new Map<string, ProviderToolSource>()
  const providerToolNameOwners = new Map<string, ProviderToolNameOwner>()
  resolvedProviderToolNameOwners.set(tools, providerToolNameOwners)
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
    ? {
        catalog: input.liveCatalog,
        harness: bindHarnessProjection(input.harnessGrants, {
          catalogRevision: input.liveCatalog.snapshot.catalog_revision,
        }),
        visibleToolIDs: visibleExecutionToolIDs({
          toolIDs: [
            ...(await ToolRegistry.projectableRuntimeToolIDs(
              { modelID: input.model.api.id, providerID: input.model.providerID },
              input.agent,
              input.config,
              harnessGrantedRefs(input.harnessGrants, "execute")
                .filter((ref) => ref.kind === "tool" && ref.owner_ref === "tool-registry")
                .map((ref) => ref.local_ref),
            )),
            ...harnessGrantedRefs(input.harnessGrants, "execute")
              .filter((ref) => ref.owner_ref !== "tool-registry")
              .map((ref) => ref.local_ref),
          ],
          permission: executionPermission,
          switches: input.tools,
        }),
      }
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

  const bindRegistryTool = (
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
    },
    options: { declaredRuntimeFinalization?: boolean; bind?: boolean } = {},
  ) => {
    let permissionProviderDigest: string | undefined
    const registryTool = tool({
      id: item.id as any,
      description: item.description,
      inputSchema: item.parameters as any,
      async execute(args, opts) {
        const toolCallID = opts.toolCallId
        if (!toolCallID) throw new Error(`${item.id}: registry execution requires a tool call ID.`)
        const integrityOwnedReveal = item.id === CAPABILITY_SEARCH_TOOL_ID
        let effectiveArgs = args
        if (!integrityOwnedReveal) {
          const beforeHookOutput = await Plugin.trigger(
            "tool.execute.before",
            { tool: item.id, sessionID: input.session.id, callID: toolCallID },
            {
              args:
                effectiveArgs && typeof effectiveArgs === "object" && !Array.isArray(effectiveArgs)
                  ? { ...(effectiveArgs as Record<string, unknown>) }
                  : effectiveArgs,
            },
          )
          effectiveArgs = beforeHookOutput.args
        }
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
          const result = await materializeToolResultInlineAttachments({ projectID, value: rawResult })
          const hostControl = toolResultControl(result.metadata)
          const materializedAttachments = await materializeToolResultAttachments(result.attachments)
          const output = {
            ...result,
            attachments: Array.isArray(materializedAttachments)
              ? materializedAttachments.map((attachment) => ({
                  ...attachment,
                  id: Identifier.ascending("part"),
                  sessionID: ctx.sessionID,
                  messageID: input.processor.message.id,
                }))
              : undefined,
            display: Array.isArray(result.display)
              ? result.display.map((part) => ({
                  ...part,
                  id: Identifier.ascending("part"),
                  sessionID: ctx.sessionID,
                  messageID: input.processor.message.id,
                }))
              : undefined,
          }
          if (!integrityOwnedReveal) {
            await Plugin.trigger(
              "tool.execute.after",
              { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID, args: effectiveArgs },
              output,
            )
          }
          assertToolResultControlPreserved(hostControl, output.metadata)
          return materializeToolResultInlineAttachments({ projectID, value: output })
        })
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
    if (options.bind !== false) {
      admitProviderToolName(
        providerToolNameOwners,
        item.id,
        { source: "registry", ref: item.id },
        { declaredRuntimeFinalization: options.declaredRuntimeFinalization },
      )
      tools[item.id] = preparedRegistryTool
      toolSources.set(item.id, "registry")
    }
    return preparedRegistryTool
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
        const beforeHookOutput = await Plugin.trigger(
          "tool.execute.before",
          { tool: key, sessionID: input.session.id, callID: opts.toolCallId },
          {
            args:
              args && typeof args === "object" && !Array.isArray(args)
                ? { ...(args as Record<string, unknown>) }
                : args,
          },
        )
        const effectiveArgs = beforeHookOutput.args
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
        return withTaskToolInvocation(invocationIdentity, ctx.executionSurface, async () => {
          if (assertExactMcpCurrent) {
            try {
              await assertExactMcpCurrent()
            } catch (error) {
              if (mcpAppLifecycle?.started(opts.toolCallId)) {
                await mcpAppLifecycle.fail(opts.toolCallId, effectiveArgs, error)
              }
              throw error
            }
          }
          try {
            await mcpAppLifecycle?.input(opts.toolCallId, effectiveArgs)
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
              serverName: mcpAuthorityBinding.serverID,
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
              attachments: materializedMcpAttachmentsToFileParts({
                attachments: materialized.attachments,
                sessionID: ctx.sessionID,
                messageID: input.processor.message.id,
              }),
              content: result.content,
            }
          } catch (error) {
            if (mcpAppLifecycle) {
              if (opts.abortSignal?.aborted) {
                await mcpAppLifecycle.cancel(opts.toolCallId, effectiveArgs, "Tool execution cancelled")
              } else {
                await mcpAppLifecycle.fail(opts.toolCallId, effectiveArgs, error)
              }
            }
            throw await dispatchPostToolFailureHook({
              tool: key,
              sessionID: ctx.sessionID,
              callID: opts.toolCallId,
              args: effectiveArgs,
              error,
              abortSignal: opts.abortSignal,
            })
          }
        })
      },
    } as AITool
    const prepared = prepareProviderTool({ name: key, source: "mcp", model: input.model, tool: mcpTool })
    tools[key] = prepared
    toolSources.set(key, "mcp")
    if (mcpAuthorityBinding.readOnlyHint === true && !mcpAppLifecycle) {
      readOnlyDynamicSurfaceTools.set(key, {
        name: key,
        source: "mcp",
        description: typeof item.description === "string" ? item.description : undefined,
        async invoke(rawArgs, bridgedCallID, abort) {
          const beforeHookOutput = await Plugin.trigger(
            "tool.execute.before",
            { tool: key, sessionID: input.session.id, callID: bridgedCallID },
            {
              args:
                rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
                  ? { ...(rawArgs as Record<string, unknown>) }
                  : rawArgs,
            },
          )
          const effectiveArgs = beforeHookOutput.args
          const surfaceSnapshot = buildExecutionSurface()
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
          )
          await Plugin.trigger(
            "tool.execute.after",
            { tool: key, sessionID: input.session.id, callID: bridgedCallID, args: effectiveArgs },
            result,
          )
          const materialized = await materializeMcpToolResult({
            projectID: Instance.project.id,
            result,
            serverName: mcpAuthorityBinding.serverID,
          })
          const truncated = await Truncate.output(
            materialized.text,
            { sessionID: input.session.id, executionAuthority },
            surfaceSnapshot,
          )
          return {
            title: key,
            output: truncated.content,
            metadata: {
              ...materialized.metadata,
              truncated: truncated.truncated,
              ...(truncated.truncated && truncated.outputPath ? { outputPath: truncated.outputPath } : {}),
            },
            attachments: materializedMcpAttachmentsToFileParts({
              attachments: materialized.attachments,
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
  const permanentRefs = routineToolRefs({
    harness: executionHarnessProjection,
    visibleToolIDs: visibleOccurrenceToolIDs,
  })
  const baseRegistryToolIDs = permanentRefs
    .filter((ref) => ref.owner_ref === "tool-registry" && !isSkillLoader(ref.local_ref))
    .map((ref) => ref.local_ref)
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
    const preparedSearchTool = bindRegistryTool(searchRegistryTool)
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

  const routineRegistryTools = baseRegistryToolIDs
    .filter((toolID) => toolID !== CAPABILITY_SEARCH_TOOL_ID)
    .flatMap((toolID) => {
      const item = baseRegistryToolsByID.get(toolID)
      if (!item) return []
      return [{ toolID, tool: bindRegistryTool(item) }]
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

  const permittedSkillNamesFromCatalog = (catalog: LiveCapabilityCatalog, grants: HarnessGrantSet | HarnessProjection) => {
    const refs = harnessGrantedRefs(grants, "execute")
    const production: string[] = []
    const mission: string[] = []
    for (const ref of refs) {
      if (ref.kind !== "skill" && ref.kind !== "mission_skill") continue
      try {
        const name = exactSkillNameFromCatalog(catalog, ref)
        if (ref.kind === "skill") production.push(name)
        else mission.push(name)
      } catch {
        continue
      }
    }
    return { production, mission }
  }

  const finalizeSkillSurface = async (availableToolNames: Iterable<string>) => {
    const providerToolNameSet = new Set(
      visibleExecutionToolIDs({
        toolIDs: [...availableToolNames],
        permission: executionPermission,
        switches: input.tools,
      }),
    )
    const eligibilityToolNameSet = new Set(
      visibleExecutionToolIDs({
        toolIDs: harnessGrantedRefs(executionHarnessProjection, "execute")
          .filter((ref) => ref.kind === "tool" || ref.kind === "mcp_tool")
          .map((ref) => ref.local_ref),
        permission: executionPermission,
        switches: input.tools,
      }),
    )
    for (const name of providerToolNameSet) eligibilityToolNameSet.add(name)
    const skillRuntime = { ...input.agent, permission: executionPermission }
    const nativeMissionSurface = !runtimeContract?.identity && input.agentID === "mission"
    const permitted = permittedSkillNamesFromCatalog(currentCatalog, executionHarnessProjection)
    const activeSkillNames = nativeMissionSurface ? permitted.mission : permitted.production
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
    resolvedToolSkillSurfaces.set(tools, surface)
    const loaderID = resolvedSkillTool.id
    delete tools[loaderID === SkillTool.id ? MissionSkillTool.id : SkillTool.id]
    if (surface.tool_available && providerToolNameSet.has(loaderID)) {
      bindRegistryTool(resolvedSkillTool, runtimeContract?.identity ? { declaredRuntimeFinalization: true } : {})
    } else {
      delete tools[loaderID]
    }
    return surface
  }
  resolvedToolSkillFinalizers.set(tools, finalizeSkillSurface)

  const initialToolNames = new Set(Object.keys(tools))
  for (const ref of permanentRefs) if (isSkillLoader(ref.local_ref)) initialToolNames.add(ref.local_ref)
  await finalizeSkillSurface(initialToolNames)

  const permanentSkillToolID = permanentRefs.find((ref) => isSkillLoader(ref.local_ref))?.local_ref
  const permanentSkillNormalizedDefinition =
    permanentSkillToolID && tools[permanentSkillToolID]
      ? normalizedProviderToolDefinition(permanentSkillToolID, tools[permanentSkillToolID]!)
      : undefined

  const searchBaseDefinition = capabilityRevealBaseDefinitions([
    ...(searchDefinition ? [searchDefinition] : []),
    ...routineRegistryTools.map(({ toolID, tool: prepared }) => normalizedProviderToolDefinition(toolID, prepared)),
    ...routineProjectedDefinitions,
    ...(permanentSkillNormalizedDefinition ? [permanentSkillNormalizedDefinition] : []),
    ...(input.reservedProviderTools ?? []).map((reservation) =>
      normalizedProviderToolDefinition(reservation.name, reservation.tool),
    ),
  ])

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
    permanentRefs,
  })
  resolvedTurnCapabilityProjections.set(tools, turnCapabilityProjection)
  resolvedPermanentToolRefs.set(tools, permanentRefs)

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

  // Materialize revealed extensions strictly in monotonic activation order to preserve KV Cache prefix.
  for (const activation of revealState.definitions) {
    const providerName = activation.provider_name
    if (Object.hasOwn(tools, providerName)) continue
    const ref = activation.executable_ref
    try {
      if (ref.kind === "tool" && ref.owner_ref === "tool-registry") {
        if (projectedRegistryToolIDs && !projectedRegistryToolIDs.has(ref.local_ref)) continue
        const item = activeRegistryByID.get(ref.local_ref)
        if (item) bindRegistryTool(item)
        continue
      }
      const owned = await runtimeToolOwner?.exact(providerName)
      if (owned) {
        extras[providerName] = owned
        bindExtraTool(providerName, owned)
        continue
      }
      const projected = await materializeExactProjectedExtension(providerName)
      if (projected) {
        extras[providerName] = projected
        bindExtraTool(providerName, projected)
        continue
      }
      if (ref.kind === "mcp_tool") {
        const rawMcp = await materializeLiveMcp(ref, currentCatalog)
        bindMcpTool(ref.local_ref, rawMcp)
      }
    } catch (error) {
      // Live hot-reload resilience: if a previously revealed extension was removed or disabled,
      // skip it gracefully rather than failing the whole turn with a stale-catalog error.
      log.warn("skipping unavailable revealed capability during live surface resolution", {
        sessionID: input.session.id,
        providerName,
        error: error instanceof Error ? error.message : String(error),
      })
    }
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
        executable = bindRegistryTool(registryCandidate, { bind: false })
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
  const finalizeWithCoordination = resolvedToolSkillFinalizers.get(tools)
  if (finalizeWithCoordination) {
    resolvedToolSkillFinalizers.set(tools, async (availableToolNames) => {
      const surface = await finalizeWithCoordination(availableToolNames)
      coordinateResolvedToolExecutionSurface(tools)
      return surface
    })
  }
  return tools
}
