import { createHash as prefixHash } from "node:crypto"
import { RequestBudget } from "./request-budget"
import { SessionEventLog } from "./event-log"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { Message } from "./message"
import { isExecutionCancellationError, isOperatorSessionStop } from "./prompt/cancellation"
import { FifoPermitPool } from "@/util/queue"
import { sleepAbortable } from "@/util/abort"
import { safeStringify } from "@/util/log-safety"
import { createStepTimingTracker } from "@opencorvus-ai/util/token-throughput"
import { Database } from "@/storage/db"
import { continuationSource } from "./completed-reply"
import { MessageStore } from "./message-store"
import type { CompactionCheck } from "@/runtime/agent-loop"
import { Identifier } from "@/id/id"
import { Session } from "."
import { SessionSummary } from "./summary"
import { Bus } from "@/bus"
import { SessionStatus, sessionLifecycleOrderKey } from "./status"
import { Plugin } from "@/plugin"
import type { Provider } from "@/provider/provider"
import { computerRequestMetadata } from "@/provider/computer-tool"
import { LLM } from "./llm"
import { recordProviderActivityEvent } from "./provider-activity-facts"
import { EngineConfig } from "@/engine/config"
import { ContextBudget } from "./context-budget"
import {
  withLLMActivity,
  chunkHeartbeatKind,
  chunkRequiresReplayProtection,
  reasoningDeltaHasSemanticContent,
  DefaultLLMActivityPolicy,
  activityFailureCause,
  type LLMActivityEvent,
  type LLMActivityRetryBoundary,
  type LLMActivityPolicy,
} from "@/llm/activity"
import { toolInputIssues } from "@/llm/repair-hint"
import type { ToolExecutionDeadline } from "@/tool/execution-deadline"
import { isSelfCommittedCompletionTool, isSelfCommittedToolMetadata } from "@/tool/execution-mode"
import {
  ToolPersistenceConvergenceFailure,
  failureOccurrenceAnchor,
  toolFailureCauseFromMessageError,
  toolFailureCauseFromUnknown,
  type ProcessorObservationFailure,
  type ToolFailureCause,
} from "./tool-failure-cause"
import { toolResultDisposition, type ToolResultControl } from "./tool-result-control"
import { parsePartialJson, StreamProviderError, ToolChoiceViolationError } from "ai"
import {
  abortSpeculativeExecutions,
  executeCollectedToolCalls,
  localComputer,
  localExecutor,
  projectWireToolsForStream,
  startSpeculativeToolExecution,
  ToolWavePreemptedError,
  type CollectedToolCall,
  type SpeculativeToolExecution,
} from "@/runtime/tool-pipeline"
import {
  registerMcpAppToolLifecycleController,
  type McpAppToolLifecycleController,
} from "@/interactive-artifact/mcp-app-lifecycle"
import { cloneToolInputForPersistence } from "@/tool/result-attachment-materialization"
import { Instance } from "@/project/instance"
import { isSpeculativeStreamReadOnlyBuiltin } from "@/permission/invocation"
import { type CanonicalToolResult, normalizeToolResult, SESSION_TOOL_NOTICE } from "./tool-result-normalization"
import { reconcileToolRequestFact, toolRequestData } from "./tool-part-facts"
import { recoverCompletedToolResult } from "./tool-result-recovery"
import { canonicalJSONValue, canonicalWireSha256 } from "@/util/canonical-digest"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { AgentTrace } from "@/trace"
import { createLLMStreamObservation, llmStreamEventType } from "@/util/llm-stream-observation"
import { observePendingToolInputStructure } from "@/util/pending-tool-input-observation"
import { type RuntimeContextMetadata } from "@opencorvus-ai/transport-protocol"
import { SessionInbox } from "./inbox"
import { InstructionPrompt } from "./instruction"
import { SessionRuntimeContext } from "./runtime-context"
import { requiresSettledSiblings, toolExecutionModeOf } from "@/tool/execution-mode"
import {
  DOOM_LOOP_THRESHOLD,
  RepeatedToolCallSoftWarningError,
  RepeatedToolCallHardBreakerError,
  wouldSkipOrBreakRepeatCall,
  withSystemReminder,
  repeatMetadata,
  repeatFailure,
  evaluateRepeatedToolCall,
  consumeMidStreamToolContinuation,
} from "./repeated-tool-call"
import * as continuation from "./processor-continuation"
import * as parts from "./processor-parts"
import { createProcessorToolState } from "./processor-tool-state"

const { ToolBatchTimeout, continuationRetention } = continuation
const { log, createPartPublisher } = parts
type AttemptWriteScope = parts.AttemptWriteScope
type AssistantMessageSnapshot = parts.AssistantMessageSnapshot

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
      toolPauseOwner,
      withToolPartLock,
      publishToolInputDraft,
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
    let activePhase1ToolAdmission:
      | {
          resolveStagedPart: (
            toolCallID: string,
            toolName: string,
            toolInput: Message.ToolInput,
          ) => Message.ToolPart | undefined
          onDurableToolRequestPersisted: () => void
        }
      | undefined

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
        let requestDeferred = false
        // Retries share a single acceptance. A request deferred for compaction
        // leaves the user input and its runtime context available to the next step.
        let admission: Promise<void> | undefined
        const admit = () => admission ??= options?.admit?.()
        const activity = (await EngineConfig.get()).activity
        const idleMs = activity.session_llm_idle_ms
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
          type StreamedPart = Message.TextPart | Message.ReasoningPart
          const textParts = new Map<string, StreamedPart>()
          const reasoningParts = new Map<string, StreamedPart>()
          const pendingReasoning = new Map<Message.ReasoningPart, number>()
          const dirtyDrafts = new Set<Message.TextPart | Message.ToolPart>()
          const flushStreamedParts = async (signal: AbortSignal) => {
            signal.throwIfAborted()
            const drafts = [...dirtyDrafts]
            dirtyDrafts.clear()
            for (const part of drafts) {
              if (part.type === "text") {
                await processorSession.updatePartWithSignal(signal, part)
                continue
              }
              await withToolPartLock(part.callID, async () => {
                if (activeToolParts.get(part.callID) === part && part.state.status === "pending")
                  await publishToolInputDraft(part, signal)
              })
            }
          }
          const draftPublisher = createPartPublisher(flushStreamedParts)
          const settleStreamedPartFlush = async () => {
            dirtyDrafts.clear()
            await draftPublisher.settle()
          }
          const flushReasoningDeltas = async (signal?: AbortSignal, ending?: Message.ReasoningPart | "all") => {
            signal?.throwIfAborted()
            const batch: Parameters<typeof Session.updatePartDelta>[0][] = []
            for (const [part, start] of pendingReasoning) {
              const delta = part.text.slice(start)
              // Framing cannot renew idle on its own. Keep it for the next content or this Part's end.
              if (ending !== "all" && ending !== part && !reasoningDeltaHasSemanticContent(delta)) continue
              pendingReasoning.delete(part)
              batch.push({
                sessionID: part.sessionID,
                messageID: part.messageID,
                partID: part.id,
                partType: part.type,
                field: "text",
                delta,
                value: part.text,
              })
            }
            for (const update of batch) {
              signal?.throwIfAborted()
              if (signal) await Session.updatePartDeltaWithSignal(signal, update)
              else await Session.updatePartDelta(update)
            }
            signal?.throwIfAborted()
          }
          const reasoningPublisher = createPartPublisher(flushReasoningDeltas, (error) => {
            log.warn("reasoning delta flush failed", {
              sessionID: input.assistantMessage.sessionID,
              messageID: input.assistantMessage.id,
              error: error instanceof Error ? error.message : String(error),
            })
          })
          const settleReasoningFlush = async (ending: Message.ReasoningPart | "all", signal?: AbortSignal) => {
            await reasoningPublisher.settle()
            await flushReasoningDeltas(signal, ending)
          }
          const closeStreamedPart = async (part: StreamedPart, signal?: AbortSignal) => {
            if (!part.time) throw new Error(`Streaming ${part.type} Part ${part.id} has no start time`)
            part.time = { ...part.time, end: Date.now() }
            if (signal) await processorSession.updatePartWithSignal(signal, part)
            else await processorSession.updatePart(part)
          }
          const closeOpenParts = async (signal?: AbortSignal) => {
            await settleReasoningFlush("all", signal)
            for (const parts of [reasoningParts, textParts]) {
              for (const [streamID, part] of parts) {
                await closeStreamedPart(part, signal)
                parts.delete(streamID)
              }
            }
          }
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
          const speculativeStepExecutions = new Map<string, SpeculativeToolExecution>()
          const stagedPhase1ToolParts = new Map<string, Message.ToolPart>()
          const stagedPhase1DraftsToRetire = new Map<string, Message.ToolPart>()
          const retireStagedPhase1Calls = async (reason: string) => {
            const drafts = [...stagedPhase1DraftsToRetire.values()]
            stagedPhase1DraftsToRetire.clear()
            stagedPhase1ToolParts.clear()
            for (const draft of drafts) {
              await discardToolInputDraft(draft, reason)
            }
          }
          const commitStagedPhase1ToolParts = async (signal?: AbortSignal) => {
            const entries = [...stagedPhase1ToolParts.entries()]
            for (const [toolCallId, staged] of entries) {
              await withToolPartLock(toolCallId, async () => {
                if (stagedPhase1ToolParts.get(toolCallId) !== staged) return
                stagedPhase1ToolParts.delete(toolCallId)
                const stagedDraft = stagedPhase1DraftsToRetire.get(toolCallId)
                stagedPhase1DraftsToRetire.delete(toolCallId)
                const existing = priorToolPart(toolCallId)
                if (existing && (existing.state.status === "running" || existing.state.status === "completed")) {
                  activeToolParts.set(toolCallId, existing)
                  return
                }
                await retireToolInputDraft(stagedDraft ?? existing, signal)
                const metadata = staged.metadata
                const nextPart: Message.ToolPart = {
                  id: staged.id,
                  messageID: input.assistantMessage.id,
                  sessionID: input.assistantMessage.sessionID,
                  type: "tool",
                  callID: toolCallId,
                  tool: staged.tool,
                  state: {
                    status: "running",
                    input: cloneToolInputForPersistence(staged.state.input),
                    time: { start: toolStartTime(staged) },
                  },
                  ...(metadata ? { metadata: metadata as Record<string, unknown> } : {}),
                }
                const part = signal
                  ? await processorSession.updatePartWithSignal(signal, nextPart)
                  : await processorSession.updatePart(nextPart)
                if (part.type === "tool" && part.state.status === "running") {
                  activeToolParts.set(toolCallId, part)
                }
              })
            }
            await retireStagedPhase1Calls("Phase-1 staged tool calls materialized")
          }
          try {
            const attemptScopes = new Map<number, AttemptWriteScope>()
            const cloneTokens = (): Message.Assistant["tokens"] => ({
              ...input.assistantMessage.tokens,
              cache: { ...input.assistantMessage.tokens.cache },
            })
            const scopeForAttempt = (attempt: number): AttemptWriteScope => {
              let scope = attemptScopes.get(attempt)
              if (scope) return scope
              scope = {
                createdPartIDs: new Set(),
                toolCallIDs: new Set(),
                toolExecutionStarted: false,
                messageSnapshot: {
                  cost: input.assistantMessage.cost,
                  tokens: cloneTokens(),
                  billing: input.assistantMessage.billing,
                  finish: input.assistantMessage.finish,
                  error: input.assistantMessage.error,
                },
              }
              attemptScopes.set(attempt, scope)
              return scope
            }
            const trackCreatedPart = (attempt: number, partID: string) => {
              scopeForAttempt(attempt).createdPartIDs.add(partID)
            }
            // Register a newly allocated identity before persistence can await a
            // subscriber. Publication may reject after its row already committed.
            const allocateAttemptPartID = (attempt: number) => {
              const id = Identifier.ascending("part")
              trackCreatedPart(attempt, id)
              return id
            }
            const trackToolCall = (attempt: number, toolCallID: string) => {
              scopeForAttempt(attempt).toolCallIDs.add(toolCallID)
            }
            const markToolExecutionStarted = (attempt: number) => {
              scopeForAttempt(attempt).toolExecutionStarted = true
            }
            const restoreAssistantMessage = async (snapshot: AssistantMessageSnapshot) => {
              input.assistantMessage.cost = snapshot.cost
              input.assistantMessage.tokens = {
                ...snapshot.tokens,
                cache: { ...snapshot.tokens.cache },
              }
              input.assistantMessage.billing = snapshot.billing
              input.assistantMessage.finish = snapshot.finish
              input.assistantMessage.error = snapshot.error
              await processorSession.updateMessage(input.assistantMessage)
            }
            const cleanupAttemptBeforeRetry = async (
              { event, error: cause, signal, backoffMs }: LLMActivityRetryBoundary,
            ) => {
              await abortSpeculativeExecutions(speculativeStepExecutions)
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
              await Bus.publish(Message.Event.AttemptCleanup, {
                sessionID: input.sessionID, messageID: input.assistantMessage.id, attempt: failedAttempt + 1,
                disposition: retained ? "retained" : "revoked", partIDs: createdPartIDs,
              }, { signal })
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

            const persistToolCallError = async (errorInput: {
              toolCallId: string
              toolName: string
              input?: unknown
              error: unknown
              classification: "tool-input-invalid" | "tool-execution"
              signal?: AbortSignal
              decision?: RepeatedToolCallDecision
            }): Promise<boolean> => {
              let accepted = false
              await withToolPartLock(errorInput.toolCallId, async () => {
                const match = openPartForFailure(errorInput.toolCallId)
                if (match) {
                  const resolvedInput =
                    errorInput.input === undefined ? match.state.input : cloneToolInputForPersistence(errorInput.input)
                  const kind =
                    errorInput.error instanceof RepeatedToolCallSoftWarningError
                      ? "repeated-tool-call-warning"
                      : errorInput.error instanceof RepeatedToolCallHardBreakerError
                        ? "repeated-tool-call-hard-break"
                        : errorInput.error instanceof ToolWavePreemptedError
                          ? "tool-wave-preempted"
                          : errorInput.classification
                  const cause = toolFailureCauseFromUnknown({
                    error: errorInput.error,
                    originSite: "session.processor.tool-error",
                    classification: errorInput.classification,
                    kind,
                    data: {
                      toolCallId: errorInput.toolCallId,
                      toolName: errorInput.toolName,
                    },
                  })
                  const { reminder, metadata } = repeatFailure(errorInput.decision, errorInput.error, cause)
                  if (reminder) {
                    log.warn("repeated identical tool call error advisory", {
                      sessionID: input.sessionID, tool: errorInput.toolName, toolCallId: errorInput.toolCallId,
                    })
                  }
                  const failure = reminder
                    ? { ...cause, message: withSystemReminder(cause.message, reminder) }
                    : cause
                  if (!(await recoverCompletedToolResult(match))) {
                    const updatedPart = {
                      ...match,
                      state: {
                        status: "error" as const,
                        input: resolvedInput,
                        failure,
                        ...(metadata ? { metadata } : {}),
                        time: Message.completedToolTime(toolStartTime(match)),
                      },
                    }
                    if (errorInput.signal) await processorSession.updatePartWithSignal(errorInput.signal, updatedPart)
                    else await processorSession.updatePart(updatedPart)
                  }
                  activeToolParts.delete(errorInput.toolCallId)
                  accepted = true
                }
              })
              mcpAppCalls.delete(errorInput.toolCallId)
              return accepted
            }

            const wireTools = projectWireToolsForStream(streamInput.tools)
            const stepMessages = [...streamInput.messages]
            let nextStepSequence = 0

            attemptScopes.clear()
            const pendingBatchToolCalls = new Map<string, CollectedToolCall>()
            let deferredStepFinish:
              | {
                  reason: string
                  tokens: Message.StepFinishPart["tokens"]
                  cost: number
                  billing?: Message.StepFinishPart["billing"]
                  timing?: Message.StepFinishPart["timing"]
                }
              | undefined
            let lastStepKey: string | undefined
            let lastAttemptNumber = 0
            let pendingStart: Extract<LLMActivityEvent, { type: "started" }> | undefined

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
                async (run) => {
                  let attemptEnded = false
                  await using _streamExit = {
                    async [Symbol.asyncDispose]() {
                      if (!attemptEnded) await streamInput.stream?.onAbort?.({ steps: [] })
                    },
                  }
                  await abortSpeculativeExecutions(speculativeStepExecutions)
                  stagedPhase1ToolParts.clear()
                  stagedPhase1DraftsToRetire.clear()
                  pendingBatchToolCalls.clear()
                  deferredStepFinish = undefined
                  lastStepKey = undefined
                  lastAttemptNumber = run.attempt
                  activePhase1ToolAdmission = {
                    resolveStagedPart(toolCallID, toolName, toolInput) {
                      const staged = stagedPhase1ToolParts.get(toolCallID)
                      if (!staged) return undefined
                      const incoming: Message.ToolPart = {
                        ...staged,
                        tool: toolName,
                        state: {
                          ...staged.state,
                          input: cloneToolInputForPersistence(toolInput),
                        },
                      }
                      const reconciled = reconcileToolRequestFact(toolRequestData(staged), toolRequestData(incoming))
                      if (reconciled.kind === "conflict") {
                        throw new Session.ImmutableContentError(
                          `Tool request Part ${staged.id} conflicts with its immutable request fact — ${reconciled.description}`,
                          "immutable_tool_request",
                        )
                      }
                      return staged
                    },
                    onDurableToolRequestPersisted() {
                      markToolExecutionStarted(run.attempt)
                    },
                  }
                  let stepSawNonSpeculativeCall = false
                  const speculativeStepCounts = new Map<string, number>()
                  const speculativeBeforeHookCache = new Map<string, boolean>()
                  const hasExternalBeforeHookForSpeculation = async (toolName: string): Promise<boolean> => {
                    const cached = speculativeBeforeHookCache.get(toolName)
                    if (cached !== undefined) return cached
                    const hasHooks = await Plugin.hasToolExecuteBeforeHooks(toolName).catch(() => true)
                    speculativeBeforeHookCache.set(toolName, hasHooks)
                    return hasHooks
                  }

                  const observation = createLLMStreamObservation()
                  const stepTimer = createStepTimingTracker()
                  const streamRequest = LLM.streamRequestIdentity(streamInput)
                  const activity = { id: run.id, attempt: run.attempt, assistantMessageID: input.assistantMessage.id }
                  const recordObservation = (phase: "aborted" | "settled") => {
                    try {
                      if (!AgentTrace.isEnabled()) return
                      const taskID = taskIDForSession(input.sessionID)
                      if (!taskID) return
                      const rawInputs: string[] = []
                      for (const callID of attemptScopes.get(run.attempt)?.toolCallIDs ?? []) {
                        const part = activeToolParts.get(callID)
                        if (part?.state.status === "pending") rawInputs.push(part.state.raw)
                      }
                      const sourceUTF16Budget = Math.floor(AgentTrace.eventByteBudget() / 2)
                      AgentTrace.recordLLMStreamObservation({
                        taskID,
                        sessionID: input.sessionID,
                        streamRequest,
                        activity,
                        phase,
                        observation: observation.snapshot(),
                        pendingToolInputs: {
                          ...observePendingToolInputStructure(rawInputs, sourceUTF16Budget),
                          sourceUTF16Budget,
                        },
                      })
                    } catch {
                      log.warn("stream observation failed", { sessionID: input.sessionID, activityID: run.id, phase })
                    }
                  }
                  const observeAbort = () => recordObservation("aborted")
                  run.signal.addEventListener("abort", observeAbort, { once: true })
                  await using _observationSettlement = {
                    async [Symbol.asyncDispose]() {
                      run.signal.removeEventListener("abort", observeAbort)
                      recordObservation("settled")
                    },
                  }
                  // The SDK stringifies errors with a second copy of the input.
                  // Keep the field issues while the structured call is available.
                  const invalidToolCalls = new Map<string, string | undefined>()
                  const providerCalls = new Map<string, RepeatedToolCallDecision>()
                  type PreparedStepState = {
                    prefix?: Record<string,unknown>
                    stepKey: string
                  }
                  const preparedSteps: PreparedStepState[] = []
                  let activeStepState: PreparedStepState | undefined
                  let currentStepState: PreparedStepState | undefined
                  let preparation: Promise<unknown> | undefined
                  await using _preparationSettlement = {
                    async [Symbol.asyncDispose]() {
                      // The SDK producer can still be preparing after the abortable
                      // consumer exits. Join it before attempt cleanup owns its Parts;
                      // the stream/abort path already carries its failure outcome.
                      if (preparation) await Promise.allSettled([preparation])
                    },
                  }
                  const request = await LLM.prepare({
                    ...streamInput,
                    messages: stepMessages,
                    abort: run.signal,
                    activity,
                    tools: wireTools,
                    onPreparedPrefix(system, tools, capacity) {
                      const pin = GenomeTreeCache.currentPin()
                      if (!pin || !activeStepState) return
                      const budget = RequestBudget.estimate({ system, tools, messages: [] })
                      const catalog = prefixHash("sha256").update(JSON.stringify(
                        Object.entries(tools).map(([id, tool]) => [id, RequestBudget.cachedToolPayload(id, tool).payloadText]),
                      )).digest("hex")
                      activeStepState.prefix = {
                        control_kind: "rsi_prefix",
                        provider: input.model.providerID,
                        apiModel: input.model.api.id,
                        family: pin.modelFamily,
                        agent: input.assistantMessage.agent,
                        catalog,
                        epoch: SessionEventLog.latestSeq(input.sessionID, "compaction_checkpoint"),
                        systemTokens: budget.systemTokensEst,
                        toolSchemaTokens: budget.toolSchemaTokensEst,
                        totalPrefixTokens: budget.systemTokensEst + budget.toolSchemaTokensEst,
                        usableContextTokens: capacity,
                      }
                    },
                    accountingStep: () => ({ stepKey: lastStepKey!, attempt: run.attempt + 1 }),
                    prepareStep: (step) => {
                      const preparing = (async () => {
                        run.signal.throwIfAborted()
                        const stepStartPartID = allocateAttemptPartID(run.attempt)
                        await processorSession.updatePartWithSignal(run.signal, {
                          id: stepStartPartID,
                          messageID: input.assistantMessage.id,
                          sessionID: input.sessionID,
                          type: "step-start",
                        })
                        const stepState: PreparedStepState = {
                          stepKey: `${input.assistantMessage.id}:${stepStartPartID}:${run.attempt}:${nextStepSequence++}`,
                        }
                        preparedSteps.push(stepState)
                        activeStepState = stepState
                        lastStepKey = stepState.stepKey
                        run.signal.throwIfAborted()
                        return await streamInput.prepareStep?.(step)
                      })()
                      preparation = preparing
                      return preparing
                    },
                  })

                  const send = options ? await options.beforeRequest(request) : true
                  run.signal.throwIfAborted()
                  if (!send) {
                    attemptEnded = true
                    requestDeferred = true
                    return
                  }
                  await admit()
                  run.signal.throwIfAborted()
                  // The activity also covers preparation. Persist its actual
                  // start once, after acceptance and before the first send.
                  if (pendingStart) {
                    recordProviderActivityEvent(input.assistantMessage.id, pendingStart)
                    pendingStart = undefined
                  }
                  stepTimer.startStep()
                  const stream = await request.start()

                  // The prepared request starts the canonical @/llm/api wrapped stream.
                  observation.start()
                  let missedOutput: ToolChoiceViolationError | undefined
                  let stepFinishReason: string | undefined
                  for await (const value of stream.stream) {
                    observation.received(value)
                    let semanticChunkAccepted = false
                    let heartbeatEligible = false
                    try {
                      run.bump("first-byte")
                      if (chunkRequiresReplayProtection(value as unknown as Record<string, unknown>)) run.markReplayUnsafe()
                      await streamInput.stream?.onChunk?.({ chunk: value } as never)
                      observation.hookFinished()
                      run.signal.throwIfAborted()
                      switch (value.type) {
                        case "start":
                          observation.reject("control")
                          SessionStatus.set(input.sessionID, { type: "streaming" }, statusOwner)
                          break

                        case "text-start":
                        case "reasoning-start": {
                          const type = value.type === "text-start" ? "text" : "reasoning"
                          const parts = type === "text" ? textParts : reasoningParts
                          if (parts.has(value.id)) {
                            observation.reject("duplicate_start")
                            break
                          }
                          const part: StreamedPart = {
                            id: allocateAttemptPartID(run.attempt),
                            messageID: input.assistantMessage.id,
                            sessionID: input.assistantMessage.sessionID,
                            type,
                            text: "",
                            time: { start: Date.now() },
                            metadata: value.providerMetadata,
                          }
                          parts.set(value.id, part)
                          await processorSession.updatePartWithSignal(run.signal, part)
                          semanticChunkAccepted = true
                          break
                        }

                        case "text-delta":
                        case "reasoning-delta": {
                          const parts = value.type === "text-delta" ? textParts : reasoningParts
                          const part = parts.get(value.id)
                          if (!part) {
                            observation.reject("stream_mismatch")
                            break
                          }
                          const start = part.text.length
                          part.text += value.text
                          if (value.text.length > 0) {
                            if (part.type === "reasoning") stepTimer.markReasoningOutput(value.text)
                            else stepTimer.markOutput()
                          }
                          if (value.providerMetadata) part.metadata = value.providerMetadata
                          if (part.type === "reasoning") {
                            if (value.text && !pendingReasoning.has(part)) pendingReasoning.set(part, start)
                            if (reasoningDeltaHasSemanticContent(value.text)) reasoningPublisher.schedule(run.signal)
                          } else {
                            dirtyDrafts.add(part)
                            draftPublisher.schedule(run.signal)
                            await Session.updatePartDeltaWithSignal(run.signal, {
                              sessionID: part.sessionID,
                              messageID: part.messageID,
                              partID: part.id,
                              partType: part.type,
                              field: "text",
                              delta: value.text,
                              value: part.text,
                            })
                          }
                          semanticChunkAccepted = true
                          break
                        }

                        case "text-end":
                        case "reasoning-end": {
                          const parts = value.type === "text-end" ? textParts : reasoningParts
                          const part = parts.get(value.id)
                          if (!part) {
                            observation.reject("stream_mismatch")
                            break
                          }
                          if (part.type === "reasoning") {
                            await settleReasoningFlush(part, run.signal)
                          } else {
                            // A sibling text stream or Tool input can still own a pending snapshot.
                            dirtyDrafts.delete(part)
                            await draftPublisher.join()
                            const output = await Plugin.trigger(
                              "experimental.text.complete",
                              { sessionID: part.sessionID, messageID: part.messageID, partID: part.id },
                              { text: part.text },
                            )
                            part.text = output.text
                          }
                          if (value.providerMetadata) part.metadata = value.providerMetadata
                          await closeStreamedPart(part, run.signal)
                          parts.delete(value.id)
                          semanticChunkAccepted = true
                          break
                        }

                        case "tool-input-start": {
                          const { id: toolCallID, toolName } = value
                          if (!toolCallID) {
                            observation.reject("missing_id")
                            break
                          }
                          semanticChunkAccepted = await withToolPartLock(toolCallID, async () => {
                            // A repeated start cannot replace an existing prefix or reopen a durable/staged call.
                            if (priorToolPart(toolCallID) || stagedPhase1ToolParts.has(toolCallID)) {
                              observation.reject("duplicate_start")
                              return false
                            }
                            const lifecycle = mcpAppToolLifecycles.get(toolName)
                            if (lifecycle) {
                              await lifecycle.start(toolCallID)
                              mcpAppCalls.set(toolCallID, lifecycle)
                            }
                            const part: Message.ToolPart = {
                              id: Identifier.ascending("part"),
                              messageID: input.assistantMessage.id,
                              sessionID: input.assistantMessage.sessionID,
                              type: "tool",
                              tool: toolName,
                              callID: toolCallID,
                              state: { status: "pending", input: {}, raw: "", time: { start: Date.now() } },
                            }
                            await processorSession.updatePartWithSignal(run.signal, part)
                            trackToolCall(run.attempt, toolCallID)
                            activeToolParts.set(toolCallID, part)
                            await publishToolInputDraft(part, run.signal)
                            return true
                          })
                          break
                        }

                        case "tool-input-delta": {
                          const { id: toolCallID, delta } = value
                          if (!toolCallID || !delta) {
                            observation.reject(!toolCallID ? "missing_id" : "empty_delta")
                            break
                          }
                          const match = activeToolParts.get(toolCallID)
                          if (match && match.state.status === "pending") {
                            stepTimer.markOutput()
                            match.state.raw += delta
                            dirtyDrafts.add(match)
                            draftPublisher.schedule(run.signal)
                            const lifecycle = mcpAppCalls.get(toolCallID)
                            if (lifecycle) {
                              const partial = await parsePartialJson(match.state.raw)
                              if (partial.value && typeof partial.value === "object" && !Array.isArray(partial.value)) {
                                await lifecycle.partial(toolCallID, partial.value as Record<string, unknown>)
                              }
                            }
                            semanticChunkAccepted = true
                          } else {
                            observation.reject(match || stagedPhase1ToolParts.has(toolCallID) ? "not_pending" : "unknown_tool")
                          }
                          break
                        }

                        case "tool-input-end":
                          observation.reject("control")
                          break

                        case "tool-call": {
                          if (coordinationHandoff) {
                            throw new Error(
                              `Unexpected tool call ${value.toolCallId} started after coordination handoff ${coordinationHandoff.request_id}`,
                            )
                          }
                          stepTimer.markOutput()
                          const isInvalidToolCall = Boolean(value.dynamic && value.invalid === true)
                          if (isInvalidToolCall) {
                            const issues = toolInputIssues(value.error)
                            invalidToolCalls.set(value.toolCallId, issues && safeStringify(issues))
                          }
                          const definition = streamInput.tools[value.toolName]
                          const hasLocalExecutor = typeof localExecutor(definition) === "function"
                          const computer = localComputer(definition)
                          const requestMetadata = computer
                            ? computerRequestMetadata(value.toolCallId, value.providerMetadata, computer.target)
                            : value.providerMetadata
                          const deferToPhase2Batch = hasLocalExecutor && !isInvalidToolCall
                          // Provider-executed tools (no local `.execute`) and Phase-1 SDK-rejected
                          // calls persist immutable `tool_part_request` facts during the stream.
                          // Validated local tools defer `tool_part_request` persistence until Phase 2
                          // after `withLLMActivity` completes, keeping Phase 1 100% replay-safe.
                          if (!deferToPhase2Batch) {
                            markToolExecutionStarted(run.attempt)
                            if (!hasLocalExecutor && !isInvalidToolCall) {
                              run.pause(toolPauseOwner(value.toolCallId))
                              stepTimer.pause(value.toolCallId)
                            }
                          }
                          const persistedToolInput = cloneToolInputForPersistence(value.input)
                          const running = await withToolPartLock(value.toolCallId, async () => {
                            const match = priorToolPart(value.toolCallId)
                            const committed = preserveSelfCommittedToolPart(
                              match,
                              value.toolName,
                              persistedToolInput,
                              streamInput.tools[value.toolName] as object | undefined,
                            )
                            if (committed) return false
                            if (deferToPhase2Batch && (!match || match.state.status === "pending")) {
                              const existingStaged = stagedPhase1ToolParts.get(value.toolCallId)
                              const candidate: Message.ToolPart = {
                                id: existingStaged?.id ?? match?.id ?? Identifier.ascending("part"),
                                messageID: input.assistantMessage.id,
                                sessionID: input.assistantMessage.sessionID,
                                type: "tool",
                                callID: value.toolCallId,
                                tool: value.toolName,
                                state: {
                                  status: "running",
                                  input: persistedToolInput,
                                  time: {
                                    start: existingStaged
                                      ? toolStartTime(existingStaged)
                                      : match
                                        ? toolStartTime(match)
                                        : Date.now(),
                                  },
                                },
                                ...(requestMetadata
                                  ? { metadata: requestMetadata }
                                  : existingStaged?.metadata
                                    ? { metadata: existingStaged.metadata }
                                    : {}),
                              }
                              if (existingStaged) {
                                const reconciled = reconcileToolRequestFact(
                                  toolRequestData(existingStaged),
                                  toolRequestData(candidate),
                                )
                                if (reconciled.kind === "conflict") {
                                  throw new Session.ImmutableContentError(
                                    `Tool request Part ${existingStaged.id} conflicts with its immutable request fact — ${reconciled.description}`,
                                    "immutable_tool_request",
                                  )
                                }
                                if (existingStaged.metadata === undefined && requestMetadata !== undefined) {
                                  stagedPhase1ToolParts.set(value.toolCallId, candidate)
                                  const pendingCall = pendingBatchToolCalls.get(value.toolCallId)
                                  if (pendingCall) {
                                    pendingCall.providerMetadata = requestMetadata
                                  }
                                }
                                return true
                              }
                              trackToolCall(run.attempt, value.toolCallId)
                              if (match?.state.status === "pending") {
                                dirtyDrafts.delete(match)
                                activeToolParts.delete(value.toolCallId)
                                stagedPhase1DraftsToRetire.set(value.toolCallId, match)
                              }
                              stagedPhase1ToolParts.set(value.toolCallId, candidate)
                              return true
                            }
                            markToolExecutionStarted(run.attempt)
                            if (match?.state.status === "pending") trackCreatedPart(run.attempt, match.id)
                            trackToolCall(run.attempt, value.toolCallId)
                            await retireToolInputDraft(match, run.signal)
                            const part = await processorSession.updatePartWithSignal(run.signal, {
                              ...(match ?? {
                                id: allocateAttemptPartID(run.attempt),
                                messageID: input.assistantMessage.id,
                                sessionID: input.assistantMessage.sessionID,
                                type: "tool" as const,
                                callID: value.toolCallId,
                                tool: value.toolName,
                              }),
                              tool: value.toolName,
                              state: {
                                status: "running",
                                input: persistedToolInput,
                                time: {
                                  start: match ? toolStartTime(match) : Date.now(),
                                },
                              },
                              metadata: requestMetadata,
                            })
                            if (part.type !== "tool" || part.state.status !== "running") {
                              activeToolParts.delete(value.toolCallId)
                              return false
                            }
                            activeToolParts.set(value.toolCallId, part)
                            return true
                          })
                          const mcpAppLifecycle = mcpAppToolLifecycles.get(value.toolName)
                          if (mcpAppLifecycle && !hasLocalExecutor) {
                            await mcpAppLifecycle.input(value.toolCallId, value.input as Record<string, unknown>)
                            mcpAppCalls.set(value.toolCallId, mcpAppLifecycle)
                          }

                          if (hasLocalExecutor && !isInvalidToolCall) {
                            // Reconcile the immutable request before coalescing redelivery.
                            // A replay must own neither a second prefetch nor a second execution.
                            if (!running || pendingBatchToolCalls.has(value.toolCallId)) {
                              observation.reject("nonsemantic")
                              break
                            }
                            const collectedCall: CollectedToolCall = {
                              toolCallId: value.toolCallId,
                              toolName: value.toolName,
                              input: persistedToolInput,
                              stepKey: (currentStepState ?? activeStepState)?.stepKey,
                              providerMetadata: requestMetadata,
                            }
                            pendingBatchToolCalls.set(value.toolCallId, collectedCall)
                            const execute = definition?.execute
                            let speculated = false
                            if (
                              !stepSawNonSpeculativeCall &&
                              execute &&
                              definition &&
                              !mcpAppToolLifecycles.has(value.toolName) &&
                              !requiresSettledSiblings(definition as object) &&
                              toolExecutionModeOf(definition as object, persistedToolInput) === "ordinary" &&
                              isSpeculativeStreamReadOnlyBuiltin(value.toolName, persistedToolInput, Instance.directory)
                            ) {
                              const specSig = canonicalWireSha256("speculative-read-call", [
                                value.toolName,
                                persistedToolInput,
                              ])
                              const priorSameStep = speculativeStepCounts.get(specSig) ?? 0
                              const parentUserID = streamInput.user?.id ?? input.assistantMessage.parentID
                              const hasExternalBeforeHook = await hasExternalBeforeHookForSpeculation(value.toolName)
                              if (
                                !hasExternalBeforeHook &&
                                priorSameStep < DOOM_LOOP_THRESHOLD - 1 &&
                                !wouldSkipOrBreakRepeatCall(
                                  toolLoop,
                                  value.toolName,
                                  persistedToolInput,
                                  definition as object,
                                  parentUserID,
                                )
                              ) {
                                speculativeStepCounts.set(specSig, priorSameStep + 1)
                                speculativeStepExecutions.set(
                                  value.toolCallId,
                                  startSpeculativeToolExecution({
                                    call: collectedCall,
                                    execute,
                                    messages: stepMessages,
                                    externalAbort: input.abort,
                                  }),
                                )
                                speculated = true
                              }
                            }
                            if (!speculated) {
                              stepSawNonSpeculativeCall = true
                            }
                          } else if (!hasLocalExecutor && !providerCalls.has(value.toolCallId)) {
                            const doomLoop = evaluateRepeatedToolCall(
                              toolLoop,
                              value.toolName,
                              persistedToolInput,
                              Date.now(),
                              (currentStepState ?? activeStepState)?.stepKey,
                              streamInput.tools[value.toolName] as object | undefined,
                              streamInput.user?.id ?? input.assistantMessage.parentID,
                            )
                            providerCalls.set(value.toolCallId, doomLoop)
                            if (doomLoop.action === "hard_break") {
                              log.warn("repeated identical tool call hard circuit breaker", {
                                sessionID: input.sessionID,
                                tool: value.toolName,
                                consecutiveCalls: doomLoop.count,
                                cycleLength: doomLoop.cycleLength,
                                sameStepCount: doomLoop.sameStepCount,
                                liveProcessPoll: doomLoop.liveProcessPoll,
                              })
                              throw new RepeatedToolCallHardBreakerError(doomLoop.message!)
                            }
                          }
                          semanticChunkAccepted = true
                          break
                        }
                        case "tool-result": {
                          if (localComputer(streamInput.tools[value.toolName])) {
                            throw new Error("A local computer invocation cannot accept a server execution result")
                          }
                          pendingBatchToolCalls.delete(value.toolCallId)
                          markToolExecutionStarted(run.attempt)
                          run.resume(toolPauseOwner(value.toolCallId))
                          stepTimer.resume(value.toolCallId)
                          const output = normalizeToolResult(value.output)
                          const decision = providerCalls.get(value.toolCallId)
                          const advisory = decision?.recordCompletion?.(output)
                          if (advisory && decision) {
                            output.metadata = {
                              ...output.metadata,
                              ...repeatMetadata(decision, "advisory"),
                              [SESSION_TOOL_NOTICE]: withSystemReminder("", advisory),
                            }
                          }
                          const control = await completeToolPart(
                            {
                              toolCallId: value.toolCallId,
                              input: value.input,
                              signal: run.signal,
                              output,
                            },
                            (partID) => trackCreatedPart(run.attempt, partID),
                          )
                          applyToolResultControl(control)
                          semanticChunkAccepted = true
                          break
                        }

                        case "tool-error": {
                          pendingBatchToolCalls.delete(value.toolCallId)
                          markToolExecutionStarted(run.attempt)
                          run.resume(toolPauseOwner(value.toolCallId))
                          stepTimer.resume(value.toolCallId)
                          const error = invalidToolCalls.get(value.toolCallId) ?? value.error
                          const classification = invalidToolCalls.delete(value.toolCallId)
                            ? "tool-input-invalid"
                            : "tool-execution"
                          const toolErrorAccepted = await persistToolCallError({
                            toolCallId: value.toolCallId,
                            toolName: value.toolName,
                            input: value.input,
                            error,
                            classification,
                            decision: providerCalls.get(value.toolCallId),
                            signal: run.signal,
                          })
                          semanticChunkAccepted = toolErrorAccepted
                          break
                        }
                        case "error": {
                          const error = value.error
                          // The SDK reports a missed forced tool before the real finish-step.
                          // Keep its usage and original stop for the session's visible retry policy.
                          if (
                            ToolChoiceViolationError.isInstance(error) &&
                            error.finishReason === "stop" &&
                            streamInput.user?.format?.type === "json_schema" &&
                            error.toolChoice.type === "tool" &&
                            error.toolChoice.toolName === "StructuredOutput" &&
                            typeof streamInput.toolChoice === "object" &&
                            streamInput.toolChoice.toolName === error.toolChoice.toolName
                          ) {
                            missedOutput = error
                            observation.reject("control")
                            break
                          }
                          throw error
                        }

                        case "start-step": {
                          const prepared = preparedSteps.shift()
                          if (!prepared) throw new Error("Provider step started without its committed Session boundary")
                          stepFinishReason = undefined
                          stepTimer.ensureStarted()
                          currentStepState = prepared
                          lastStepKey = prepared.stepKey
                          semanticChunkAccepted = true
                          break
                        }

                        case "finish-step":
                          const usage = Session.getUsage({
                            model: input.model,
                            usage: value.usage,
                            metadata: value.providerMetadata,
                          })
                          const stepTiming = stepTimer.finish(usage.tokens)
                          if (currentStepState?.prefix) {
                            const total = usage.tokens.input + usage.tokens.cache.read + usage.tokens.cache.write
                            SessionEventLog.append({
                              sessionID: input.sessionID, kind: "session_control", refID: input.assistantMessage.id,
                              payload: {
                                ...currentStepState.prefix,
                                stepKey: currentStepState.stepKey,
                                cacheRatio: total && value.usage.inputTokenDetails?.cacheReadTokens != null
                                  ? usage.tokens.cache.read / total : null,
                              },
                            })
                          }
                          stepFinishReason = missedOutput?.finishReason ?? value.finishReason
                          input.assistantMessage.finish = stepFinishReason
                          missedOutput = undefined
                          input.assistantMessage.cost += usage.cost
                          input.assistantMessage.billing = usage.billing
                          // Accumulate across steps so multi-step messages keep all
                          // tokens (overwrite-only would silently drop earlier steps;
                          // `cost +=` is already cumulative — match it).
                          input.assistantMessage.tokens = {
                            input: input.assistantMessage.tokens.input + usage.tokens.input,
                            output: input.assistantMessage.tokens.output + usage.tokens.output,
                            reasoning: input.assistantMessage.tokens.reasoning + usage.tokens.reasoning,
                            total: (input.assistantMessage.tokens.total ?? 0) + (usage.tokens.total ?? 0),
                            cache: {
                              read: input.assistantMessage.tokens.cache.read + usage.tokens.cache.read,
                              write: input.assistantMessage.tokens.cache.write + usage.tokens.cache.write,
                            },
                          }
                          {
                            if (pendingBatchToolCalls.size) {
                              // Non-streaming `step-finish` parts are immutable once written; defer
                              // persisting until Phase 2 finishes so any post-mutation snapshot hash
                              // is attached in one immutable write.
                              deferredStepFinish = {
                                reason: input.assistantMessage.finish,
                                tokens: usage.tokens,
                                cost: usage.cost,
                                billing: usage.billing,
                                ...(stepTiming ? { timing: stepTiming } : {}),
                              }
                            } else {
                              await processorSession.updatePartWithSignal(run.signal, {
                                id: allocateAttemptPartID(run.attempt),
                                reason: input.assistantMessage.finish,
                                messageID: input.assistantMessage.id,
                                sessionID: input.assistantMessage.sessionID,
                                type: "step-finish",
                                tokens: usage.tokens,
                                cost: usage.cost,
                                billing: usage.billing,
                                ...(stepTiming ? { timing: stepTiming } : {}),
                              })
                            }
                          }
                          await processorSession.updateMessage(input.assistantMessage)
                          if (activeStepState === currentStepState) {
                            activeStepState = undefined
                          }
                          currentStepState = undefined
                          // A compactor's input is the history it just replaced.
                          // Its usage cannot predict the next conversation step.
                          if (
                            input.assistantMessage.author !== "compaction" &&
                            ContextBudget.isUsageOverflow(request.contextBudget, usage.tokens)
                          ) {
                            needsCompaction = true
                          }
                          semanticChunkAccepted = true
                          break

                        case "source": {
                          observation.reject("nonsemantic")
                          const source =
                            value.sourceType === "url"
                              ? Message.SourceUrlPayload.parse({
                                  type: "source-url",
                                  sourceId: value.id,
                                  url: value.url,
                                  title: value.title,
                                  provider: input.assistantMessage.providerID,
                                  providerMetadata: value.providerMetadata,
                                })
                              : Message.SourceDocumentPayload.parse({
                                  type: "source-document",
                                  sourceId: value.id,
                                  mediaType: value.mediaType,
                                  title: value.title,
                                  filename: value.filename,
                                  provider: input.assistantMessage.providerID,
                                  providerMetadata: value.providerMetadata,
                                })
                          const persisted = await processorSession.persistMessageSources({
                            sessionID: input.assistantMessage.sessionID,
                            messageID: input.assistantMessage.id,
                            sources: [source],
                          })
                          for (const part of persisted) trackCreatedPart(run.attempt, part.id)
                          break
                        }

                        case "finish":
                          observation.reject("control")
                          await streamInput.stream?.onEnd?.(value as never)
                          attemptEnded = true
                          break

                        default:
                          observation.reject("unsupported")
                          log.info("unhandled", { type: llmStreamEventType(value) })
                          continue
                      }
                      // An async chunk hook or publication may settle only after
                      // the activity owner has aborted it. Fence the late handler
                      // before it can publish another heartbeat or advance the
                      // physical stream after retry cleanup has started.
                      run.signal.throwIfAborted()
                      if (semanticChunkAccepted) {
                        const heartbeatKind = chunkHeartbeatKind(value as unknown as Record<string, unknown>)
                        heartbeatEligible = Boolean(heartbeatKind)
                        if (heartbeatKind) {
                          run.bump(heartbeatKind)
                          observation.heartbeat(heartbeatKind, value)
                        } else {
                          observation.reject("nonsemantic")
                        }
                      }
                      if (needsCompaction) break
                      if (parkAfterToolResult) break
                    } catch (error) {
                      observation.failed(run.signal.aborted ? "abort" : observation.phase === "hook" ? "hook" : "handler")
                      throw error
                    } finally {
                      observation.decision(semanticChunkAccepted, heartbeatEligible, value)
                      observation.chunkFinished()
                    }
                  }
                  if (missedOutput) throw missedOutput
                  await settleStreamedPartFlush()
                  await closeOpenParts(run.signal)
                  if (
                    !needsCompaction &&
                    !parkAfterToolResult &&
                    !requestDeferred &&
                    !run.signal.aborted &&
                    (stepFinishReason === "interrupted" || (!attemptEnded && !stepFinishReason))
                  ) {
                    pendingBatchToolCalls.clear()
                    throw new StreamProviderError({
                      type: "stream_error",
                      code: "stream_interrupted",
                      message: "The provider stream ended before emitting a completion event.",
                      isRetryable: true,
                    })
                  }
                },
                (event: LLMActivityEvent) => {
                  if (event.type === "started") pendingStart = event
                  if (event.type === "terminal" && !pendingStart) {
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

            // Phase 2: Stream-then-Execute Harness ToolPipeline (zero open LLM stream; reuses any Phase-1 read-only prefetches).
            const batchCalls =
              requestDeferred || input.assistantMessage.error || input.assistantMessage.finish === "interrupted"
                ? []
                : [...pendingBatchToolCalls.values()]
            if (batchCalls.length === 0) {
              await retireStagedPhase1Calls("Phase-1 stream deferred or produced zero local batch calls")
              await abortSpeculativeExecutions(speculativeStepExecutions)
            } else {
              try {
                await commitStagedPhase1ToolParts(input.abort)

                const batchMonitor = beginToolBatch(activity.session_tool_idle_ms)
                const guardDecisions = new Map<CollectedToolCall, RepeatedToolCallDecision>()
                let visibleCalendar = options?.visibleCalendar
                let checkCatalog = input.resolvePendingSkillCatalogUpdate
                const contextCommit = new FifoPermitPool(1)
                try {
                  const { fatalError } = await executeCollectedToolCalls({
                    calls: batchCalls,
                    tools: streamInput.tools,
                    messages: stepMessages,
                    monitor: batchMonitor,
                    speculativeExecutions: speculativeStepExecutions,
                    shouldPreemptRemainingWaves: () => SessionInbox.hasPendingNextStep(input.sessionID),
                    beforeExecute: async (call, definition) => {
                      const doomLoop = evaluateRepeatedToolCall(
                        toolLoop,
                        call.toolName,
                        call.input,
                        Date.now(),
                        call.stepKey ?? lastStepKey,
                        definition as object,
                        streamInput.user?.id ?? input.assistantMessage.parentID,
                      )
                      guardDecisions.set(call, doomLoop)
                      if (doomLoop.action === "soft_warn") {
                        log.warn("repeated identical tool call soft warning", {
                          sessionID: input.sessionID,
                          tool: call.toolName,
                          consecutiveCalls: doomLoop.count,
                          cycleLength: doomLoop.cycleLength,
                          sameStepCount: doomLoop.sameStepCount,
                          liveProcessPoll: doomLoop.liveProcessPoll,
                        })
                        return { error: new RepeatedToolCallSoftWarningError(doomLoop.message!), fatal: false }
                      }
                      if (doomLoop.action === "hard_break") {
                        log.warn("repeated identical tool call hard circuit breaker", {
                          sessionID: input.sessionID,
                          tool: call.toolName,
                          consecutiveCalls: doomLoop.count,
                          cycleLength: doomLoop.cycleLength,
                          sameStepCount: doomLoop.sameStepCount,
                          liveProcessPoll: doomLoop.liveProcessPoll,
                        })
                        return { error: new RepeatedToolCallHardBreakerError(doomLoop.message!), fatal: true }
                      }
                      await observeWorkspaceAccess(call.toolName, call.input)
                    },
                    onCompleted: async (call, rawOutput) => {
                      const output = normalizeToolResult(rawOutput)
                      // The unchanged-result reminder is part of the persisted Tool result,
                      // so the UI, later steps and compaction all read the same text.
                      const guardDecision = guardDecisions.get(call)
                      const advisory = guardDecision?.recordCompletion?.(output)
                      if (advisory) {
                        log.warn("repeated identical tool call advisory", {
                          sessionID: input.sessionID,
                          tool: call.toolName,
                          toolCallId: call.toolCallId,
                        })
                      }
                      const toolDef = streamInput.tools[call.toolName] as object | undefined
                      const selfCommitted =
                        isSelfCommittedCompletionTool(toolDef) || isSelfCommittedToolMetadata(output.metadata)
                      const notices: string[] = []
                      let persistedMetadata = output.metadata
                      if (!selfCommitted && advisory && guardDecision) {
                        notices.push(withSystemReminder("", advisory))
                        persistedMetadata = { ...persistedMetadata, ...repeatMetadata(guardDecision, "advisory") }
                      }
                      // A rejected ToolPart never delivered its notices. Keep them
                      // available to the next completion until the write commits.
                      const commit = async () => {
                        const skill = !selfCommitted && await checkCatalog?.()
                        const calendar = !selfCommitted && visibleCalendar !== undefined &&
                          SessionRuntimeContext.calendarChange(visibleCalendar)
                        for (const update of [calendar, skill]) {
                          if (!update) continue
                          notices.push(update.text)
                          persistedMetadata = SessionRuntimeContext.attachToolMetadata(persistedMetadata, update.metadata)
                        }
                        if (notices.length) persistedMetadata = { ...persistedMetadata, [SESSION_TOOL_NOTICE]: notices.join("\n\n") }
                        const control = await completeToolPart(
                          {
                            toolCallId: call.toolCallId,
                            input: call.input,
                            output: { ...output, metadata: persistedMetadata },
                            signal: batchMonitor.signal,
                          },
                          (partID) => trackCreatedPart(lastAttemptNumber, partID),
                          toolDef,
                        )
                        if (calendar) visibleCalendar = undefined
                        if (skill) checkCatalog = undefined
                        return control
                      }
                      const control = selfCommitted ? await commit() : await contextCommit.run(commit)
                      applyToolResultControl(control)
                    },
                    onError: async (call, error) => {
                      await persistToolCallError({
                        toolCallId: call.toolCallId,
                        toolName: call.toolName,
                        input: call.input,
                        error,
                        classification: "tool-execution",
                        decision: guardDecisions.get(call),
                      })
                      if (error instanceof Error && error.name === "McpCatalogBindingStaleError") return { fatal: true }
                    },
                  })
                  // Distinguish the monitor's own timeout from caller cancellation.
                  if (batchMonitor.monitor.timedOut() && fatalError === batchMonitor.signal.reason) {
                    throw new ToolBatchTimeout({ message: batchMonitor.signal.reason.message }, { cause: fatalError })
                  }
                  if (fatalError !== undefined) throw fatalError
                } finally {
                  endToolBatch(batchMonitor)
                }
              } finally {
                // A provider finish is immutable usage evidence even if local execution
                // fails or cancellation has fired. Never reuse the cancelled tool signal.
                if (deferredStepFinish) {
                  let snapshot: string | undefined
                  try {
                    snapshot = await captureStepEnd()
                  } finally {
                    await processorSession.updatePart({
                      id: Identifier.ascending("part"),
                      messageID: input.assistantMessage.id,
                      sessionID: input.assistantMessage.sessionID,
                      type: "step-finish",
                      ...deferredStepFinish,
                      ...(snapshot ? { snapshot } : {}),
                    })
                    deferredStepFinish = undefined
                  }
                }
              }

              if (await publishSnapshotPatch()) {
                await SessionSummary.summarize({ sessionID: input.sessionID })
              }
            }
          } catch (e: unknown) {
            await abortSpeculativeExecutions(speculativeStepExecutions)
            // A terminal preparation error still needs a real assistant and
            // its accepted inputs before publishing the failure.
            await admit()
            if (stagedPhase1ToolParts.size > 0) {
              try {
                await commitStagedPhase1ToolParts()
              } catch {
                await retireStagedPhase1Calls("Provider stream terminated before Phase-2 Tool execution").catch(() => {})
              }
            }
            let original = activityFailureCause(e)
            try {
              await settleStreamedPartFlush()
            } catch (flushError) {
              original = new AggregateError([original, flushError], "Provider and streamed Part publication failed")
            }
            await Promise.allSettled(
              [...mcpAppCalls].filter(([toolCallID]) => !persistedToolPart(toolCallID)).map(([toolCallID, lifecycle]) =>
                lifecycle.cancel(
                  toolCallID,
                  (activeToolParts.get(toolCallID)?.state.input ?? {}) as Record<string, unknown>,
                  input.abort.aborted ? "Session cancelled" : "Tool stream terminated",
                ),
              ),
            )
            mcpAppCalls.clear()
            let resumedFromMidStreamDrop = false
            if (midStreamTransientResume && original instanceof ProcessorUnsafeRetryError && !input.abort.aborted) {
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
                  (part) => part.type === "tool" && (part.state.status === "completed" || part.state.status === "error"),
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
              log.error("process", {
                error: original,
                stack: JSON.stringify((original as { stack?: unknown })?.stack),
              })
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
              if (convergenceError) {
                convergenceFailure = convergenceError.evidence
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
              !completedOwnerBoundary && !committedToolControl &&
              !input.assistantMessage.error && !input.assistantMessage.summary &&
              isExecutionCancellationError(cancellation) && isOperatorSessionStop(cancellation.origin, input.sessionID)
            ) {
              recordFailure(Message.fromError(cancellation, { providerID: input.model.providerID }))
              continuation = undefined
            }
            input.assistantMessage.time.completed = Date.now()
            if (continuation) {
              const source = continuation.info.role === "user" && continuationSource(continuation.info)
              if (!source || source.assistantID !== input.assistantMessage.id ||
                  continuation.info.sessionID !== input.sessionID ||
                  !Message.acceptsInputMessage(input.assistantMessage, source.inputID)) {
                throw new Error(`Continuation does not belong to assistant ${input.assistantMessage.id}`)
              }
              // The physical step is complete. Only a committed owner boundary
              // or Tool control also settles its own activation before continuation.
              if (!completedOwnerBoundary && !committedToolControl) delete input.assistantMessage.finish
              Database.immediateTransaction(() => {
                processorSession.persistMessageWithCommitInTransaction({ info: input.assistantMessage, parts: [] }, () => undefined)
                processorSession.persistMessageWithCommitInTransaction(continuation, () => undefined)
              })
              toolLoop.calls.length = 0
              toolLoop.continuation = undefined
              return "restart"
            }
            if (input.assistantMessage.summary && input.compactionCheckpoint) {
              await processorSession.publishCompactionCheckpoint({
                info: input.assistantMessage,
                part: { ...input.compactionCheckpoint, id: Identifier.ascending("part") },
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
