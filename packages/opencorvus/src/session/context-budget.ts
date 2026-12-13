import type { Config } from "@/config/config"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import type { Message } from "./message"

export namespace ContextBudget {
  export const COMPACTION_THRESHOLD_DEFAULT = 0.9
  /** Fallback runtime prompt window ONLY when a model declares neither `limit.context` nor `limit.input`. */
  export const UNKNOWN_MODEL_CONTEXT_DEFAULT = 256_000
  /** Alias for the unknown-model fallback ceiling; known model windows are never capped by this default. */
  export const MAX_CONTEXT_TOKENS_DEFAULT = UNKNOWN_MODEL_CONTEXT_DEFAULT
  export const DEFAULT_OUTPUT_RESERVE_CAP = 32_000
  export const DEFAULT_OUTPUT_RESERVE_MAX_RATIO = 0.25
  export const DEFAULT_TAIL_TURNS = 2
  export const MIN_PRESERVE_RECENT_TOKENS = 2_000
  export const PRESERVE_RECENT_RATIO = 0.25

  export function capacity(input: { config: Config.Info; model: Provider.Model; effectiveOutputTokens?: number }) {
    const context = input.model.limit.context
    const prompt = input.model.limit.input
    const rawOutput = input.effectiveOutputTokens ?? ProviderTransform.maxOutputTokens(input.model)
    const defaultReserved =
      context > 0
        ? Math.min(rawOutput, DEFAULT_OUTPUT_RESERVE_CAP, Math.floor(context * DEFAULT_OUTPUT_RESERVE_MAX_RATIO))
        : Math.min(rawOutput, DEFAULT_OUTPUT_RESERVE_CAP)
    const reserved =
      input.config.compaction?.reserved !== undefined
        ? Math.max(defaultReserved, input.config.compaction.reserved)
        : defaultReserved
    const explicitCap = input.config.compaction?.max_context_tokens
    const modelLimits = [
      context > 0 ? Math.max(0, context - reserved) : undefined,
      prompt && prompt > 0 ? prompt : undefined,
    ].filter((value): value is number => value !== undefined)
    const limits = [
      explicitCap,
      ...(modelLimits.length > 0 ? modelLimits : explicitCap !== undefined ? [] : [UNKNOWN_MODEL_CONTEXT_DEFAULT]),
    ].filter((value): value is number => value !== undefined)
    return {
      status: "known" as const,
      tokens: Math.min(...limits),
      hasExplicitCap: explicitCap !== undefined,
    }
  }

  export function usable(input: { config: Config.Info; model: Provider.Model; effectiveOutputTokens?: number }) {
    return capacity(input).tokens
  }

  /** Divide discretionary compactor space between source detail and one read exchange.
   * Keep room for model-authored working notes even when the model output limit
   * exceeds this caller's configured prompt ceiling. Mandatory context is priced first. */
  export function compactionWorkspace(input: {
    capacityTokens: number
    minimumTokens: number
    maxOutputTokens: number
  }) {
    const free = Math.max(0, input.capacityTokens - input.minimumTokens)
    const responseTokens = Math.min(input.maxOutputTokens, Math.floor(free / 2))
    return { responseTokens, readTokens: Math.floor((free - responseTokens) / 2) }
  }

  export function preserveRecent(input: { config: Config.Info; model: Provider.Model }) {
    return Math.min(
      Math.floor(usable(input) * threshold(input)),
      input.config.compaction?.preserve_recent_tokens ??
        Math.max(MIN_PRESERVE_RECENT_TOKENS, Math.floor(usable(input) * PRESERVE_RECENT_RATIO)),
    )
  }

  export function usageCount(tokens: Message.Assistant["tokens"]) {
    return tokens.total || tokens.input + tokens.output + tokens.cache.read + tokens.cache.write
  }

  export function threshold(input: { config: Config.Info }) {
    return input.config.compaction?.threshold ?? COMPACTION_THRESHOLD_DEFAULT
  }

  export function predictiveLimit(input: {
    config: Config.Info
    model: Provider.Model
    effectiveOutputTokens?: number
  }) {
    if (input.config.compaction?.auto === false) return undefined
    const budget = capacity(input)
    const usableBudget = budget.tokens
    const ratio = threshold({ config: input.config })
    return {
      usableBudget,
      threshold: ratio,
      limit: Math.floor(usableBudget * ratio),
      hasExplicitCap: budget.hasExplicitCap,
    }
  }

  export function isUsageOverflow(input: {
    config: Config.Info
    tokens: Message.Assistant["tokens"]
    model: Provider.Model
    effectiveOutputTokens?: number
  }) {
    if (input.config.compaction?.auto === false) return false
    return usageCount(input.tokens) >= usable(input) * threshold({ config: input.config })
  }
}
