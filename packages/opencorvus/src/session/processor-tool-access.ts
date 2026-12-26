import { Message } from "./message"
import { Identifier } from "@/id/id"
import { Session } from "."
import type { Provider } from "@/provider/provider"
import { EngineConfig } from "@/engine/config"
import type { ToolExecutionDeadline } from "@/tool/execution-deadline"
import { type ToolFailureCause } from "./tool-failure-cause"
import {
  registerMcpAppToolLifecycleController,
  type McpAppToolLifecycleController,
} from "@/interactive-artifact/mcp-app-lifecycle"
import { cloneToolInputForPersistence } from "@/tool/result-attachment-materialization"
import { type CanonicalToolResult } from "./tool-result-normalization"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { type RuntimeContextMetadata } from "@opencorvus-ai/transport-protocol"
import * as continuation from "./processor-continuation"
import { createProcessorToolState } from "./processor-tool-state"
import { type Admission } from "./processor-stream-attempt"

export type ProcessorInput = {
  assistantMessage: Message.Assistant
  sessionID: string
  model: Provider.Model
  abort: AbortSignal
  /** Set when execution cancellation also includes a narrower lifetime than the prompt. */
  promptGenerationOwner?: AbortSignal
  /** Success is published only with this checkpoint in the same transaction. */
  compactionCheckpoint?: Omit<Message.CompactionPart, "id">
  /** Final host classification performed after all streamed Parts settle but
   * before the one immutable assistant completion write. */
  beforeAssistantCompletion?: (
    message: Message.Assistant,
    committedToolControl: boolean,
  ) => void | Promise<void | Session.PersistMessageInput>
  /** A projected Task scheduler owns one assistant Message for the whole
   * physical activation. An ordinary Tool-call Provider step therefore
   * persists its Parts and usage but leaves that Message open for the next
   * streamed step under the same activation. */
  retainAssistantOnToolContinuation?: boolean
  /** Allow the owning runtime to keep the same assistant Message open after
   * a clean non-Tool Provider boundary. The callback runs only after all
   * streamed Parts and Tool outcomes are durable and only while the Turn is
   * otherwise safe to continue. */
  retainAssistantForNextProviderStep?: (message: Message.Assistant) => boolean | Promise<boolean>
  /** Stop the owning Session loop after this processor performs the immutable
   * assistant completion write. Task-root activations use one deterministic
   * assistant Message as their physical decision boundary, so starting a new
   * loop iteration after that completion would reopen the same identity. */
  stopAfterAssistantCompletion?: boolean
  /** When owned by SessionLoop, a retryable transient stream failure after
   * tool execution started cannot replay the stale pre-tool request in place,
   * but can seal the persisted tool outcomes as finish="tool-calls" and return
   * "continue" so the next loop step resumes safely from durable history. */
  allowMidStreamToolContinuation?: boolean
  /** Standalone processors own their state. SessionLoop passes the same state across steps. */
  toolLoop?: continuation.ToolLoopState
  /** Optional mid-turn live skill catalog check invoked when a tool finishes so
   * skill changes occurring during a multi-step turn are appended once to the
   * settled tool output without mutating earlier messages or busting prefix cache. */
  resolvePendingSkillCatalogUpdate?: () => Promise<
    | {
        text: string
        metadata: RuntimeContextMetadata
      }
    | undefined
  >
}

export function processorToolAccess(
  input: ProcessorInput,
  toolState: ReturnType<typeof createProcessorToolState>,
  admission: () => Admission,
) {
  const {
    processorSession,
    activeToolParts,
    mcpAppToolLifecycles,
    withToolPartLock,
    priorToolPart,
    openPartForFailure,
    preserveSelfCommittedToolPart,
    toolStartTime,
    failToolPart,
    completeToolPart,
    beginToolBatch,
    endToolBatch,
    observeWorkspaceAccess,
    publishSnapshotPatch,
  } = toolState
  return {
    partFromToolCall(toolCallID: string) {
      return activeToolParts.get(toolCallID)
    },
    observeWorkspaceAccess,
    holdToolExecutionDeadline(toolCallID: string, deadline: ToolExecutionDeadline) {
      if (!toolState.activeBatchMonitor) {
        throw new Error("Execution deadline requires the exact active SDK Tool call")
      }
      toolState.activeBatchMonitor.holdDeadline(toolCallID, deadline)
    },
    registerMcpAppToolLifecycle(toolName: string, lifecycle: McpAppToolLifecycleController) {
      return registerMcpAppToolLifecycleController(mcpAppToolLifecycles, toolName, lifecycle)
    },
    async ensureToolPart(toolCallID: string, toolName: string, toolInput: Message.ToolInput) {
      return withToolPartLock(toolCallID, async () => {
        const staged = admission()?.resolveStagedPart(toolCallID, toolName, toolInput)
        if (staged) return staged
        const existing = priorToolPart(toolCallID)
        const committed = preserveSelfCommittedToolPart(existing, toolName, toolInput)
        if (committed) {
          activeToolParts.set(toolCallID, committed)
          return committed
        }
        if (
          existing &&
          existing.state.status === "running" &&
          existing.tool === toolName &&
          canonicalJSONValue(existing.state.input) === canonicalJSONValue(cloneToolInputForPersistence(toolInput))
        ) {
          activeToolParts.set(toolCallID, existing)
          return existing
        }
        const start = existing ? toolStartTime(existing) : Date.now()
        admission()?.onDurableToolRequestPersisted()
        // Promoting a pending draft to running reuses its exact Part ID; publish the running snapshot directly without emitting a spurious PartRemoved.
        const part = await processorSession.updatePart({
          ...(existing ?? {
            id: Identifier.ascending("part"),
            messageID: input.assistantMessage.id,
            sessionID: input.assistantMessage.sessionID,
            type: "tool" as const,
            callID: toolCallID,
            tool: toolName,
          }),
          tool: toolName,
          callID: toolCallID,
          state: {
            status: "running",
            input: cloneToolInputForPersistence(toolInput),
            time: { start },
          },
        })
        activeToolParts.set(toolCallID, part as Message.ToolPart)
        return part as Message.ToolPart
      })
    },
    async beginRecoveredToolCall(toolCallID: string, batched = false) {
      const { activity } = await EngineConfig.get()
      const monitor = beginToolBatch(activity.session_tool_idle_ms)
      const finishCall = batched ? undefined : monitor.beginCall(toolCallID)
      return {
        signal: monitor.signal,
        monitor,
        async [Symbol.asyncDispose]() {
          finishCall?.()
          endToolBatch(monitor)
          await publishSnapshotPatch()
        },
      }
    },
    async completeRecoveredToolPart(input: {
      toolCallID: string
      toolInput: unknown
      output: CanonicalToolResult
      signal?: AbortSignal
    }) {
      return completeToolPart({
        signal: input.signal,
        toolCallId: input.toolCallID,
        input: input.toolInput,
        output: input.output,
      })
    },
    async failRecoveredToolPart(toolCallID: string, failure: ToolFailureCause) {
      await withToolPartLock(toolCallID, async () => {
        const match = openPartForFailure(toolCallID)
        if (match) await failToolPart(match, failure)
      })
    },
  }
}
