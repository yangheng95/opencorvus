// ── Usage formatters & aggregation ──
//
// Shared compact token / cost formatters used by every surface that prints
// LLM usage hints: per-card chrome (CardHeader, ChatBubble) and the chat
// header's whole-conversation aggregate strip. Single-source so the three
// surfaces stay byte-aligned — rule 8 (no double source) / rule 9 (no
// copy-paste).
//
// `aggregateUsageAcrossSessions` is the pure kernel of the chat-header
// usage strip. `store/card-tree-stats.ts` owns the Solid-store projection,
// while this file keeps the token/cost semantics independent of the DOM or Solid.

import { formatCurrencyUSD, formatNumber, t } from "./i18n"
import { compareTimelineOrderKeys } from "./timeline-order"

export interface PromptUsage {
  orderKey: string
  model: string
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export function promptTokenCount(prompt: PromptUsage): number {
  return prompt.inputTokens + prompt.cacheReadTokens + prompt.cacheWriteTokens
}

export function latestPromptUsage(current?: PromptUsage, candidate?: PromptUsage): PromptUsage | undefined {
  if (!candidate || !promptTokenCount(candidate)) return current
  return !current || compareTimelineOrderKeys(candidate.orderKey, current.orderKey, "prompt usage") > 0
    ? candidate : current
}

/** Compact usage in the caller's current locale; inspection retains exact counts. */
export function formatTokenCount(n: number, locale: string): string {
  if (!Number.isFinite(n) || n < 0) return "—"
  return formatNumber(Math.round(n), {
    notation: "compact",
    compactDisplay: "short",
    useGrouping: true,
    maximumFractionDigits: 1,
  }, locale)
}

/** Format a cost in USD as a tight badge value: under $0.01 → "<$0.01",
 *  under $1 → 3-decimal cents-wise, otherwise 2 decimals. Hundreds of
 *  these scan past the operator so we stay under 7 chars. */
export function formatCostUSD(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ""
  if (n === 0) return formatCurrencyUSD(0, 0)
  if (n < 0.01) return "<" + formatCurrencyUSD(0.01, 2)
  return formatCurrencyUSD(n, n < 1 ? 3 : 2)
}

/** Detailed United States dollar (USD) formatter for an inspectable usage
 * breakdown. Preserve meaningful sub-cent precision without exposing binary
 * floating-point tails. */
export const USD_COST_DECIMAL_PLACES = 12

export function formatDetailedCostUSD(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ""
  const unit = 10 ** -USD_COST_DECIMAL_PLACES
  if (n > 0 && n < unit / 2) return "<" + formatCurrencyUSD(unit, USD_COST_DECIMAL_PLACES)
  return formatCurrencyUSD(n, 0, USD_COST_DECIMAL_PLACES)
}

type UsageCostSummary = {
  costUSD: number
  tokens: { total: number }
  billing: { pricedTokens: number; unknownTokens: number }
}

export function usageCostStatus(summary: UsageCostSummary): "amount" | "unknown" | "unpriced" {
  if (summary.tokens.total === 0 || summary.billing.pricedTokens > 0) return "amount"
  return summary.billing.unknownTokens > 0 ? "unknown" : "unpriced"
}

export function formatUsageSummaryCost(summary: UsageCostSummary, formatter: (value: number) => string): string {
  const status = usageCostStatus(summary)
  if (status === "amount") return formatter(summary.costUSD)
  return t(status === "unknown" ? "usage.coverage_unknown" : "usage.coverage_unpriced")
}

/** Adapt a Conversation turn or per-model usage record to the shared usage cost summary contract. */
export function turnUsageCostSummary(usage: {
  costUSD: number
  totalTokens: number
  billing: { pricedTokens: number; unknownTokens: number }
}): UsageCostSummary {
  return {
    costUSD: usage.costUSD,
    tokens: { total: usage.totalTokens },
    billing: usage.billing,
  }
}

/** Format a usage bucket's exact endpoints in the time zone of its report. */
export function createUsageIntervalFormatter(locale: string, timeZone: string) {
  const dateTime: Intl.DateTimeFormatOptions = {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }
  const range = new Intl.DateTimeFormat(locale, dateTime)
  const endpoint = new Intl.DateTimeFormat(locale, { ...dateTime, timeZoneName: "shortOffset" })
  const offset = (value: number) => endpoint.formatToParts(value).find((part) => part.type === "timeZoneName")?.value

  return (start: number, end: number): string => {
    const startOffset = offset(start)
    if (startOffset && startOffset === offset(end)) {
      return `${range.formatRange(start, end)} · ${startOffset}`
    }
    // Distinct offsets can identify two occurrences of the same local hour.
    return `${endpoint.format(start)} – ${endpoint.format(end)}`
  }
}

/** Pick the chronological bucket that should be initially visible when a wide
 *  usage grid overflows horizontally: current-time bucket first, then latest active bucket. */
export function targetUsageActivityBucketIndex(
  buckets: ReadonlyArray<{ start: number; end: number; tokens: { total: number } }>,
  nowMs = Date.now(),
): number | null {
  if (buckets.length === 0) return null
  const currentIndex = buckets.findIndex((bucket) => bucket.start <= nowMs && nowMs < bucket.end)
  if (currentIndex >= 0) return currentIndex
  for (let index = buckets.length - 1; index >= 0; index--) {
    if (buckets[index]!.tokens.total > 0) return index
  }
  return buckets.length - 1
}

/** Minimal card shape consumed by the usage aggregator. Kept
 *  independent of the full `CardNode` interface so tests can build
 *  fixtures without importing the store. */
export interface UsageCardLike {
  time?: number
  contextTokens?: number
  contextTokensEstimated?: boolean
  model?: {
    providerID: string
    modelID: string
    display: string
  }
  usage?: {
    latestPrompt?: PromptUsage
    inputTokens?: number
    outputTokens?: number
    reasoningTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
    totalTokens?: number
    costUSD?: number
    billing?: {
      pricedTokens: number
      unpricedTokens: number
      unknownTokens: number
    }
    models?: ReadonlyArray<{
      providerID: string
      modelID: string
      display: string
      messageCount?: number
    }>
  }
}

export interface UsageAggregate {
  tokens: number
  costUSD: number
  estimated: boolean
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  latestPrompt?: PromptUsage
  latestModel: string
}

export function emptyUsageAggregate(): UsageAggregate {
  return {
    tokens: 0,
    costUSD: 0,
    estimated: false,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    latestPrompt: undefined,
    latestModel: "",
  }
}

function finiteNonNegative(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function cardObservedModelDisplay(card: UsageCardLike | undefined | null): string {
  const direct = card?.model?.display?.trim()
  if (direct) return direct
  const models = card?.usage?.models
  if (Array.isArray(models) && models.length > 0) {
    for (let index = models.length - 1; index >= 0; index -= 1) {
      const display = models[index]?.display?.trim()
      if (display) return display
    }
  }
  return ""
}

/** Combine multiple partial usage aggregates without scanning individual cards. */
export function combineUsageAggregates(aggregates: Iterable<UsageAggregate>): UsageAggregate {
  let tokens = 0
  let costUSD = 0
  let estimated = false
  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let latestPrompt: PromptUsage | undefined
  let latestModel = ""

  for (const aggregate of aggregates) {
    tokens += aggregate.tokens
    costUSD += aggregate.costUSD
    estimated = estimated || aggregate.estimated
    inputTokens += aggregate.inputTokens
    outputTokens += aggregate.outputTokens
    reasoningTokens += aggregate.reasoningTokens
    cacheReadTokens += aggregate.cacheReadTokens
    cacheWriteTokens += aggregate.cacheWriteTokens
    latestPrompt = latestPromptUsage(latestPrompt, aggregate.latestPrompt)
    latestModel = latestPrompt?.model || latestModel || aggregate.latestModel
  }

  return {
    tokens,
    costUSD,
    estimated,
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    latestPrompt,
    latestModel,
  }
}

/** Aggregate whole-conversation usage by summing each card's own
 *  per-message usage. tree-writer projects `Message.Assistant.{tokens,cost}`
 *  onto exactly one turn card per assistant message — every card carries
 *  its own message's totals, no overlap between cards — so a straight
 *  sum-across-cards gives the conversation total. Cards without a `usage`
 *  field (user messages, phase boundaries, tool-result chrome) contribute
 *  nothing. */
export function aggregateUsageAcrossSessions(cards: Iterable<UsageCardLike | undefined | null>): UsageAggregate {
  let tokens = 0
  let costUSD = 0
  let estimated = false
  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let latestPrompt: PromptUsage | undefined
  let latestModel = ""

  for (const card of cards) {
    const cardModel = cardObservedModelDisplay(card)
    const contextTokens = finiteNonNegative(card?.contextTokens)
    latestPrompt = latestPromptUsage(latestPrompt, card?.usage?.latestPrompt)
    latestModel = latestPrompt?.model || latestModel || cardModel

    const usage = card?.usage
    if (usage) {
      const cardInput = finiteNonNegative(usage.inputTokens)
      const cardOutput = finiteNonNegative(usage.outputTokens)
      const cardReasoning = finiteNonNegative(usage.reasoningTokens)
      const cardCacheRead = finiteNonNegative(usage.cacheReadTokens)
      const cardCacheWrite = finiteNonNegative(usage.cacheWriteTokens)
      const total = finiteNonNegative(usage.totalTokens) || cardInput + cardOutput + cardReasoning + cardCacheRead + cardCacheWrite
      const cardCost =
        usage.billing === undefined || usage.billing.pricedTokens > 0 ? finiteNonNegative(usage.costUSD) : 0
      if (total > 0 || cardCost > 0 || cardInput > 0 || cardCacheRead > 0 || cardCacheWrite > 0) {
        tokens += total
        costUSD += cardCost
        inputTokens += cardInput
        outputTokens += cardOutput
        reasoningTokens += cardReasoning
        cacheReadTokens += cardCacheRead
        cacheWriteTokens += cardCacheWrite
        continue
      }
    }
    if (contextTokens > 0) {
      tokens += contextTokens
      estimated = estimated || !!card?.contextTokensEstimated
    }
  }
  return {
    tokens,
    costUSD,
    estimated,
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    latestPrompt,
    latestModel,
  }
}

/** Format a `{tokens, costUSD}` aggregate as compact UI text. Empty
 *  string when nothing was spent so consumers can omit their surface.
 *  Segments with zero value are dropped — a session that
 *  reports tokens but no cost should not show a stray "· $0", and
 *  vice-versa. */
export function formatUsageStrip(
  input: { tokens: number; costUSD: number; estimated?: boolean },
  locale: string,
  tokenUnit: string,
): string {
  const parts: string[] = []
  if (input.tokens > 0)
    parts.push(`${input.estimated ? "~" : ""}${formatTokenCount(input.tokens, locale)} ${tokenUnit}`)
  if (input.costUSD > 0) {
    const costLabel = formatCostUSD(input.costUSD)
    if (costLabel) parts.push(costLabel)
  }
  return parts.join(" · ")
}
