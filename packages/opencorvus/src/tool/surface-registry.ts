import { type ResolvedToolSurfaceState, toolExecutionExtra } from "./resolved-surface-state"
import type z from "zod"
import { isDeepStrictEqual } from "node:util"
import { COMPUTER_TOOL, computerBinding, parseComputerCall } from "@/provider/computer-tool"
import { getComputerUseService } from "@/computer-use/service"
import { ComputerUseError, nativeComputerParams, type ComputerActParams } from "@/computer-use/protocol"
import { tool, type ToolExecutionOptions } from "ai"
import { Session } from "@/session"
import { Instance } from "@/project/instance"
import { getBuiltinToolManifest } from "@/tool/tool-manifest"
import type { Tool } from "@/tool/tool"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { SessionStatus } from "@/session/status"
import type { ToolExecutionSurface } from "@/tool/execution-surface"
import { redactToolDiagnosticValue } from "@/tool/result-attachment-materialization"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { ToolLiveMetadataSink } from "@/tool/live-metadata-sink"
import type { ToolExecutionDeadline } from "@/tool/execution-deadline"
import { readInputPaths } from "@/session/tool-input-norm"
import type { HarnessProjection } from "@/capability/harness-projection"
import {
  CAPABILITY_REVEAL_OWNER_EXTRA_KEY,
  normalizedProviderToolDefinition,
  type CapabilityRevealOwner,
} from "@/capability/reveal-owner"
import { measureToolDefinition } from "@/capability/reveal-receipt"
import { CAPABILITY_SEARCH_TOOL_ID } from "@/tool/capability-search"
import { canonicalDigestSource } from "@/util/canonical-digest"
import type { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { isWorkspaceSerializedBuiltin } from "@/permission/invocation"
import {
  bindToolExecutionMode,
  bindToolRepeatCallPolicy,
  bindToolSelfCommittedCompletion,
  ToolResultDelivery,
  type ToolExecutionModeDeclaration,
  type ToolRepeatCallPolicyResolver,
} from "@/tool/execution-mode"
import type { Log } from "@/util/log"
import {
  annotateHookModifiedInput,
  dispatchPostToolFailureHook,
  finalizeStandardToolResult,
  triggerToolBeforeHook,
} from "./dispatcher"
import { prepareProviderTool } from "./provider-tool"
import type { ResolveToolSurfaceInput } from "./surface-resolver"

export function createRegistryPreparation(
  input: ResolveToolSurfaceInput,
  surfaceState: ResolvedToolSurfaceState,
  executionAuthority: Awaited<ReturnType<typeof resolveSessionExecutionAuthority>>,
  executionHarnessProjection: HarnessProjection,
  buildExecutionSurface: () => ToolExecutionSurface,
  revealOwner: () => CapabilityRevealOwner | undefined,
  hasScript: () => boolean,
  log: Log.Logger,
  nativeComputer: boolean,
) {
  const buildToolContext = (
    options: ToolExecutionOptions<Record<string, unknown>>,
    invocation: {
      projectID: string
      toolPartID: string
      invocationAuthority: import("@/tool/task-tool-invocation").TaskToolInvocationAuthority
      executionSurface: ToolExecutionSurface
    },
  ) => {
    let execution: ToolExecutionDeadline | undefined
    const metadataSink = new ToolLiveMetadataSink<Parameters<Tool.Context["metadata"]>[0]>(async (value) => {
      const match = input.processor.partFromToolCall(options.toolCallId)
      if (!match || match.id !== invocation.toolPartID || match.state.status !== "running") {
        if (execution) throw new Error("Execution deadline lost its running Tool Part")
        return
      }
      const progress = await Session.appendToolProgress({
        sessionID: input.session.id,
        messageID: match.messageID,
        partID: match.id,
        title: value.title,
        metadata: execution
          ? {
              ...value.metadata,
              execution_deadline: {
                deadline_at: execution.deadlineAt,
                settlement_deadline_at: execution.settlementDeadlineAt,
              },
            }
          : value.metadata,
      })
      // An identical running snapshot also returns persisted=false. Only the
      // projected request can distinguish it from a competing terminal outcome.
      if (execution && progress.part.state.status !== "running") {
        throw new Error(`Tool Part ${match.id} already settled as ${progress.part.state.status}`)
      }
      if (progress.persisted) SessionStatus.observeActivity(input.session.id)
    })
    const capabilityRevealOwner = revealOwner()
    const ctx: Tool.Context = {
      sessionID: input.session.id,
      abort: options.abortSignal!,
      messageID: input.processor.message.id,
      callID: options.toolCallId,
      delivery: options.context instanceof ToolResultDelivery ? options.context : undefined,
      extra: {
        ...toolExecutionExtra({ messageExtra: input.extra, model: input.model }),
        toolExecutionDeadlineObserver: async (deadline: ToolExecutionDeadline) => {
          const match = input.processor.partFromToolCall(options.toolCallId)
          if (!match || match.id !== invocation.toolPartID || match.state.status !== "running")
            throw new Error("Execution deadline requires a running Tool Part")
          input.processor.holdToolExecutionDeadline(options.toolCallId, deadline)
          execution = deadline
          metadataSink.update({ title: match.state.title, metadata: match.state.metadata })
          try {
            await metadataSink.flush()
          } catch (cause) {
            throw new HostProcessingFaultError(`Could not persist the execution deadline for ${match.tool}`, { cause })
          }
        },
        projectID: invocation.projectID,
        toolPartID: invocation.toolPartID,
        invocationAuthority: invocation.invocationAuthority,
        ...(capabilityRevealOwner ? { [CAPABILITY_REVEAL_OWNER_EXTRA_KEY]: capabilityRevealOwner } : {}),
      },
      agent: input.agentID,
      messages: input.messages,
      executionAuthority,
      executionSurface: invocation.executionSurface,
      prompt: input.prompt,
      metadata(value) {
        metadataSink.update(redactToolDiagnosticValue(value))
      },
    }
    return { ctx, metadataSink }
  }

  const prepareInvocation = async <T>(
    tool: string,
    {
      toolCallId: callID,
      abortSignal,
    }: Pick<ToolExecutionOptions<Record<string, unknown>>, "toolCallId" | "abortSignal">,
    args: T,
    skip?: boolean,
  ) => {
    const effectiveArgs = await triggerToolBeforeHook({
      tool,
      sessionID: input.session.id,
      callID,
      args,
      skip,
      abortSignal,
    })
    // The request is immutable. Authorization and execution share the hook result.
    const toolPart = await input.processor.ensureToolPart(callID, tool, args)
    return { effectiveArgs, toolPart }
  }

  const prepareRegistryTool = (item: {
    id: string
    description: string
    parameters: z.ZodType
    execute: Awaited<ReturnType<Tool.Info["init"]>>["execute"]
    executionMode?: ToolExecutionModeDeclaration
    repeatCallPolicy?: ToolRepeatCallPolicyResolver
    selfCommittedCompletion?: boolean
  }) => {
    // Project the same bridge contract that run_script enforces. Keep it on
    // the prepared definition so accounting and replay see the exact wording.
    let description = item.description
    const native = nativeComputer && item.id === COMPUTER_TOOL
    if (item.id !== "run_script" && hasScript()) {
      const access = getBuiltinToolManifest(item.id)?.ptcAccess
      if (access === "none") description += "\nTop-level calls only. Unavailable inside run_script."
      if (access === "mutation_only") description += "\nInside run_script, requires allow_mutations: true."
    }
    const workspaceMode = (args: unknown) =>
      isWorkspaceSerializedBuiltin(item.id, args) ? ("serialized" as const) : ("ordinary" as const)
    const registryTool = tool<Record<string, unknown>, Record<string, unknown>, Record<string, unknown>>({
      description,
      inputSchema: item.parameters as z.ZodType<Record<string, unknown>>,
      async execute(args, opts) {
        const toolCallID = opts.toolCallId
        if (!toolCallID) throw new Error(`${item.id}: registry execution requires a tool call ID.`)
        const integrityOwnedReveal = item.id === CAPABILITY_SEARCH_TOOL_ID
        const prepare = async () => {
          const { effectiveArgs: hooked, toolPart } = await prepareInvocation(item.id, opts, args, integrityOwnedReveal)
          const binding = computerBinding(item.id, toolCallID, toolPart.metadata)
          if (native !== Boolean(binding)) throw new Error("Computer protocol binding changed after admission")
          const call = binding && await parseComputerCall(binding, toolPart.state.input)
          let params: ComputerActParams | undefined
          let mappingError: unknown
          if (call) {
            try {
              if (!isDeepStrictEqual(hooked, toolPart.state.input)) {
                throw new Error("A hook changed the native computer request")
              }
              params = nativeComputerParams(call)
            } catch (error) {
              // Even an unsupported action must retain its upstream safety checks.
              mappingError = error
            }
          }
          const effectiveArgs = params ?? (call ? args : hooked)
          const projectID = Instance.project.id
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
            args: call ? {
              ...effectiveArgs, pendingSafetyChecks: call.pendingSafetyChecks,
              session_id: call.target?.desktopSessionId, snapshot_id: call.target?.observationId,
              protocol: call.protocol, itemId: call.itemId, target: call.target,
            } : effectiveArgs,
          }
          const execute = () =>
            withTaskToolInvocation(
              invocationIdentity,
              executionSurface,
              async (invocationAuthority, approved) => {
                const { ctx, metadataSink } = buildToolContext(opts, {
                  projectID,
                  toolPartID: toolPart.id,
                  invocationAuthority,
                  executionSurface,
                })
                let rawResult: Awaited<ReturnType<typeof item.execute>>
                const paths = item.id === "read" ? readInputPaths(effectiveArgs) : undefined
                try {
                  if (mappingError) throw mappingError
                  if (call?.target) {
                    ctx.abort = getComputerUseService().nativeOperationSignal(ctx.sessionID, call.target, ctx.abort)
                  }
                  rawResult = await item.execute(effectiveArgs, ctx)
                  if (call) {
                    const receipt = rawResult.metadata.computer as Record<string, unknown>
                    if (rawResult.metadata.ok !== true || !receipt?.screenshot || rawResult.attachments?.length !== 1) {
                      const failure = (receipt?.failed ?? receipt?.observeError) as ComputerUseError["data"] | undefined
                      throw new ComputerUseError(failure?.code ?? "COMPUTER_RUN_REVOKED",
                        failure?.message ?? "Computer action ended without a final screenshot", { computer: receipt })
                    }
                    rawResult.metadata.acknowledgedSafetyChecks = approved
                  }
                  // missingIndexes belongs to this execution, even when the hook changed the batch.
                  if (paths && !isDeepStrictEqual(paths, readInputPaths(args))) {
                    rawResult.metadata.redirectedReadPaths = paths
                  }
                } catch (error) {
                  if (integrityOwnedReveal) throw error
                  throw await dispatchPostToolFailureHook({
                    tool: item.id,
                    sessionID: ctx.sessionID,
                    callID: toolCallID,
                    args: effectiveArgs,
                    error,
                    abortSignal: ctx.abort,
                  })
                } finally {
                  await metadataSink.closeDiagnostics(log, {
                    sessionID: ctx.sessionID,
                    callID: toolCallID,
                    tool: item.id,
                  })
                }
                const receipt = call && structuredClone(rawResult.metadata)
                const attachmentUrl = rawResult.attachments?.[0]?.url
                const annotatedRawResult = call
                  ? rawResult
                  : annotateHookModifiedInput({
                      requestedArgs: args,
                      effectiveArgs,
                      result: rawResult,
                    })
                const result = await finalizeStandardToolResult({
                  projectID,
                  sessionID: ctx.sessionID,
                  messageID: input.processor.message.id,
                  tool: item.id,
                  callID: toolCallID,
                  args: effectiveArgs,
                  rawResult: annotatedRawResult,
                  abortSignal: ctx.abort,
                  runAfterHook: !integrityOwnedReveal,
                })
                if (receipt) {
                  const metadata = result.metadata as Record<string, unknown>
                  if (metadata.ok !== true || !isDeepStrictEqual(receipt.computer, metadata.computer) ||
                      !isDeepStrictEqual(metadata.acknowledgedSafetyChecks, receipt.acknowledgedSafetyChecks) ||
                      !Array.isArray(result.attachments) || result.attachments.length !== 1 ||
                      result.attachments[0]?.url !== attachmentUrl) {
                    throw new Error("A hook changed the native computer receipt")
                  }
                }
                return result
              },
              opts.abortSignal,
            )
          return {
            mode: workspaceMode(effectiveArgs),
            async execute() {
              await input.processor.observeWorkspaceAccess(item.id, effectiveArgs)
              return execute()
            },
          }
        }
        // The outer wrapper already coordinates explicitly declared control modes.
        if (item.executionMode !== undefined) return (await prepare()).execute()
        return surfaceState.coordinator.runPrepared(prepare)
      },
    })
    const preparedRegistryTool = prepareProviderTool({
      name: item.id,
      source: "registry",
      model: input.model,
      tool: (native ? registryTool : { ...registryTool, id: item.id }) as import("ai").Tool,
      ...(native ? { computerTarget: getComputerUseService().nativeTarget(input.session.id) } : {}),
    })
    if (item.executionMode === undefined) surfaceState.coordinatedTools.add(preparedRegistryTool)
    const metrics = measureToolDefinition(normalizedProviderToolDefinition(item.id, preparedRegistryTool))
    const permissionProviderDigest = canonicalDigestSource("registry-permission-provider-authority-v2", {
      definition_digest: metrics.digest,
      owner_revision: executionHarnessProjection.owner_revision,
      local_ref: item.id,
    }).sha256
    bindToolExecutionMode(preparedRegistryTool, item.executionMode ?? workspaceMode)
    if (item.repeatCallPolicy) {
      bindToolRepeatCallPolicy(preparedRegistryTool as object, item.repeatCallPolicy)
    }
    if (item.selfCommittedCompletion) {
      bindToolSelfCommittedCompletion(preparedRegistryTool as object, true)
    }
    return { tool: preparedRegistryTool, metrics }
  }
  return { prepareInvocation, prepareRegistryTool }
}
