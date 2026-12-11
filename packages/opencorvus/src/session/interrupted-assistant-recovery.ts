import type { ToolExecutionOptions } from "ai"
import { findAgentCoordinationRequest } from "@/engine/agent-coordination"
import { AgentCoordinationActionSupersededError } from "@/engine/agent-coordination-errors"
import { findDispatchLineageByToolExecution } from "@/engine/dispatch-lineage"
import { listTaskRootIngresses } from "@/engine/task-root-fact-store"
import { taskIDForSession } from "@/engine/task-session-lineage"
import {
  recoverInterruptedDispatchAgentsPart,
  type DispatchAgentsRecoveryTool,
} from "@/orchestrator/dispatch-agents-recovery"
import { createTerminalConversationAuthority } from "@/orchestrator/terminal-conversation-authority"
import { createExactOrchestratorTool } from "@/orchestrator/tools"
import { sendSchedulerMessage } from "@/protocol/scheduler-message"
import { recoverScheduledToolPart } from "@/scheduler/tool-recovery"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { settleAbandonedProviderActivity } from "@/session/provider-activity-facts"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import { recoverCompletedToolResult } from "@/session/tool-result-recovery"
import { requireControlPlaneToolLoaders } from "@/tool/control-plane-tool-provider"
import { Log } from "@/util/log"

const log = Log.create({ service: "session.interrupted-assistant-recovery" })

/**
 * Resume the exact durable coordination Tool occurrence abandoned by a dead
 * Session owner. The Tool's deterministic response/action identities and
 * append-only downstream facts make executing the same persisted input the
 * single recovery path; no recovery-only coordination state is introduced.
 */
async function recoverInterruptedAgentCoordinationPart(input: {
  sessionID: string
  messageID: string
  part: Message.ToolPart
  signal?: AbortSignal
}): Promise<ReturnType<typeof normalizeToolResult> | undefined> {
  if (input.part.tool !== "respond_agent_coordination" || input.part.state.status !== "running") return undefined
  input.signal?.throwIfAborted()
  const taskID = taskIDForSession(input.sessionID)
  if (!taskID) throw new Error(`Recovered coordination Session ${input.sessionID} is not bound to a Task`)
  const session = await Session.get(input.sessionID)
  const persistedInput = input.part.state.input as { request_id?: unknown; decision?: unknown }
  if (typeof persistedInput.request_id !== "string") {
    throw new Error(`Recovered coordination Tool ${input.part.id} has no persisted request identity`)
  }
  const request = findAgentCoordinationRequest({ taskID, requestID: persistedInput.request_id })
  if (!request) throw new Error(`Recovered coordination request ${persistedInput.request_id} is missing`)
  let terminalConversationAuthority: ReturnType<typeof createTerminalConversationAuthority> | undefined
  if (persistedInput.decision === "acknowledge_terminal") {
    const ingress = listTaskRootIngresses(taskID, request.payload.execution_epoch).find(
      (candidate) => candidate.source === "engine_artifact" && candidate.source_id === request.artifactID,
    )
    if (!ingress)
      throw new Error(`Recovered coordination request ${request.artifactID} has no exact Task-root ingress`)
    terminalConversationAuthority = createTerminalConversationAuthority({
      taskID,
      ingressID: ingress.id,
      event: { coordinationRequest: { requestID: request.artifactID } },
    })
  }
  const tool = createExactOrchestratorTool({
    toolID: "respond_agent_coordination",
    taskID,
    agentSessionID: session.id,
    sendSchedulerMessage,
    // The response/action/request facts already freeze the worker authority.
    // Recovery must not reinterpret that occurrence through mutable current
    // config, profile, package, or projected-agent defaults.
    dispatchAgents: [],
    ...(terminalConversationAuthority ? { terminalConversationAuthority } : {}),
  })
  if (!tool?.execute) throw new Error("Recovered respond_agent_coordination Tool is no longer projected")
  const raw = await tool.execute(input.part.state.input, {
    toolCallId: input.part.callID,
    messages: [],
    context: {},
    abortSignal: input.signal ?? new AbortController().signal,
    opencorvus: {
      sessionID: input.sessionID,
      messageID: input.messageID,
      toolCallID: input.part.callID,
      toolPartID: input.part.id,
      visibleToolName: input.part.tool,
    },
  } as ToolExecutionOptions<Record<string, unknown>>)
  return normalizeToolResult(raw)
}

/**
 * Close the exact assistant/tool execution abandoned by a previous process.
 *
 * Prompt ownership is durable and bound to one exact operating-system
 * process occurrence. After that occurrence is proved dead, its incomplete
 * assistant has no physical owner capable of completing the running tools.
 * Leaving those records open makes a recovered scheduler turn appear
 * concurrent with the dead turn and can duplicate a synchronous dispatch.
 * Persist the real interruption before continuing so every Agent and Expert
 * Squad family observes one truthful message stream.
 */
export async function terminalizeRecoveredIncompleteAssistant(
  sessionID: string,
  signal?: AbortSignal,
  exactMessages?: readonly { messageID: string; completedAt: number }[],
): Promise<boolean> {
  signal?.throwIfAborted()
  const candidates: Array<{ message: Message.WithParts; completedAt?: number }> = []
  if (exactMessages) {
    const exactByID = new Map(exactMessages.map((candidate) => [candidate.messageID, candidate.completedAt]))
    for (const [messageID, completedAt] of exactByID) {
      signal?.throwIfAborted()
      const message = await MessageStore.get({ sessionID, messageID })
      if (message.info.role !== "assistant") {
        throw new Error(`Recovered incomplete Message ${messageID} in Session ${sessionID} is not an assistant`)
      }
      if (message.info.time.completed === undefined) candidates.push({ message, completedAt })
    }
  } else {
    for await (const message of MessageStore.stream(sessionID)) {
      signal?.throwIfAborted()
      if (message.info.role === "user") break
      if (message.info.role !== "assistant") continue
      if (message.info.time.completed === undefined) candidates.push({ message })
    }
  }
  if (candidates.length === 0) return false

  const defaultCompletedAt = Date.now()
  for (const { message: recoveredCandidate, completedAt } of candidates) {
    signal?.throwIfAborted()
    let candidate = recoveredCandidate
    let recoveredCoordinationPart = false
    if (candidate.info.role !== "assistant") continue
    const now = completedAt ?? defaultCompletedAt
    const interruption = new Error(
      `Previous execution ended before Session ${sessionID} completed assistant message ${candidate.info.id}`,
    )
    interruption.name = "ProcessExecutionInterruptedError"
    const interruptedFrontiers = candidate.parts.filter(
      (part): part is Message.ToolPart =>
        part.type === "tool" && part.tool === "dispatch_agents" && part.state.status === "running",
    )
    for (const frontier of interruptedFrontiers) {
      signal?.throwIfAborted()
      await recoverInterruptedDispatchAgentsPart({
        sessionID,
        messageID: candidate.info.id,
        part: frontier,
        createFrontierTool: (frontierInput) =>
          createExactOrchestratorTool({
            ...frontierInput,
            toolID: "dispatch_agents",
            sendSchedulerMessage,
          }) as DispatchAgentsRecoveryTool | undefined,
        signal,
      })
    }
    if (interruptedFrontiers.length > 0) {
      candidate = await MessageStore.get({ sessionID, messageID: candidate.info.id })
      if (candidate.info.role !== "assistant") {
        throw new Error(`Recovered frontier Message ${candidate.info.id} changed participant role`)
      }
    }
    for (const part of candidate.parts) {
      signal?.throwIfAborted()
      if (part.type !== "tool" || (part.state.status !== "pending" && part.state.status !== "running")) continue
      let recoveredCoordination: Awaited<ReturnType<typeof recoverInterruptedAgentCoordinationPart>>
      try {
        recoveredCoordination = await recoverInterruptedAgentCoordinationPart({
          sessionID,
          messageID: candidate.info.id,
          part,
          signal,
        })
      } catch (error) {
        if (!AgentCoordinationActionSupersededError.isInstance(error)) throw error
        recoveredCoordinationPart = true
        const recoveryCompletedAt = Date.now()
        const failure = toolFailureCauseFromUnknown({
          error,
          originSite: "SessionLoop.recoverInterruptedAgentCoordinationPart",
          classification: "tool-execution",
          kind: "agent-coordination-action-superseded",
          data: {
            sessionID,
            messageID: candidate.info.id,
            toolPartID: part.id,
            toolCallID: part.callID,
            taskID: error.data.taskID,
            actionID: error.data.actionID,
            expectedExecutionEpoch: error.data.expectedExecutionEpoch,
            currentExecutionEpoch: error.data.currentExecutionEpoch,
            currentTaskStatus: error.data.currentTaskStatus,
          },
        })
        await Session.updatePart({
          ...part,
          state: {
            status: "error",
            input: part.state.input,
            failure,
            time: {
              start: part.state.time.start,
              end: Math.max(recoveryCompletedAt, part.state.time.start + 1),
            },
          },
        })
        continue
      }
      if (recoveredCoordination) {
        recoveredCoordinationPart = true
        const recoveryCompletedAt = Date.now()
        await Session.updatePart({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: recoveredCoordination.title,
            output: recoveredCoordination.output,
            metadata: recoveredCoordination.metadata,
            ...(Array.isArray(recoveredCoordination.attachments)
              ? { attachments: recoveredCoordination.attachments as Message.FilePart[] }
              : {}),
            time: {
              start: part.state.time.start,
              end: Math.max(recoveryCompletedAt, part.state.time.start + 1),
            },
          },
        })
        continue
      }
      if (await recoverCompletedToolResult(part)) continue
      const recoveredPanelCreation = await requireControlPlaneToolLoaders().recoverPanelCreation({
        sessionID,
        messageID: candidate.info.id,
        agent: candidate.info.agent,
        part,
      })
      if (recoveredPanelCreation) {
        await Session.updatePart({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: recoveredPanelCreation.title,
            output: recoveredPanelCreation.output,
            metadata: recoveredPanelCreation.metadata,
            time: { start: part.state.time.start, end: Math.max(now, part.state.time.start + 1) },
          },
        })
        continue
      }
      const recoveredScheduledEffect = await recoverScheduledToolPart(part)
      if (recoveredScheduledEffect) {
        await Session.updatePart({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: recoveredScheduledEffect.title,
            output: recoveredScheduledEffect.output,
            metadata: recoveredScheduledEffect.metadata,
            time: {
              start: part.state.time.start,
              end: Math.max(now, part.state.time.start + 1),
            },
          },
        })
        continue
      }
      const taskID = taskIDForSession(sessionID)
      const lineage =
        part.tool === "dispatch_agent" && taskID
          ? findDispatchLineageByToolExecution({
              taskID,
              toolPartID: part.id,
              toolCallID: part.callID,
            })
          : undefined
      const failure = toolFailureCauseFromUnknown({
        error: interruption,
        originSite: "SessionLoop.terminalizeRecoveredIncompleteAssistant",
        classification: "llm-activity",
        kind: "process-execution-interrupted",
        data: {
          sessionID,
          messageID: candidate.info.id,
          ...(lineage
            ? {
                taskID: lineage.taskID,
                dispatchLineageID: lineage.artifactID,
                dispatchID: lineage.dispatchID,
                childSessionID: lineage.payload.child_session_id,
                workflowNodeID: lineage.payload.workflow_node_id,
                workflowOccurrenceID: lineage.payload.workflow_occurrence_id,
                occurrenceFact:
                  "This logical dispatch occurrence already exists; do not issue another initial dispatch for it.",
              }
            : {}),
        },
      })
      await Session.updatePart({
        ...part,
        state: {
          status: "error",
          input: part.state.input,
          failure,
          time: {
            start: part.state.time.start,
            end: Math.max(now, part.state.time.start + 1),
          },
        },
      })
      signal?.throwIfAborted()
    }
    // The Provider half of the same abandonment. Without it the settlement
    // fence refuses the completion below forever, and the Task stops
    // accepting operator Messages entirely.
    const abandonedProviderActivity = settleAbandonedProviderActivity({
      assistantMessageID: candidate.info.id,
      now,
      reason: interruption.message,
    })
    if (abandonedProviderActivity.length > 0) {
      log.warn("settled Provider activity abandoned by a previous process", {
        sessionID,
        messageID: candidate.info.id,
        requestIDs: abandonedProviderActivity,
      })
    }
    candidate.info.error = recoveredCoordinationPart
      ? undefined
      : Message.fromError(interruption, { providerID: candidate.info.providerID })
    candidate.info.finish = recoveredCoordinationPart ? "tool-calls" : "error"
    candidate.info.time.completed = now
    await Session.updateMessage(candidate.info)
    signal?.throwIfAborted()
  }
  return true
}
