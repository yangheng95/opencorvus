import { Decimal } from "decimal.js"
import z from "zod"
import { type LanguageModelUsage, type ProviderMetadata } from "ai"
import { fn } from "@opencorvus-ai/util/fn"
import type { Provider } from "@/provider/provider"
import { isResponses } from "@/provider/protocol-resolver"
import { iife } from "@/util/iife"
import type { Message } from "./message"

// The assistant contract can only certify a uniform status. Mixed or
// unmeasured steps have no single status. Step-finish rows retain the detail.
export function aggregateBilling(
  previous: Pick<Message.Assistant, "billing" | "tokens" | "finish">,
  step: Message.StepFinishPart["billing"],
): Message.Assistant["billing"] {
  if (!previous.billing && !previous.finish && !previous.tokens.total) return step
  return previous.billing?.status === step?.status ? step : undefined
}

export const getUsage = fn(
  z.object({
    model: z.custom<Provider.Model>(),
    usage: z.custom<LanguageModelUsage>(),
    metadata: z.custom<ProviderMetadata>().optional(),
  }),
  (input) => {
    const safeInt = (value: number | null | undefined) => {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return 0
      return value
    }
    const safeFinite = (value: number | null | undefined) => {
      if (!Number.isFinite(value) || Number(value) < 0) return 0
      return Number(value)
    }
    const record = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
    const validIntCount = (value: unknown): value is number =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    const validOptionalCount = (value: unknown) => value === undefined || value === null || validIntCount(value)
    const rawUsage = record((input.usage as { raw?: unknown }).raw)
    const rawPromptDetails = record(rawUsage?.prompt_tokens_details)
    const rawCompletionDetails = record(rawUsage?.completion_tokens_details)

    const rawInputCountsValid = [
      input.usage.inputTokens,
      input.usage.inputTokenDetails?.noCacheTokens,
      input.usage.inputTokenDetails?.cacheReadTokens,
      input.usage.inputTokenDetails?.cacheWriteTokens,
      rawPromptDetails?.cached_tokens,
    ].every(validOptionalCount)
    const rawOutputCountsValid = [
      input.usage.outputTokens,
      input.usage.outputTokenDetails?.textTokens,
      input.usage.outputTokenDetails?.reasoningTokens,
      rawCompletionDetails?.reasoning_tokens,
    ].every(validOptionalCount)
    const emptyRawUsage = rawUsage !== undefined && Object.keys(rawUsage).length === 0
    const apiProtocol = String(input.model.api.protocol ?? "")
    const isOpenAiChatProtocol =
      apiProtocol === "openai-compatible" ||
      apiProtocol === "openai-chat" ||
      apiProtocol === "openai-chat-completions"
    // Both protocols report total_tokens, but only Chat Completions uses
    // prompt_tokens/completion_tokens. Check the actual Responses parents.
    const hasResponsesUsage = rawUsage !== undefined && isResponses(input.model.api.protocol) &&
      ("input_tokens" in rawUsage || "output_tokens" in rawUsage)
    const hasChatUsage =
      rawUsage !== undefined &&
      !("total_input_tokens" in rawUsage) &&
      !("total_output_tokens" in rawUsage) &&
      (isOpenAiChatProtocol ||
        "prompt_tokens" in rawUsage ||
        "completion_tokens" in rawUsage ||
        "total_tokens" in rawUsage)
    const rawOpenAiBaseMeasured =
      !emptyRawUsage &&
      (hasResponsesUsage
        ? rawUsage.input_tokens === input.usage.inputTokens && rawUsage.output_tokens === input.usage.outputTokens
        : !hasChatUsage || (validIntCount(rawUsage.prompt_tokens) && validIntCount(rawUsage.completion_tokens)))
    const rawTotalTokens = rawUsage && "total_tokens" in rawUsage ? rawUsage.total_tokens : undefined
    const rawTotalTokensValid = validOptionalCount(rawTotalTokens)
    const rawCountsValid =
      rawInputCountsValid && rawOutputCountsValid && validOptionalCount(input.usage.totalTokens) && rawTotalTokensValid

    const baseMeasured = validIntCount(input.usage.inputTokens) && validIntCount(input.usage.outputTokens) && rawOpenAiBaseMeasured
    const inputTokens = safeInt(input.usage.inputTokens)
    const outputTokens = safeInt(input.usage.outputTokens)
    const reasoningTokens = safeInt(input.usage.outputTokenDetails?.reasoningTokens)
    const textOutputTokens = safeInt(input.usage.outputTokenDetails?.textTokens ?? outputTokens - reasoningTokens)
    const cacheReadInputTokens = safeInt(input.usage.inputTokenDetails?.cacheReadTokens)
    function providerUsage(provider: string, field: string) {
      const usage = input.metadata?.[provider]?.usage
      if (usage && typeof usage === "object" && !Array.isArray(usage)) return usage[field]
    }
    const reportedWrites =
      input.usage.inputTokenDetails?.cacheWriteTokens ??
      input.metadata?.["anthropic"]?.["cacheCreationInputTokens"] ??
      providerUsage("bedrock", "cacheWriteInputTokens") ??
      providerUsage("venice", "cacheCreationInputTokens") ??
      0
    const cacheWriteInputTokens = safeInt(reportedWrites as number)

    // Gemini Interactions reports tool-use prompt tokens in usage.raw.total_tool_use_tokens
    // separately from total_input_tokens; include them once when omitted from normalized input.
    const interactionsToolUseTokens = iife(() => {
      if (input.model.api.protocol !== "google-interactions") return 0
      const toolTokens = safeInt(rawUsage?.total_tool_use_tokens as number | undefined)
      if (toolTokens <= 0) return 0
      const rawTotal = safeInt(rawUsage?.total_tokens as number | undefined)
      if (rawTotal > 0 && rawTotal >= inputTokens + outputTokens + toolTokens) return toolTokens
      return 0
    })

    const isAnthropicFamily =
      input.model.api.npm === "@ai-sdk/anthropic" ||
      input.model.api.npm === "@ai-sdk/amazon-bedrock" ||
      input.model.api.npm === "@ai-sdk/google-vertex/anthropic"

    // Normalized input includes cache reads. Metadata-only writes can sit
    // outside that parent, as can writes explicitly separated by Anthropic.
    const details = input.usage.inputTokenDetails
    const metadataWrites = details?.cacheWriteTokens == null && cacheWriteInputTokens > 0
    const reportedTotal = input.usage.totalTokens
    const separateWrites =
      (isAnthropicFamily || metadataWrites) &&
      (details?.noCacheTokens != null
        ? details.noCacheTokens + cacheReadInputTokens === inputTokens
        : reportedTotal === inputTokens + cacheWriteInputTokens + outputTokens ||
          (reportedTotal == null && (metadataWrites || cacheReadInputTokens + cacheWriteInputTokens > inputTokens)))
    const normalizedInput = inputTokens + (separateWrites ? cacheWriteInputTokens : 0)
    const uncached = safeInt(details?.noCacheTokens ?? normalizedInput - cacheReadInputTokens - cacheWriteInputTokens)

    const inputPartitionValid =
      validIntCount(input.usage.inputTokens) &&
      rawInputCountsValid &&
      validOptionalCount(reportedWrites) &&
      uncached + cacheReadInputTokens + cacheWriteInputTokens === normalizedInput
    const outputPartitionValid =
      validIntCount(input.usage.outputTokens) &&
      rawOutputCountsValid &&
      textOutputTokens + reasoningTokens === outputTokens

    // When an optional breakdown is fractional, negative, or fails to conserve its parent total,
    // discard the corrupt breakdown and retain the safe-integer measured parent count so ledger
    // recording and token budgets remain accurate without inflating totals or charging unsupported cost.
    const effectiveInput = inputPartitionValid
      ? uncached + interactionsToolUseTokens
      : inputTokens + interactionsToolUseTokens
    const effectiveCacheRead = inputPartitionValid ? cacheReadInputTokens : 0
    const effectiveCacheWrite = inputPartitionValid ? cacheWriteInputTokens : 0
    const effectiveOutput = outputPartitionValid ? textOutputTokens : outputTokens
    const effectiveReasoning = outputPartitionValid ? reasoningTokens : 0
    const total = effectiveInput + effectiveCacheRead + effectiveCacheWrite + effectiveOutput + effectiveReasoning
    const breakdownsTrusted = inputPartitionValid && outputPartitionValid
    const rawTotalConsistent =
      rawTotalTokens === undefined ||
      rawTotalTokens === null ||
      rawTotalTokens === total
    const measured =
      baseMeasured &&
      rawCountsValid &&
      rawTotalConsistent &&
      breakdownsTrusted &&
      (reportedTotal == null ||
        reportedTotal === total ||
        (interactionsToolUseTokens > 0 && reportedTotal + interactionsToolUseTokens === total))

    const cacheWrite1hInputTokens = iife(() => {
      if (!isAnthropicFamily || effectiveCacheWrite <= 0) return 0
      const rawCreation = record(rawUsage?.cache_creation)
      if (rawCreation && "ephemeral_1h_input_tokens" in rawCreation) {
        return Math.min(effectiveCacheWrite, safeInt(rawCreation.ephemeral_1h_input_tokens as number))
      }
      const anthropicMeta = record(input.metadata?.anthropic)
      const metaUsage = record(anthropicMeta?.usage)
      const metaRawCreation = record(metaUsage?.cache_creation)
      if (metaRawCreation && "ephemeral_1h_input_tokens" in metaRawCreation) {
        return Math.min(effectiveCacheWrite, safeInt(metaRawCreation.ephemeral_1h_input_tokens as number))
      }
      const metaCreation = record(anthropicMeta?.cacheCreation ?? metaUsage?.cacheCreation)
      if (metaCreation && "ephemeral1hInputTokens" in metaCreation) {
        return Math.min(effectiveCacheWrite, safeInt(metaCreation.ephemeral1hInputTokens as number))
      }
      const iterations = Array.isArray(anthropicMeta?.iterations)
        ? anthropicMeta.iterations
        : Array.isArray(metaUsage?.iterations)
          ? metaUsage.iterations
          : undefined
      if (iterations) {
        let sum = 0
        for (const item of iterations) {
          const iter = record(item)
          if (!iter || iter.type === "advisor") continue
          const camelCreation = record(iter.cacheCreation)
          const snakeCreation = record(iter.cache_creation)
          sum += safeInt(
            (camelCreation?.ephemeral1hInputTokens ?? snakeCreation?.ephemeral_1h_input_tokens) as number | undefined,
          )
        }
        return Math.min(effectiveCacheWrite, sum)
      }
      const bedrockDetails = providerUsage("bedrock", "cacheDetails")
      if (Array.isArray(bedrockDetails)) {
        let sum = 0
        for (const entry of bedrockDetails) {
          const detail = record(entry)
          if (detail?.ttl === "1h") sum += safeInt(detail.inputTokens as number | undefined)
        }
        return Math.min(effectiveCacheWrite, sum)
      }
      return 0
    })

    const tokens = {
      total,
      input: effectiveInput,
      output: effectiveOutput,
      reasoning: effectiveReasoning,
      cache: {
        write: effectiveCacheWrite,
        read: effectiveCacheRead,
      },
    }

    const costInfo =
      input.model.cost?.experimentalOver200K && tokens.input + tokens.cache.read + tokens.cache.write > 200_000
        ? input.model.cost.experimentalOver200K
        : input.model.cost
    const missingConsumedCacheRate =
      (tokens.cache.read > 0 && costInfo.cacheReadAvailable === false) ||
      (tokens.cache.write > 0 && costInfo.cacheWriteAvailable === false)
    const cacheWriteStandardTokens = Math.max(0, tokens.cache.write - cacheWrite1hInputTokens)
    const cacheWrite1hRate = new Decimal(costInfo?.input ?? 0).mul(2)
    return {
      // An absent or inconsistent measurement is unknown coverage even for a
      // priced model. Consuming an unpriced cache category yields unpriced.
      billing: measured
        ? {
            status:
              input.model.cost.available === true && !missingConsumedCacheRate
                ? ("priced" as const)
                : ("unpriced" as const),
          }
        : undefined,
      cost: breakdownsTrusted
        ? safeFinite(
            new Decimal(0)
              .add(new Decimal(tokens.input).mul(costInfo?.input ?? 0).div(1_000_000))
              .add(new Decimal(tokens.output).mul(costInfo.output).div(1_000_000))
              .add(new Decimal(tokens.cache.read).mul(costInfo.cache.read).div(1_000_000))
              .add(new Decimal(cacheWriteStandardTokens).mul(costInfo.cache.write).div(1_000_000))
              .add(new Decimal(cacheWrite1hInputTokens).mul(cacheWrite1hRate).div(1_000_000))
              // Reasoning tokens have already been separated from ordinary output.
              .add(new Decimal(tokens.reasoning).mul(costInfo.reasoning ?? costInfo.output).div(1_000_000))
              .toNumber(),
          )
        : 0,
      tokens,
    }
  },
)
