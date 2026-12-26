import { Decimal } from "decimal.js"
import z from "zod"
import { type LanguageModelUsage, type ProviderMetadata } from "ai"
import { fn } from "@opencorvus-ai/util/fn"
import type { Provider } from "@/provider/provider"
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
    const safe = (value: number | null | undefined) => {
      if (!Number.isFinite(value) || Number(value) < 0) return 0
      return Number(value)
    }
    const record = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
    const validOptionalCount = (value: unknown) =>
      value === undefined || value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0)
    const rawUsage = record((input.usage as { raw?: unknown }).raw)
    const rawPromptDetails = record(rawUsage?.prompt_tokens_details)
    const rawCompletionDetails = record(rawUsage?.completion_tokens_details)

    const rawCountsValid = [
      input.usage.inputTokens,
      input.usage.outputTokens,
      input.usage.totalTokens,
      input.usage.inputTokenDetails?.noCacheTokens,
      input.usage.inputTokenDetails?.cacheReadTokens,
      input.usage.inputTokenDetails?.cacheWriteTokens,
      input.usage.outputTokenDetails?.textTokens,
      input.usage.outputTokenDetails?.reasoningTokens,
      rawPromptDetails?.cached_tokens,
      rawCompletionDetails?.reasoning_tokens,
    ].every(validOptionalCount)

    const baseMeasured = [input.usage.inputTokens, input.usage.outputTokens].every(
      (count) => typeof count === "number" && Number.isFinite(count) && count >= 0,
    )
    const inputTokens = safe(input.usage.inputTokens)
    const outputTokens = safe(input.usage.outputTokens)
    const reasoningTokens = safe(input.usage.outputTokenDetails?.reasoningTokens)
    const textOutputTokens = safe(input.usage.outputTokenDetails?.textTokens ?? outputTokens - reasoningTokens)
    const cacheReadInputTokens = safe(input.usage.inputTokenDetails?.cacheReadTokens)
    function providerUsage(provider: string, field: string) {
      const usage = input.metadata?.[provider]?.usage
      if (usage && typeof usage === "object" && !Array.isArray(usage)) return usage[field]
    }
    const cacheWriteInputTokens = safe(
      (input.usage.inputTokenDetails?.cacheWriteTokens ??
        input.metadata?.["anthropic"]?.["cacheCreationInputTokens"] ??
        providerUsage("bedrock", "cacheWriteInputTokens") ??
        providerUsage("venice", "cacheCreationInputTokens") ??
        0) as number,
    )

    // Gemini Interactions reports tool-use prompt tokens in usage.raw.total_tool_use_tokens
    // separately from total_input_tokens; include them once when omitted from normalized input.
    const interactionsToolUseTokens = iife(() => {
      if (input.model.api.protocol !== "google-interactions") return 0
      const toolTokens = safe(rawUsage?.total_tool_use_tokens as number | undefined)
      if (toolTokens <= 0) return 0
      const rawTotal = safe(rawUsage?.total_tokens as number | undefined)
      if (rawTotal > 0 && rawTotal >= inputTokens + outputTokens + toolTokens) return toolTokens
      return 0
    })

    // AI SDK 7 owns the provider-specific input convention and exposes the
    // normalized non-cache count. Only fall back to subtraction for adapters
    // that do not supply that detail.
    const adjustedInputTokens =
      safe(input.usage.inputTokenDetails?.noCacheTokens ?? inputTokens - cacheReadInputTokens - cacheWriteInputTokens) +
      interactionsToolUseTokens

    const parentChildConsistent =
      reasoningTokens <= outputTokens &&
      textOutputTokens + reasoningTokens <= outputTokens &&
      cacheReadInputTokens <= inputTokens + cacheReadInputTokens &&
      (input.usage.inputTokenDetails?.noCacheTokens === undefined
        ? cacheReadInputTokens + cacheWriteInputTokens <= inputTokens ||
          // Some adapters supply inputTokens without cache write tokens (e.g. Anthropic metadata fallback)
          input.usage.inputTokenDetails?.cacheWriteTokens === undefined
        : input.usage.inputTokenDetails.noCacheTokens >= 0) &&
      (input.usage.inputTokenDetails?.cacheReadTokens === undefined ||
        input.usage.inputTokenDetails.cacheReadTokens <= inputTokens) &&
      (input.usage.inputTokenDetails?.cacheWriteTokens === undefined ||
        input.usage.inputTokenDetails.cacheWriteTokens <= inputTokens)

    const measured = baseMeasured && rawCountsValid && parentChildConsistent

    const isAnthropicFamily =
      input.model.api.npm === "@ai-sdk/anthropic" ||
      input.model.api.npm === "@ai-sdk/amazon-bedrock" ||
      input.model.api.npm === "@ai-sdk/google-vertex/anthropic"

    const componentTotal =
      adjustedInputTokens + textOutputTokens + reasoningTokens + cacheReadInputTokens + cacheWriteInputTokens

    const total = iife(() => {
      // Anthropic doesn't provide total_tokens, also ai sdk will vastly undercount if we
      // don't compute from components
      if (isAnthropicFamily || interactionsToolUseTokens > 0) {
        return componentTotal
      }
      if (input.usage.totalTokens === undefined || input.usage.totalTokens === null) {
        return componentTotal
      }
      return safe(input.usage.totalTokens)
    })

    const cacheWrite1hInputTokens = iife(() => {
      if (!isAnthropicFamily || cacheWriteInputTokens <= 0) return 0
      const rawCreation = record(rawUsage?.cache_creation)
      if (rawCreation && "ephemeral_1h_input_tokens" in rawCreation) {
        return Math.min(cacheWriteInputTokens, safe(rawCreation.ephemeral_1h_input_tokens as number))
      }
      const anthropicMeta = record(input.metadata?.anthropic)
      const metaUsage = record(anthropicMeta?.usage)
      const metaRawCreation = record(metaUsage?.cache_creation)
      if (metaRawCreation && "ephemeral_1h_input_tokens" in metaRawCreation) {
        return Math.min(cacheWriteInputTokens, safe(metaRawCreation.ephemeral_1h_input_tokens as number))
      }
      const metaCreation = record(anthropicMeta?.cacheCreation ?? metaUsage?.cacheCreation)
      if (metaCreation && "ephemeral1hInputTokens" in metaCreation) {
        return Math.min(cacheWriteInputTokens, safe(metaCreation.ephemeral1hInputTokens as number))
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
          sum += safe(
            (camelCreation?.ephemeral1hInputTokens ?? snakeCreation?.ephemeral_1h_input_tokens) as number | undefined,
          )
        }
        return Math.min(cacheWriteInputTokens, sum)
      }
      const bedrockDetails = providerUsage("bedrock", "cacheDetails")
      if (Array.isArray(bedrockDetails)) {
        let sum = 0
        for (const entry of bedrockDetails) {
          const detail = record(entry)
          if (detail?.ttl === "1h") sum += safe(detail.inputTokens as number | undefined)
        }
        return Math.min(cacheWriteInputTokens, sum)
      }
      return 0
    })

    const tokens = {
      total,
      input: adjustedInputTokens,
      output: textOutputTokens,
      reasoning: reasoningTokens,
      cache: {
        write: cacheWriteInputTokens,
        read: cacheReadInputTokens,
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
        ? { status: input.model.cost.available === true && !missingConsumedCacheRate ? ("priced" as const) : ("unpriced" as const) }
        : undefined,
      cost: safe(
        new Decimal(0)
          .add(new Decimal(tokens.input).mul(costInfo?.input ?? 0).div(1_000_000))
          .add(new Decimal(tokens.output).mul(costInfo.output).div(1_000_000))
          .add(new Decimal(tokens.cache.read).mul(costInfo.cache.read).div(1_000_000))
          .add(new Decimal(cacheWriteStandardTokens).mul(costInfo.cache.write).div(1_000_000))
          .add(new Decimal(cacheWrite1hInputTokens).mul(cacheWrite1hRate).div(1_000_000))
          // Reasoning tokens have already been separated from ordinary output.
          .add(new Decimal(tokens.reasoning).mul(costInfo.reasoning ?? costInfo.output).div(1_000_000))
          .toNumber(),
      ),
      tokens,
    }
  },
)
