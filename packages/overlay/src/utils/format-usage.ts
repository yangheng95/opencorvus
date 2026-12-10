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

/** Compact usage in the caller's current locale; inspection retains exact counts. */
export function formatTokenCount(n: number, locale: string): string {
  if (!Number.isFinite(n) || n < 0) return "—"
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    compactDisplay: "short",
    maximumFractionDigits: 1,
  }).format(n)
}

/** Format a cost in USD as a tight badge value: under $0.01 → "<$0.01",
 *  under $1 → 3-decimal cents-wise, otherwise 2 decimals. Hundreds of
 *  these scan past the operator so we stay under 7 chars. */
export function formatCostUSD(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ""
  if (n === 0) return "$0"
  if (n < 0.01) return "<$0.01"
  if (n < 1) return "$" + n.toFixed(3)
  return "$" + n.toFixed(2)
}

/** Detailed United States dollar (USD) formatter for an inspectable usage
 * breakdown. Preserve meaningful sub-cent precision without exposing binary
 * floating-point tails. */
export const USD_COST_DECIMAL_PLACES = 12

export function formatDetailedCostUSD(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ""
  if (n === 0) return "$0"
  const decimal = n.toFixed(USD_COST_DECIMAL_PLACES).replace(/0+$/, "").replace(/\.$/, "")
  return decimal === "0" ? "<$0.000000000001" : `$${decimal}`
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
    inputTokens?: number
    outputTokens?: number
    reasoningTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
    totalTokens?: number
    costUSD?: number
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
  latestContextTokens: number
  latestContextTime: number
  latestModel: string
  turnCount: number
  stepCount: number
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
    latestContextTokens: 0,
    latestContextTime: 0,
    latestModel: "",
    turnCount: 0,
    stepCount: 0,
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
  let latestContextTokens = 0
  let latestContextTime = 0
  let latestModel = ""
  let turnCount = 0
  let stepCount = 0

  for (const aggregate of aggregates) {
    tokens += aggregate.tokens
    costUSD += aggregate.costUSD
    estimated = estimated || aggregate.estimated
    inputTokens += aggregate.inputTokens
    outputTokens += aggregate.outputTokens
    reasoningTokens += aggregate.reasoningTokens
    cacheReadTokens += aggregate.cacheReadTokens
    cacheWriteTokens += aggregate.cacheWriteTokens
    turnCount += aggregate.turnCount
    stepCount += aggregate.stepCount
    if (
      aggregate.latestContextTokens > 0 &&
      (latestContextTokens === 0 || aggregate.latestContextTime >= latestContextTime)
    ) {
      latestContextTokens = aggregate.latestContextTokens
      latestContextTime = aggregate.latestContextTime
      if (aggregate.latestModel) latestModel = aggregate.latestModel
    } else if (!latestModel && aggregate.latestModel) {
      latestModel = aggregate.latestModel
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
    latestContextTokens,
    latestContextTime,
    latestModel,
    turnCount,
    stepCount,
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
  let latestContextTokens = 0
  let latestContextTime = 0
  let latestModel = ""
  let turnCount = 0
  let stepCount = 0

  for (const card of cards) {
    const cardTime = finiteNonNegative(card?.time)
    const cardModel = cardObservedModelDisplay(card)
    const contextTokens = finiteNonNegative(card?.contextTokens)
    if (contextTokens > 0 && (latestContextTokens === 0 || cardTime >= latestContextTime)) {
      latestContextTokens = contextTokens
      latestContextTime = cardTime
      if (cardModel) latestModel = cardModel
    } else if (!latestModel && cardModel) {
      latestModel = cardModel
    }

    const usage = card?.usage
    if (usage) {
      const cardInput = finiteNonNegative(usage.inputTokens)
      const cardOutput = finiteNonNegative(usage.outputTokens)
      const cardReasoning = finiteNonNegative(usage.reasoningTokens)
      const cardCacheRead = finiteNonNegative(usage.cacheReadTokens)
      const cardCacheWrite = finiteNonNegative(usage.cacheWriteTokens)
      const total =
        finiteNonNegative(usage.totalTokens) ||
        cardInput + cardOutput + cardCacheRead + cardCacheWrite
      const cardCost = finiteNonNegative(usage.costUSD)
      if (total > 0 || cardCost > 0 || cardInput > 0 || cardCacheRead > 0 || cardCacheWrite > 0) {
        tokens += total
        costUSD += cardCost
        inputTokens += cardInput
        outputTokens += cardOutput
        reasoningTokens += cardReasoning
        cacheReadTokens += cardCacheRead
        cacheWriteTokens += cardCacheWrite
        turnCount += 1
        const modelSteps = Array.isArray(usage.models)
          ? usage.models.reduce((sum, entry) => sum + finiteNonNegative(entry?.messageCount), 0)
          : 0
        stepCount += modelSteps > 0 ? modelSteps : 1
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
    latestContextTokens,
    latestContextTime,
    latestModel,
    turnCount,
    stepCount,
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
  if (input.tokens > 0) parts.push(`${input.estimated ? "~" : ""}${formatTokenCount(input.tokens, locale)} ${tokenUnit}`)
  if (input.costUSD > 0) {
    const costLabel = formatCostUSD(input.costUSD)
    if (costLabel) parts.push(costLabel)
  }
  return parts.join(" · ")
}
