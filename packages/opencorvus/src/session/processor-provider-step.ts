import { type ProcessorInput } from "./processor-tool-access"
import { createProcessorAttempts } from "./processor-attempts"
import { createProcessorStreamParts } from "./processor-stream-parts"
import { Message } from "./message"
import { isExecutionCancellationError } from "./prompt/cancellation"
import { sleepAbortable } from "@/util/abort"
import { MessageStore } from "./message-store"
import { Identifier } from "@/id/id"
import { Session } from "."
import { Bus } from "@/bus"
import { SessionStatus } from "./status"
import { LLM } from "./llm"
import { recordProviderActivityEvent } from "./provider-activity-facts"
import { EngineConfig } from "@/engine/config"
import {
  withLLMActivity,
  DefaultLLMActivityPolicy,
  activityFailureCause,
  type LLMActivityEvent,
  type LLMActivityRetryBoundary,
  type LLMActivityPolicy,
} from "@/llm/activity"
import { ToolPersistenceConvergenceFailure, failureOccurrenceAnchor, toolFailureCauseFromMessageError } from "./tool-failure-cause"
import { toolResultDisposition, type ToolResultControl } from "./tool-result-control"
import {
  abortSpeculativeExecutions,
  projectWireToolsForStream,
  type CollectedToolCall,
  type SpeculativeToolExecution,
} from "@/runtime/tool-pipeline"
import { InstructionPrompt } from "./instruction"
import * as continuation from "./processor-continuation"
import * as parts from "./processor-parts"
import type { createProcessorToolState } from "./processor-tool-state"
import { runStreamAttempt, type Admission, type StreamContext, type StepFinish } from "./processor-stream-attempt"
import { executeBatch, createStagedCalls, toolErrorWriter } from "./processor-tool-batch"

const { ToolBatchTimeout } = continuation
const { log, ProcessorUnsafeRetryError } = parts

export function formatMidStreamToolContinuationMessage(input: {
  cls: string
  backoffMs: number
  hasCompletedToolPart: boolean
}): string {
  const detail = input.hasCompletedToolPart
    ? "preserving completed tool results and continuing"
    : "retaining interrupted tool error and continuing"
  return `${input.cls}: ${detail} after ${input.backoffMs}ms`
}

export type ProviderStepState = {
  consumeContinuation(userMessageID: string): { allowed: boolean; count: number }
  activePhase1ToolAdmission?: Admission
  needsCompaction: boolean
  parkAfterToolResult: boolean
  coordinationHandoff?: Extract<ToolResultControl, { kind: "handoff_drain" }>
  convergenceFailure?: ToolPersistenceConvergenceFailure
}

export async function runProviderStep(
  input: ProcessorInput,
  toolState: ReturnType<typeof createProcessorToolState>,
  toolLoop: continuation.ToolLoopState,
  state: ProviderStepState,
  recordFailure: (error: NonNullable<Message.Assistant["error"]>) => ReturnType<typeof failureOccurrenceAnchor>,
  streamInput: LLM.StreamInput,
  options?: { beforeRequest: (request: LLM.PreparedRequest) => Promise<boolean>; admit?: () => Promise<void>; visibleCalendar?: string },
) {
  const {
    statusOwner, processorSession, activeToolParts, mcpAppCalls, persistedToolPart, convergeOpenToolParts,
    removeAttemptPart, discardToolInputDraft, discardPendingToolInputDrafts, captureStepEnd,
  } = toolState
  // Retries share a single acceptance. A request deferred for compaction
  // leaves the user input and its runtime context available to the next step.
  let admission: Promise<void> | undefined
  const admit = () => (admission ??= options?.admit?.())
  const activity = (await EngineConfig.get()).activity
  const idleMs = activity.session_llm_idle_ms
  let requestDeferred = false
  const canonicalActivityErrors = new Map<unknown, NonNullable<Message.Assistant["error"]>>()
  // The activity policy owns retries across this single admission.
  const activityPolicy: LLMActivityPolicy = {
    ...DefaultLLMActivityPolicy,
    idleMs,
    maxPauseMs: activity.session_tool_idle_ms,
    classify(error, context) {
      let canonical = canonicalActivityErrors.get(error)
      if (!canonical) {
        canonical = Message.fromError(error, { providerID: input.model.providerID })
        canonicalActivityErrors.set(error, canonical)
      }
      if (Message.ContextOverflowError.isInstance(canonical)) return "context_overflow"
      return DefaultLLMActivityPolicy.classify(error, context)
    },
  }
  const streamParts = createProcessorStreamParts(input, toolState)
  const {
    textParts,
    reasoningParts,
    pendingReasoning,
    settleStreamedPartFlush,
    reasoningPublisher,
    closeOpenParts,
  } = streamParts

  let midStreamTransientResume:
    | {
        attempt: number
        cls: string
        backoffMs: number
        cause: unknown
        partIDs: string[]
        count: number
      }
    | undefined
  let acceptedFinish: { partID: string; finish: StepFinish } | undefined
  let snapshotSettled = false
  const persistAcceptedStepFinish = async (finish: StepFinish) => {
    const partID = Identifier.ascending("part")
    acceptedFinish = { partID, finish }
    snapshotSettled = false
    await processorSession.updatePart({
      id: partID,
      messageID: input.assistantMessage.id,
      sessionID: input.assistantMessage.sessionID,
      type: "step-finish",
      ...finish,
    })
  }
  const settleStepFinish = async (withSnapshot = true) => {
    if (!acceptedFinish || snapshotSettled) return
    snapshotSettled = true
    if (!withSnapshot) return
    const snapshot = await captureStepEnd()
    if (!snapshot) return
    await processorSession.updatePart({
      id: acceptedFinish.partID,
      messageID: input.assistantMessage.id,
      sessionID: input.assistantMessage.sessionID,
      type: "step-finish",
      ...acceptedFinish.finish,
      snapshot,
    })
  }
  const speculativeStepExecutions = new Map<string, SpeculativeToolExecution>()
  const { stagedCalls, retireStagedPhase1Calls, commitStagedPhase1ToolParts } = createStagedCalls(
    input,
    toolState,
  )
  try {
    const attempts = createProcessorAttempts(input, toolState)
    const { attemptScopes, restoreAssistantMessage } = attempts

    let retryCleanup: Promise<void> | undefined
    const cleanupAttemptBeforeRetry = async ({
      event,
      error: cause,
      signal,
      backoffMs,
    }: LLMActivityRetryBoundary) => {
      await abortSpeculativeExecutions(speculativeStepExecutions, cause)
      signal.throwIfAborted()
      // An accepted finish owns immutable usage. It cannot be rolled
      // back as an interrupted attempt when a later hook fails.
      if (acceptedFinish) throw cause
      const failedAttempt = event.attempt - 1
      const scope = attemptScopes.get(failedAttempt)
      if (!scope) return
      if (options?.admit && !admission) {
        attemptScopes.delete(failedAttempt)
        return
      }
      await reasoningPublisher.settle()
      signal.throwIfAborted()
      await settleStreamedPartFlush()
      signal.throwIfAborted()
      await discardPendingToolInputDrafts("Provider activity retried before validated Tool input")
      signal.throwIfAborted()
      await retireStagedPhase1Calls("Provider activity retried before Phase-2 Tool execution")
      signal.throwIfAborted()
      pendingBatchToolCalls.clear()
      const createdPartIDs = [...scope.createdPartIDs]
      if (scope.toolExecutionStarted) {
        if (input.allowMidStreamToolContinuation === true && !input.abort.aborted) {
          const budget = state.consumeContinuation(streamInput.user?.id ?? input.assistantMessage.parentID)
          if (budget.allowed) {
            midStreamTransientResume = {
              attempt: failedAttempt,
              cls: event.cls,
              backoffMs: backoffMs(),
              cause,
              partIDs: createdPartIDs,
              count: budget.count,
            }
          }
        }
        throw new ProcessorUnsafeRetryError(failedAttempt, createdPartIDs, cause)
      }
      // Clear any per-message instruction claims acquired by aborted
      // Phase-1 speculative reads so the retried attempt reloads
      // subdirectory instructions faithfully.
      InstructionPrompt.clear(input.assistantMessage.id)
      const retained = Session.isTaskRootCausalMessage(input.assistantMessage.id)
      if (retained) {
        // This attempt remains visible. Seal its accepted deltas before the
        // next physical request reuses the provider's stream identifiers.
        await closeOpenParts(signal)
        log.warn("retry keeps parts of causal assistant message", {
          sessionID: input.assistantMessage.sessionID,
          messageID: input.assistantMessage.id,
          attempt: failedAttempt,
          partIDs: createdPartIDs,
        })
      } else {
        pendingReasoning.clear()
        textParts.clear()
        reasoningParts.clear()
        const createdParts = new Map(
          (await MessageStore.parts(input.assistantMessage.id))
            .filter((part) => scope.createdPartIDs.has(part.id))
            .map((part) => [part.id, part]),
        )
        for (const partID of [...createdPartIDs].reverse()) {
          signal.throwIfAborted()
          const part = createdParts.get(partID)
          if (part?.type === "tool" && part.state.status === "pending") {
            await discardToolInputDraft(part, "Provider activity retried before validated tool input")
            continue
          }
          await removeAttemptPart({
            sessionID: input.assistantMessage.sessionID,
            messageID: input.assistantMessage.id,
            partID,
          })
        }
      }
      signal.throwIfAborted()
      for (const toolCallID of scope.toolCallIDs) {
        activeToolParts.delete(toolCallID)
      }
      await restoreAssistantMessage(scope.messageSnapshot)
      signal.throwIfAborted()
      await Bus.publish(
        Message.Event.AttemptCleanup,
        {
          sessionID: input.sessionID,
          messageID: input.assistantMessage.id,
          attempt: failedAttempt + 1,
          disposition: retained ? "retained" : "revoked",
          partIDs: createdPartIDs,
        },
        { signal },
      )
      attemptScopes.delete(failedAttempt)
    }
    const applyToolResultControl = (control: ToolResultControl | undefined) => {
      const disposition = toolResultDisposition(control)
      if (disposition === "handoff") {
        if (!control || control.kind !== "handoff_drain") {
          throw new Error("Coordination handoff disposition has no handoff control")
        }
        if (
          state.coordinationHandoff &&
          (state.coordinationHandoff.request_id !== control.request_id ||
            state.coordinationHandoff.dispatch_lineage_id !== control.dispatch_lineage_id)
        ) {
          throw new Error("Conflicting coordination handoff tool results in one assistant turn")
        }
        state.coordinationHandoff = control
        input.assistantMessage.finish = "tool-calls"
      } else if (disposition === "park") {
        input.assistantMessage.finish = "tool-calls"
        state.parkAfterToolResult = true
      }
    }

    const persistToolCallError = toolErrorWriter(input, toolState)
    const wireTools = projectWireToolsForStream(streamInput.tools)
    const stepMessages = [...streamInput.messages]

    attemptScopes.clear()
    const pendingBatchToolCalls = new Map<string, CollectedToolCall>()
    const phase: StreamContext & Parameters<typeof executeBatch>[0] = {
      input,
      toolState,
      attempts,
      toolLoop,
      streamInput,
      stepMessages,
      pendingBatchToolCalls,
      speculativeStepExecutions,
      applyToolResultControl,
      persistToolCallError,
      streamParts,
      wireTools,
      stagedCalls,
      options,
      admit,
      settleStepFinish,
      retireStagedPhase1Calls,
      commitStagedPhase1ToolParts,
      idleMs: activity.session_tool_idle_ms,
      visibleCalendar: options?.visibleCalendar,
      lastAttemptNumber: 0,
      nextStepSequence: 0,
      get requestDeferred() {
        return requestDeferred
      },
      set requestDeferred(value) {
        requestDeferred = value
      },
      acceptStepFinish(finish) {
        return persistAcceptedStepFinish(finish)
      },
      get activePhase1ToolAdmission() {
        return state.activePhase1ToolAdmission
      },
      set activePhase1ToolAdmission(value) {
        state.activePhase1ToolAdmission = value
      },
      get needsCompaction() {
        return state.needsCompaction
      },
      set needsCompaction(value) {
        state.needsCompaction = value
      },
      get parkAfterToolResult() {
        return state.parkAfterToolResult
      },
      get coordinationHandoff() {
        return state.coordinationHandoff
      },
    }
    // Single authoritative provider step (multi-step continuation is owned exclusively
    // by AgentLoop via persisted SQLite messages and Message.toModelMessages).
    // Phase 1: Pure LLM streaming (wire tools omit `.execute`, so zero local side effects start mid-stream).
    try {
      await withLLMActivity(
        {
          sessionID: input.sessionID,
          provider: input.model.providerID,
          model: input.model.id,
          protocol: input.model.api.protocol,
          transport: streamInput.config?.provider?.[input.model.providerID]?.options,
        },
        activityPolicy,
        input.abort,
        (run) => runStreamAttempt(run, phase),
        (event: LLMActivityEvent) => {
          if (event.type === "started") phase.pendingStart = event
          if ((event.type === "attempt" || event.type === "retry" || event.type === "terminal") && !phase.pendingStart) {
            recordProviderActivityEvent(input.assistantMessage.id, event)
          }
          // Translate retry events directly into SessionStatus retry
          // updates. The activity runner is the single source of
          // truth for "I tried, hit a transient class, will retry
          // after backoffMs"; the overlay's spinner reads exactly
          // these SessionStatus retry events.
          if (event.type === "retry") {
            const lastHeartbeat = event.lastHeartbeat
              ? `${event.lastHeartbeat.kind}@${new Date(event.lastHeartbeat.ts).toISOString()}`
              : "none"
            log.warn("activity retry", {
              activityID: event.id,
              attempt: event.attempt,
              cls: event.cls,
              backoffMs: event.backoffMs,
              lastHeartbeat,
            })
            SessionStatus.set(
              input.sessionID,
              {
                type: "retry",
                attempt: event.attempt,
                message: `${event.cls}: backoff ${Math.round(event.backoffMs)}ms; last heartbeat ${lastHeartbeat}`,
                next: event.nextRetryAt,
              },
              statusOwner,
            )
            return
          }
          if (event.type === "terminal") {
            log.debug("activity terminal", {
              activityID: event.id,
              outcome: event.outcome,
              cls: event.cls,
            })
          }
        },
        {
          beforeRetry: (boundary) => {
            retryCleanup = cleanupAttemptBeforeRetry(boundary)
            return retryCleanup
          },
          // The Session owns its own activity registry; the retry layer
          // only reports the monitor it built.
          publishActivityMonitor: (monitor) => SessionStatus.registerActivityMonitor(input.sessionID, monitor),
        },
      )
    } finally {
      // The activity can terminate before a physical write settles. Join it
      // before terminal recovery takes over the same parts and assistant.
      await retryCleanup?.catch(() => undefined)
      state.activePhase1ToolAdmission = undefined
    }

    await executeBatch(phase)
  } catch (e: unknown) {
    // An accepted finish can precede a rejected stream hook, a failed
    // draft flush, or an abort before the local batch is admitted.
    let original = activityFailureCause(e)
    const settlementFailures: string[] = []
    const noteFailure = (operation: string, error: unknown) => {
      const causes = error instanceof AggregateError ? error.errors : [error]
      for (const cause of causes) settlementFailures.push(`${operation}: ${String(cause)}`)
    }
    try {
      await settleStepFinish()
    } catch (finishError) {
      original = new AggregateError([original, finishError], "Provider and step finish publication failed")
    }
    await abortSpeculativeExecutions(speculativeStepExecutions)
    // A terminal preparation error still needs a real assistant and
    // its accepted inputs before publishing the failure.
    await admit()
    if (stagedCalls.size > 0) {
      try {
        await commitStagedPhase1ToolParts()
      } catch (admissionError) {
        noteFailure("Tool admission", admissionError)
        try {
          await retireStagedPhase1Calls("Provider stream terminated before Phase-2 Tool execution")
        } catch (retirementError) {
          noteFailure("Draft retirement", retirementError)
        }
      }
    }
    try {
      await settleStreamedPartFlush()
    } catch (flushError) {
      original = new AggregateError([original, flushError], "Provider and streamed Part publication failed")
    }
    const pendingCancellations = [...mcpAppCalls].filter(([id]) => !persistedToolPart(id))
    const cancellations = await Promise.allSettled(
      pendingCancellations.map(async ([toolCallID, lifecycle]) =>
        lifecycle.cancel(
          toolCallID,
          (activeToolParts.get(toolCallID)?.state.input ?? {}) as Record<string, unknown>,
          input.abort.aborted ? "Session cancelled" : "Tool stream terminated",
        ),
      ),
    )
    for (const [i, outcome] of cancellations.entries()) {
      if (outcome.status === "rejected")
        noteFailure(`MCP cancellation ${pendingCancellations[i][0]}`, outcome.reason)
    }
    mcpAppCalls.clear()
    let resumedFromMidStreamDrop = false
    if (
      !settlementFailures.length &&
      midStreamTransientResume &&
      original instanceof ProcessorUnsafeRetryError &&
      !input.abort.aborted
    ) {
      const transientError = Message.fromError(midStreamTransientResume.cause, {
        providerID: input.model.providerID,
      })
      const transientOccurrence = failureOccurrenceAnchor({
        sessionID: input.sessionID,
        assistantMessageID: input.assistantMessage.id,
        error: transientError,
      })
      const transientConvergenceError = await convergeOpenToolParts(
        toolFailureCauseFromMessageError({
          error: transientError,
          occurrence: transientOccurrence,
          originSite: "session.processor.mid-stream-resume",
          classification: "llm-activity",
          data: {
            sessionID: input.sessionID,
            cls: midStreamTransientResume.cls,
            continuation: midStreamTransientResume.count,
          },
        }),
        transientOccurrence,
      )
      if (!transientConvergenceError) {
        const persistedParts = await MessageStore.parts(input.assistantMessage.id)
        const hasCompletedToolPart = persistedParts.some(
          (part) => part.type === "tool" && part.state.status === "completed",
        )
        const hasDurableToolPart =
          hasCompletedToolPart ||
          persistedParts.some((part) => part.type === "tool" && part.state.status === "error")
        if (hasDurableToolPart) {
          log.warn("sealing partial tool step for safe mid-stream continuation", {
            sessionID: input.sessionID,
            assistantMessageID: input.assistantMessage.id,
            attempt: midStreamTransientResume.attempt,
            cls: midStreamTransientResume.cls,
            backoffMs: midStreamTransientResume.backoffMs,
            continuation: midStreamTransientResume.count,
            partIDs: midStreamTransientResume.partIDs,
            hasCompletedToolPart,
          })
          SessionStatus.set(
            input.sessionID,
            {
              type: "retry",
              attempt: midStreamTransientResume.count,
              message: formatMidStreamToolContinuationMessage({
                cls: midStreamTransientResume.cls,
                backoffMs: midStreamTransientResume.backoffMs,
                hasCompletedToolPart,
              }),
              next: Date.now() + midStreamTransientResume.backoffMs,
            },
            statusOwner,
          )
          await sleepAbortable(midStreamTransientResume.backoffMs, input.abort)
          if (!input.abort.aborted) {
            input.assistantMessage.finish = "tool-calls"
            resumedFromMidStreamDrop = true
          } else {
            original = input.abort.reason ?? original
          }
        }
      }
    }
    if (!resumedFromMidStreamDrop) {
      if (isExecutionCancellationError(original)) {
        log.info("process cancelled", {
          sessionID: input.sessionID,
          messageID: input.assistantMessage.id,
          reason: original.message,
          source: original.origin.source,
        })
      } else {
        log.error("process", {
          error: original,
          stack: JSON.stringify((original as { stack?: unknown })?.stack),
        })
      }
      const error =
        canonicalActivityErrors.get(original) ??
        Message.fromError(original, { providerID: input.model.providerID })
      const failureOccurrence = recordFailure(error)
      const convergenceError = await convergeOpenToolParts(
        toolFailureCauseFromMessageError({
          error,
          occurrence: failureOccurrence,
          originSite: "session.processor.catch",
          classification: original instanceof ToolBatchTimeout ? "tool-execution" : "llm-activity",
          data: {
            sessionID: input.sessionID,
          },
        }),
        failureOccurrence,
      )
      // The loop settles the occurrence after the assistant is durable. An
      // admitted stop belongs to the physical cancellation receipt instead.
      if (convergenceError || settlementFailures.length) {
        const evidence = convergenceError?.evidence
        state.convergenceFailure = ToolPersistenceConvergenceFailure.parse({
          failure_occurrence: failureOccurrence,
          unconverged_part_ids: evidence?.unconverged_part_ids ?? [],
          write_errors: evidence?.write_errors ?? [],
          inspection_error:
            [evidence?.inspection_error, ...settlementFailures].filter(Boolean).join("\n") || undefined,
        })
        input.assistantMessage.convergenceFailure = state.convergenceFailure
      } else if (Message.ContextOverflowError.isInstance(error)) {
        state.needsCompaction = true
      }
    }
  }
  return { requestDeferred, closeOpenParts, midStreamTransientResume }
}
