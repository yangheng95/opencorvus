import { Decimal } from "decimal.js"
import z from "zod"
import { type LanguageModelUsage, type ProviderMetadata } from "ai"
import { fn } from "@opencorvus-ai/util/fn"
import type { Provider } from "@/provider/provider"
import { iife } from "@/util/iife"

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
    const measured = [input.usage.inputTokens, input.usage.outputTokens].every(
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

    // AI SDK 7 owns the provider-specific input convention and exposes the
    // normalized non-cache count. Only fall back to subtraction for adapters
    // that do not supply that detail.
    const adjustedInputTokens = safe(
      input.usage.inputTokenDetails?.noCacheTokens ?? inputTokens - cacheReadInputTokens - cacheWriteInputTokens,
    )

    const isAnthropicFamily =
      input.model.api.npm === "@ai-sdk/anthropic" ||
      input.model.api.npm === "@ai-sdk/amazon-bedrock" ||
      input.model.api.npm === "@ai-sdk/google-vertex/anthropic"

    const total = iife(() => {
      // Anthropic doesn't provide total_tokens, also ai sdk will vastly undercount if we
      // don't compute from components
      if (isAnthropicFamily) {
        return adjustedInputTokens + textOutputTokens + reasoningTokens + cacheReadInputTokens + cacheWriteInputTokens
      }
      return safe(
        input.usage.totalTokens ??
          adjustedInputTokens + textOutputTokens + reasoningTokens + cacheReadInputTokens + cacheWriteInputTokens,
      )
    })

    const cacheWrite1hInputTokens = iife(() => {
      if (!isAnthropicFamily || cacheWriteInputTokens <= 0) return 0
      const record = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
      const rawUsage = record((input.usage as { raw?: unknown }).raw)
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
      const iterations = Array.isArray(metaUsage?.iterations) ? metaUsage.iterations : undefined
      if (iterations) {
        let sum = 0
        for (const item of iterations) {
          const creation = record(record(item)?.cacheCreation)
          sum += safe(creation?.ephemeral1hInputTokens as number)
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
    const cacheWriteStandardTokens = Math.max(0, tokens.cache.write - cacheWrite1hInputTokens)
    const cacheWrite1hRate = new Decimal(costInfo?.input ?? 0).mul(2)
    return {
      // An absent measurement is unknown coverage even for a priced
      // model. A reported zero is a real, billable measurement.
      billing: measured
        ? { status: input.model.cost.available === true ? ("priced" as const) : ("unpriced" as const) }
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
