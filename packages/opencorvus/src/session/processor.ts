import { Message } from "./message"
import { Log } from "@/util/log"
import { NotFoundError } from "@/storage/db"
import { MessageStore } from "./message-store"
import { Identifier } from "@/id/id"
import { Session } from "."
import { Snapshot } from "@/snapshot"
import { SessionSummary } from "./summary"
import { Bus } from "@/bus"
import { SessionStatus, sessionLifecycleOrderKey } from "./status"
import { Plugin } from "@/plugin"
import type { Provider } from "@/provider/provider"
import { ProviderError } from "@/provider/error"
import { LLM } from "./llm"
import { recordProviderActivityEvent } from "./provider-activity-facts"
import { EngineConfig } from "@/engine/config"
import { CompactionOverflow } from "./compaction-overflow"
import {
  withLLMActivity,
  chunkHeartbeatKind,
  chunkRequiresReplayProtection,
  reasoningDeltaHasSemanticContent,
  DefaultLLMActivityPolicy,
  LLMActivityError,
  type LLMActivityEvent,
  type LLMActivityPolicy,
  type LLMActivityRun,
} from "@/llm/activity"
import { assertToolExecutionDeadline, type ToolExecutionDeadline } from "@/tool/execution-deadline"
import {
  ToolPersistenceConvergenceFailure,
  failureOccurrenceAnchor,
  sameFailureOccurrence,
  toolFailureCauseFromMessageError,
  toolFailureCauseFromUnknown,
  type FailureOccurrenceAnchor,
  type ProcessorObservationFailure,
  type ToolFailureCause,
} from "./tool-failure-cause"
import { toolResultControl, toolResultDisposition, type ToolResultControl } from "./tool-result-control"
import { parsePartialJson } from "ai"
import {
  buildFollowUpToolStepMessages,
  createToolExecutionBatchMonitor,
  executeCollectedToolCalls,
  isStopConditionMet,
  projectWireToolsForStream,
  startSpeculativeToolExecution,
  type CollectedReasoningPart,
  type CollectedTextPart,
  type CollectedToolCall,
  type SpeculativeToolExecution,
  type ToolExecutionBatchMonitor,
} from "@/runtime/tool-pipeline"
import {
  registerMcpAppToolLifecycleController,
  type McpAppToolLifecycleController,
} from "@/interactive-artifact/mcp-app-lifecycle"
import {
  cloneToolInputForPersistence,
  materializeToolResultInlineAttachments,
} from "@/tool/result-attachment-materialization"
import { Instance } from "@/project/instance"
import { isSpeculativeStreamReadOnlyBuiltin, isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { persistMessageSources } from "./source-persistence"
import { normalizeToolResult } from "./tool-result-normalization"
import { recoverCompletedToolResult } from "./tool-result-recovery"
import { canonicalDigestSource, canonicalJSONValue, sha256Text } from "@/util/canonical-digest"
import { timelineMessageOrderKey, timelinePartOrderKey } from "@/timeline/order"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { AgentTrace } from "@/trace"
import { createLLMStreamObservation, llmStreamEventType } from "@/util/llm-stream-observation"
import { observePendingToolInputStructure } from "@/util/pending-tool-input-observation"
import { type RuntimeContextMetadata } from "@opencorvus-ai/transport-protocol"
import { REPEAT_CALL_GUARD_METADATA_KEY, type RepeatCallGuardTelemetry } from "./event-log"
import { InstructionPrompt } from "./instruction"
import { SessionRuntimeContext } from "./runtime-context"
import { requiresSettledSiblings, toolExecutionModeOf, toolRepeatCallPolicyOf } from "@/tool/execution-mode"

export namespace SessionProcessor {
  const DOOM_LOOP_THRESHOLD = 3

  /**
   * Consecutive equivalent Tool calls (or cycles) tolerated across steps
   * before emitting a recoverable soft warning Tool error (Tier 1).
   *
   * Re-reading the same Artifact once or twice (e.g. across a compaction
   * boundary) is legitimate; starting on the 4th consecutive identical call
   * (`count > REPEATED_CALL_SOFT_THRESHOLD`), execution is skipped and a
   * structured Tool error is returned to the model without terminating the
   * assistant turn so it can recover cleanly.
   */
  const REPEATED_CALL_SOFT_THRESHOLD = 3

  /**
   * Hard circuit-breaker ceiling (Tier 2) across assistant steps/turns.
   *
   * If the model ignores the recoverable soft warnings and continues repeating
   * past this ceiling (`count > REPEATED_CALL_ACROSS_TURNS_THRESHOLD`), the
   * runaway assistant turn is halted with a hard error after settling the
   * Tool part cleanly.
   */
  const REPEATED_CALL_ACROSS_TURNS_THRESHOLD = 6

  /**
   * Longest repeating call cycle detected across turns (e.g. 2 catches an
   * A-B-A-B alternating loop, 3 catches A-B-C-A-B-C). Bounded so memory and
   * work per Tool call stay constant while matching real stuck loops.
   */
  const REPEATED_CALL_MAX_CYCLE_LENGTH = 4

  const REPEATED_CALL_HISTORY_LIMIT = Math.max(
    REPEATED_CALL_MAX_CYCLE_LENGTH * (REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1),
    64,
  )

  /**
   * A run ends when this long passes without another Tool call arriving. The
   * history has to survive assistant-message completion — in the observed loop
   * every iteration was its own completed message — so elapsed time, not
   * message boundaries, is what separates a live loop from the same Tool
   * legitimately being called again much later in a long session.
   */
  const REPEATED_CALL_RUN_IDLE_MS = 120_000

  type RepeatedToolCallObservation = {
    count: number
    cycleLength: number
  }

  export type RepeatedToolCallDecision = {
    action: "allow" | "advisory_allow" | "soft_warn" | "hard_break"
    count: number
    cycleLength: number
    sameStepCount: number
    softThreshold: number
    hardThreshold: number
    liveProcessPoll: boolean
    message?: string
    recordCompletion?: (
      result: ReturnType<typeof normalizeToolResult>,
      completedAt?: number,
    ) => string | undefined
    recordFailure?: (error: unknown, settledAt?: number) => string | undefined
    recordSettlementTime?: (settledAt?: number) => void
  }

  class RepeatedToolCallSoftWarningError extends Error {
    constructor(message: string) {
      super(message)
      this.name = "RepeatedToolCallSoftWarningError"
    }
  }

  class RepeatedToolCallHardBreakerError extends Error {
    constructor(message: string) {
      super(message)
      this.name = "RepeatedToolCallHardBreakerError"
    }
  }

  type CallRecord = { signature: string; at: number; stepKey?: string; resultKey?: string }

  /** Owned by one active loop, shared across its streamed processor steps. */
  export type ToolLoopState = {
    readonly sessionID: string
    readonly calls: CallRecord[]
    continuation?: { userMessageID: string; count: number }
  }

  export function createToolLoopState(sessionID: string): ToolLoopState {
    return { sessionID, calls: [] }
  }

  function canonicalWireSha256(domain: string, payload: unknown): string {
    // Preserve JSON wire semantics for omitted optional fields. Canonicalize
    // object keys without retaining potentially large tool inputs in history.
    return canonicalDigestSource(domain, JSON.parse(JSON.stringify(payload))).sha256
  }

  function computeRepeatCallSignature(
    inputMessageID: string | undefined,
    toolName: string,
    input: unknown,
    progressKey: string | undefined,
  ): string {
    return canonicalWireSha256("repeat-tool-call", [inputMessageID, toolName, input, progressKey])
  }

  function maxRepeatCycle(
    entries: readonly CallRecord[],
    extra?: CallRecord,
  ): { count: number; cycleLength: number } {
    const totalLength = extra ? entries.length + 1 : entries.length
    const at = (index: number): CallRecord => (extra && index === entries.length ? extra : entries[index]!)
    let count = 1
    let cycleLength = 1
    const maxPeriod = Math.min(REPEATED_CALL_MAX_CYCLE_LENGTH, Math.floor(totalLength / 2))
    for (let period = 1; period <= maxPeriod; period++) {
      let matched = 0
      for (let index = totalLength - 1; index >= period; index--) {
        const current = at(index)
        const earlier = at(index - period)
        if (current.signature !== earlier.signature) break
        // The proposed call has no result yet. Only two observed, comparable
        // completions can disprove a repeated cycle. Skips and errors still count.
        if (
          current.resultKey !== undefined &&
          earlier.resultKey !== undefined &&
          current.resultKey !== earlier.resultKey
        ) {
          break
        }
        matched += 1
      }
      const repeats = Math.floor((period + matched) / period)
      if (repeats > count) {
        count = repeats
        cycleLength = period
      }
    }
    return { count, cycleLength }
  }

  function observeRepeatedToolCallRecord(
    run: ToolLoopState,
    toolName: string,
    input: unknown,
    now = Date.now(),
    stepKey?: string,
    inputMessageID?: string,
    progressKey?: string,
  ): RepeatedToolCallObservation & { sameStepCount: number; record: CallRecord; previousCycleRecord?: CallRecord } {
    const signature = computeRepeatCallSignature(inputMessageID, toolName, input, progressKey)
    const entries = run.calls
    if (entries.length && now - entries.at(-1)!.at > REPEATED_CALL_RUN_IDLE_MS) entries.length = 0
    const record: CallRecord = { signature, at: now, stepKey }
    entries.push(record)
    if (entries.length > REPEATED_CALL_HISTORY_LIMIT) {
      entries.splice(0, entries.length - REPEATED_CALL_HISTORY_LIMIT)
    }

    const { count, cycleLength } = maxRepeatCycle(entries)

    let sameStepCount = 1
    if (stepKey !== undefined) {
      for (let index = entries.length - 2; index >= 0; index--) {
        const entry = entries[index]!
        if (entry.stepKey !== stepKey) break
        if (entry.signature === signature) sameStepCount += 1
      }
    }

    const previousCycleRecord =
      count > 1 && entries.length - 1 - cycleLength >= 0 ? entries[entries.length - 1 - cycleLength] : undefined

    return { count, cycleLength, sameStepCount, record, previousCycleRecord }
  }

  function wouldSkipOrBreakRepeatCall(
    run: ToolLoopState,
    toolName: string,
    input: unknown,
    tool?: object,
    inputMessageID?: string,
    now = Date.now(),
  ): boolean {
    const entries = run.calls
    if (entries.length === 0) return false
    if (now - entries.at(-1)!.at > REPEATED_CALL_RUN_IDLE_MS) return false
    const {
      softThreshold,
      threshold: hardThreshold,
      liveProcessPoll,
      policy,
    } = repeatedCallThreshold(run.sessionID, toolName, input, tool)
    const signature = computeRepeatCallSignature(
      inputMessageID,
      toolName,
      policy?.comparisonInput ?? input,
      policy?.progressKey,
    )
    const { count } = maxRepeatCycle(entries, { signature, at: now })
    if (count > hardThreshold) return true
    if (count > softThreshold && (policy?.skipOnSoftWarn === true || liveProcessPoll)) return true
    return false
  }

  function observeRepeatedToolCallDetail(
    run: ToolLoopState,
    toolName: string,
    input: unknown,
    now = Date.now(),
  ): RepeatedToolCallObservation {
    const { count, cycleLength } = observeRepeatedToolCallRecord(run, toolName, input, now)
    return { count, cycleLength }
  }

  function observeRepeatedToolCall(run: ToolLoopState, toolName: string, input: unknown, now = Date.now()): number {
    return observeRepeatedToolCallDetail(run, toolName, input, now).count
  }

  function repeatedCallThreshold(
    sessionID: string,
    toolName: string,
    input: unknown,
    tool?: object,
  ): {
    softThreshold: number
    threshold: number
    liveProcessPoll: boolean
    policy?: ReturnType<typeof toolRepeatCallPolicyOf>
  } {
    const policy = toolRepeatCallPolicyOf(tool, { sessionID, toolName, args: input })
    return {
      softThreshold: policy?.softThreshold ?? REPEATED_CALL_SOFT_THRESHOLD,
      threshold: policy?.hardThreshold ?? REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
      liveProcessPoll: policy?.liveProcessPoll === true,
      policy,
    }
  }

  /** Same `<system-reminder>` shape `read` already persists into its Tool output. */
  function withSystemReminder(text: string, reminder: string): string {
    const block = `<system-reminder>\n${reminder}\n</system-reminder>`
    return text ? `${text}\n\n${block}` : block
  }

  function defaultComparisonOutput(result: ReturnType<typeof normalizeToolResult>): string {
    const text = result.output ?? ""
    return `len:${text.length}:${text.slice(0, 16_384)}`
  }

  function failureComparisonKey(error: unknown): string {
    if (error instanceof Error) return `${error.name}:${error.message.slice(0, 4_096)}`
    return `value:${String(error).slice(0, 4_096)}`
  }

  function evaluateRepeatedToolCall(
    run: ToolLoopState,
    toolName: string,
    input: unknown,
    now = Date.now(),
    stepKey?: string,
    tool?: object,
    inputMessageID?: string,
  ): RepeatedToolCallDecision {
    const { softThreshold, threshold: hardThreshold, liveProcessPoll, policy } = repeatedCallThreshold(
      run.sessionID,
      toolName,
      input,
      tool,
    )
    const { count, cycleLength, sameStepCount, record, previousCycleRecord } = observeRepeatedToolCallRecord(
      run,
      toolName,
      policy?.comparisonInput ?? input,
      now,
      stepKey,
      inputMessageID,
      policy?.progressKey,
    )

    if (count > hardThreshold) {
      const message =
        policy?.hardBreakerMessage?.(count) ??
        (cycleLength === 1
          ? `${toolName} was requested ${count} times in a row with equivalent execution arguments and no observed progress. This turn was stopped.`
          : `A ${cycleLength}-call cycle ending with ${toolName} repeated ${count} times with equivalent execution arguments and no observed progress. This turn was stopped.`)
      return {
        action: "hard_break",
        count,
        cycleLength,
        sameStepCount,
        softThreshold,
        hardThreshold,
        liveProcessPoll,
        message,
      }
    }

    const sameStepDuplicate = stepKey !== undefined && sameStepCount >= DOOM_LOOP_THRESHOLD
    const skipCrossStepSoft = count > softThreshold && (policy?.skipOnSoftWarn === true || liveProcessPoll)
    if (sameStepDuplicate || skipCrossStepSoft) {
      const message =
        count > softThreshold && policy?.softWarningMessage
          ? policy.softWarningMessage(count)
          : sameStepDuplicate && count <= softThreshold
            ? `${toolName} was requested ${sameStepCount} times in the same step with equivalent execution arguments; execution was skipped to prevent duplicate work. ` +
              `Reuse the result you already have, adjust your parameters, or call a different Tool.`
            : cycleLength === 1
              ? `${toolName} was requested ${count} times in a row with equivalent execution arguments; execution was skipped to prevent duplicate work. ` +
                `Reuse the result you already have to take the next decision, adjust your inputs, or call a different Tool. ` +
                `Continuing to repeat past ${hardThreshold} calls will halt this turn.`
              : `A ${cycleLength}-call cycle ending with ${toolName} repeated ${count} times with equivalent execution arguments; execution was skipped to prevent duplicate work. ` +
                `Use the results you already have to take the next decision, or change your inputs or approach. ` +
                `Continuing to repeat past ${hardThreshold} cycles will halt this turn.`
      return {
        action: "soft_warn",
        count,
        cycleLength,
        sameStepCount,
        softThreshold,
        hardThreshold,
        liveProcessPoll,
        message,
      }
    }

    const advisoryMessage =
      count > softThreshold
        ? (policy?.softWarningMessage?.(count) ??
          (cycleLength === 1
            ? `${toolName} returned an unchanged result ${count} times in a row with equivalent execution arguments. ` +
              `Reuse the result you already have, adjust your parameters, or try a different approach. ` +
              `Continuing identical no-progress calls past ${hardThreshold} will stop this turn.`
            : `A ${cycleLength}-call cycle ending with ${toolName} repeated ${count} times with unchanged results. ` +
              `Use the results you already have or change your approach. ` +
              `Continuing identical no-progress cycles past ${hardThreshold} will stop this turn.`))
        : undefined
    const comparisonOutput = policy?.comparisonOutput
    const allowDefaultOutputDiff = comparisonOutput !== null
    const resolveAdvisoryIfUnchanged = () => {
      if (!advisoryMessage) return undefined
      const advanced =
        record.resultKey !== undefined &&
        previousCycleRecord?.resultKey !== undefined &&
        record.resultKey !== previousCycleRecord.resultKey
      return advanced ? undefined : advisoryMessage
    }
    return {
      action: advisoryMessage ? "advisory_allow" : "allow",
      ...(advisoryMessage ? { message: advisoryMessage } : {}),
      recordCompletion: (result, completedAt = Date.now()) => {
        record.at = Math.max(record.at, completedAt)
        if (typeof comparisonOutput === "function") {
          const text = comparisonOutput(result)
          if (text !== undefined) record.resultKey = sha256Text("repeat-call-output", text)
        } else if (allowDefaultOutputDiff) {
          record.resultKey = sha256Text("repeat-call-output", defaultComparisonOutput(result))
        }
        return resolveAdvisoryIfUnchanged()
      },
      recordFailure: (error, settledAt = Date.now()) => {
        record.at = Math.max(record.at, settledAt)
        if (allowDefaultOutputDiff) {
          record.resultKey = sha256Text("repeat-call-error", failureComparisonKey(error))
        }
        return resolveAdvisoryIfUnchanged()
      },
      recordSettlementTime: (settledAt = Date.now()) => {
        record.at = Math.max(record.at, settledAt)
      },
      count,
      cycleLength,
      sameStepCount,
      softThreshold,
      hardThreshold,
      liveProcessPoll,
    }
  }

  const MAX_MID_STREAM_TOOL_CONTINUATIONS = 3

  function consumeMidStreamToolContinuation(
    run: ToolLoopState,
    userMessageID: string,
  ): { allowed: boolean; count: number } {
    const current = run.continuation
    const nextCount = current && current.userMessageID === userMessageID ? current.count + 1 : 1
    if (nextCount > MAX_MID_STREAM_TOOL_CONTINUATIONS) {
      return { allowed: false, count: current?.count ?? MAX_MID_STREAM_TOOL_CONTINUATIONS }
    }
    run.continuation = { userMessageID, count: nextCount }
    return { allowed: true, count: nextCount }
  }

  function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
    if (ms <= 0 || signal.aborted) return Promise.resolve()
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort)
        resolve()
      }, ms)
      signal.addEventListener("abort", onAbort, { once: true })
    })
  }

  export const RepeatedCallTestHooks = {
    observeRepeatedToolCall,
    observeRepeatedToolCallDetail,
    evaluateRepeatedToolCall,
    repeatedCallThreshold,
    DOOM_LOOP_THRESHOLD,
    REPEATED_CALL_SOFT_THRESHOLD,
    REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
    REPEATED_CALL_MAX_CYCLE_LENGTH,
    REPEATED_CALL_RUN_IDLE_MS,
  }

  export const MidStreamContinuationTestHooks = {
    MAX_MID_STREAM_TOOL_CONTINUATIONS,
  }

  function continuationRetention(input: {
    continuationIsSafe: boolean
    retainAssistantOnToolContinuation: boolean
    finishIncludesTool: boolean
    ownedContinuationDecision: boolean | undefined
  }) {
    const toolContinuation =
      input.retainAssistantOnToolContinuation &&
      input.finishIncludesTool &&
      input.continuationIsSafe &&
      input.ownedContinuationDecision !== false
    const ownedContinuation = !toolContinuation && input.ownedContinuationDecision === true
    return {
      toolContinuation,
      ownedContinuation,
      retainAssistant: toolContinuation || ownedContinuation,
    }
  }

  export const ContinuationTestHooks = { continuationRetention }

  const log = Log.create({ service: "session.processor" })

  export class ProcessorLostPartsError extends Error {
    constructor(public readonly partIDs: string[]) {
      super(`SessionProcessor lost open tool parts: ${partIDs.join(", ")}`)
      this.name = "ProcessorLostPartsError"
    }
  }

  export class ProcessorUnsafeRetryError extends Error {
    constructor(
      public readonly attempt: number,
      public readonly partIDs: string[],
      public override readonly cause: unknown,
    ) {
      const causes: string[] = []
      const seen = new Set<Error>()
      let current = cause
      while (current !== undefined) {
        if (!(current instanceof Error)) {
          causes.push(String(current))
          break
        }
        if (seen.has(current)) {
          causes.push("[circular error cause]")
          break
        }
        seen.add(current)
        const code = Object.getOwnPropertyDescriptor(current, "code")?.value
        causes.push(`${current.name}: ${current.message}${typeof code === "string" ? ` (code=${code})` : ""}`)
        current = current.cause
      }
      const retryCause = ProviderError.redactSensitiveProviderText(causes.join(" <- "))
      super(
        `SessionProcessor cannot retry activity attempt ${attempt} inside the same assistant message after tool execution started. Created parts: ${partIDs.join(", ") || "(none)"}. Retry cause: ${retryCause}`,
      )
      this.name = "ProcessorUnsafeRetryError"
    }
  }

  export class ProcessorConvergenceError extends Error {
    constructor(public readonly evidence: ToolPersistenceConvergenceFailure) {
      super(
        `SessionProcessor could not persist the canonical failure on Tool parts: ${evidence.unconverged_part_ids.join(", ")}`,
      )
      this.name = "ProcessorConvergenceError"
    }
  }

  type AssistantMessageSnapshot = {
    cost: number
    tokens: Message.Assistant["tokens"]
    billing?: Message.Assistant["billing"]
    finish?: Message.Assistant["finish"]
    error?: Message.Assistant["error"]
  }

  type AttemptWriteScope = {
    createdPartIDs: Set<string>
    toolCallIDs: Set<string>
    toolExecutionStarted: boolean
    messageSnapshot: AssistantMessageSnapshot
  }

  export type Info = Awaited<ReturnType<typeof create>>
  export type Result = Awaited<ReturnType<Info["process"]>>

  export function create(input: {
    assistantMessage: Message.Assistant
    sessionID: string
    model: Provider.Model
    abort: AbortSignal
    /** Set when execution cancellation also includes a narrower lifetime than the prompt. */
    promptGenerationOwner?: AbortSignal
    /** Final host classification performed after all streamed Parts settle but
     * before the one immutable assistant completion write. */
    beforeAssistantCompletion?: (message: Message.Assistant) => void | Promise<void>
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
    const statusOwner = { promptGenerationOwner: input.promptGenerationOwner ?? input.abort }
    const toolLoop = input.toolLoop ?? createToolLoopState(input.sessionID)
    if (toolLoop.sessionID !== input.sessionID) throw new Error("Tool loop belongs to another session")
    const toolcalls: Record<string, Message.ToolPart> = {}
    const mcpAppToolLifecycles = new Map<string, McpAppToolLifecycleController>()
    const mcpAppCalls = new Map<string, McpAppToolLifecycleController>()
    const toolPartLocks = new Map<string, Promise<void>>()
    const toolPauseOwner = (toolCallID: string) => `tool-call:${toolCallID}`
    let activeBatchMonitor: ToolExecutionBatchMonitor | undefined

    const withToolPartLock = async <T>(toolCallID: string, fn: () => Promise<T>): Promise<T> => {
      const previous = toolPartLocks.get(toolCallID)
      let release!: () => void
      const current = new Promise<void>((resolve) => {
        release = resolve
      })
      toolPartLocks.set(toolCallID, current)
      try {
        if (previous) await previous.catch(() => {})
        return await fn()
      } finally {
        release()
        if (toolPartLocks.get(toolCallID) === current) toolPartLocks.delete(toolCallID)
      }
    }

    // A Provider input draft is live transport, not an admitted Tool request.
    // Publish a complete snapshot so a new subscriber can render it without
    // reconstructing an unpersisted Part from orphan incremental deltas.
    const publishToolInputDraft = async (part: Message.ToolPart, signal?: AbortSignal) => {
      signal?.throwIfAborted()
      if (part.state.status !== "pending") return
      await Bus.publish(
        Message.Event.PartUpdated,
        {
          orderKey: timelineMessageOrderKey({ info: input.assistantMessage }),
          part: {
            ...part,
            orderKey: timelinePartOrderKey({
              id: part.id,
              timeCreated: Math.max(input.assistantMessage.time.created, part.state.time.start),
            }),
          },
        },
        { signal },
      )
      signal?.throwIfAborted()
    }
    const retireToolInputDraft = async (part: Message.ToolPart | undefined, signal?: AbortSignal) => {
      signal?.throwIfAborted()
      if (part?.state.status !== "pending") return
      await Bus.publish(
        Message.Event.PartRemoved,
        {
          sessionID: part.sessionID,
          messageID: part.messageID,
          partID: part.id,
          partType: "tool",
        },
        { signal },
      )
      signal?.throwIfAborted()
    }

    // Resolve the part that already represents `toolCallID` on this assistant
    // message. `toolcalls` only tracks IN-FLIGHT calls â€” the tool-result /
    // tool-error cases delete the entry once a call finishes â€” so a
    // re-delivered tool-call (a provider re-emit, or a retried stream
    // replaying the same response with identical `call_*` ids) finds nothing
    // there, and the handlers below would mint a SECOND part for the same
    // callID. Two parts sharing one callID make `toModelMessages` emit a
    // duplicate provider `tool_call_id`, which the provider rejects with
    // HTTP 400 (`Duplicate value for 'tool_call_id'`). Falling back to the
    // message's persisted parts keeps (messageID, callID) -> exactly one part
    // however many times the call is delivered.
    const persistedToolPart = async (toolCallID: string): Promise<Message.ToolPart | undefined> => {
      const parts = await MessageStore.parts(input.assistantMessage.id)
      return parts.find((p): p is Message.ToolPart => p.type === "tool" && p.callID === toolCallID)
    }

    const priorToolPart = async (toolCallID: string): Promise<Message.ToolPart | undefined> =>
      toolcalls[toolCallID] ?? (await persistedToolPart(toolCallID))

    const preserveCompletedCapabilitySearch = (
      part: Message.ToolPart | undefined,
      toolName: string,
      toolInput?: unknown,
    ): Message.ToolPart | undefined => {
      if (!part || part.state.status !== "completed") return undefined
      if (part.tool !== "capability_search" && toolName !== "capability_search") return undefined
      if (part.tool !== "capability_search" || toolName !== "capability_search") {
        throw new Error(`Capability search call ${part.callID} changed Tool identity from ${part.tool} to ${toolName}.`)
      }
      if (
        toolInput !== undefined &&
        canonicalJSONValue(part.state.input) !== canonicalJSONValue(cloneToolInputForPersistence(toolInput))
      ) {
        throw new Error(`Capability search call ${part.callID} changed persisted input during replay.`)
      }
      return part
    }

    const confirmCapabilitySearchCompletion = (
      part: Message.ToolPart,
      value: {
        input?: unknown
        output: { output: string; title: string; metadata: Record<string, unknown> }
      },
    ): boolean => {
      if (part.state.status !== "completed" || part.tool !== "capability_search") return false
      const resolvedInput = value.input === undefined ? part.state.input : cloneToolInputForPersistence(value.input)
      if (
        canonicalJSONValue(part.state.input) !== canonicalJSONValue(resolvedInput) ||
        part.state.output !== value.output.output ||
        part.state.title !== value.output.title ||
        canonicalJSONValue(part.state.metadata) !== canonicalJSONValue(value.output.metadata)
      ) {
        throw new Error(`Capability search call ${part.callID} replay result changed after its CAS completion.`)
      }
      return true
    }

    const openToolParts = async (): Promise<Message.ToolPart[]> => {
      const parts = await MessageStore.parts(input.assistantMessage.id)
      return parts.filter(
        (part): part is Message.ToolPart =>
          part.type === "tool" && (part.state.status === "pending" || part.state.status === "running"),
      )
    }

    const toolStartTime = (part: Message.ToolPart): number => part.state.time.start
    const completedToolTime = (start: number) => ({
      start,
      end: Math.max(Date.now(), start + 1),
    })

    const failToolPart = async (part: Message.ToolPart, failure: ToolFailureCause): Promise<void> => {
      if (await recoverCompletedToolResult(part)) {
        delete toolcalls[part.callID]
        return
      }
      const start = toolStartTime(part)
      await Session.updatePart({
        ...part,
        state: {
          status: "error",
          input: part.state.input,
          failure,
          time: completedToolTime(start),
        },
      })
      delete toolcalls[part.callID]
    }

    const failOpenToolParts = async (failure: ToolFailureCause): Promise<void> => {
      for (const part of await openToolParts()) {
        await failToolPart(part, failure)
      }
    }

    const convergeOpenToolParts = async (
      failure: ToolFailureCause,
      occurrence: FailureOccurrenceAnchor,
    ): Promise<ProcessorConvergenceError | undefined> => {
      let parts: Message.ToolPart[]
      try {
        parts = await openToolParts()
      } catch (error) {
        return new ProcessorConvergenceError(
          ToolPersistenceConvergenceFailure.parse({
            failure_occurrence: occurrence,
            unconverged_part_ids: [],
            write_errors: [],
            inspection_error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          }),
        )
      }
      const writeErrors: Array<{ part_id: string; message: string }> = []
      for (const part of parts) {
        try {
          await failToolPart(part, failure)
        } catch (error) {
          writeErrors.push({
            part_id: part.id,
            message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          })
        }
      }
      let persisted: Message.Part[]
      try {
        persisted = await MessageStore.parts(input.assistantMessage.id)
      } catch (error) {
        return new ProcessorConvergenceError(
          ToolPersistenceConvergenceFailure.parse({
            failure_occurrence: occurrence,
            unconverged_part_ids: [],
            write_errors: writeErrors,
            inspection_error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          }),
        )
      }
      const byID = new Map(persisted.map((part) => [part.id, part]))
      const unconverged = parts.filter((part) => {
        const stored = byID.get(part.id)
        if (stored?.type !== "tool") return true
        if (stored.state.status === "completed") return false
        if (stored.state.status !== "error") return true
        const storedOccurrence = stored.state.failure.data?.failure_occurrence as FailureOccurrenceAnchor | undefined
        return !storedOccurrence || !sameFailureOccurrence(storedOccurrence, occurrence)
      })
      for (const part of parts) {
        if (!unconverged.some((candidate) => candidate.id === part.id)) delete toolcalls[part.callID]
      }
      if (writeErrors.length === 0 && unconverged.length === 0) return
      return new ProcessorConvergenceError(
        ToolPersistenceConvergenceFailure.parse({
          failure_occurrence: occurrence,
          unconverged_part_ids: unconverged.map((part) => part.id),
          write_errors: writeErrors,
        }),
      )
    }

    /**
     * Remove one attempt-created Part during rollback, treating an
     * already-absent Part as done. Convergence discard and retry cleanup can
     * both roll back the same draft (luna9: the second removal's NotFoundError
     * killed the retry itself, and the session died silently 15 minutes into a
     * recoverable stall), and an absent Part is exactly the state rollback
     * seeks. Any other failure still propagates.
     */
    const removeAttemptPart = async (input: { sessionID: string; messageID: string; partID: string }) => {
      try {
        await Session.removePart(input)
      } catch (error) {
        if (NotFoundError.isInstance(error)) {
          log.warn("attempt part rollback found the part already removed", {
            sessionID: input.sessionID,
            messageID: input.messageID,
            partID: input.partID,
          })
          return
        }
        throw error
      }
    }

    const discardToolInputDraft = async (part: Message.ToolPart, reason: string): Promise<void> => {
      if (part.state.status !== "pending") {
        throw new Error(`Tool input draft ${part.id} is ${part.state.status}, not pending`)
      }
      const lifecycle = mcpAppCalls.get(part.callID)
      if (lifecycle) {
        await lifecycle.cancel(part.callID, part.state.input as Record<string, unknown>, reason)
        mcpAppCalls.delete(part.callID)
      }
      await retireToolInputDraft(part)
      delete toolcalls[part.callID]
    }

    const discardPendingToolInputDrafts = async (reason: string): Promise<void> => {
      const drafts = Object.values(toolcalls).filter((part) => part.state.status === "pending")
      for (const draft of drafts) await discardToolInputDraft(draft, reason)
    }

    const completeToolPart = async (
      value: {
        toolCallId: string
        input?: unknown
        output: {
          output: string
          title: string
          metadata: Record<string, unknown>
          attachments?: Message.FilePart[]
          display?: unknown
          sources?: unknown
        }
      },
      onPartCreated: (partID: string) => void = () => {},
    ): Promise<ToolResultControl | undefined> => {
      const metadata = value.output.metadata
      const control = toolResultControl(metadata)
      const displayParts = Array.isArray(value.output.display) ? value.output.display : []
      const sourcePayloads = Array.isArray(value.output.sources)
        ? value.output.sources.map((source) => Message.SourcePayload.parse(source))
        : []
      const alreadyCommitted = await withToolPartLock(value.toolCallId, async () => {
        const persisted = await persistedToolPart(value.toolCallId)
        const match =
          persisted?.tool === "capability_search" && persisted.state.status === "completed"
            ? persisted
            : (toolcalls[value.toolCallId] ?? persisted)
        if (match && confirmCapabilitySearchCompletion(match, value)) {
          delete toolcalls[value.toolCallId]
          return true
        }
        if (!match || (match.state.status !== "running" && match.state.status !== "pending")) {
          throw new Error(`Open ToolPart not found for Tool call ${value.toolCallId}`)
        }
        const resolvedInput = value.input === undefined ? match.state.input : cloneToolInputForPersistence(value.input)
        const completed = await Session.persistCompletedToolResult({
          tool: { ...match, state: {
            status: "completed",
            input: resolvedInput,
            output: value.output.output,
            metadata,
            title: value.output.title,
            time: completedToolTime(toolStartTime(match)),
            attachments: value.output.attachments,
          } },
          display: displayParts,
          sources: sourcePayloads,
        })
        delete toolcalls[value.toolCallId]
        for (const part of completed.parts) onPartCreated(part.id)
        return false
      })
      mcpAppCalls.delete(value.toolCallId)
      if (alreadyCommitted) return control
      return control
    }

    let snapshot: string | undefined
    let needsCompaction = false
    let failureOccurrence: FailureOccurrenceAnchor | undefined
    let convergenceFailure: ToolPersistenceConvergenceFailure | undefined
    const observationFailures: ProcessorObservationFailure[] = []
    let parkAfterToolResult = false
    let coordinationHandoff: Extract<ToolResultControl, { kind: "handoff_drain" }> | undefined
    // Reasoning delta buffer: aggregate per-token deltas into batched SSE updates
    const reasoningDeltaBuf = new Map<string, string>()
    let reasoningFlushTimer: ReturnType<typeof setTimeout> | null = null
    let reasoningFlushOperation: Promise<void> | undefined

    const result = {
      get message() {
        return input.assistantMessage
      },
      partFromToolCall(toolCallID: string) {
        return toolcalls[toolCallID]
      },
      holdToolExecutionDeadline(toolCallID: string, deadline: ToolExecutionDeadline): Disposable {
        assertToolExecutionDeadline(deadline)
        if (!activeBatchMonitor) {
          throw new Error("Execution deadline requires the exact active SDK Tool call")
        }
        return activeBatchMonitor.holdDeadline(toolCallID, deadline)
      },
      registerMcpAppToolLifecycle(toolName: string, lifecycle: McpAppToolLifecycleController) {
        return registerMcpAppToolLifecycleController(mcpAppToolLifecycles, toolName, lifecycle)
      },
      async ensureToolPart(toolCallID: string, toolName: string, toolInput: Record<string, unknown>) {
        return withToolPartLock(toolCallID, async () => {
          const existing = await priorToolPart(toolCallID)
          const committed = preserveCompletedCapabilitySearch(existing, toolName, toolInput)
          if (committed) {
            toolcalls[toolCallID] = committed
            return committed
          }
          if (
            existing &&
            existing.state.status === "running" &&
            existing.tool === toolName &&
            canonicalJSONValue(existing.state.input) === canonicalJSONValue(cloneToolInputForPersistence(toolInput))
          ) {
            toolcalls[toolCallID] = existing
            return existing
          }
          const start = existing ? toolStartTime(existing) : Date.now()
          await retireToolInputDraft(existing)
          const part = await Session.updatePart({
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
              input: toolInput,
              time: { start },
            },
          })
          toolcalls[toolCallID] = part as Message.ToolPart
          return part as Message.ToolPart
        })
      },
      async completeRecoveredToolPart(input: {
        toolCallID: string
        toolInput: unknown
        output: {
          output: string
          title: string
          metadata: Record<string, unknown>
          attachments?: Message.FilePart[]
          display?: unknown
          sources?: unknown
        }
      }) {
        return completeToolPart({
          toolCallId: input.toolCallID,
          input: input.toolInput,
          output: input.output,
        })
      },
      async failRecoveredToolPart(toolCallID: string, failure: ToolFailureCause) {
        await withToolPartLock(toolCallID, async () => {
          const match = toolcalls[toolCallID] ?? (await priorToolPart(toolCallID))
          if (!match || (match.state.status !== "running" && match.state.status !== "pending")) return
          await failToolPart(match, failure)
        })
      },
      async process(
        streamInput: LLM.StreamInput,
        options?: { beforeRequest: (request: LLM.PreparedRequest) => Promise<boolean> },
      ) {
        log.info("process")
        needsCompaction = false
        let requestDeferred = false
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
          let currentText: Message.TextPart | undefined
          let currentTextStreamID: string | undefined
          let reasoningMap: Record<string, Message.ReasoningPart> = {}
          let streamedPartFlushTimer: ReturnType<typeof setTimeout> | undefined
          let streamedPartFlushOperation: Promise<void> | undefined
          let streamedPartFlushError: unknown
          let streamedPartDirty = false
          const flushStreamedParts = async (signal: AbortSignal) => {
            signal.throwIfAborted()
            if (currentText) await Session.updatePartWithSignal(signal, currentText)
            for (const callID of Object.keys(toolcalls)) {
              await withToolPartLock(callID, async () => {
                const part = toolcalls[callID]
                if (part?.state.status === "pending") await publishToolInputDraft(part, signal)
              })
            }
          }
          const scheduleStreamedPartFlush = (signal: AbortSignal) => {
            streamedPartDirty = true
            if (streamedPartFlushTimer || streamedPartFlushOperation) return
            streamedPartFlushTimer = setTimeout(() => {
              streamedPartFlushTimer = undefined
              streamedPartDirty = false
              const operation = flushStreamedParts(signal).catch((error) => {
                if (signal.aborted && error === signal.reason) return
                streamedPartFlushError = error
              })
              streamedPartFlushOperation = operation
              void operation.finally(() => {
                if (streamedPartFlushOperation === operation) streamedPartFlushOperation = undefined
                if (streamedPartDirty && streamedPartFlushError === undefined && !signal.aborted)
                  scheduleStreamedPartFlush(signal)
              })
            }, 200)
          }
          const settleStreamedPartFlush = async () => {
            if (streamedPartFlushTimer) clearTimeout(streamedPartFlushTimer)
            streamedPartFlushTimer = undefined
            await streamedPartFlushOperation
            // An in-flight publication may have scheduled its trailing dirty
            // snapshot while we were awaiting it. This attempt now owns closure.
            if (streamedPartFlushTimer) clearTimeout(streamedPartFlushTimer)
            streamedPartFlushTimer = undefined
            streamedPartDirty = false
            if (streamedPartFlushError !== undefined) throw streamedPartFlushError
          }
          const flushReasoningDeltas = async (signal?: AbortSignal) => {
            signal?.throwIfAborted()
            const buffered = [...reasoningDeltaBuf]
            reasoningDeltaBuf.clear()
            for (const [partID, delta] of buffered) {
              signal?.throwIfAborted()
              if (!reasoningDeltaHasSemanticContent(delta)) continue
              const part = Object.values(reasoningMap).find((candidate) => candidate.id === partID)
              if (!part) continue
              const input = {
                sessionID: part.sessionID,
                messageID: part.messageID,
                partID: part.id,
                partType: "reasoning" as const,
                field: "text" as const,
                delta,
                value: part.text,
              }
              if (signal) await Session.updatePartDeltaWithSignal(signal, input)
              else await Session.updatePartDelta(input)
            }
            signal?.throwIfAborted()
          }
          const reportReasoningFlushFailure = (error: unknown) => {
            log.warn("reasoning delta flush failed", {
              sessionID: input.assistantMessage.sessionID,
              messageID: input.assistantMessage.id,
              error: error instanceof Error ? error.message : String(error),
            })
          }
          const scheduleReasoningFlush = (signal: AbortSignal) => {
            if (reasoningFlushTimer || reasoningFlushOperation) return
            reasoningFlushTimer = setTimeout(() => {
              reasoningFlushTimer = null
              const operation = flushReasoningDeltas(signal).catch((error) => {
                if (signal.aborted && error === signal.reason) return
                reportReasoningFlushFailure(error)
              })
              reasoningFlushOperation = operation
              void operation.finally(() => {
                if (reasoningFlushOperation === operation) reasoningFlushOperation = undefined
              })
            }, 200)
          }
          const settleReasoningFlush = async (flush: boolean, signal?: AbortSignal) => {
            if (reasoningFlushTimer) {
              clearTimeout(reasoningFlushTimer)
              reasoningFlushTimer = null
            }
            const operation = reasoningFlushOperation
            if (operation) await operation
            if (flush) await flushReasoningDeltas(signal)
            else reasoningDeltaBuf.clear()
          }
          const closeOpenReasoningParts = async () => {
            await settleReasoningFlush(true)
            for (const [reasoningID, part] of Object.entries(reasoningMap)) {
              part.text = part.text.trimEnd()
              part.time = { ...part.time, end: Date.now() }
              await Session.updatePart(part)
              delete reasoningMap[reasoningID]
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
          const abortSpeculativeExecutions = () => {
            for (const spec of speculativeStepExecutions.values()) {
              spec.abort()
            }
            speculativeStepExecutions.clear()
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
              await Session.updateMessage(input.assistantMessage)
            }
            const cleanupAttemptBeforeRetry = async (
              event: Extract<LLMActivityEvent, { type: "retry" }>,
              cause: unknown,
            ) => {
              abortSpeculativeExecutions()
              const failedAttempt = event.attempt - 1
              const scope = attemptScopes.get(failedAttempt)
              if (!scope) return
              await settleReasoningFlush(false)
              await settleStreamedPartFlush()
              await discardPendingToolInputDrafts("Provider activity retried before validated Tool input")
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
                      backoffMs: event.backoffMs,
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
              if (Session.isTaskRootCausalMessage(input.assistantMessage.id)) {
                // A causal assistant Message (activated, ingress-referenced, or
                // already continued) forbids Part removal, so the failed
                // attempt's Parts stay as durable occurrence history and the
                // retried attempt appends after them. Rolling back here turned
                // every transient provider error inside an orchestrator turn
                // into Task death: the fence refused the removal from inside
                // the retry cleanup, and that refusal replaced the retryable
                // cause as the terminal Task error.
                log.warn("retry keeps parts of causal assistant message", {
                  sessionID: input.assistantMessage.sessionID,
                  messageID: input.assistantMessage.id,
                  attempt: failedAttempt,
                  partIDs: createdPartIDs,
                })
                for (const partID of createdPartIDs) reasoningDeltaBuf.delete(partID)
              } else {
                const createdParts = new Map(
                  (await MessageStore.parts(input.assistantMessage.id))
                    .filter((part) => scope.createdPartIDs.has(part.id))
                    .map((part) => [part.id, part]),
                )
                for (const partID of createdPartIDs.reverse()) {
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
                  reasoningDeltaBuf.delete(partID)
                }
              }
              for (const toolCallID of scope.toolCallIDs) {
                delete toolcalls[toolCallID]
              }
              if (currentText && scope.createdPartIDs.has(currentText.id)) {
                currentText = undefined
                currentTextStreamID = undefined
              }
              for (const [reasoningID, part] of Object.entries(reasoningMap)) {
                if (scope.createdPartIDs.has(part.id)) delete reasoningMap[reasoningID]
              }
              await restoreAssistantMessage(scope.messageSnapshot)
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
              /** Runtime reminder persisted with the failure so every reader sees the same text. */
              reminder?: string
              /** Optional structured outcome metadata (e.g. repeat-call guard telemetry). */
              metadata?: Record<string, unknown>
            }): Promise<boolean> => {
              let accepted = false
              await withToolPartLock(errorInput.toolCallId, async () => {
                const match = toolcalls[errorInput.toolCallId] ?? (await priorToolPart(errorInput.toolCallId))
                if (match && (match.state.status === "running" || match.state.status === "pending")) {
                  const resolvedInput =
                    errorInput.input === undefined ? match.state.input : cloneToolInputForPersistence(errorInput.input)
                  const kind =
                    errorInput.error instanceof RepeatedToolCallSoftWarningError
                      ? "repeated-tool-call-warning"
                      : errorInput.error instanceof RepeatedToolCallHardBreakerError
                        ? "repeated-tool-call-hard-break"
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
                  const failure = errorInput.reminder
                    ? { ...cause, message: withSystemReminder(cause.message, errorInput.reminder) }
                    : cause
                  if (!(await recoverCompletedToolResult(match))) {
                    const updatedPart = {
                      ...match,
                      state: {
                        status: "error" as const,
                        input: resolvedInput,
                        failure,
                        ...(errorInput.metadata ? { metadata: errorInput.metadata } : {}),
                        time: completedToolTime(toolStartTime(match)),
                      },
                    }
                    if (errorInput.signal) await Session.updatePartWithSignal(errorInput.signal, updatedPart)
                    else await Session.updatePart(updatedPart)
                  }
                  delete toolcalls[errorInput.toolCallId]
                  accepted = true
                }
              })
              mcpAppCalls.delete(errorInput.toolCallId)
              return accepted
            }

            const wireTools = projectWireToolsForStream(streamInput.tools)
            let currentMessages = [...streamInput.messages]
            let inlineStepIndex = 0
            let nextStepSequence = 0

            while (true) {
              attemptScopes.clear()
              let pendingBatchToolCalls: CollectedToolCall[] = []
              let streamSettledToolCallIDs = new Set<string>()
              let stepTextBuffer = ""
              let stepReasoningParts: CollectedReasoningPart[] = []
              let stepTextParts: CollectedTextPart[] = []
              let deferredStepFinish:
                | {
                    reason: string
                    tokens: Message.StepFinishPart["tokens"]
                    cost: number
                    billing?: Message.StepFinishPart["billing"]
                  }
                | undefined
              let lastStepKey: string | undefined
              let lastAttemptNumber = 0

              // Phase 1: Pure LLM streaming (wire tools omit `.execute`, so zero local side effects start mid-stream).
              await withLLMActivity(
                {
                  sessionID: input.sessionID,
                  provider: input.model.providerID,
                  model: input.model.id,
                },
                activityPolicy,
                input.abort,
                async (run) => {
                  abortSpeculativeExecutions()
                  pendingBatchToolCalls = []
                  streamSettledToolCallIDs = new Set()
                  stepTextBuffer = ""
                  stepReasoningParts = []
                  stepTextParts = []
                  deferredStepFinish = undefined
                  lastStepKey = undefined
                  lastAttemptNumber = run.attempt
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
                  const streamRequest = LLM.streamRequestIdentity(streamInput)
                  const activity = { id: run.id, attempt: run.attempt, assistantMessageID: input.assistantMessage.id }
                  const recordObservation = (phase: "aborted" | "settled") => {
                    try {
                      if (!AgentTrace.isEnabled()) return
                      const taskID = taskIDForSession(input.sessionID)
                      if (!taskID) return
                      const rawInputs: string[] = []
                      for (const callID of attemptScopes.get(run.attempt)?.toolCallIDs ?? []) {
                        const part = toolcalls[callID]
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
                  // The SDK stringifies input errors before tool-error. Preserve the
                  // preceding validation fact; dynamic alone also describes MCP execution.
                  const invalidToolCalls = new Set<string>()
                  const observedRepeatedCallIDs = new Set<string>()
                  type PreparedStepState = {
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
                    messages: currentMessages,
                    abort: run.signal,
                    activity,
                    tools: wireTools,
                    prepareStep: (step) => {
                      const preparing = (async () => {
                        run.signal.throwIfAborted()
                        const stepStartPartID = allocateAttemptPartID(run.attempt)
                        await Session.updatePart({
                          id: stepStartPartID,
                          messageID: input.assistantMessage.id,
                          sessionID: input.sessionID,
                          type: "step-start",
                        })
                        const stepState: PreparedStepState = {
                          stepKey: `${input.assistantMessage.id}:${run.attempt}:${nextStepSequence++}`,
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
                    requestDeferred = true
                    return
                  }
                  const stream = await request.start()

                  // The prepared request starts the canonical @/llm/api wrapped stream.
                  observation.start()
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

                        case "reasoning-start":
                          if (value.id in reasoningMap) {
                            observation.reject("duplicate_start")
                            continue
                          }
                          const reasoningPart = {
                            id: allocateAttemptPartID(run.attempt),
                            messageID: input.assistantMessage.id,
                            sessionID: input.assistantMessage.sessionID,
                            type: "reasoning" as const,
                            text: "",
                            time: {
                              start: Date.now(),
                            },
                            metadata: value.providerMetadata,
                          }
                          reasoningMap[value.id] = reasoningPart
                          await Session.updatePartWithSignal(run.signal, reasoningPart)
                          semanticChunkAccepted = true
                          break

                        case "reasoning-delta":
                          if (value.id in reasoningMap) {
                            const part = reasoningMap[value.id]
                            part.text += value.text
                            if (value.providerMetadata) part.metadata = value.providerMetadata
                            // Buffer reasoning deltas and flush periodically to avoid
                            // flooding the SSE stream with per-token events.
                            const bufKey = part.id
                            const prev = reasoningDeltaBuf.get(bufKey) || ""
                            reasoningDeltaBuf.set(bufKey, prev + value.text)
                            scheduleReasoningFlush(run.signal)
                            semanticChunkAccepted = true
                          } else {
                            observation.reject("stream_mismatch")
                          }
                          break

                        case "reasoning-end":
                          if (value.id in reasoningMap) {
                            // Flush any buffered reasoning delta before closing the part
                            await settleReasoningFlush(true, run.signal)

                            const part = reasoningMap[value.id]
                            part.text = part.text.trimEnd()

                            part.time = {
                              ...part.time,
                              end: Date.now(),
                            }
                            if (value.providerMetadata) part.metadata = value.providerMetadata
                            await Session.updatePartWithSignal(run.signal, part)
                            stepReasoningParts.push({
                              text: part.text,
                              ...(part.metadata ? { providerMetadata: part.metadata } : {}),
                            })
                            delete reasoningMap[value.id]
                            semanticChunkAccepted = true
                          } else {
                            observation.reject("stream_mismatch")
                          }
                          break

                        case "tool-input-start": {
                          const toolCallID =
                            typeof (value as any).toolCallId === "string"
                              ? (value as any).toolCallId
                              : typeof (value as any).id === "string"
                                ? (value as any).id
                                : ""
                          if (!toolCallID) {
                            observation.reject("missing_id")
                            break
                          }
                          const mcpAppLifecycle = mcpAppToolLifecycles.get(value.toolName)
                          if (mcpAppLifecycle) {
                            await mcpAppLifecycle.start(toolCallID)
                            mcpAppCalls.set(toolCallID, mcpAppLifecycle)
                          }
                          await withToolPartLock(toolCallID, async () => {
                            const existing = await priorToolPart(toolCallID)
                            const committed = preserveCompletedCapabilitySearch(existing, value.toolName)
                            if (committed) return committed
                            const start = existing ? toolStartTime(existing) : Date.now()
                            const part = await Session.updatePartWithSignal(run.signal, {
                              id: existing?.id ?? Identifier.ascending("part"),
                              messageID: input.assistantMessage.id,
                              sessionID: input.assistantMessage.sessionID,
                              type: "tool",
                              tool: value.toolName,
                              callID: toolCallID,
                              state: {
                                status: "pending",
                                input: {},
                                raw: "",
                                time: { start },
                              },
                            })
                            trackToolCall(run.attempt, toolCallID)
                            toolcalls[toolCallID] = part as Message.ToolPart
                            await publishToolInputDraft(part as Message.ToolPart, run.signal)
                            return part
                          })
                          semanticChunkAccepted = true
                          break
                        }

                        case "tool-input-delta": {
                          const toolCallID =
                            typeof (value as any).toolCallId === "string"
                              ? (value as any).toolCallId
                              : typeof (value as any).id === "string"
                                ? (value as any).id
                                : ""
                          const delta =
                            typeof (value as any).inputTextDelta === "string"
                              ? (value as any).inputTextDelta
                              : typeof (value as any).delta === "string"
                                ? (value as any).delta
                                : ""
                          if (!toolCallID || !delta) {
                            observation.reject(!toolCallID ? "missing_id" : "empty_delta")
                            break
                          }
                          const match = toolcalls[toolCallID]
                          if (match && match.state.status === "pending") {
                            ;(match.state as any).raw += delta
                            scheduleStreamedPartFlush(run.signal)
                            const lifecycle = mcpAppCalls.get(toolCallID)
                            if (lifecycle) {
                              const partial = await parsePartialJson((match.state as { raw: string }).raw)
                              if (partial.value && typeof partial.value === "object" && !Array.isArray(partial.value)) {
                                await lifecycle.partial(toolCallID, partial.value as Record<string, unknown>)
                              }
                            }
                            semanticChunkAccepted = true
                          } else {
                            observation.reject(match ? "not_pending" : "unknown_tool")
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
                          const isInvalidToolCall = Boolean(value.dynamic && value.invalid === true)
                          if (isInvalidToolCall) invalidToolCalls.add(value.toolCallId)
                          const hasLocalExecutor = typeof streamInput.tools[value.toolName]?.execute === "function"
                          // Provider-executed tools (no local `.execute`) may still run during the stream.
                          // Local tools never execute during Phase 1, so Phase 1 stays replay-safe and unpaused.
                          if (!hasLocalExecutor) {
                            markToolExecutionStarted(run.attempt)
                            if (!isInvalidToolCall) {
                              run.pause(toolPauseOwner(value.toolCallId))
                            }
                          }
                          const persistedToolInput = cloneToolInputForPersistence(value.input)
                          await withToolPartLock(value.toolCallId, async () => {
                            const match = await priorToolPart(value.toolCallId)
                            const committed = preserveCompletedCapabilitySearch(match, value.toolName, persistedToolInput)
                            if (committed) return committed
                            if (match?.state.status === "pending") trackCreatedPart(run.attempt, match.id)
                            trackToolCall(run.attempt, value.toolCallId)
                            await retireToolInputDraft(match, run.signal)
                            const part = await Session.updatePartWithSignal(run.signal, {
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
                              metadata: value.providerMetadata,
                            })
                            toolcalls[value.toolCallId] = part as Message.ToolPart
                            return part
                          })
                          const mcpAppLifecycle = mcpAppToolLifecycles.get(value.toolName)
                          if (mcpAppLifecycle && !hasLocalExecutor) {
                            await mcpAppLifecycle.input(value.toolCallId, value.input as Record<string, unknown>)
                            mcpAppCalls.set(value.toolCallId, mcpAppLifecycle)
                          }

                          if (hasLocalExecutor && !isInvalidToolCall) {
                            const collectedCall: CollectedToolCall = {
                              toolCallId: value.toolCallId,
                              toolName: value.toolName,
                              input: persistedToolInput,
                              stepKey: (currentStepState ?? activeStepState)?.stepKey,
                              providerMetadata: value.providerMetadata as Record<string, unknown> | undefined,
                            }
                            pendingBatchToolCalls.push(collectedCall)
                            const definition = streamInput.tools[value.toolName]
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
                                    messages: currentMessages,
                                    externalAbort: input.abort,
                                  }),
                                )
                                speculated = true
                              }
                            }
                            if (!speculated) {
                              stepSawNonSpeculativeCall = true
                            }
                          } else if (!hasLocalExecutor && !observedRepeatedCallIDs.has(value.toolCallId)) {
                            observedRepeatedCallIDs.add(value.toolCallId)
                            const doomLoop = evaluateRepeatedToolCall(
                              toolLoop,
                              value.toolName,
                              persistedToolInput,
                              Date.now(),
                              (currentStepState ?? activeStepState)?.stepKey,
                              streamInput.tools[value.toolName] as object | undefined,
                              streamInput.user?.id ?? input.assistantMessage.parentID,
                            )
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
                          streamSettledToolCallIDs.add(value.toolCallId)
                          markToolExecutionStarted(run.attempt)
                          run.resume(toolPauseOwner(value.toolCallId))
                          const output = normalizeToolResult(value.output)
                          const control = await completeToolPart(
                            {
                              toolCallId: value.toolCallId,
                              input: value.input,
                              output: {
                                output: output.output,
                                title: output.title,
                                metadata: output.metadata,
                                ...(Array.isArray(output.attachments)
                                  ? { attachments: output.attachments as Message.FilePart[] }
                                  : {}),
                                ...(output.display !== undefined ? { display: output.display } : {}),
                                ...(output.sources !== undefined ? { sources: output.sources } : {}),
                              },
                            },
                            (partID) => trackCreatedPart(run.attempt, partID),
                          )
                          applyToolResultControl(control)
                          semanticChunkAccepted = true
                          break
                        }

                        case "tool-error": {
                          streamSettledToolCallIDs.add(value.toolCallId)
                          markToolExecutionStarted(run.attempt)
                          run.resume(toolPauseOwner(value.toolCallId))
                          const classification = invalidToolCalls.delete(value.toolCallId)
                            ? "tool-input-invalid"
                            : "tool-execution"
                          const toolErrorAccepted = await persistToolCallError({
                            toolCallId: value.toolCallId,
                            toolName: value.toolName,
                            input: value.input,
                            error: value.error,
                            classification,
                            signal: run.signal,
                          })
                          semanticChunkAccepted = toolErrorAccepted
                          break
                        }
                        case "error":
                          throw value.error

                        case "start-step": {
                          const prepared = preparedSteps.shift()
                          if (!prepared) throw new Error("Provider step started without its committed Session boundary")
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
                          input.assistantMessage.finish = value.finishReason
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
                            const hasPendingLocalTools = pendingBatchToolCalls.some(
                              (call) => !streamSettledToolCallIDs.has(call.toolCallId),
                            )
                            if (hasPendingLocalTools) {
                              // Non-streaming `step-finish` parts are immutable once written; defer
                              // persisting until Phase 2 finishes so any post-mutation snapshot hash
                              // is attached in one immutable write.
                              deferredStepFinish = {
                                reason: value.finishReason,
                                tokens: usage.tokens,
                                cost: usage.cost,
                                billing: usage.billing,
                              }
                            } else {
                              await Session.updatePartWithSignal(run.signal, {
                                id: allocateAttemptPartID(run.attempt),
                                reason: value.finishReason,
                                messageID: input.assistantMessage.id,
                                sessionID: input.assistantMessage.sessionID,
                                type: "step-finish",
                                tokens: usage.tokens,
                                cost: usage.cost,
                                billing: usage.billing,
                              })
                            }
                          }
                          await Session.updateMessage(input.assistantMessage)
                          if (activeStepState === currentStepState) {
                            activeStepState = undefined
                          }
                          currentStepState = undefined
                          // A compactor's input is the history it just replaced.
                          // Its usage cannot predict the next conversation step.
                          if (
                            input.assistantMessage.author !== "compaction" &&
                            await CompactionOverflow.isOverflow({
                              tokens: usage.tokens,
                              model: input.model,
                              sessionID: input.assistantMessage.sessionID,
                            })
                          ) {
                            needsCompaction = true
                          }
                          semanticChunkAccepted = true
                          break

                        case "text-start":
                          currentTextStreamID = value.id
                          currentText = {
                            id: allocateAttemptPartID(run.attempt),
                            messageID: input.assistantMessage.id,
                            sessionID: input.assistantMessage.sessionID,
                            type: "text",
                            text: "",
                            time: {
                              start: Date.now(),
                            },
                            metadata: value.providerMetadata,
                          }
                          await Session.updatePartWithSignal(run.signal, currentText)
                          semanticChunkAccepted = true
                          break

                        case "text-delta":
                          if (currentText && value.id === currentTextStreamID) {
                            currentText.text += value.text
                            stepTextBuffer += value.text
                            if (value.providerMetadata) currentText.metadata = value.providerMetadata
                            scheduleStreamedPartFlush(run.signal)
                            await Session.updatePartDeltaWithSignal(run.signal, {
                              sessionID: currentText.sessionID,
                              messageID: currentText.messageID,
                              partID: currentText.id,
                              partType: "text",
                              field: "text",
                              delta: value.text,
                              value: currentText.text,
                            })
                            semanticChunkAccepted = true
                          } else {
                            observation.reject("stream_mismatch")
                          }
                          break

                        case "text-end":
                          if (currentText && value.id === currentTextStreamID) {
                            await settleStreamedPartFlush()
                            currentText.text = currentText.text.trimEnd()
                            const textOutput = await Plugin.trigger(
                              "experimental.text.complete",
                              {
                                sessionID: input.sessionID,
                                messageID: input.assistantMessage.id,
                                partID: currentText.id,
                              },
                              { text: currentText.text },
                            )
                            currentText.text = textOutput.text
                            const time = currentText.time
                            if (!time) throw new Error(`Streaming text Part ${currentText.id} has no start time`)
                            currentText.time = {
                              ...time,
                              end: Date.now(),
                            }
                            if (value.providerMetadata) currentText.metadata = value.providerMetadata

                            await Session.updatePartWithSignal(run.signal, currentText)
                            stepTextParts.push({
                              text: currentText.text,
                              ...(currentText.metadata ? { providerMetadata: currentText.metadata } : {}),
                            })
                            semanticChunkAccepted = true
                            currentText = undefined
                            currentTextStreamID = undefined
                          } else {
                            observation.reject("stream_mismatch")
                          }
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
                          const persisted = await persistMessageSources({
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
                  await settleStreamedPartFlush()
                  if (Object.keys(reasoningMap).length > 0) {
                    await settleReasoningFlush(true, run.signal)
                    for (const [reasoningID, part] of Object.entries(reasoningMap)) {
                      part.text = part.text.trimEnd()
                      part.time = { ...part.time, end: Date.now() }
                      await Session.updatePartWithSignal(run.signal, part)
                      stepReasoningParts.push({
                        text: part.text,
                        ...(part.metadata ? { providerMetadata: part.metadata } : {}),
                      })
                      delete reasoningMap[reasoningID]
                    }
                  }
                  if (currentText && pendingBatchToolCalls.length > 0) {
                    const time = currentText.time
                    if (!time) throw new Error(`Streaming text Part ${currentText.id} has no start time`)
                    currentText.text = currentText.text.trimEnd()
                    currentText.time = { ...time, end: Date.now() }
                    await Session.updatePartWithSignal(run.signal, currentText)
                    stepTextParts.push({
                      text: currentText.text,
                      ...(currentText.metadata ? { providerMetadata: currentText.metadata } : {}),
                    })
                    currentText = undefined
                    currentTextStreamID = undefined
                  }
                },
                (event: LLMActivityEvent) => {
                  recordProviderActivityEvent(input.assistantMessage.id, event)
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
                        next: event.ts + event.backoffMs,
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
                  beforeRetry: async ({ event, error }) => cleanupAttemptBeforeRetry(event, error),
                  // The Session owns its own activity registry; the retry layer
                  // only reports the monitor it built.
                  publishActivityMonitor: (monitor) => SessionStatus.registerActivityMonitor(input.sessionID, monitor),
                },
              )

              if (requestDeferred) {
                abortSpeculativeExecutions()
                break
              }

              // Phase 2: Stream-then-Execute Harness ToolPipeline (zero open LLM stream; reuses any Phase-1 read-only prefetches).
              const batchCalls = pendingBatchToolCalls.filter((call) => !streamSettledToolCallIDs.has(call.toolCallId))
              if (batchCalls.length === 0) {
                abortSpeculativeExecutions()
                break
              }

              let stepPreSnapshot: string | undefined
              let stepSnapshotTracked = false
              let stepSnapshotPromise: Promise<string | undefined> | undefined
              const ensureBatchSnapshotBeforeMutation = (signal: AbortSignal): Promise<string | undefined> => {
                if (stepSnapshotTracked) return Promise.resolve(stepPreSnapshot)
                if (!stepSnapshotPromise) {
                  stepSnapshotPromise = (async () => {
                    signal.throwIfAborted()
                    const tracked = await Snapshot.track()
                    signal.throwIfAborted()
                    stepPreSnapshot = tracked
                    stepSnapshotTracked = true
                    if (tracked) snapshot = tracked
                    return tracked
                  })()
                }
                return stepSnapshotPromise
              }

              const batchMonitor = createToolExecutionBatchMonitor({
                idleMs: activity.session_tool_idle_ms,
                signal: input.abort,
                label: "session-tool",
                publishActivityMonitor: (monitor) => SessionStatus.registerActivityMonitor(input.sessionID, monitor),
              })
              activeBatchMonitor = batchMonitor
              const completions = new Map<CollectedToolCall, NonNullable<RepeatedToolCallDecision["recordCompletion"]>>()
              const failures = new Map<CollectedToolCall, NonNullable<RepeatedToolCallDecision["recordFailure"]>>()
              const settlements = new Map<CollectedToolCall, NonNullable<RepeatedToolCallDecision["recordSettlementTime"]>>()
              const guardDecisions = new Map<CollectedToolCall, RepeatedToolCallDecision>()
              let calendarRecordedThisStep = false
              let skillCatalogRecordedThisStep = false
              let batchResult: Awaited<ReturnType<typeof executeCollectedToolCalls>>
              try {
                batchResult = await executeCollectedToolCalls({
                  calls: batchCalls,
                  tools: streamInput.tools,
                  messages: currentMessages,
                  monitor: batchMonitor,
                  externalAbort: input.abort,
                  speculativeExecutions: speculativeStepExecutions,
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
                    if (doomLoop.recordCompletion) completions.set(call, doomLoop.recordCompletion)
                    if (doomLoop.recordFailure) failures.set(call, doomLoop.recordFailure)
                    if (doomLoop.recordSettlementTime) settlements.set(call, doomLoop.recordSettlementTime)
                    const mayMutate =
                      mcpAppToolLifecycles.has(call.toolName) || !isWorkspaceReadOnlyBuiltin(call.toolName, call.input)
                    if (mayMutate) {
                      await ensureBatchSnapshotBeforeMutation(batchMonitor.signal)
                    }
                  },
                  onCompleted: async (call, rawOutput) => {
                    const output = normalizeToolResult(rawOutput)
                    // The unchanged-result reminder is part of the persisted Tool result,
                    // so the UI, later steps and compaction all read the same text.
                    const advisory = completions.get(call)?.(output)
                    const guardDecision = guardDecisions.get(call)
                    if (advisory) {
                      log.warn("repeated identical tool call advisory", {
                        sessionID: input.sessionID,
                        tool: call.toolName,
                        toolCallId: call.toolCallId,
                      })
                    }
                    let persistedOutput = advisory ? withSystemReminder(output.output, advisory) : output.output
                    let persistedMetadata = output.metadata
                    if (advisory && guardDecision) {
                      const guardTelemetry: RepeatCallGuardTelemetry = {
                        action: "advisory",
                        count: guardDecision.count,
                        cycle_length: guardDecision.cycleLength,
                      }
                      persistedMetadata = {
                        ...persistedMetadata,
                        [REPEAT_CALL_GUARD_METADATA_KEY]: guardTelemetry,
                      }
                    }
                    // If a long-running tool crossed midnight without a new user message,
                    // persist the date update once on this settled ToolPart so UI, later
                    // steps, and compaction share one append-only record.
                    let recordedCalendar = false
                    if (!calendarRecordedThisStep) {
                      const calendarUpdate = SessionRuntimeContext.pendingCalendarUpdate(input.sessionID)
                      if (calendarUpdate) {
                        calendarRecordedThisStep = true
                        recordedCalendar = true
                        persistedOutput = persistedOutput
                          ? `${persistedOutput}\n\n${calendarUpdate.text}`
                          : calendarUpdate.text
                        persistedMetadata = SessionRuntimeContext.attachToolMetadata(
                          persistedMetadata,
                          calendarUpdate.metadata,
                        )
                      }
                    }
                    let recordedSkillCatalog = false
                    if (!skillCatalogRecordedThisStep && input.resolvePendingSkillCatalogUpdate) {
                      const skillUpdate = await input.resolvePendingSkillCatalogUpdate()
                      if (skillUpdate) {
                        skillCatalogRecordedThisStep = true
                        recordedSkillCatalog = true
                        persistedOutput = persistedOutput
                          ? `${persistedOutput}\n\n${skillUpdate.text}`
                          : skillUpdate.text
                        persistedMetadata = SessionRuntimeContext.attachToolMetadata(
                          persistedMetadata,
                          skillUpdate.metadata,
                        )
                      }
                    }
                    const control = await completeToolPart(
                      {
                        toolCallId: call.toolCallId,
                        input: call.input,
                        output: {
                          output: persistedOutput,
                          title: output.title,
                          metadata: persistedMetadata,
                          ...(Array.isArray(output.attachments)
                            ? { attachments: output.attachments as Message.FilePart[] }
                            : {}),
                          ...(output.display !== undefined ? { display: output.display } : {}),
                          ...(output.sources !== undefined ? { sources: output.sources } : {}),
                        },
                      },
                      (partID) => trackCreatedPart(lastAttemptNumber, partID),
                    )
                    applyToolResultControl(control)
                    if (!advisory && !recordedCalendar && !recordedSkillCatalog) return undefined
                    return rawOutput && typeof rawOutput === "object"
                      ? { ...(rawOutput as Record<string, unknown>), output: persistedOutput }
                      : persistedOutput
                  },
                  onError: async (call, error) => {
                    const failureRecorder = failures.get(call)
                    const guardDecision = guardDecisions.get(call)
                    let advisory: string | undefined
                    if (failureRecorder) {
                      advisory = failureRecorder(error)
                      if (advisory) {
                        log.warn("repeated identical tool call error advisory", {
                          sessionID: input.sessionID,
                          tool: call.toolName,
                          toolCallId: call.toolCallId,
                        })
                      }
                    } else {
                      settlements.get(call)?.()
                    }
                    let errorMetadata: Record<string, unknown> | undefined
                    if (guardDecision) {
                      if (error instanceof RepeatedToolCallSoftWarningError) {
                        errorMetadata = {
                          [REPEAT_CALL_GUARD_METADATA_KEY]: {
                            action: "soft_warn",
                            count: guardDecision.count,
                            cycle_length: guardDecision.cycleLength,
                            same_step_count: guardDecision.sameStepCount,
                          } satisfies RepeatCallGuardTelemetry,
                        }
                      } else if (error instanceof RepeatedToolCallHardBreakerError) {
                        errorMetadata = {
                          [REPEAT_CALL_GUARD_METADATA_KEY]: {
                            action: "hard_break",
                            count: guardDecision.count,
                            cycle_length: guardDecision.cycleLength,
                            same_step_count: guardDecision.sameStepCount,
                          } satisfies RepeatCallGuardTelemetry,
                        }
                      } else if (advisory) {
                        errorMetadata = {
                          [REPEAT_CALL_GUARD_METADATA_KEY]: {
                            action: "advisory",
                            count: guardDecision.count,
                            cycle_length: guardDecision.cycleLength,
                          } satisfies RepeatCallGuardTelemetry,
                        }
                      }
                    }
                    await persistToolCallError({
                      toolCallId: call.toolCallId,
                      toolName: call.toolName,
                      input: call.input,
                      error,
                      classification: "tool-execution",
                      ...(advisory ? { reminder: advisory } : {}),
                      ...(errorMetadata ? { metadata: errorMetadata } : {}),
                    })
                    const fatal = error instanceof Error && error.name === "McpCatalogBindingStaleError"
                    if (!advisory) return fatal ? { fatal } : undefined
                    const persistedError = new Error(
                      withSystemReminder(error instanceof Error ? error.message : String(error), advisory),
                    )
                    if (error instanceof Error) persistedError.name = error.name
                    return { fatal, error: persistedError }
                  },
                })
              } finally {
                if (activeBatchMonitor === batchMonitor) activeBatchMonitor = undefined
                batchMonitor.dispose()
              }

              if (batchResult.fatalError !== undefined) {
                throw batchResult.fatalError
              }

              const finishSnapshot = stepPreSnapshot ? await Snapshot.track() : undefined
              if (deferredStepFinish) {
                await Session.updatePart({
                  id: Identifier.ascending("part"),
                  reason: deferredStepFinish.reason,
                  ...(finishSnapshot ? { snapshot: finishSnapshot } : {}),
                  messageID: input.assistantMessage.id,
                  sessionID: input.assistantMessage.sessionID,
                  type: "step-finish",
                  tokens: deferredStepFinish.tokens,
                  cost: deferredStepFinish.cost,
                  billing: deferredStepFinish.billing,
                })
                deferredStepFinish = undefined
              }

              if (stepPreSnapshot) {
                const patch = await Snapshot.patch(stepPreSnapshot)
                Snapshot.assertPatchEvidenceIntegrity(patch)
                if (patch.files.length) {
                  await Session.updatePart({
                    id: Identifier.ascending("part"),
                    messageID: input.assistantMessage.id,
                    sessionID: input.sessionID,
                    type: "patch",
                    hash: patch.hash,
                    files: patch.files,
                  })
                  await SessionSummary.summarize({
                    sessionID: input.sessionID,
                    messageID: input.assistantMessage.parentID,
                  })
                }
                snapshot = undefined
              }

              inlineStepIndex += 1
              if (needsCompaction || parkAfterToolResult || coordinationHandoff) break
              if (await isStopConditionMet(streamInput.stopWhen, inlineStepIndex)) break

              const followUp = await buildFollowUpToolStepMessages({
                reasoning: stepReasoningParts,
                textParts: stepTextParts,
                text: stepTextBuffer.trimEnd() || undefined,
                calls: batchCalls,
                outcomes: batchResult.outcomes,
                tools: streamInput.tools,
              })
              currentMessages = [...currentMessages, ...followUp]
            }
          } catch (e: any) {
            abortSpeculativeExecutions()
            // withLLMActivity rethrows LLMActivityError only after exhausting
            // its retry budget or hitting a non-retryable class (or as
            // LLMActivityAbortedError on external_abort). The processor sees
            // the underlying cause shape; map to Message.fromError / handle
            // ContextOverflowError as a special-case compaction trigger;
            // anything else terminates the processor turn with the error
            // attached to the assistant message.
            let original = e instanceof LLMActivityError ? (e.cause ?? e) : e
            try {
              await settleStreamedPartFlush()
            } catch (flushError) {
              original = new AggregateError([original, flushError], "Provider and streamed Part publication failed")
            }
            await Promise.allSettled(
              [...mcpAppCalls].map(([toolCallID, lifecycle]) =>
                lifecycle.cancel(
                  toolCallID,
                  (toolcalls[toolCallID]?.state.input ?? {}) as Record<string, unknown>,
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
              failureOccurrence = failureOccurrenceAnchor({
                sessionID: input.sessionID,
                assistantMessageID: input.assistantMessage.id,
                error,
              })
              input.assistantMessage.error = error
              input.assistantMessage.failureOccurrence = failureOccurrence
              input.assistantMessage.finish = "error"
              const convergenceError = await convergeOpenToolParts(
                toolFailureCauseFromMessageError({
                  error,
                  occurrence: failureOccurrence,
                  originSite: "session.processor.catch",
                  classification: "llm-activity",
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
          if (requestDeferred && !input.assistantMessage.error && !failureOccurrence) return "deferred"
          if (currentText) {
            const time = currentText.time
            if (!time) throw new Error(`Streaming text Part ${currentText.id} has no start time`)
            await Session.updatePart({
              ...currentText,
              time: { ...time, end: Date.now() },
            })
            currentText = undefined
            currentTextStreamID = undefined
          }
          await closeOpenReasoningParts()
          if (snapshot) {
            try {
              const patch = await Snapshot.patch(snapshot)
              Snapshot.assertPatchEvidenceIntegrity(patch)
              if (patch.files.length) {
                await Session.updatePart({
                  id: Identifier.ascending("part"),
                  messageID: input.assistantMessage.id,
                  sessionID: input.sessionID,
                  type: "patch",
                  hash: patch.hash,
                  files: patch.files,
                })
              }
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
                input.assistantMessage.error = patchError
                failureOccurrence = failureOccurrenceAnchor({
                  sessionID: input.sessionID,
                  assistantMessageID: input.assistantMessage.id,
                  error: patchError,
                })
                input.assistantMessage.failureOccurrence = failureOccurrence
                input.assistantMessage.finish = "error"
              }
            }
            snapshot = undefined
          }
          // `tool-input-start` / `tool-input-delta` are draft stream material.
          // Only `tool-call` crosses validation and execution. A provider may
          // abandon one draft call id and later complete another inside the
          // same stream, so converge never-executed drafts before enforcing
          // the strict running-tool invariant below.
          if (!convergenceFailure) {
            await discardPendingToolInputDrafts("Provider stream ended before validated tool input")
            const lostParts = await openToolParts()
            if (lostParts.length > 0) {
              const error = new ProcessorLostPartsError(lostParts.map((part) => part.id))
              await failOpenToolParts(
                toolFailureCauseFromUnknown({
                  error,
                  originSite: "session.processor.lost-open-tool-parts",
                  classification: "processor-contract",
                  kind: "lost-open-tool-parts",
                  data: {
                    partIDs: lostParts.map((part) => part.id),
                  },
                }),
              )
              throw error
            }
          }
          input.assistantMessage.finish ??= "stop"
          const continuationIsSafe =
            !failureOccurrence &&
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
            await input.beforeAssistantCompletion?.(input.assistantMessage)
            input.assistantMessage.time.completed = Date.now()
            await Session.updateMessage(input.assistantMessage)
          }
          if (failureOccurrence && input.assistantMessage.error) {
            await Bus.publish(Session.Event.Error, {
              sessionID: input.assistantMessage.sessionID,
              orderKey: sessionLifecycleOrderKey(input.assistantMessage.sessionID),
              error: input.assistantMessage.error,
              failureOccurrence,
              ...(convergenceFailure ? { convergenceFailure } : {}),
              ...(observationFailures.length > 0 ? { observationFailures } : {}),
            })
          } else if (!retainAssistantForNextProviderStep && input.assistantMessage.error) {
            await Bus.publish(Session.Event.Error, {
              sessionID: input.assistantMessage.sessionID,
              orderKey: sessionLifecycleOrderKey(input.assistantMessage.sessionID),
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
