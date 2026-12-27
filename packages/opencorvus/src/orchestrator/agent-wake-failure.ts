import { AgentRunError } from "@/runtime/run-error"
import type { Session } from "@/session"
import { SessionContext } from "@/session/context"
import { SessionPromptLoopFinishedError, SessionPromptState } from "@/session/prompt/state"
import { publishSettledSessionTerminalStatus } from "@/session/status-publication"
import { MessageStore } from "@/session/message-store"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import { NotFoundError } from "@/storage/db"
import { AgentTrace } from "@/trace"
import { type OrchestratorEvent } from "@/engine/orchestrator-event"
import {
  log,
  serializeOrchestratorTaskError,
  recordOrchestratorSessionHardError,
  recordOrchestratorSessionErrorEnvelope,
  settleOrchestratorStartupFailure,
  settleOrchestratorExecutionFailure,
} from "./invocation-failure"

export function recordOrchestratorTurnTraceForSession(
  session: Session.Info,
  input: Parameters<typeof AgentTrace.recordAgentTurn>[0],
): void {
  SessionContext.provide(session, () => {
    AgentTrace.recordAgentTurn(input)
  })
}

export function recordOrchestratorTurnTraceBestEffort(
  session: Session.Info,
  input: Parameters<typeof AgentTrace.recordAgentTurn>[0],
  write: typeof recordOrchestratorTurnTraceForSession = recordOrchestratorTurnTraceForSession,
): void {
  try {
    write(session, input)
  } catch (error) {
    log.error("post-terminal orchestrator trace persistence failed", {
      sessionID: session.id,
      taskID: input.taskID,
      kind: input.kind,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

export function classifyWakeTermination(
  error: unknown,
  signal: AbortSignal,
  inputMessageID?: string,
  receipt?: Pick<SessionPromptState.CancellationReceipt, "inputMessageID" | "error">,
) {
  const exact = receipt && inputMessageID && receipt.inputMessageID === inputMessageID ? receipt.error : undefined
  if (exact) return { kind: "cancelled", reason: exact.origin.reason } as const
  if (error instanceof AgentRunError || (receipt && receipt.inputMessageID !== inputMessageID))
    return { kind: "error" } as const
  const cause = isExecutionCancellationError(error) ? error : signal.reason
  if (isExecutionCancellationError(cause)) return { kind: "cancelled", reason: cause.origin.reason } as const
  if (!signal.aborted) return { kind: "error" } as const
  const reason = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : ""
  return { kind: "cancelled", reason: reason || "orchestrator aborted" } as const
}

export async function handleWakeFailure(context: {
  error: unknown
  taskID: string
  event?: OrchestratorEvent
  wakeID?: string
  executionSignal: AbortSignal
  agentSessionID?: string
  agentSessionInfo?: Session.Info
  executionInputMessageID?: string
  promptCancellationReceipt?: SessionPromptState.CancellationReceipt
  wakeStartMessageID?: string
  promptInFlight: boolean
}) {
  const {
    error, taskID, event, wakeID, executionSignal, agentSessionID, agentSessionInfo,
    executionInputMessageID, promptCancellationReceipt, wakeStartMessageID, promptInFlight,
  } = context
  //
  // Three distinct catch paths share this handler:
  //  (1) Scheduler startup failure before this wake materializes a
  //      message. Settled below through durable infrastructure, Session,
  //      and Task terminal facts.
  //  (2) Hard failure after a message exists — provider 4xx, stream
  //      protocol violation, tool exec error. Recorded as an
  //      orchestrator-stream-error artifact AND stamped on task.error
  //      so the UI surfaces "task is broken" and orphan-recovery can
  //      see the cause.
  //  (3) Physical wake cancellation mid-prompt — an exact root/child
  //      prompt controller or `cancelTask` requested cancellation.
  //      SessionPromptState.cancel rejected the prompt with the structured
  //      ExecutionCancellationError contract, which lands here.
  //      Previously the handler returned silently on executionSignal.aborted,
  //      so the next wake's describe block had no record of the in-flight
  //      turn being killed — the LLM saw a half-conversation with
  //      dangling tool_use blocks and no signal it had been pre-empted.
  //      Per rule 23 the artifact is the single source of truth for
  //      stream failures; the next wake reads it via describe and
  //      decides whether to retry / restart / fail. We do NOT stamp
  //      task.error on an abort: aborts are control-flow signals,
  //      not task-broken states.
  const termination = classifyWakeTermination(error, executionSignal, executionInputMessageID, promptCancellationReceipt)
  const wasCancelled = termination.kind === "cancelled"
  // A second wake may attach to the Session while the current prompt owner
  // is still unwinding. Its natural closure rejects that attached caller
  // with this exact disposition; the occurrence is not a provider,
  // scheduler, or Task failure. The accepted ingress remains authoritative and
  // will reconstruct current facts on its own turn.
  if (error instanceof SessionPromptLoopFinishedError && !wasCancelled) {
    log.info("orchestrator prompt owner closed before attached wake produced a result", {
      taskID,
      note: event?.note,
      promptSessionID: error.sessionID,
    })
    throw error
  }
  const structured = serializeOrchestratorTaskError(error)
  const latestMessageID = agentSessionID ? MessageStore.latestPosition(agentSessionID)?.id : undefined
  const failedBeforeMessageMaterialized =
    !wasCancelled && (!agentSessionID || latestMessageID === wakeStartMessageID)
  const abortReasonText = wasCancelled ? termination.reason : undefined
  const logLevel = wasCancelled ? log.info : log.error
  logLevel(wasCancelled ? "orchestrator aborted mid-prompt" : "orchestrator failed", {
    taskID,
    note: event?.note,
    errorName: wasCancelled ? "OrchestratorAborted" : structured.envelope.errorName,
    error: wasCancelled ? abortReasonText : structured.message,
    data: wasCancelled ? undefined : structured.envelope.data,
  })
  if (AgentTrace.isEnabled() && agentSessionInfo) {
    recordOrchestratorTurnTraceBestEffort(agentSessionInfo, {
      sessionID: agentSessionInfo.id,
      taskID,
      agentName: "orchestrator",
      kind: "orchestrator_wake_failure",
      finishReason: wasCancelled ? "cancelled" : "error",
      error: wasCancelled ? abortReasonText : structured.message,
    })
  }
  if (
    wasCancelled && agentSessionInfo && executionInputMessageID
  ) {
    try {
      await publishSettledSessionTerminalStatus({
        session: agentSessionInfo,
        taskID,
        inputMessageID: executionInputMessageID,
        status: { type: "terminal", reason: "aborted", error: abortReasonText },
      })
    } catch (settlementError) {
      if (!(settlementError instanceof NotFoundError)) throw settlementError
    }
  }
  if (failedBeforeMessageMaterialized) {
    await settleOrchestratorStartupFailure({
      taskID,
      wakeID,
      session: agentSessionInfo,
      envelope: structured.envelope,
      taskError: structured.taskError,
    })
    return
  }
  if (agentSessionID) {
    if (!wasCancelled && error instanceof AgentRunError) {
      await recordOrchestratorSessionHardError({
        taskID,
        sessionID: agentSessionID,
        error,
      })
    } else if (wasCancelled) {
      // The Prompt and wake have independent controllers. Keep the
      // original cancellation reason in the interruption artifact;
      // the assistant Message retains its structured origin.
      await recordOrchestratorSessionErrorEnvelope({
        taskID,
        sessionID: agentSessionID,
        envelope: {
          errorName: "OrchestratorAborted",
          message: abortReasonText ?? "orchestrator aborted",
        },
        summaryPrefix: "Orchestrator aborted mid-prompt",
      })
    } else if (promptInFlight) {
      await recordOrchestratorSessionErrorEnvelope({
        taskID,
        sessionID: agentSessionID,
        envelope: structured.envelope,
        summaryPrefix: "Orchestrator prompt error",
      })
    }
  }
  // A non-abort provider/runtime failure has ended this physical
  // Orchestrator execution window. Internal LLM Activity retries are
  // already exhausted here; there is no remaining prompt owner and no
  // automatic wake. Persist terminal Session/Task truth and require an
  // explicit Retry to open another execution window.
  if (!wasCancelled) {
    try {
      await settleOrchestratorExecutionFailure({
        taskID,
        wakeID,
        session: agentSessionInfo,
        inputMessageID: executionInputMessageID,
        envelope: structured.envelope,
        taskError: structured.taskError,
      })
    } catch (settlementError) {
      if (!(settlementError instanceof NotFoundError)) throw settlementError
    }
  }
}
