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

const defaultToolCallRepair = createToolCallRepair(Log.create({ service: "llm-repair" }))
const llmApiLog = Log.create({ service: "llm-api" })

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
    /** Project/Session/Agent/Activity that owns this Provider call, so the usage ledger can be grouped by
     *  project and worker and linked directly to its physical attempt even after physical session deletion. */
    usageAttribution?: { projectID?: string; sessionID?: string; agentID?: string; providerActivityID?: string }
    onUsageRecorded?: Parameters<typeof import("@/usage").UsageLedger.record>[0]["onRecorded"]
    reservationForStep?: (step: number) => string | undefined
  },
) {
  const {
    usagePurpose = "other",
    usageAttribution,
    onUsageRecorded,
    reservationForStep,
    abortSignal,
    onError: callerOnError,
    onStepEnd: callerOnStepEnd,
    repairToolCall = defaultToolCallRepair,
    ...rest
  } = input
  type StreamTextInput = Parameters<typeof streamTextBase<TOOLS, Record<string, unknown>, STRUCTURED_OUTPUT>>[0]
  const trackedModel = ProviderLLM.model(rest.model)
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
          // Do not record a synthetic 0-token unknown usage row when the step
          // terminated on a stream/parse error or abort without delivering usage;
          // provider_unmeasured_attempt is the single source of truth for failed/aborted attempts.
          const isUnmeasuredErrorOrAbort =
            normalized.tokens.total === 0 &&
            !normalized.billing &&
            (event.finishReason === "error" || abortSignal.aborted)
          if (!isUnmeasuredErrorOrAbort) {
            UsageLedger.record({
              providerID: trackedModel.providerID,
              modelID: trackedModel.id,
              purpose: usagePurpose,
              tokens: normalized.tokens,
              costUSD: normalized.cost,
              billing: normalized.billing,
              projectID: usageAttribution?.projectID,
              sessionID: usageAttribution?.sessionID,
              agentID: usageAttribution?.agentID,
              providerActivityID: usageAttribution?.providerActivityID,
              stepOrdinal: event.stepNumber,
              onRecorded: onUsageRecorded,
              callID: reservationForStep?.(event.stepNumber),
            })
          }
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
  const onError: typeof callerOnError =
    callerOnError ??
    (({ error }: { error: unknown }) => {
      llmApiLog.debug("streamText provider error delivered to consumer", {
        error: error instanceof Error ? error.message : String(error),
      })
    })
  const result = streamTextBase({
    ...rest,
    abortSignal,
    // Omit streamRetries. Even zero enables SDK callback-directed retries with onError.
    maxRetries: 0,
    onError,
    onStepEnd,
    repairToolCall,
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
