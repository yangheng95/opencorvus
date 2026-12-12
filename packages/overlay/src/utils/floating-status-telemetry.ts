// ── Composer & Global Telemetry Kernel (aligned with DeepSeek Harness `dsh`) ──
//
// Pure calculations for the Key-Value (KV) prefix cache hit rate, session
// activity counts, and context-window occupancy meter. Independent of SolidJS
// and the Document Object Model (DOM) for deterministic unit testing.

import type { UsageAggregate } from "./format-usage"

export type TelemetryScope = "session" | "global"
export type ContextPressureTone = "normal" | "warn" | "bad"

export interface TokenBucketSnapshot {
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface ContextBreakdownSegment {
  key: "cacheRead" | "uncachedInput" | "cacheWrite"
  tokens: number
  widthPct: number
}

export interface KvCacheMetrics {
  billedInputTokens: number
  totalAllTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  uncachedInputTokens: number
  outputTokens: number
  reasoningTokens: number
  /** Compact honest percentage string (integer unless rounding hits 100 on partial hit), or null when no billed input exists. */
  hitRateCompact: string | null
  /** Detailed honest percentage string (up to 1 decimal place, extending precision on near-100 partial hits), or null. */
  hitRateDetailed: string | null
}

export interface ContextWindowMetrics {
  usedTokens: number
  limitTokens: number | null
  /** Whole-number occupancy percentage (0–100) when model context limit is known, or null. */
  occupancyPct: number | null
  tone: ContextPressureTone
  segments: ContextBreakdownSegment[]
}

export interface GlobalTodayTotalsLike {
  tokens: {
    input: number
    output: number
    reasoning: number
    cacheRead: number
    cacheWrite: number
    total: number
  }
  costUSD: number
  calls: number
}

export interface ProviderCatalogLike {
  all?: ReadonlyArray<{
    id?: string
    models?: Record<string, { id?: string; limit?: { context?: number } } | undefined>
  }>
}

export interface FloatingTelemetryInput {
  preferredScope: TelemetryScope | "auto"
  hasSelectedConversation: boolean
  sessionUsage: UsageAggregate
  globalToday?: GlobalTodayTotalsLike | null
  composerModel: string
  providerCatalog?: ProviderCatalogLike | null
  activeAgentCount: number
  totalAgentCount: number
  gitBranch?: string | null
  permissionMode?: "ask" | "full_access" | null
}

export interface FloatingTelemetrySnapshot {
  effectiveScope: TelemetryScope
  canInspectSession: boolean
  kv: KvCacheMetrics
  context: ContextWindowMetrics
  totalTokens: number
  costUSD: number
  estimated: boolean
  requests: number | null
  modelFull: string
  modelCompact: string
  activeAgentCount: number
  totalAgentCount: number
  gitBranch: string
  permissionMode: "ask" | "full_access" | null
}

export const CONTEXT_WARN_THRESHOLD_PCT = 75
export const CONTEXT_CRITICAL_THRESHOLD_PCT = 90

function finiteNonNegative(value: unknown): number {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0
}

function roundedPercentUnits(cacheReadTokens: number, denominator: number, decimalPlaces: 0 | 1): number {
  const unitsPerPercent = decimalPlaces === 0 ? 1 : 10
  const scale = unitsPerPercent * 100
  const doubledScale = scale * 2
  const denominatorQuotient = Math.floor(denominator / doubledScale)
  const denominatorRemainder = denominator % doubledScale
  let lower = 0
  let upper = scale
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    const threshold = factor * denominatorQuotient + Math.ceil((factor * denominatorRemainder) / doubledScale)
    if (cacheReadTokens >= threshold) lower = candidate
    else upper = candidate - 1
  }
  return lower
}

function displayPercentUnits(units: number, decimalPlaces: 0 | 1): string {
  if (decimalPlaces === 0) return String(units)
  const whole = Math.floor(units / 10)
  const tenths = units % 10
  return tenths === 0 ? String(whole) : `${whole}.${tenths}`
}

/**
 * Honest cache-hit percentage matching DeepSeek Harness (`dsh` `token-format.ts`).
 * Never rounds a partial hit up to "100": when standard rounding would reach 100
 * with non-zero missed tokens, extends precision to the minimum honest digits
 * (e.g., "99.5", "99.95"). Returns null when no prompt tokens were billed.
 */
export function formatCacheHitPercent(
  cacheReadTokens: number,
  promptTokens: number,
  decimalPlaces: 0 | 1 = 0,
): string | null {
  const prompt = Math.round(finiteNonNegative(promptTokens))
  if (prompt === 0) return null
  const cached = Math.min(prompt, Math.round(finiteNonNegative(cacheReadTokens)))
  const missedInputTokens = prompt - cached
  if (missedInputTokens === 0) return "100"

  const roundedUnits = roundedPercentUnits(cached, prompt, decimalPlaces)
  const fullHitUnits = decimalPlaces === 0 ? 100 : 1_000
  if (roundedUnits < fullHitUnits) return displayPercentUnits(roundedUnits, decimalPlaces)

  let distinguishingPlaces = 1
  let scaledDoubleGap = missedInputTokens * 200
  const denominatorTens = Math.floor(prompt / 10)
  while (scaledDoubleGap <= denominatorTens && distinguishingPlaces < 6) {
    scaledDoubleGap *= 10
    distinguishingPlaces += 1
  }
  const denominatorOnes = prompt % 10
  let roundedLoss = 5
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1
    const threshold = factor * denominatorTens + Math.floor((factor * denominatorOnes) / 10)
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss
      break
    }
  }
  return `99.${"9".repeat(distinguishingPlaces - 1)}${10 - roundedLoss}`
}

/** Compact K/M token reading matching `dsh`: 517 / 12.2K / 577K / 1.2M. */
export function formatCompactTokens(value: number): string {
  const n = Math.round(finiteNonNegative(value))
  if (n < 1_000) return String(n)
  const scaled = (candidate: number): string =>
    candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10)
  if (n < 1_000_000) return `${scaled(n / 1_000)}K`
  if (n < 1_000_000_000) return `${scaled(n / 1_000_000)}M`
  return `${scaled(n / 1_000_000_000)}B`
}

/** Exact integer token count with locale-appropriate digit grouping. */
export function formatExactTokens(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(finiteNonNegative(value)))
}

/** Strip leading provider prefix for compact resting display (`openai/gpt-6.2-sol` -> `gpt-6.2-sol`). */
export function formatCompactModelName(modelRef: string): string {
  const trimmed = String(modelRef || "").trim()
  if (!trimmed) return ""
  const slash = trimmed.indexOf("/")
  if (slash > 0 && slash < trimmed.length - 1) return trimmed.slice(slash + 1)
  return trimmed
}

function lookupProviderModelContextLimit(
  models: Record<string, { id?: string; limit?: { context?: number } } | undefined> | undefined,
  modelID: string,
): number | null {
  if (!models) return null
  const direct = finiteNonNegative(models[modelID]?.limit?.context)
  if (direct > 0) return direct
  for (const key of Object.keys(models)) {
    const entry = models[key]
    if (entry?.id === modelID) {
      const limit = finiteNonNegative(entry.limit?.context)
      if (limit > 0) return limit
    }
  }
  return null
}

/** Look up a model's context window token limit from the server-published provider catalog. */
export function resolveModelContextLimit(
  catalog: ProviderCatalogLike | null | undefined,
  modelRef: string,
): number | null {
  const providers = catalog?.all
  const trimmed = String(modelRef || "").trim()
  if (!Array.isArray(providers) || !trimmed) return null

  const slash = trimmed.indexOf("/")
  const providerID = slash > 0 ? trimmed.slice(0, slash) : ""
  const modelID = slash > 0 ? trimmed.slice(slash + 1) : trimmed

  if (providerID) {
    const provider = providers.find((entry) => entry?.id === providerID)
    const limit = lookupProviderModelContextLimit(provider?.models, modelID)
    if (limit) return limit
  }

  for (const provider of providers) {
    const limit = lookupProviderModelContextLimit(provider?.models, modelID)
    if (limit) return limit
  }
  return null
}

export function computeKvCacheMetrics(buckets: TokenBucketSnapshot): KvCacheMetrics {
  const uncachedInputTokens = finiteNonNegative(buckets.inputTokens)
  const outputTokens = finiteNonNegative(buckets.outputTokens)
  const reasoningTokens = finiteNonNegative(buckets.reasoningTokens)
  const cacheReadTokens = finiteNonNegative(buckets.cacheReadTokens)
  const cacheWriteTokens = finiteNonNegative(buckets.cacheWriteTokens)

  const billedInputTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
  const totalAllTokens = billedInputTokens + outputTokens

  return {
    billedInputTokens,
    totalAllTokens,
    cacheReadTokens,
    cacheWriteTokens,
    uncachedInputTokens,
    outputTokens,
    reasoningTokens,
    hitRateCompact: formatCacheHitPercent(cacheReadTokens, billedInputTokens, 0),
    hitRateDetailed: formatCacheHitPercent(cacheReadTokens, billedInputTokens, 1),
  }
}

export function computeContextWindowMetrics(input: {
  usedTokens: number
  limitTokens: number | null
  cacheReadTokens?: number
  uncachedInputTokens?: number
  cacheWriteTokens?: number
}): ContextWindowMetrics {
  const usedTokens = finiteNonNegative(input.usedTokens)
  const limitTokens =
    input.limitTokens !== null && Number.isFinite(input.limitTokens) && input.limitTokens > 0 ? input.limitTokens : null

  const occupancyPct =
    usedTokens > 0 && limitTokens ? Math.min(100, Math.round((usedTokens / limitTokens) * 100)) : null

  const tone: ContextPressureTone =
    occupancyPct !== null && occupancyPct >= CONTEXT_CRITICAL_THRESHOLD_PCT
      ? "bad"
      : occupancyPct !== null && occupancyPct >= CONTEXT_WARN_THRESHOLD_PCT
        ? "warn"
        : "normal"

  // Proportion the 4px bar's colored parts within the overall occupied bar length
  // (when capacity is known, parts sum to occupancyPct; when capacity is unknown, parts sum to 100%).
  const totalBarSpan = occupancyPct ?? (usedTokens > 0 ? 100 : 0)
  const read = finiteNonNegative(input.cacheReadTokens)
  const uncached = finiteNonNegative(input.uncachedInputTokens)
  const write = finiteNonNegative(input.cacheWriteTokens)
  const bucketTotal = read + uncached + write

  const rawParts: Array<{ key: ContextBreakdownSegment["key"]; tokens: number }> = [
    { key: "cacheRead", tokens: read },
    { key: "uncachedInput", tokens: uncached },
    { key: "cacheWrite", tokens: write },
  ]
  const segments: ContextBreakdownSegment[] =
    totalBarSpan > 0 && bucketTotal > 0
      ? rawParts
          .filter((part) => part.tokens > 0)
          .map((part) => ({
            key: part.key,
            tokens: Math.round((usedTokens * part.tokens) / bucketTotal),
            widthPct: Math.round(((totalBarSpan * part.tokens) / bucketTotal) * 10) / 10,
          }))
      : []

  return { usedTokens, limitTokens, occupancyPct, tone, segments }
}

/** Combine active session telemetry and global daily usage into one UI view model. */
export interface ConversationContextSessionTargetInput {
  selectedSource: { kind: "task" | "session"; id: string; directory?: string } | null
  board?: {
    task?: { id?: string; sessionID?: string; directory?: string } | null
    sessionInvocationTopology?: {
      nodes?: ReadonlyArray<{ sessionID?: string; kind?: string } | null> | null
    } | null
  } | null
  activeDirectory?: string
}

/**
 * Resolve the physical Session whose turn/step counts and context diagnostics
 * represent the selected conversation. Direct sessions use their own ID;
 * Expert Squad Tasks execute in their child `orchestrator` Session rather than
 * the empty Task root Session.
 */
export function resolveConversationContextSessionTarget(
  input: ConversationContextSessionTargetInput,
): { sessionID: string; directory: string } | null {
  const source = input.selectedSource
  if (!source) return null
  if (source.kind === "session") {
    const directory = String(source.directory || input.activeDirectory || "").trim()
    return directory ? { sessionID: source.id, directory } : null
  }
  const task = input.board?.task
  if (!task || typeof task !== "object" || String(task.id || "").trim() !== source.id) {
    return null
  }
  const nodes = input.board?.sessionInvocationTopology?.nodes
  const orchestratorSessionID = Array.isArray(nodes)
    ? String(
        nodes.find(
          (node) => node && node.kind === "orchestrator" && typeof node.sessionID === "string" && node.sessionID.trim(),
        )?.sessionID || "",
      ).trim()
    : ""
  const sessionID = orchestratorSessionID || String(task.sessionID || "").trim()
  const directory = String(task.directory || source.directory || input.activeDirectory || "").trim()
  return sessionID && directory ? { sessionID, directory } : null
}

export function deriveFloatingTelemetrySnapshot(input: FloatingTelemetryInput): FloatingTelemetrySnapshot {
  const sessionBilled =
    finiteNonNegative(input.sessionUsage.inputTokens) +
    finiteNonNegative(input.sessionUsage.cacheReadTokens) +
    finiteNonNegative(input.sessionUsage.cacheWriteTokens)
  const sessionHasMetrics = sessionBilled > 0 || finiteNonNegative(input.sessionUsage.tokens) > 0
  const globalHasMetrics =
    !!input.globalToday &&
    (finiteNonNegative(input.globalToday.tokens.total) > 0 ||
      finiteNonNegative(input.globalToday.tokens.cacheRead) > 0 ||
      finiteNonNegative(input.globalToday.calls) > 0)

  const canInspectSession = input.hasSelectedConversation
  let effectiveScope: TelemetryScope
  if (input.preferredScope === "session") {
    effectiveScope = canInspectSession ? "session" : "global"
  } else if (input.preferredScope === "global") {
    effectiveScope = "global"
  } else {
    effectiveScope = canInspectSession && (sessionHasMetrics || !globalHasMetrics) ? "session" : "global"
  }

  const modelFull =
    (effectiveScope === "session" ? input.sessionUsage.latestModel : "") ||
    input.composerModel.trim() ||
    input.sessionUsage.latestModel ||
    ""
  const modelCompact = formatCompactModelName(modelFull)
  const modelLimit = resolveModelContextLimit(input.providerCatalog, modelFull)

  if (effectiveScope === "global" && input.globalToday) {
    const t = input.globalToday.tokens
    const kv = computeKvCacheMetrics({
      inputTokens: t.input,
      outputTokens: t.output,
      reasoningTokens: t.reasoning,
      cacheReadTokens: t.cacheRead,
      cacheWriteTokens: t.cacheWrite,
    })
    return {
      effectiveScope: "global",
      canInspectSession,
      kv,
      context: computeContextWindowMetrics({
        usedTokens: canInspectSession ? input.sessionUsage.latestContextTokens : 0,
        limitTokens: modelLimit,
        cacheReadTokens: input.sessionUsage.cacheReadTokens,
        uncachedInputTokens: input.sessionUsage.inputTokens,
        cacheWriteTokens: input.sessionUsage.cacheWriteTokens,
      }),
      totalTokens: finiteNonNegative(t.total),
      costUSD: finiteNonNegative(input.globalToday.costUSD),
      estimated: false,
      requests: finiteNonNegative(input.globalToday.calls),
      modelFull,
      modelCompact,
      activeAgentCount: Math.max(0, Math.floor(input.activeAgentCount)),
      totalAgentCount: Math.max(0, Math.floor(input.totalAgentCount)),
      gitBranch: String(input.gitBranch || "").trim(),
      permissionMode: input.permissionMode ?? null,
    }
  }

  const kv = computeKvCacheMetrics({
    inputTokens: input.sessionUsage.inputTokens,
    outputTokens: input.sessionUsage.outputTokens,
    reasoningTokens: input.sessionUsage.reasoningTokens,
    cacheReadTokens: input.sessionUsage.cacheReadTokens,
    cacheWriteTokens: input.sessionUsage.cacheWriteTokens,
  })
  const context = computeContextWindowMetrics({
    usedTokens: input.sessionUsage.latestContextTokens,
    limitTokens: modelLimit,
    cacheReadTokens: kv.cacheReadTokens,
    uncachedInputTokens: kv.uncachedInputTokens,
    cacheWriteTokens: kv.cacheWriteTokens,
  })

  return {
    effectiveScope: canInspectSession ? "session" : "global",
    canInspectSession,
    kv,
    context,
    totalTokens: finiteNonNegative(input.sessionUsage.tokens),
    costUSD: finiteNonNegative(input.sessionUsage.costUSD),
    estimated: Boolean(input.sessionUsage.estimated),
    requests: null,
    modelFull,
    modelCompact,
    activeAgentCount: Math.max(0, Math.floor(input.activeAgentCount)),
    totalAgentCount: Math.max(0, Math.floor(input.totalAgentCount)),
    gitBranch: String(input.gitBranch || "").trim(),
    permissionMode: input.permissionMode ?? null,
  }
}
