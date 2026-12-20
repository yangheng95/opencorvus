import { safeStringify } from "@/util/log-safety"
import { type ToolFailureCause } from "./tool-failure-cause"
import type { normalizeToolResult } from "./tool-result-normalization"
import { canonicalWireSha256, sha256Text } from "@/util/canonical-digest"
import { MCP_TOOL_RESULT_METADATA_FIELD, mcpToolResultMetadata } from "@opencorvus-ai/transport-protocol"
import { REPEAT_CALL_GUARD_METADATA_KEY, type RepeatCallGuardTelemetry } from "./event-log"
import { toolRepeatCallPolicyOf } from "@/tool/execution-mode"

export const DOOM_LOOP_THRESHOLD = 3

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
export const REPEATED_CALL_SOFT_THRESHOLD = 3

/**
 * Hard circuit-breaker ceiling (Tier 2) across assistant steps/turns.
 *
 * If the model ignores the recoverable soft warnings and continues repeating
 * past this ceiling (`count > REPEATED_CALL_ACROSS_TURNS_THRESHOLD`), the
 * runaway assistant turn is halted with a hard error after settling the
 * Tool part cleanly.
 */
export const REPEATED_CALL_ACROSS_TURNS_THRESHOLD = 6

/**
 * Longest repeating call cycle detected across turns (e.g. 2 catches an
 * A-B-A-B alternating loop, 3 catches A-B-C-A-B-C). Bounded so memory and
 * work per Tool call stay constant while matching real stuck loops.
 */
export const REPEATED_CALL_MAX_CYCLE_LENGTH = 4

const REPEATED_CALL_HISTORY_FLOOR = 64

/**
 * A run ends when this long passes without another Tool call arriving. The
 * history has to survive assistant-message completion — in the observed loop
 * every iteration was its own completed message — so elapsed time, not
 * message boundaries, is what separates a live loop from the same Tool
 * legitimately being called again much later in a long session.
 */
export const REPEATED_CALL_RUN_IDLE_MS = 120_000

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
  recordFailure?: (diagnostic: { name: string; message: string; data?: unknown }, settledAt?: number) => string | undefined
}

export class RepeatedToolCallSoftWarningError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RepeatedToolCallSoftWarningError"
  }
}

export class RepeatedToolCallHardBreakerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RepeatedToolCallHardBreakerError"
  }
}

type CallRecord = {
  signature: string
  at: number
  stepKey?: string
  inputMessageID?: string
  resultKey?: string | null
}

/** Owned by one active loop, shared across its streamed processor steps. */
export type ToolLoopState = {
  readonly sessionID: string
  readonly calls: CallRecord[]
  continuation?: { userMessageID: string; count: number }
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
      // An explicitly incomparable observation ends this run. Pending calls
      // still participate in same-batch duplicate detection.
      if (current.resultKey === null || earlier.resultKey === null) break
      if (current.resultKey !== undefined && earlier.resultKey !== undefined && current.resultKey !== earlier.resultKey) break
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
  hardThreshold = REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
): RepeatedToolCallObservation & { sameStepCount: number; record: CallRecord; previousCycleRecord?: CallRecord } {
  const signature = computeRepeatCallSignature(inputMessageID, toolName, input, progressKey)
  const entries = run.calls
  const lastEntry = entries.at(-1)
  const sameActiveUserTurn = inputMessageID !== undefined && lastEntry?.inputMessageID === inputMessageID
  if (lastEntry && !sameActiveUserTurn && now - lastEntry.at > REPEATED_CALL_RUN_IDLE_MS) {
    entries.length = 0
  }
  const record: CallRecord = { signature, at: now, stepKey, inputMessageID }
  entries.push(record)
  // Include the complete cycle that crosses this tool's hard threshold.
  const limit = Math.max(REPEATED_CALL_HISTORY_FLOOR, REPEATED_CALL_MAX_CYCLE_LENGTH * (hardThreshold + 1))
  if (entries.length > limit) entries.splice(0, entries.length - limit)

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

export function wouldSkipOrBreakRepeatCall(
  run: ToolLoopState,
  toolName: string,
  input: unknown,
  tool?: object,
  inputMessageID?: string,
  now = Date.now(),
): boolean {
  const entries = run.calls
  if (entries.length === 0) return false
  const lastEntry = entries.at(-1)!
  const sameActiveUserTurn = inputMessageID !== undefined && lastEntry.inputMessageID === inputMessageID
  if (!sameActiveUserTurn && now - lastEntry.at > REPEATED_CALL_RUN_IDLE_MS) return false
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

export function observeRepeatedToolCallDetail(
  run: ToolLoopState,
  toolName: string,
  input: unknown,
  now = Date.now(),
): RepeatedToolCallObservation {
  const { count, cycleLength } = observeRepeatedToolCallRecord(run, toolName, input, now)
  return { count, cycleLength }
}

export function observeRepeatedToolCall(run: ToolLoopState, toolName: string, input: unknown, now = Date.now()): number {
  return observeRepeatedToolCallDetail(run, toolName, input, now).count
}

export function repeatedCallThreshold(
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
export function withSystemReminder(text: string, reminder: string): string {
  const block = `<system-reminder>\n${reminder}\n</system-reminder>`
  return text ? `${text}\n\n${block}` : block
}

function resultOutcomeStatusTag({ metadata }: ReturnType<typeof normalizeToolResult>): string {
  const failed = metadata.is_error === true ||
    (MCP_TOOL_RESULT_METADATA_FIELD in metadata && mcpToolResultMetadata(metadata)?.is_error === true)
  const exit = typeof metadata.exit === "number" ? metadata.exit : ""
  return `${failed ? "error" : "ok"}:${exit}`
}

export function repeatMetadata(decision: RepeatedToolCallDecision, action: RepeatCallGuardTelemetry["action"]) {
  return {
    [REPEAT_CALL_GUARD_METADATA_KEY]: {
      action,
      count: decision.count,
      cycle_length: decision.cycleLength,
      ...(action === "advisory" ? {} : { same_step_count: decision.sameStepCount }),
    } satisfies RepeatCallGuardTelemetry,
  }
}

export function repeatFailure(decision: RepeatedToolCallDecision | undefined, error: unknown, cause: ToolFailureCause) {
  if (!decision) return {}
  if (error instanceof RepeatedToolCallSoftWarningError) return { metadata: repeatMetadata(decision, "soft_warn") }
  if (error instanceof RepeatedToolCallHardBreakerError) return { metadata: repeatMetadata(decision, "hard_break") }
  // Compare the diagnostic, not the identity assigned to this attempt.
  const { toolCallId: _call, toolName: _tool, ...data } = cause.data ?? {}
  const reminder = decision.recordFailure?.({ name: cause.name, message: cause.message, data })
  return reminder ? { reminder, metadata: repeatMetadata(decision, "advisory") } : {}
}

export function evaluateRepeatedToolCall(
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
    hardThreshold,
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
    if (!advisoryMessage || record.resultKey === null) return undefined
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
      if (allowDefaultOutputDiff) {
        const text = comparisonOutput
          ? comparisonOutput(result)
          : `${resultOutcomeStatusTag(result)}\n${result.output}`
        // The same success text can deliver a new image or a reordered set of files.
        // Compare the ordered payloads, excluding per-delivery Part and Message IDs.
        if (text === undefined) record.resultKey = null
        else if (Array.isArray(result.attachments) && result.attachments.length) {
          const files = result.attachments.map(file => [file?.url, file?.mime, file?.filename, file?.presentation])
          record.resultKey = canonicalWireSha256("repeat-call-output-with-files", [text, files])
        } else record.resultKey = sha256Text("repeat-call-output", text)
      }
      return resolveAdvisoryIfUnchanged()
    },
    recordFailure: ({ name, message, data }, settledAt = Date.now()) => {
      record.at = Math.max(record.at, settledAt)
      if (allowDefaultOutputDiff) {
        record.resultKey = sha256Text("repeat-call-error", safeStringify([name, message, data]))
      }
      return resolveAdvisoryIfUnchanged()
    },
    count,
    cycleLength,
    sameStepCount,
    softThreshold,
    hardThreshold,
    liveProcessPoll,
  }
}

export const MAX_MID_STREAM_TOOL_CONTINUATIONS = 3

export function consumeMidStreamToolContinuation(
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
