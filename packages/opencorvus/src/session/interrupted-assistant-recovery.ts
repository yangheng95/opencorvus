import type { ToolExecutionOptions } from "ai"
import { findAgentCoordinationRequest } from "@/engine/agent-coordination"
import { AgentCoordinationActionSupersededError } from "@/engine/agent-coordination-errors"
import { findDispatchLineageByToolExecution, hasDispatchLineageForToolExecution } from "@/engine/dispatch-lineage"
import { findCommittedMailboxMessage, mailboxCorrelationID } from "@/engine/mailbox"
import { taskIDForSession } from "@/engine/task-session-lineage"
import {
  recoverInterruptedDispatchAgentsPart,
  type DispatchAgentsRecoveryTool,
} from "@/orchestrator/dispatch-agents-recovery"
import { createExactOrchestratorTool } from "@/orchestrator/tools"
import { sendSchedulerMessage } from "@/protocol/scheduler-message"
import { recoverScheduledToolPart } from "@/scheduler/tool-recovery"
import {
  permissionRecoveryDisposition,
  recoverableStandalonePermissionToolRequests,
} from "@/permission/authority-continuations"
import { Session } from "@/session"
import { Instance } from "@/project/instance"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionStatus } from "@/session/status"
import { publishSettledSessionTerminalStatusInCurrentProject } from "@/session/status-publication"
import { readSessionTerminalReceipt } from "@/session/terminal-receipt"
import { ProtocolStore } from "@/protocol/store"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import { recoverCompletedToolResult, recoverDeniedToolPermission } from "@/session/tool-result-recovery"
import { requireControlPlaneToolLoaders } from "@/tool/control-plane-tool-provider"
import { sessionExecution } from "@/application/execution"
import { Question } from "@/question"
import {
  failedToolQuestions,
  recoverableToolQuestions,
  settledUnfinishedToolQuestions,
} from "@/question/publication"
import { Database } from "@/storage/db"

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
  const tool = createExactOrchestratorTool({
    toolID: "respond_agent_coordination",
    taskID,
    agentSessionID: session.id,
    sendSchedulerMessage,
    // The response/action/request facts already freeze the worker authority.
    // Recovery must not reinterpret that occurrence through mutable current
    // config, profile, package, or projected-agent defaults.
    dispatchAgents: [],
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

function recoverCommittedMailboxMessagePart(input: {
  taskID: string | undefined
  sessionID: string
  messageID: string
  part: Message.ToolPart
}): {
  title: string
  output: string
  metadata: Record<string, unknown>
  completedAt: number
} | undefined {
  if (!input.taskID || input.part.tool !== "send_mailbox_message" || input.part.state.status !== "running") {
    return undefined
  }
  const correlationID = mailboxCorrelationID({
    sessionID: input.sessionID,
    messageID: input.messageID,
    callID: input.part.callID,
  })
  const committed = findCommittedMailboxMessage({
    taskID: input.taskID,
    sessionID: input.sessionID,
    correlationID,
  })
  if (!committed) return undefined
  const persisted = input.part.state.input as Record<string, unknown>
  if (
    committed.payload.taskID !== input.taskID ||
    committed.payload.sessionID !== input.sessionID ||
    (typeof persisted.category === "string" && committed.payload.category !== persisted.category) ||
    (typeof persisted.subject === "string" && committed.payload.subject !== persisted.subject) ||
    (typeof persisted.body === "string" && committed.payload.body !== persisted.body) ||
    (typeof persisted.attention === "boolean" && committed.payload.attention !== persisted.attention) ||
    (typeof persisted.progress === "number" && committed.payload.progress !== persisted.progress)
  ) {
    return undefined
  }
  return {
    title: "mailbox message",
    output: JSON.stringify({
      message_id: committed.id,
      task_id: input.taskID,
      session_id: input.sessionID,
      category: committed.payload.category,
      replayed: true,
      orchestrator_wake: "not_dispatched",
      message:
        "Mailbox message recorded. It is visible to the operator and to the orchestrator on its next natural wake.",
    }),
    metadata: {
      messageID: committed.id,
      taskID: input.taskID,
      sessionID: input.sessionID,
      category: committed.payload.category,
    },
    completedAt: committed.emittedAt,
  }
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
  assertOwner?: (db: Database.TxOrDb) => void,
  options?: {
    cancelled?: {
      reason: string
      cancellation?: import("./prompt/cancellation").ExecutionCancellationOrigin
    }
  },
): Promise<boolean> {
  signal?.throwIfAborted()
  if (assertOwner && !exactMessages) throw new Error("Owned recovery requires an exact message frontier")
  const writeOutcome = (part: Message.ToolPart) => Database.immediateTransaction(db => {
    signal?.throwIfAborted()
    assertOwner?.(db)
    Session.writePartInTransaction(db, part)
  })
  const candidates: Array<{ message: Message.WithParts; completedAt?: number }> = []
  const exactByID = exactMessages && new Map(exactMessages.map(({ messageID, completedAt }) => [messageID, completedAt]))
  const ids = exactByID?.keys() ?? SessionPromptOwner.unfinishedAssistantMessageIDs(sessionID)
  for (const messageID of ids) {
    signal?.throwIfAborted()
    const message = await MessageStore.get({ sessionID, messageID })
    if (message.info.role !== "assistant") {
      throw new Error(`Recovered incomplete Message ${messageID} in Session ${sessionID} is not an assistant`)
    }
    if (message.info.copySources === undefined && message.info.time.completed === undefined) {
      candidates.push({ message, completedAt: exactByID?.get(messageID) })
    }
  }
  if (candidates.length === 0) return false
  // A streaming MCP App can exist before any durable Tool request. Verify
  // ownership even for those turns before settling the Message and its Apps.
  const session = await Session.getInProject({ sessionID, projectID: Instance.project.id })

  let terminalized = false
  const defaultCompletedAt = Date.now()
  for (const { message: recoveredCandidate, completedAt } of candidates) {
    signal?.throwIfAborted()
    let candidate = recoveredCandidate
    if (candidate.info.role !== "assistant") continue
    const now = completedAt ?? defaultCompletedAt
    const interruption = new Error(
      `Previous execution ended before Session ${sessionID} completed assistant message ${candidate.info.id}`,
    )
    interruption.name = "ProcessExecutionInterruptedError"
    const taskID = taskIDForSession(sessionID)
    // A standalone permission or any active tool-backed question (Standalone,
    // Mission, or Task) waiting for an operator decision or holding a committed
    // unsettled decision must survive startup reconciliation unless explicitly
    // cancelled.
    const standalonePermissionRecoverable = !taskID && session.kind !== "mission" && options?.cancelled === undefined
    const questionRecoverable = options?.cancelled === undefined
    const undecidedPermissions = standalonePermissionRecoverable
      ? recoverableStandalonePermissionToolRequests({
          projectID: Instance.project.id,
          sessionID,
          messageID: candidate.info.id,
        })
      : []
    const recoverableQuestions = questionRecoverable
      ? Database.readSnapshot((db) =>
          recoverableToolQuestions(db, {
            projectID: Instance.project.id,
            sessionID,
            messageID: candidate.info.id,
          }),
        )
      : []
    const settledQuestions = questionRecoverable
      ? Database.readSnapshot((db) =>
          settledUnfinishedToolQuestions(db, {
            projectID: Instance.project.id,
            sessionID,
            messageID: candidate.info.id,
          }),
        )
      : []
    for (const { request } of recoverableQuestions) {
      signal?.throwIfAborted()
      await Question.restore(request)
    }
    const undecided = [
      ...undecidedPermissions,
      ...recoverableQuestions.map(({ callID }) => ({ callID, tool: "question" })),
      ...settledQuestions.map(({ callID }) => ({ callID, tool: "question" })),
    ]
    const awaitingDecision = (part: Message.ToolPart) =>
      undecided.some(request => request.callID === part.callID && request.tool === part.tool)
    let waiting = false
    const interruptedFrontiers =
      options?.cancelled !== undefined
        ? []
        : candidate.parts.filter((part): part is Message.ToolPart => {
            if (part.type !== "tool" || part.state.status !== "running" || awaitingDecision(part)) return false
            if (part.tool !== "dispatch_agents" && part.tool !== "dispatch_agent") return false
            if (!taskID) return false
            const disposition = permissionRecoveryDisposition({
              projectID: Instance.project.id,
              sessionID,
              messageID: candidate.info.id,
              callID: part.callID,
              tool: part.tool,
            })
            if (disposition === "blocked") return false
            if (part.tool === "dispatch_agents") {
              if (disposition === "authorized") return true
              return hasDispatchLineageForToolExecution({
                taskID,
                toolPartID: part.id,
                toolCallID: part.callID,
                toolName: "dispatch_agents",
              })
            }
            return Boolean(findDispatchLineageByToolExecution({ taskID, toolPartID: part.id, toolCallID: part.callID }))
          })
    for (const frontier of interruptedFrontiers) {
      signal?.throwIfAborted()
      await recoverInterruptedDispatchAgentsPart({
        sessionID,
        messageID: candidate.info.id,
        part: frontier,
        createFrontierTool: (frontierInput) =>
          createExactOrchestratorTool({
            ...frontierInput,
            toolID: frontier.tool,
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
      if (awaitingDecision(part)) {
        waiting = true
        continue
      }
      let recoveredCoordination: Awaited<ReturnType<typeof recoverInterruptedAgentCoordinationPart>>
      if (options?.cancelled === undefined) {
        try {
          recoveredCoordination = await recoverInterruptedAgentCoordinationPart({
            sessionID,
            messageID: candidate.info.id,
            part,
            signal,
          })
        } catch (error) {
          if (!AgentCoordinationActionSupersededError.isInstance(error)) throw error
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
          writeOutcome({
            ...part,
            state: {
              status: "error",
              input: part.state.input,
              failure,
              time: Message.completedToolTime(part.state.time.start, recoveryCompletedAt),
            },
          })
          continue
        }
      }
      if (recoveredCoordination) {
        const recoveryCompletedAt = Date.now()
        writeOutcome({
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
            time: Message.completedToolTime(part.state.time.start, recoveryCompletedAt),
          },
        })
        continue
      }
      if (await recoverCompletedToolResult(part)) continue
      if (await recoverDeniedToolPermission(part, writeOutcome)) continue
      const recoveredMailbox = recoverCommittedMailboxMessagePart({
        taskID,
        sessionID,
        messageID: candidate.info.id,
        part,
      })
      if (recoveredMailbox) {
        writeOutcome({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: recoveredMailbox.title,
            output: recoveredMailbox.output,
            metadata: recoveredMailbox.metadata,
            time: Message.completedToolTime(part.state.time.start, recoveredMailbox.completedAt),
          },
        })
        continue
      }
      const recoveredPanelCreation = await requireControlPlaneToolLoaders().recoverPanelCreation({
        sessionID,
        messageID: candidate.info.id,
        agent: candidate.info.agent,
        part,
      })
      if (recoveredPanelCreation) {
        writeOutcome({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: recoveredPanelCreation.title,
            output: recoveredPanelCreation.output,
            metadata: recoveredPanelCreation.metadata,
            time: Message.completedToolTime(part.state.time.start, now),
          },
        })
        continue
      }
      const recoveredScheduledEffect = await recoverScheduledToolPart(part, signal)
      if (recoveredScheduledEffect) {
        writeOutcome({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: recoveredScheduledEffect.title,
            output: recoveredScheduledEffect.output,
            metadata: recoveredScheduledEffect.metadata,
            time: Message.completedToolTime(part.state.time.start, now),
          },
        })
        continue
      }
      const cancelledError = options?.cancelled
        ? new Message.AbortedError({
            message: options.cancelled.reason,
            ...(options.cancelled.cancellation ? { cancellation: options.cancelled.cancellation } : {}),
          })
        : undefined
      const failure = toolFailureCauseFromUnknown({
        error: cancelledError ?? interruption,
        originSite: "SessionLoop.terminalizeRecoveredIncompleteAssistant",
        classification: cancelledError ? "tool-execution" : "llm-activity",
        kind: cancelledError ? "MessageAbortedError" : "process-execution-interrupted",
        data: {
          sessionID,
          messageID: candidate.info.id,
        },
      })
      writeOutcome({
        ...part,
        state: {
          status: "error",
          input: part.state.input,
          failure,
          time: Message.completedToolTime(part.state.time.start, now),
        },
      })
      if (part.tool === "question") {
        const failed = Database.readSnapshot(db => failedToolQuestions(db, candidate.info.id))
        for (const { request } of failed) {
          if (request.tool?.callID === part.callID && !request.id.startsWith("que_agent_coordination_")) {
            await Question.abandon({ request, error: cancelledError ?? interruption })
          }
        }
      }
      signal?.throwIfAborted()
    }
    if (waiting) continue
    const completed = Session.completeInterruptedAssistant(
      {
        sessionID,
        messageID: candidate.info.id,
        assertOwner,
        ...(options?.cancelled
          ? {
              cancelled: {
                completedAt: now,
                reason: options.cancelled.reason,
                ...(options.cancelled.cancellation ? { cancellation: options.cancelled.cancellation } : {}),
              },
            }
          : {}),
      },
      { completedAt: now, interruption },
    )
    if (completed.status === "completed" && completed.info.error && candidate.info.parentID) {
      const existingLifecycle = ProtocolStore.latestSessionOccurrenceEvent(
        sessionID,
        SessionStatus.Event.Status.type,
        candidate.info.parentID,
      )
      if (existingLifecycle && !readSessionTerminalReceipt(sessionID, candidate.info.parentID, taskID)) {
        const aborted = completed.info.error.name === "MessageAbortedError"
        const errorMessage =
          typeof completed.info.error.data?.message === "string" && completed.info.error.data.message.trim().length > 0
            ? completed.info.error.data.message
            : aborted
              ? (options?.cancelled?.reason ?? interruption.message)
              : interruption.message
        await publishSettledSessionTerminalStatusInCurrentProject({
          session,
          ...(taskID ? { taskID } : {}),
          inputMessageID: candidate.info.parentID,
          status: {
            type: "terminal",
            reason: aborted ? "aborted" : "error",
            error: errorMessage,
            final_message_id: candidate.info.id,
          },
          signal,
        })
      }
      if (!taskID && !options?.cancelled && session.parentID) {
        await sessionExecution.get().reconcileSubagentSettlement({ childSessionID: sessionID })
      }
    }
    terminalized = true
    signal?.throwIfAborted()
  }
  return terminalized
}
