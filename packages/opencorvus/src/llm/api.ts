import {
  streamText as streamTextBase,
  Output,
  type StreamTextOnChunkCallback,
  type StreamTextOnErrorCallback,
  type StreamTextOnEndCallback,
  type GenerateTextOnStepEndCallback,
  type StepResult,
  type ToolSet,
} from "ai"

import { Env } from "@/env"
import { abortableIterable } from "@/util/stream-activity"
import { createToolCallRepair } from "@/llm/repair-hint"
import { Log } from "@/util/log"
import { ProviderLLM } from "@/provider/llm"
import type { UsagePurpose } from "@/usage/usage.sql"

// Single source for tool-call repair across every production streamText
// caller that registers tools (rule 8). Installing it here makes per-call
// omission structurally impossible for src/.
// Out of scope on purpose: one-off diagnostic scripts under
// script/cache-probe/ (e.g. trace-aisdk-wire.ts) deliberately import the
// raw SDK because their job is to observe UNWRAPPED wire behaviour;
// wrapping them would defeat the probe.
const repairLog = Log.create({ service: "llm-repair" })

type StreamTextOnAbortCallback<TOOLS extends ToolSet> = (event: {
  readonly steps: StepResult<TOOLS>[]
}) => PromiseLike<void> | void

export type TextHooks<TOOLS extends ToolSet = ToolSet> = {
  onAbort?: StreamTextOnAbortCallback<TOOLS>
  onChunk?: StreamTextOnChunkCallback<TOOLS>
  onError?: StreamTextOnErrorCallback
  onEnd?: StreamTextOnEndCallback<TOOLS>
  onStepEnd?: GenerateTextOnStepEndCallback<TOOLS>
}

const DEFAULT_TIMEOUT_MS = 5_000

function timeoutMs(value?: number | false) {
  if (value === false) return undefined
  if (typeof value === "number" && value > 0) return value
  const env = Number.parseInt(Env.get("OPENCORVUS_LLM_TIMEOUT_MS") ?? "", 10)
  return Number.isFinite(env) && env > 0 ? env : DEFAULT_TIMEOUT_MS
}

function retries(value?: number) {
  // Retries are now owned by withLLMActivity (packages/opencorvus/src/llm/activity.ts).
  // The AI SDK's `maxRetries` is set to 0 here so the SDK does NOT also retry —
  // double-retry was the cause of confused terminal events / mismatched
  // attempt counters / quota exhaustion noise across the layered retry stack
  // (see LLM activity redesign contract). The `value`
  // parameter is preserved on the input type for forward-compat but is
  // intentionally ignored — callers that want retries should configure
  // their LLMActivityPolicy.maxRetries instead.
  void value
  return 0
}

function signal(signal?: AbortSignal, timeout?: number | false) {
  const ms = timeoutMs(timeout)
  if (!ms) return signal
  const next = AbortSignal.timeout(ms)
  if (!signal) return next
  return AbortSignal.any([signal, next])
}

export function streamText<
  TOOLS extends ToolSet = ToolSet,
  STRUCTURED_OUTPUT extends Output.Output = Output.Output<string, string, never>,
>(
  input: Parameters<typeof streamTextBase<TOOLS, Record<string, unknown>, STRUCTURED_OUTPUT>>[0] & {
    timeoutMs?: number | false
    retries?: number
    usagePurpose?: UsagePurpose
    /** Session/Agent that owns this Provider call, so the usage ledger can be grouped by
     *  worker instead of re-derived from transcript timestamps. */
    usageAttribution?: { sessionID?: string; agentID?: string }
    onUsageRecorded?: (usageID: string) => void
  },
) {
  const {
    timeoutMs: timeout,
    retries: count,
    usagePurpose = "other",
    usageAttribution,
    onUsageRecorded,
    abortSignal,
    onStepEnd: callerOnStepEnd,
    ...rest
  } = input
  const composed = signal(abortSignal, timeout)
  type StreamTextInput = Parameters<typeof streamTextBase<TOOLS, Record<string, unknown>, STRUCTURED_OUTPUT>>[0]
  type StreamTextInputWithRepair = StreamTextInput & {
    repairToolCall?: ReturnType<typeof createToolCallRepair>
  }
  const restInput = rest as StreamTextInputWithRepair
  const repairToolCall =
    restInput.repairToolCall ??
    createToolCallRepair((restInput.tools ?? {}) as Parameters<typeof createToolCallRepair>[0], repairLog)
  const trackedModel = ProviderLLM.model(restInput.model)
  const onStepEnd: GenerateTextOnStepEndCallback<TOOLS> | undefined = trackedModel
    ? async (event) => {
        const failures: unknown[] = []
        try {
          await callerOnStepEnd?.(event)
        } catch (error) {
          failures.push(error)
        }
        try {
          const [{ Session }, { UsageLedger }] = await Promise.all([import("@/session"), import("@/usage")])
          const normalized = Session.getUsage({
            model: trackedModel,
            usage: event.usage,
            metadata: event.providerMetadata,
          })
          UsageLedger.record({
            providerID: trackedModel.providerID,
            modelID: trackedModel.id,
            purpose: usagePurpose,
            tokens: normalized.tokens,
            costUSD: normalized.cost,
            billing: normalized.billing,
            sessionID: usageAttribution?.sessionID,
            agentID: usageAttribution?.agentID,
            onRecorded: onUsageRecorded,
          })
        } catch (error) {
          failures.push(error)
        }
        if (failures.length === 1) throw failures[0]
        if (failures.length > 1) {
          throw new AggregateError(failures, "Provider usage persistence and caller step callback both failed", {
            cause: failures[0],
          })
        }
      }
    : callerOnStepEnd
  const result = streamTextBase({
    ...restInput,
    abortSignal: composed,
    maxRetries: retries(count),
    onStepEnd,
    // Caller-supplied repair wins (none currently); otherwise the single
    // wrapper-level repair covers this call. `tools` is read off the same
    // input so name-normalization keeps working.
    repairToolCall: repairToolCall,
  } as StreamTextInput)
  // The AI SDK's stream/textStream/fullStream are AsyncIterableStreams whose
  // backing reader.read() can park indefinitely on a stalled upstream
  // socket; the abortSignal closes the connection but does not reject the
  // pending read. Wrap each iterable so consumers' for-await loops throw
  // an AbortError as soon as `composed` flips, no matter what the SDK /
  // Bun fetch reader does internally. Other properties and getters (text,
  // steps, usage, finishReason, output, response, consumeStream, …) MUST
  // evaluate against `target` (never `receiver`), otherwise AI SDK internal
  // getters invoke `this.stream.getReader()` on our AsyncGenerator wrapper.
  if (!composed) return result
  return new Proxy(result, {
    get(target, prop) {
      if (prop === "stream") return abortableIterable(target.stream, composed)
      if (prop === "textStream") return abortableIterable(target.textStream, composed)
      if (prop === "fullStream") return abortableIterable(target.fullStream, composed)
      const value = Reflect.get(target, prop, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}
