import type { TextHooks } from "@/llm/api"
import { type ProjectedAgentWorkScope as ProjectedAgentWorkScopeValue } from "@/agent/projected-agent-work-scope"
import type { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import type { Session } from "@/session"
import { type DynamicTeamMemberCharter } from "@/engine/dispatch-collection-contract"
import type { PromptInput as SessionPromptInput } from "@/session/prompt/schema"
import type { WorkerTurnDescriptor } from "./worker-turn-descriptor"
import type { SessionStatus } from "@/session/status"
import { publishSessionStatus } from "@/session/status-publication"
import {
  ExecutionCancellationError,
  cancellationSummaryText,
  createExecutionCancellationOrigin,
  isExecutionCancellationError,
} from "@/session/prompt/cancellation"
import { Log } from "@/util/log"
import type { Message } from "@/session/message"
import { AgentRunError, buildHardErrorFromFinalMessage } from "@/runtime/run-error"
import type { SessionKind } from "@/session/session.sql"
import type { Tool as AITool } from "ai"
import { AgentTrace } from "@/trace"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { SessionContext } from "@/session/context"
import { recordTaskInfrastructureError, recordToolExecuteError } from "@/engine/persist"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionRuntimeContractStore, type SessionRuntimeContract } from "@/session/runtime-contract"
import { toolResultControl } from "@/session/tool-result-control"
import { findAgentCoordinationRequest } from "@/engine/agent-coordination"
import { type DispatchTurn } from "@/orchestrator/dispatch-turn-projection"

export const log = Log.create({ service: "agent-runner" })

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * Stage-specific tool kit. `tools` is the tool surface registered on the
 * child session's runtime contract. `getCollector()` returns whatever the
 * agent collected during the run; the runner does not interpret it.
 */
interface AgentToolKit<C> {
  stageOwnedToolIDs: readonly string[]
  stageMaterializers?: Readonly<Record<string, import("./stage-tool-materializer").StageToolMaterializerBinding>>
  materializeExact: (toolID: string) => Promise<AITool | undefined> | AITool | undefined
  getCollector: () => Promise<C> | C
}

export interface AgentSessionObserverDisposable {
  dispose(): void
}

export interface RunAgentSessionInput<C> {
  /** Exact dynamic identity declared by capability_projection.agents. */
  agentID: string
  /** Immutable expert-squad package revision selected by dispatch. */
  packageRevision: PromptProfileResolver.ResolvedPackageRevision
  /** Unprefixed topic for a fresh session. Continuing a session preserves its title. */
  sessionSubject: string
  /** Override `directory` on the child session. Defaults to
   *  `Instance.directory`. Used by agents that run inside a worktree
   *  (currently just the build agent) so the session + its tools root
   *  at the worktree path, not the primary. */
  sessionDirectory?: string
  /** Preallocated identity for a fresh child session. Managed Task worktrees
   *  use the same Task + Session identity before either resource is created. */
  newSessionID?: string
  /** Existing session to continue. Used by build retries, which must append
   *  one incremental user message to the original build conversation instead
   *  of creating a replacement child session. When set, the runner validates
   *  the row's kind, projected identity, and directory against this invocation
   *  before prompting. */
  existingSessionID?: string
  /** Exact incremental visible user Turn for an existing Session. Dispatch
   * adapters derive this from immutable lineage and Task-authority anchors. */
  continuationPrompt?: string
  /** Structured scheduler authority from which the visible user Turn was projected. */
  dispatchTurn?: DispatchTurn
  /** Dynamic team member charter and active frontier roster from `dispatch_agents.team`. */
  teamCharter?: DynamicTeamMemberCharter
  /** Optional upper bound on execution steps for this worker run. */
  maxSteps?: number
  /** Parent session id for explicit session lineage. */
  parentSessionID?: string
  /** Explicit Task execution ownership scope. */
  workScope: ProjectedAgentWorkScopeValue
  /** Task id for cache stickiness + per-agent model resolution. */
  taskID: string
  /** Explicit model override; bypasses projected-worker model resolution. */
  model?: { providerID: string; modelID: string }
  /** Cancellation. The runner cancels the in-flight prompt + rethrows. */
  signal?: AbortSignal
  /** Optional progress observer. */
  onStatus?: (summary: string) => void | Promise<void>
  /** Fires immediately after a fresh child Session and its initial dispatch
   *  authority bundle commit atomically. Return value is a disposer that runs
   *  after initialization or prompting completes, including failure. Use this
   *  boundary only to observe the now-durable physical Session identity. */
  onSessionCreated?: (
    session: Awaited<ReturnType<typeof Session.createNext>>,
  ) => Promise<AgentSessionObserverDisposable | void> | AgentSessionObserverDisposable | void
  /** Synchronous callback executed in the same database transaction that
   * persists the final post-Plugin user message/Parts and Turn descriptor. It
   * publishes descriptor-backed dispatch lineage and must not perform
   * asynchronous work. */
  onDispatchAuthorityCommit?: (
    session: Awaited<ReturnType<typeof Session.createNext>>,
    descriptor: WorkerTurnDescriptor.Info,
  ) => void
  /** Fires for every runner turn after that turn's exact descriptor and
   * runtime contract are installed and before SessionPrompt begins. This is
   * the logical dispatch-authority commit boundary. Unlike
   * onSessionCreated, this includes fresh, existing, and continuation runs. */
  onRuntimeReady?: (
    session: Awaited<ReturnType<typeof Session.createNext>>,
  ) => Promise<AgentSessionObserverDisposable | void> | AgentSessionObserverDisposable | void
  /** Attempt identity installed on SessionRuntimeContract and mirrored into
   *  the user message envelope so SessionLoop can reject stale retry
   *  collectors before model contact. */
  runtimeContract?: {
    attemptID?: string
    /** Controls Model Context Protocol tool loading for this worker session. */
    includeMcpTools?: boolean
    /** Uses only runtime contract tools, skipping registry and Model Context Protocol tools. */
  }
  /** Attachment byte writes performed while creating the user message must
   *  target this storage namespace. Build passes task.project_id explicitly;
   *  ordinary agent sessions use the created session's projectID. */
  byteMaterializationProjectID?: string
  /** Additional per-run registry/runtime tool switches merged after defaults. */
  toolSwitches?: Record<string, boolean>
  /** Stage-specific extra tool surface + collector. */
  toolKit: AgentToolKit<C>
  /** Stage-specific user-message text. */
  buildUserPrompt: (enabledToolIDs: ReadonlySet<string>) => string | Promise<string>
  /** Optional ai-sdk Message.Part array assembled by the caller — used by
   *  agents that emit multimodal parts (image attachments etc.). When
   *  provided, the runner sends these instead of synthesising a single
   *  text part from `buildUserPrompt`. The text from `buildUserPrompt`
   *  is still built and prepended as the first part so the prompt
   *  user-text is never silently dropped. */
  buildUserParts?: () => Promise<SessionPromptInput["parts"]>
  /** Streaming hooks forwarded through the SessionPrompt runtime contract. */
  stream?: TextHooks
}

export interface RunAgentSessionOutput<C> {
  /** Child session created for this run. */
  session: Awaited<ReturnType<typeof Session.createNext>>
  /** Final assistant message returned by SessionPrompt. */
  finalMessage: Message.WithParts
  /** Stage-specific collector after the run completes. */
  collector: C
  /** Stream errors captured during the run. */
  streamErrors: Array<{ reason: string; name?: string }>
  /** Resolved model the run used. */
  model: { providerID: string; modelID: string }
  /** Host-observed physical end of this streamed model turn. */
  turn: Readonly<{ kind: "stream_ended" }>
  /** Durable coordination request discovered in the final tool-call trace. */
  coordinationHandoff?: Readonly<{
    requestID: string
    dispatchLineageID: string
  }>
}

export function coordinationHandoffFromMessage(input: {
  taskID: string
  sessionID: string
  finalMessage: Message.WithParts
  declaredToolID?: string
}): RunAgentSessionOutput<unknown>["coordinationHandoff"] {
  let handoff: RunAgentSessionOutput<unknown>["coordinationHandoff"]
  for (const part of input.finalMessage.parts) {
    if (part.type !== "tool" || part.state.status !== "completed") continue
    const control = toolResultControl(part.state.metadata)
    if (control?.kind !== "handoff_drain") continue
    if (!input.declaredToolID || part.tool !== input.declaredToolID) {
      throw new Error(`Undeclared coordination handoff tool result ${part.tool}/${part.callID}`)
    }
    const request = findAgentCoordinationRequest({ taskID: input.taskID, requestID: control.request_id })
    if (
      !request ||
      request.payload.status !== "pending" ||
      request.payload.origin !== "worker_handoff" ||
      request.payload.session_id !== input.sessionID ||
      request.payload.tool_call_id !== part.callID ||
      request.payload.dispatch_lineage_id !== control.dispatch_lineage_id
    ) {
      throw new Error(`Coordination handoff ${control.request_id} does not match its durable pending request`)
    }
    const current = {
      requestID: control.request_id,
      dispatchLineageID: control.dispatch_lineage_id,
    }
    if (
      handoff &&
      (handoff.requestID !== current.requestID || handoff.dispatchLineageID !== current.dispatchLineageID)
    ) {
      throw new Error("Worker turn produced conflicting coordination handoff completions")
    }
    handoff = current
  }
  return handoff
}

function recordAgentTurnTraceForSession(
  session: Awaited<ReturnType<typeof Session.createNext>>,
  input: Parameters<typeof AgentTrace.recordAgentTurn>[0],
): void {
  SessionContext.provide(session, () => {
    AgentTrace.recordAgentTurn(input)
  })
}

function promptGenerationOwnerForMessage(input: {
  sessionID: string
  message: Message.WithParts | undefined
}): AbortSignal | undefined {
  if (!input.message) return undefined
  return SubagentRuntime.verifyPromptGenerationOwner({
    sessionID: input.sessionID,
    finalMessageID: input.message.info.id,
    authority: SessionPromptState,
  })
}

export async function completeProjectedWorkerTurn<C>(input: {
  run: RunAgentSessionInput<C>
  session: Awaited<ReturnType<typeof Session.createNext>>
  finalMessage: Message.WithParts
  streamErrors: Array<{ reason: string; name?: string }>
  model: { providerID: string; modelID: string }
  effectiveOutputLimit?: number
  agentID: string
  kind: SessionKind
  coordinationHandoffToolID?: string
  evidence: WorkerTurnSettlementEvidence
  promptGenerationOwner: AbortSignal
  signal?: AbortSignal
}): Promise<RunAgentSessionOutput<C>> {
  if (input.signal?.aborted) {
    throw new AgentRunError(input.kind, "aborted during prompt")
  }
  const hardError = buildHardErrorFromFinalMessage({
    kind: input.kind,
    agentName: input.agentID,
    finalMessage: input.finalMessage,
    effectiveOutputLimit: input.effectiveOutputLimit,
  })
  if (hardError) {
    throw hardError
  }

  const coordinationHandoff = coordinationHandoffFromMessage({
    taskID: input.run.taskID,
    sessionID: input.session.id,
    finalMessage: input.finalMessage,
    declaredToolID: input.coordinationHandoffToolID,
  })
  const collector = await input.run.toolKit.getCollector()

  const messageOwner = promptGenerationOwnerForMessage({
    sessionID: input.session.id,
    message: input.finalMessage,
  })
  if (messageOwner && messageOwner !== input.promptGenerationOwner) {
    throw new Error(`Session ${input.session.id} final message belongs to a different prompt generation owner`)
  }
  const promptGenerationOwner = input.promptGenerationOwner
  if (coordinationHandoff) {
    await publishSettledWorkerTerminal({
      session: input.session,
      agentID: input.agentID,
      taskID: input.run.taskID,
      outcome: "coordinated",
      finalMessageID: input.finalMessage.info.id,
      promptGenerationOwner,
      status: { type: "terminal", reason: "coordinated" },
      evidence: input.evidence,
    })
    await recordToolExecuteErrorsForFinalMessage({
      taskID: input.run.taskID,
      finalMessage: input.finalMessage,
    })
    log.info(`${input.agentID} agent handed control to orchestrator`, {
      kind: input.kind,
      sessionID: input.session.id,
      requestID: coordinationHandoff.requestID,
      dispatchLineageID: coordinationHandoff.dispatchLineageID,
    })
    return {
      session: input.session,
      finalMessage: input.finalMessage,
      collector,
      streamErrors: input.streamErrors,
      model: input.model,
      turn: { kind: "stream_ended" },
      coordinationHandoff,
    }
  }

  await publishSettledWorkerTerminal({
    session: input.session,
    agentID: input.agentID,
    taskID: input.run.taskID,
    outcome: "completed",
    finalMessageID: input.finalMessage.info.id,
    promptGenerationOwner,
    status: { type: "terminal", reason: "completed" },
    evidence: input.evidence,
  })
  await recordToolExecuteErrorsForFinalMessage({
    taskID: input.run.taskID,
    finalMessage: input.finalMessage,
  })
  log.info(`${input.agentID} agent finished`, {
    kind: input.kind,
    sessionID: input.session.id,
    streamErrors: input.streamErrors.length,
  })
  if (AgentTrace.isEnabled() && input.run.taskID) {
    try {
      recordAgentTurnTraceForSession(input.session, {
        sessionID: input.session.id,
        parentSessionID: input.run.parentSessionID,
        taskID: input.run.taskID,
        agentName: input.agentID,
        kind: "agent_turn",
        streamErrors: input.streamErrors,
        finalMessageID: input.finalMessage.info.id,
      })
    } catch (error) {
      log.error("post-terminal agent trace persistence failed", {
        sessionID: input.session.id,
        agentID: input.agentID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return {
    session: input.session,
    finalMessage: input.finalMessage,
    collector,
    streamErrors: input.streamErrors,
    model: input.model,
    turn: { kind: "stream_ended" },
  }
}

export async function failProjectedWorkerTurn<C>(input: {
  run: RunAgentSessionInput<C>
  session: Awaited<ReturnType<typeof Session.createNext>>
  finalMessage?: Message.WithParts
  streamErrors: Array<{ reason: string; name?: string }>
  agentID: string
  kind: SessionKind
  signal?: AbortSignal
  error: unknown
  evidence: WorkerTurnSettlementEvidence
  promptGenerationOwner?: AbortSignal
  physicallySettled?: boolean
  runtimeContract?: SessionRuntimeContract
}): Promise<never> {
  const publishTerminal = async (terminal: Parameters<typeof publishSettledWorkerTerminal>[0]) => {
    using _generationReservation = input.physicallySettled
      ? undefined
      : await settlePhysicalWorkerTurn(terminal, input.runtimeContract)
    await publishSettledWorkerTerminal(terminal)
  }
  const cancellationCause = isExecutionCancellationError(input.error)
    ? input.error
    : isExecutionCancellationError(input.signal?.reason)
      ? input.signal.reason
      : undefined
  const cancellation = cancellationCause
    ? new ExecutionCancellationError({
        source: cancellationCause.source,
        message: cancellationSummaryText(cancellationCause) ?? cancellationCause.message,
        sessionID: input.session.id,
        ...(cancellationCause.diagnostic ? { diagnostic: cancellationCause.diagnostic } : {}),
        origin: { ...cancellationCause.origin, targetSessionID: input.session.id },
        cause: cancellationCause,
      })
    : undefined
  if (cancellation) {
    const messageOwner = input.finalMessage
      ? promptGenerationOwnerForMessage({ sessionID: input.session.id, message: input.finalMessage })
      : undefined
    if (messageOwner && input.promptGenerationOwner && messageOwner !== input.promptGenerationOwner) {
      throw new Error(`Session ${input.session.id} failed message belongs to a different prompt generation owner`)
    }
    const promptGenerationOwner = input.promptGenerationOwner ?? messageOwner
    await publishTerminal({
      session: input.session,
      agentID: input.agentID,
      taskID: input.run.taskID,
      outcome: "cancelled",
      finalMessageID: input.finalMessage?.info.id,
      promptGenerationOwner,
      status: {
        type: "terminal",
        reason: "aborted",
        error: cancellation.message,
        cancellation_origin: cancellation.origin,
      },
      evidence: input.evidence,
    })
    throw cancellation
  }
  const errorMessage = input.error instanceof Error ? input.error.message : String(input.error)
  const messageOwner = promptGenerationOwnerForMessage({ sessionID: input.session.id, message: input.finalMessage })
  if (messageOwner && input.promptGenerationOwner && messageOwner !== input.promptGenerationOwner) {
    throw new Error(`Session ${input.session.id} failed message belongs to a different prompt generation owner`)
  }
  const promptGenerationOwner = input.promptGenerationOwner ?? messageOwner
  await publishTerminal({
    session: input.session,
    agentID: input.agentID,
    taskID: input.run.taskID,
    outcome: input.signal?.aborted ? "aborted" : "failed",
    finalMessageID: input.finalMessage?.info.id,
    promptGenerationOwner,
    status: {
      type: "terminal",
      reason: input.signal?.aborted ? "aborted" : "error",
      error: errorMessage,
    },
    evidence: input.evidence,
  })
  if (input.finalMessage) {
    await recordToolExecuteErrorsForFinalMessage({
      taskID: input.run.taskID,
      finalMessage: input.finalMessage,
    })
  }
  try {
    await recordAgentErrorForOrchestrator({
      taskID: input.run.taskID,
      sessionID: input.session.id,
      agentName: input.agentID,
      kind: input.kind,
      error: input.error,
      streamErrors: input.streamErrors,
    })
  } catch (observationError) {
    log.error("post-terminal agent failure observation persistence failed", {
      sessionID: input.session.id,
      agentID: input.agentID,
      error: observationError instanceof Error ? observationError.message : String(observationError),
    })
  }
  if (AgentTrace.isEnabled() && input.run.taskID) {
    try {
      recordAgentTurnTraceForSession(input.session, {
        sessionID: input.session.id,
        parentSessionID: input.run.parentSessionID,
        taskID: input.run.taskID,
        agentName: input.agentID,
        kind: "agent_turn_failure",
        streamErrors: input.streamErrors,
        error: errorMessage,
        finalMessageID: input.finalMessage?.info.id,
      })
    } catch (traceError) {
      log.error("post-terminal agent failure trace persistence failed", {
        sessionID: input.session.id,
        agentID: input.agentID,
        error: traceError instanceof Error ? traceError.message : String(traceError),
      })
    }
  }
  throw input.error
}

type PhysicalWorkerTurnSettlementInput = {
  session: Pick<Session.Info, "id" | "directory">
  evidence: WorkerTurnSettlementEvidence
  agentID: string
  taskID?: string
  finalMessageID?: string
  promptGenerationOwner?: AbortSignal
  outcome: "completed" | "coordinated" | "failed" | "aborted" | "cancelled"
}

export type WorkerTurnSettlementEvidence = ReturnType<typeof WorkerTurnDescriptor.settlementEvidence>

export class WorkerTurnSettlementError extends Error {
  override readonly name = "WorkerTurnSettlementError"

  constructor(
    readonly sessionID: string,
    readonly operation: "settle-prompt-owner" | "close-runtime-resources" | "publish-terminal-lifecycle",
    readonly infrastructureArtifactID: string | undefined,
    readonly evidence: WorkerTurnSettlementEvidence,
    readonly finalMessageID: string | undefined,
    readonly causeErrorName: string,
    readonly causeMessage: string,
    cause: unknown,
  ) {
    super(`Worker Turn ${sessionID} failed to settle ${operation}`, { cause })
  }
}

function workerTurnSettlementFailure(
  input: PhysicalWorkerTurnSettlementInput,
  operation: WorkerTurnSettlementError["operation"],
  cause: unknown,
) {
  const { taskID, agentID, outcome, evidence, session: { id: sessionID } } = input
  const errorName = cause instanceof Error ? cause.name : undefined
  const message = cause instanceof Error ? cause.message : String(cause)
  const context = {
    outcome,
    worker_turn_descriptor_id: evidence.descriptorID,
    worker_turn_descriptor_hash: evidence.descriptorHash,
    input_message_id: evidence.inputMessageID,
    ...(evidence.currentDispatchID ? { current_dispatch_id: evidence.currentDispatchID } : {}),
  }
  log.error(`physical worker Turn ${operation} failed`, { sessionID, taskID, agentID, ...context, error: message })
  let artifactID: string | undefined
  if (taskID) {
    try {
      artifactID = recordTaskInfrastructureError({
        taskID, sessionID, component: "worker-runtime", operation, errorName, context,
        reason: cause instanceof Error ? `${cause.name}: ${message}` : message,
        now: Date.now(),
      })
    } catch (error) {
      log.error(`physical worker Turn ${operation} observation persistence failed`, {
        sessionID, taskID, agentID, ...context, error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return new WorkerTurnSettlementError(
    sessionID, operation, artifactID, evidence, input.finalMessageID, errorName ?? "UnknownError", message, cause,
  )
}

export async function settlePhysicalWorkerTurn(
  input: PhysicalWorkerTurnSettlementInput,
  runtimeContract: SessionRuntimeContract | undefined,
): Promise<Disposable> {
  const owner = input.promptGenerationOwner
  let generationReservation: Disposable | undefined
  try {
    generationReservation = SessionPromptState.claimPromptSettlementReservation(
      input.session.id,
      input.session.directory,
      owner,
    )
    const priorReceipt = owner
      ? SessionPromptState.cancellationReceipt(input.session.id, input.session.directory, owner)
      : undefined
    const origin = createExecutionCancellationOrigin({
      actor: "runtime",
      source: "runtime.prompt_owner",
      surface: "agent",
      requestID: input.session.id,
      reason: `${input.agentID} physical worker Turn settled after ${input.outcome}`,
      targetSessionID: input.session.id,
      taskID: input.taskID,
    })
    const settlement = owner
      ? (SessionPromptState.cancelOwned(input.session.id, input.session.directory, owner, { origin }) ?? priorReceipt)
      : undefined
    if (!settlement && SessionPromptState.hasOwnedPrompt(input.session.id, input.session.directory)) {
      throw new Error(
        `Session ${input.session.id} physical worker Turn cannot settle a replacement prompt generation without its exact owner`,
      )
    }
    if (settlement) {
      await settlement.finished
      SessionPromptState.clearCancellationReceipt(input.session.id, settlement.owner)
    }
  } catch (error) {
    generationReservation?.[Symbol.dispose]()
    throw workerTurnSettlementFailure(input, "settle-prompt-owner", error)
  }
  if (!generationReservation) throw new Error(`Session ${input.session.id} settlement reservation was not acquired`)
  try {
    if (runtimeContract) await SessionRuntimeContractStore.dispose(input.session.id, runtimeContract)
  } catch (error) {
    generationReservation[Symbol.dispose]()
    throw workerTurnSettlementFailure(input, "close-runtime-resources", error)
  }
  return generationReservation
}

async function publishSettledWorkerTerminal(
  input: PhysicalWorkerTurnSettlementInput & { status: Extract<SessionStatus.Info, { type: "terminal" }> },
): Promise<void> {
  try {
    const status = input.finalMessageID
      ? { ...input.status, final_message_id: input.finalMessageID }
      : input.status
    await publishSessionStatus(input.session, status, {
      promptGenerationOwner: input.promptGenerationOwner,
      inputMessageID: input.evidence.inputMessageID,
      taskID: input.taskID,
    })
  } catch (error) {
    throw workerTurnSettlementFailure(input, "publish-terminal-lifecycle", error)
  }
}

function toolErrorPartsFromFinalMessage(finalMessage: {
  info: { role: string }
  parts?: ReadonlyArray<Message.Part>
}): Message.ToolPart[] {
  if (finalMessage.info.role !== "assistant") return []
  return (finalMessage.parts ?? []).filter(
    (part): part is Message.ToolPart => part.type === "tool" && part.state.status === "error",
  )
}

export async function recordToolExecuteErrorsForFinalMessage(input: {
  taskID?: string
  finalMessage: Message.WithParts
  write?: typeof recordToolExecuteError
}) {
  if (!input.taskID) return
  const now = Date.now()
  for (const part of toolErrorPartsFromFinalMessage(input.finalMessage)) {
    try {
      await (input.write ?? recordToolExecuteError)({
        taskID: input.taskID,
        sessionID: part.sessionID,
        messageID: part.messageID,
        partID: part.id,
        toolName: part.tool,
        callID: part.callID,
        input: part.state.input,
        failure: (part.state as Message.ToolStateError).failure,
        now,
      })
    } catch (error) {
      log.error("post-turn tool observation persistence failed", {
        sessionID: part.sessionID,
        messageID: part.messageID,
        partID: part.id,
        toolName: part.tool,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

async function recordAgentErrorForOrchestrator(input: {
  taskID?: string
  sessionID: string
  agentName: string
  kind: SessionKind
  error: unknown
  streamErrors: Array<{ reason: string; name?: string }>
}) {
  if (!input.taskID) return
  const message = input.error instanceof Error ? input.error.message : String(input.error)
  const cause =
    input.error instanceof Error && input.error.cause instanceof Error ? input.error.cause.message : undefined
  const streamLines = input.streamErrors.slice(-3).map((e) => `- ${e.name ? `[${e.name}] ` : ""}${e.reason}`)
  const lines = [
    `Agent session failed before producing a successful result.`,
    `agent=${input.agentName}`,
    `kind=${input.kind}`,
    `session_id=${input.sessionID}`,
    `error=${message}`,
  ]
  if (cause) lines.push(`cause=${cause}`)
  if (streamLines.length > 0) {
    lines.push("stream_errors:")
    lines.push(...streamLines)
  }
  const { createDecisionLog } = await import("@/decision-log")
  createDecisionLog(input.taskID).append({
    phase: "agent_error",
    key: `${input.agentName}_session_error`,
    value: lines.join("\n"),
    reason: `model-visible agent failure; session=${input.sessionID}; ` + `kind=${input.kind}`,
  })
}
