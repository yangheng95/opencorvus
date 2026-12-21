import type { Tool as AITool, ToolExecutionOptions } from "ai"
import { Message } from "@/session/message"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import { Session } from "@/session"
import { Instance } from "@/project/instance"
import { McpAppResultFields } from "@/interactive-artifact/schema"
import { MCP } from "@/mcp"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { assertNativeTaskToolBinding, nativeTaskToolBindingOf } from "@/tool/native-task-tool-binding"
import { bindProjectedTaskToolRuntime, projectedTaskToolRuntimeBindingOf } from "@/tool/task-tool-execution-scope"
import { projectedMcpToolMetadata } from "@/tool/projected-task-tool-runtime-binding"
import { type ToolExecutionSurface } from "@/tool/execution-surface"
import { normalizeToolInput } from "@/session/tool-input-norm"
import { sessionRuntimeToolOwner, SessionRuntimeContractStore } from "@/session/runtime-contract"
import type { createMcpAppToolLifecycle } from "@/interactive-artifact/mcp-app-lifecycle"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { copyToolCoordinationBindings } from "@/tool/execution-mode"
import { internalStageToolBindingOf, stageToolMaterializerBindingOf } from "@/agent/stage-tool-materializer"
import { finalizeStandardToolResult, runWithMcpAppFailureGuard } from "./dispatcher"

export function wrapExtraTool(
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
  const execute = raw.execute
  if (!execute) return raw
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
  if (!mcpAuthorityBinding && !projectedBinding && !nativeTaskBinding && runtimeContract) {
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
    ...raw,
    async execute(args: unknown, options: ToolExecutionOptions<Record<string, unknown>>) {
      const toolCallID = options?.toolCallId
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
      const signal = options?.abortSignal
      return runWithMcpAppFailureGuard({
        tool: name,
        sessionID: ctx.sessionID,
        callID: toolCallID,
        args: toolInput,
        abortSignal: signal,
        assertExactMcpCurrent,
        mcpAppLifecycle: ctx.mcpAppLifecycle,
        async execute() {
          const result = await withTaskToolInvocation(
            invocationIdentity,
            ctx.executionSurface(),
            async (invocationAuthority) => {
              const executionOptions = {
                ...options,
                opencorvus: {
                  ...invocationIdentity,
                  visibleToolName: name,
                  invocationAuthority,
                },
              }
              const value = await execute(args, executionOptions)
              if (!ctx.mcpAppLifecycle) return value
              const protocol = value && typeof value === "object" ? MCP.appToolResult(value) : undefined
              if (!protocol) throw new Error(`${name}: scoped MCP App tool did not retain its protocol result`)
              return { ...value, ...McpAppResultFields.parse(protocol) }
            },
            signal,
          )
          return finalizeStandardToolResult({
            projectID: invocationIdentity.projectID,
            sessionID: ctx.sessionID,
            messageID: ctx.messageID,
            tool: name,
            callID: toolCallID,
            args: toolInput,
            rawResult: normalizeToolResult(result),
            abortSignal: signal,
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
