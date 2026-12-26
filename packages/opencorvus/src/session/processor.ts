import { createProcessorAttempts } from "./processor-attempts"
import { createProcessorStreamParts } from "./processor-stream-parts"
import { SessionEventLog } from "./event-log"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { Message } from "./message"
import { isExecutionCancellationError, isOperatorSessionStop } from "./prompt/cancellation"
import { sleepAbortable } from "@/util/abort"
import { Database } from "@/storage/db"
import { continuationSource } from "./completed-reply"
import { MessageStore } from "./message-store"
import type { CompactionCheck } from "@/runtime/agent-loop"
import { Identifier } from "@/id/id"
import { Session } from "."
import { Bus } from "@/bus"
import { SessionStatus, sessionLifecycleOrderKey } from "./status"
import type { Provider } from "@/provider/provider"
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
import type { ToolExecutionDeadline } from "@/tool/execution-deadline"
import {
  ToolPersistenceConvergenceFailure,
  failureOccurrenceAnchor,
  toolFailureCauseFromMessageError,
  toolFailureCauseFromUnknown,
  type ProcessorObservationFailure,
  type ToolFailureCause,
} from "./tool-failure-cause"
import { toolResultDisposition, type ToolResultControl } from "./tool-result-control"
import {
  abortSpeculativeExecutions,
  projectWireToolsForStream,
  type CollectedToolCall,
  type SpeculativeToolExecution,
} from "@/runtime/tool-pipeline"
import {
  registerMcpAppToolLifecycleController,
  type McpAppToolLifecycleController,
} from "@/interactive-artifact/mcp-app-lifecycle"
import { cloneToolInputForPersistence } from "@/tool/result-attachment-materialization"
import { type CanonicalToolResult } from "./tool-result-normalization"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { type RuntimeContextMetadata } from "@opencorvus-ai/transport-protocol"
import { InstructionPrompt } from "./instruction"
import { consumeMidStreamToolContinuation } from "./repeated-tool-call"
import * as continuation from "./processor-continuation"
import * as parts from "./processor-parts"
import { createProcessorToolState } from "./processor-tool-state"
import { runStreamAttempt, type Admission, type StreamContext, type StepFinish } from "./processor-stream-attempt"
import { executeBatch, createStagedCalls, toolErrorWriter } from "./processor-tool-batch"

const { ToolBatchTimeout, continuationRetention } = continuation
const { log } = parts
export namespace SessionProcessor {
  export type RepeatedToolCallDecision = continuation.RepeatedToolCallDecision
  export type ToolLoopState = continuation.ToolLoopState
  export const createToolLoopState = continuation.createToolLoopState
  export const RepeatedCallTestHooks = continuation.RepeatedCallTestHooks
  export const MidStreamContinuationTestHooks = continuation.MidStreamContinuationTestHooks
  export const ContinuationTestHooks = continuation.ContinuationTestHooks

  export const ProcessorLostPartsError = parts.ProcessorLostPartsError
  export type ProcessorLostPartsError = parts.ProcessorLostPartsError
  export const ProcessorUnsafeRetryError = parts.ProcessorUnsafeRetryError
  export type ProcessorUnsafeRetryError = parts.ProcessorUnsafeRetryError
  export const ProcessorConvergenceError = parts.ProcessorConvergenceError
  export type ProcessorConvergenceError = parts.ProcessorConvergenceError

  export type Info = Awaited<ReturnType<typeof create>>

  export function create(input: {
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
    toolLoop?: ToolLoopState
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
  }) {
    const toolState = createProcessorToolState(input)
    const {
      statusOwner,
      processorSession,
      activeToolParts,
      mcpAppToolLifecycles,
      mcpAppCalls,
      withToolPartLock,
      retireToolInputDraft,
      persistedToolPart,
      priorToolPart,
      openPartForFailure,
      preserveSelfCommittedToolPart,
      openToolParts,
      toolStartTime,
      failToolPart,
      convergeOpenToolParts,
      removeAttemptPart,
      discardToolInputDraft,
      discardPendingToolInputDrafts,
      completeToolPart,
      beginToolBatch,
      endToolBatch,
      observeWorkspaceAccess,
      captureStepEnd,
      publishSnapshotPatch,
    } = toolState

    const toolLoop = input.toolLoop ?? createToolLoopState(input.sessionID)
    if (toolLoop.sessionID !== input.sessionID) throw new Error("Tool loop belongs to another session")
    let activePhase1ToolAdmission: Admission
    let needsCompaction = false
    function recordFailure(error: NonNullable<Message.Assistant["error"]>) {
      const occurrence = failureOccurrenceAnchor({
        sessionID: input.sessionID,
        assistantMessageID: input.assistantMessage.id,
        error,
      })
      input.assistantMessage.error = error
      input.assistantMessage.failureOccurrence = occurrence
      input.assistantMessage.finish = "error"
      return occurrence
    }
    let convergenceFailure: ToolPersistenceConvergenceFailure | undefined
    const observationFailures: ProcessorObservationFailure[] = []
    let parkAfterToolResult = false
    let coordinationHandoff: Extract<ToolResultControl, { kind: "handoff_drain" }> | undefined

    const result = {
      get message() {
        return input.assistantMessage
      },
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
          const staged = activePhase1ToolAdmission?.resolveStagedPart(toolCallID, toolName, toolInput)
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
          activePhase1ToolAdmission?.onDurableToolRequestPersisted()
          await retireToolInputDraft(existing)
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
      async process(
        streamInput: LLM.StreamInput,
        options?: {
          beforeRequest: (request: LLM.PreparedRequest) => Promise<boolean>
          beforeCompaction?: CompactionCheck
          admit?: () => Promise<void>
          visibleCalendar?: string
        },
      ) {
        log.info("process")
        needsCompaction = false

        // Retries share a single acceptance. A request deferred for compaction
        // leaves the user input and its runtime context available to the next step.
        let admission: Promise<void> | undefined
        const admit = () => (admission ??= options?.admit?.())
        const activity = (await EngineConfig.get()).activity
        const idleMs = activity.session_llm_idle_ms
        let requestDeferred = false
        const canonicalActivityErrors = new Map<unknown, NonNullable<Message.Assistant["error"]>>()
        // Activity owns retries (rule 8 â€” single source). The runner's
        // classifier + per-class maxRetries + totalMs deadline replace the
        // session/retry.ts SessionRetry namespace and the outer while-true
        // loop that used to wrap this block. Retries are now invisible to
        // the processor — withLLMActivity rethrows LLMActivityError only
        // after exhausting its retry budget OR hitting a class the policy
        // never granted retryability to (client_4xx, tls_cert,
        // payload_too_large, context_overflow, host_fault, unknown).
        // Aborts from the external signal raise LLMActivityAbortedError,
        // also a single-attempt terminal.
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
        {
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
          let acceptedFinish: StepFinish | undefined
          let published = false
          const settleStepFinish = async (withSnapshot = true) => {
            if (!acceptedFinish || published) return
            published = true
            const accepted = acceptedFinish
            let snapshot: string | undefined
            try {
              if (withSnapshot) snapshot = await captureStepEnd()
            } finally {
              await processorSession.updatePart({
                id: Identifier.ascending("part"),
                messageID: input.assistantMessage.id,
                sessionID: input.assistantMessage.sessionID,
                type: "step-finish",
                ...accepted,
                ...(snapshot ? { snapshot } : {}),
              })
            }
          }
          const speculativeStepExecutions = new Map<string, SpeculativeToolExecution>()
          const { stagedCalls, retireStagedPhase1Calls, commitStagedPhase1ToolParts } = createStagedCalls(
            input,
            toolState,
          )
          try {
            const attempts = createProcessorAttempts(input, toolState)
            const { attemptScopes, restoreAssistantMessage } = attempts

            const cleanupAttemptBeforeRetry = async ({
              event,
              error: cause,
              signal,
              backoffMs,
            }: LLMActivityRetryBoundary) => {
              await abortSpeculativeExecutions(speculativeStepExecutions)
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
              await settleStreamedPartFlush()
              await discardPendingToolInputDrafts("Provider activity retried before validated Tool input")
              await retireStagedPhase1Calls("Provider activity retried before Phase-2 Tool execution")
              pendingBatchToolCalls.clear()
              const createdPartIDs = [...scope.createdPartIDs]
              if (scope.toolExecutionStarted) {
                if (input.allowMidStreamToolContinuation === true && !input.abort.aborted) {
                  const budget = consumeMidStreamToolContinuation(
                    toolLoop,
                    streamInput.user?.id ?? input.assistantMessage.parentID,
                  )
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
                await closeOpenParts()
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
              for (const toolCallID of scope.toolCallIDs) {
                activeToolParts.delete(toolCallID)
              }
              await restoreAssistantMessage(scope.messageSnapshot)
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
                  coordinationHandoff &&
                  (coordinationHandoff.request_id !== control.request_id ||
                    coordinationHandoff.dispatch_lineage_id !== control.dispatch_lineage_id)
                ) {
                  throw new Error("Conflicting coordination handoff tool results in one assistant turn")
                }
                coordinationHandoff = control
                input.assistantMessage.finish = "tool-calls"
              } else if (disposition === "park") {
                input.assistantMessage.finish = "tool-calls"
                parkAfterToolResult = true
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
                acceptedFinish = finish
                published = false
              },
              get activePhase1ToolAdmission() {
                return activePhase1ToolAdmission
              },
              set activePhase1ToolAdmission(value) {
                activePhase1ToolAdmission = value
              },
              get needsCompaction() {
                return needsCompaction
              },
              set needsCompaction(value) {
                needsCompaction = value
              },
              get parkAfterToolResult() {
                return parkAfterToolResult
              },
              get coordinationHandoff() {
                return coordinationHandoff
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
                  if (event.type === "terminal" && !phase.pendingStart) {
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
                        message: `${event.cls}: backoff ${event.backoffMs}ms; last heartbeat ${lastHeartbeat}`,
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
                  beforeRetry: cleanupAttemptBeforeRetry,
                  // The Session owns its own activity registry; the retry layer
                  // only reports the monitor it built.
                  publishActivityMonitor: (monitor) => SessionStatus.registerActivityMonitor(input.sessionID, monitor),
                },
              )
            } finally {
              activePhase1ToolAdmission = undefined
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
                const hasDurableToolPart = persistedParts.some(
                  (part) =>
                    part.type === "tool" && (part.state.status === "completed" || part.state.status === "error"),
                )
                if (hasDurableToolPart) {
                  log.warn("sealing partial tool step for safe mid-stream continuation", {
                    sessionID: input.sessionID,
                    assistantMessageID: input.assistantMessage.id,
                    attempt: midStreamTransientResume.attempt,
                    cls: midStreamTransientResume.cls,
                    backoffMs: midStreamTransientResume.backoffMs,
                    continuation: midStreamTransientResume.count,
                    partIDs: midStreamTransientResume.partIDs,
                  })
                  SessionStatus.set(
                    input.sessionID,
                    {
                      type: "retry",
                      attempt: midStreamTransientResume.count,
                      message: `${midStreamTransientResume.cls}: preserving completed tool results and continuing after ${midStreamTransientResume.backoffMs}ms`,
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
              if (convergenceError || settlementFailures.length) {
                const evidence = convergenceError?.evidence
                convergenceFailure = ToolPersistenceConvergenceFailure.parse({
                  failure_occurrence: failureOccurrence,
                  unconverged_part_ids: evidence?.unconverged_part_ids ?? [],
                  write_errors: evidence?.write_errors ?? [],
                  inspection_error:
                    [evidence?.inspection_error, ...settlementFailures].filter(Boolean).join("\n") || undefined,
                })
                input.assistantMessage.convergenceFailure = convergenceFailure
                SessionStatus.set(input.sessionID, { type: "idle" }, statusOwner)
              } else if (Message.ContextOverflowError.isInstance(error)) {
                needsCompaction = true
              } else {
                SessionStatus.set(input.sessionID, { type: "idle" }, statusOwner)
              }
            }
          }
          // Preparation can yield to compaction without inventing a completed
          // model response or sealing the owning Task's accepted source.
          if (requestDeferred && !input.assistantMessage.error) return "deferred"
          await closeOpenParts()
          if (toolState.hasPendingSnapshot) {
            try {
              await publishSnapshotPatch()
            } catch (e) {
              const patchError = Message.fromError(e, { providerID: input.model.providerID })
              if (input.assistantMessage.error) {
                log.error("snapshot patch observation failed after the primary assistant failure", {
                  sessionID: input.sessionID,
                  assistantMessageID: input.assistantMessage.id,
                  primaryError: input.assistantMessage.error.name,
                  patchError: patchError.name,
                })
                observationFailures.push({
                  phase: "snapshot_patch",
                  message: typeof patchError.data.message === "string" ? patchError.data.message : patchError.name,
                })
                input.assistantMessage.observationFailures = observationFailures
              } else {
                recordFailure(patchError)
              }
            }
          }
          // `tool-input-start` / `tool-input-delta` are draft stream material.
          // Only `tool-call` crosses validation and execution. A provider may
          // abandon one draft call id and later complete another inside the
          // same stream, so converge never-executed drafts before enforcing
          // the strict running-tool invariant below.
          if (!convergenceFailure) {
            await discardPendingToolInputDrafts("Provider stream ended before validated tool input")
            const lostParts = openToolParts()
            if (lostParts.length > 0) {
              const error = new ProcessorLostPartsError(lostParts.map((part) => part.id))
              const failure = toolFailureCauseFromUnknown({
                error,
                originSite: "session.processor.lost-open-tool-parts",
                classification: "processor-contract",
                kind: "lost-open-tool-parts",
                data: { partIDs: error.partIDs },
              })
              for (const part of lostParts) await failToolPart(part, failure)
              throw error
            }
          }
          if (needsCompaction && options?.beforeCompaction) {
            const failure = await options.beforeCompaction(input.assistantMessage.error)
            if (failure) {
              needsCompaction = false
              if (!input.assistantMessage.error) recordFailure(failure)
            }
          }
          input.assistantMessage.finish ??= "stop"
          const continuationIsSafe =
            !input.assistantMessage.failureOccurrence &&
            !parkAfterToolResult &&
            !coordinationHandoff &&
            !input.assistantMessage.error
          const ownedContinuationDecision =
            continuationIsSafe && input.retainAssistantForNextProviderStep !== undefined
              ? await input.retainAssistantForNextProviderStep(input.assistantMessage)
              : undefined
          const retainAssistantForNextProviderStep = continuationRetention({
            continuationIsSafe,
            retainAssistantOnToolContinuation: input.retainAssistantOnToolContinuation === true,
            finishIncludesTool: input.assistantMessage.finish.includes("tool"),
            ownedContinuationDecision,
          }).retainAssistant
          const completedOwnerBoundary =
            !retainAssistantForNextProviderStep && input.stopAfterAssistantCompletion === true
          if (!retainAssistantForNextProviderStep) {
            const committedToolControl = parkAfterToolResult || !!coordinationHandoff
            let continuation = await input.beforeAssistantCompletion?.(input.assistantMessage, committedToolControl)
            // Stop hooks can outlive the stream. A direct stop before the immutable
            // reply commit still owns this input, unless a control already settled it.
            const cancellation = input.abort.reason
            if (
              !completedOwnerBoundary &&
              !committedToolControl &&
              !input.assistantMessage.error &&
              !input.assistantMessage.summary &&
              isExecutionCancellationError(cancellation) &&
              isOperatorSessionStop(cancellation.origin, input.sessionID)
            ) {
              recordFailure(Message.fromError(cancellation, { providerID: input.model.providerID }))
              continuation = undefined
            }
            input.assistantMessage.time.completed = Date.now()
            if (continuation) {
              const source = continuation.info.role === "user" && continuationSource(continuation.info)
              if (
                !source ||
                source.assistantID !== input.assistantMessage.id ||
                continuation.info.sessionID !== input.sessionID ||
                !Message.acceptsInputMessage(input.assistantMessage, source.inputID)
              ) {
                throw new Error(`Continuation does not belong to assistant ${input.assistantMessage.id}`)
              }
              // The physical step is complete. Only a committed owner boundary
              // or Tool control also settles its own activation before continuation.
              if (!completedOwnerBoundary && !committedToolControl) delete input.assistantMessage.finish
              Database.immediateTransaction(() => {
                processorSession.persistMessageWithCommitInTransaction(
                  { info: input.assistantMessage, parts: [] },
                  () => undefined,
                )
                processorSession.persistMessageWithCommitInTransaction(continuation, () => undefined)
              })
              toolLoop.calls.length = 0
              toolLoop.continuation = undefined
              return "restart"
            }
            if (input.assistantMessage.summary && input.compactionCheckpoint) {
              const {
                controlAttempt,
                ...checkpoint
              }: Omit<Message.CompactionPart, "id"> & { controlAttempt?: Session.CompactionControlAttempt } =
                input.compactionCheckpoint
              await processorSession.publishCompactionCheckpoint({
                controlAttempt,
                info: input.assistantMessage,
                part: { ...checkpoint, id: Identifier.ascending("part") },
              })
            } else {
              if (
                !input.assistantMessage.error &&
                !input.assistantMessage.summary &&
                !GenomeTreeCache.currentPin()?.replayRunID &&
                SessionEventLog.list(input.sessionID, {
                  kinds: ["session_control"],
                  controlKind: "rsi_workspace",
                  limit: 1,
                }).length > 0 &&
                !SessionEventLog.list(input.sessionID, {
                  kinds: ["session_control"],
                  controlKind: "rsi_workspace_final",
                  refID: input.assistantMessage.id,
                  limit: 1,
                }).length
              ) {
                try {
                  const [{ Snapshot }, { freezeTree }] = await Promise.all([
                    import("@/snapshot"),
                    import("@/snapshot/materialize"),
                  ])
                  const tree = await Snapshot.track()
                  if (tree) {
                    const workspace = await freezeTree(tree, input.assistantMessage.id)
                    SessionEventLog.append({
                      sessionID: input.sessionID,
                      kind: "session_control",
                      refID: input.assistantMessage.id,
                      payload: { control_kind: "rsi_workspace_final", workspace },
                    })
                  }
                } catch (snapshotError) {
                  log.warn("failed to capture terminal rsi workspace snapshot", {
                    sessionID: input.sessionID,
                    assistantMessageID: input.assistantMessage.id,
                    error: snapshotError instanceof Error ? snapshotError.message : String(snapshotError),
                  })
                }
              }
              await processorSession.updateMessage(input.assistantMessage)
            }
          }
          const { failureOccurrence } = input.assistantMessage
          if (failureOccurrence && input.assistantMessage.error) {
            await Bus.publish(Session.Event.Error, {
              sessionID: input.assistantMessage.sessionID,
              orderKey: sessionLifecycleOrderKey(input.assistantMessage.sessionID),
              streamRequest: LLM.streamRequestIdentity(streamInput),
              error: input.assistantMessage.error,
              failureOccurrence,
              ...(convergenceFailure ? { convergenceFailure } : {}),
              ...(observationFailures.length > 0 ? { observationFailures } : {}),
            })
          } else if (!retainAssistantForNextProviderStep && input.assistantMessage.error) {
            await Bus.publish(Session.Event.Error, {
              sessionID: input.assistantMessage.sessionID,
              orderKey: sessionLifecycleOrderKey(input.assistantMessage.sessionID),
              streamRequest: LLM.streamRequestIdentity(streamInput),
              error: input.assistantMessage.error,
            })
          }
          // Only a real stop ends the run. Completing one assistant message does
          // not: in the observed loop every iteration was its own completed
          // message, so resetting here would make the bound unreachable.
          const stopping =
            completedOwnerBoundary ||
            needsCompaction ||
            parkAfterToolResult ||
            coordinationHandoff ||
            !!input.assistantMessage.error
          if (stopping) toolLoop.calls.length = 0
          if (stopping || !midStreamTransientResume) toolLoop.continuation = undefined
          if (needsCompaction) return "compact"
          if (completedOwnerBoundary) return "stop"
          if (parkAfterToolResult) return "stop"
          if (coordinationHandoff) return "stop"
          if (input.assistantMessage.error) return "stop"
          return "continue"
        }
      },
    }
    return result
  }
}
