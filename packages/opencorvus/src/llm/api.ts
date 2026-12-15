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

export function streamText<
  TOOLS extends ToolSet = ToolSet,
  STRUCTURED_OUTPUT extends Output.Output = Output.Output<string, string, never>,
>(
  input: Parameters<typeof streamTextBase<TOOLS, Record<string, unknown>, STRUCTURED_OUTPUT>>[0] & {
    // The activity or probe owns the deadline and every physical retry.
    abortSignal: AbortSignal
    timeout?: never
    maxRetries?: never
    streamRetries?: never
    usagePurpose?: UsagePurpose
    /** Session/Agent that owns this Provider call, so the usage ledger can be grouped by
     *  worker instead of re-derived from transcript timestamps. */
    usageAttribution?: { sessionID?: string; agentID?: string }
    onUsageRecorded?: (usageID: string) => void
  },
) {
  const {
    usagePurpose = "other",
    usageAttribution,
    onUsageRecorded,
    abortSignal,
    onStepEnd: callerOnStepEnd,
    ...rest
  } = input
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
    abortSignal,
    // Omit streamRetries. Even zero enables SDK callback-directed retries with onError.
    maxRetries: 0,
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
  // the caller's abort reason as soon as the signal fires, no matter what the SDK /
  // Bun fetch reader does internally. Other properties and getters (text,
  // steps, usage, finishReason, output, response, consumeStream, …) MUST
  // evaluate against `target` (never `receiver`), otherwise AI SDK internal
  // getters invoke `this.stream.getReader()` on our AsyncGenerator wrapper.
  return new Proxy(result, {
    get(target, prop) {
      if (prop === "stream") return abortableIterable(target.stream, abortSignal)
      if (prop === "textStream") return abortableIterable(target.textStream, abortSignal)
      if (prop === "fullStream") return abortableIterable(target.fullStream, abortSignal)
      const value = Reflect.get(target, prop, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}
