// ── Floating Status HUD Telemetry Kernel ──
//
// Pure calculations for the global floating Key-Value (KV) prefix cache and
// runtime status bar. Independent of SolidJS and the Document Object Model
// (DOM) so every formula can be verified with deterministic unit tests.

import type { UsageAggregate } from "./format-usage"

export type TelemetryScope = "session" | "global"
export type KvCacheTone = "good" | "warn" | "bad" | "neutral"
export type KvCacheHealthVerdict = "healthy" | "degraded" | "cold" | "warming"
export type ContextPressureTone = "accent" | "warn" | "bad" | "neutral"

export interface TokenBucketSnapshot {
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface KvCacheSegment {
  key: "cacheRead" | "cacheWrite" | "uncachedInput" | "output"
  tokens: number
  sharePct: number
  barWidthPct: number
}

export interface KvCacheMetrics {
  totalPromptTokens: number
  totalAllTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  uncachedInputTokens: number
  outputTokens: number
  reasoningTokens: number
  /** Percentage of prompt tokens served from KV prefix cache, or null when no prompt tokens exist yet. */
  hitRatePct: number | null
  tone: KvCacheTone
  verdict: KvCacheHealthVerdict
  segments: KvCacheSegment[]
}

export interface ContextWindowMetrics {
  usedTokens: number
  limitTokens: number | null
  occupancyPct: number | null
  tone: ContextPressureTone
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

export const KV_HEALTHY_THRESHOLD_PCT = 80
export const KV_DEGRADED_THRESHOLD_PCT = 40
export const CONTEXT_WARN_THRESHOLD_PCT = 70
export const CONTEXT_CRITICAL_THRESHOLD_PCT = 88

function finiteNonNegative(value: unknown): number {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/** Format a provider/model reference into a compact model identifier for the resting pill. */
export function formatCompactModelName(modelRef: string): string {
  const trimmed = String(modelRef || "").trim()
  if (!trimmed) return ""
  const slash = trimmed.indexOf("/")
  if (slash > 0 && slash < trimmed.length - 1) {
    return trimmed.slice(slash + 1)
  }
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

/**
 * Compute Key-Value (KV) prefix cache metrics matching backend `SessionContextDiagnostics`:
 *   totalPromptTokens = inputTokens + cacheReadTokens + cacheWriteTokens
 *   hitRatePct        = (cacheReadTokens / totalPromptTokens) * 100
 */
export function computeKvCacheMetrics(buckets: TokenBucketSnapshot): KvCacheMetrics {
  const uncachedInputTokens = finiteNonNegative(buckets.inputTokens)
  const outputTokens = finiteNonNegative(buckets.outputTokens)
  const reasoningTokens = finiteNonNegative(buckets.reasoningTokens)
  const cacheReadTokens = finiteNonNegative(buckets.cacheReadTokens)
  const cacheWriteTokens = finiteNonNegative(buckets.cacheWriteTokens)

  const totalPromptTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
  const totalAllTokens = totalPromptTokens + outputTokens

  const hitRatePct = totalPromptTokens > 0 ? round1((cacheReadTokens / totalPromptTokens) * 100) : null

  let tone: KvCacheTone = "neutral"
  let verdict: KvCacheHealthVerdict = "warming"
  if (hitRatePct !== null) {
    if (hitRatePct >= KV_HEALTHY_THRESHOLD_PCT) {
      tone = "good"
      verdict = "healthy"
    } else if (hitRatePct >= KV_DEGRADED_THRESHOLD_PCT) {
      tone = "warn"
      verdict = "degraded"
    } else {
      tone = "bad"
      verdict = "cold"
    }
  }

  const rawSegments: Array<{ key: KvCacheSegment["key"]; tokens: number }> = [
    { key: "cacheRead", tokens: cacheReadTokens },
    { key: "cacheWrite", tokens: cacheWriteTokens },
    { key: "uncachedInput", tokens: uncachedInputTokens },
    { key: "output", tokens: outputTokens },
  ]

  const shares = rawSegments.map((item) =>
    totalAllTokens > 0 ? (item.tokens / totalAllTokens) * 100 : 0,
  )

  // Apply a modest visual floor (2%) to non-zero tiny slices while keeping total width <= 100%.
  const MIN_VISIBLE_WIDTH = 2
  const barWidths = shares.map((share, idx) =>
    rawSegments[idx]!.tokens > 0 && share < MIN_VISIBLE_WIDTH ? MIN_VISIBLE_WIDTH : share,
  )
  const barSum = barWidths.reduce((sum, width) => sum + width, 0)
  const normalizedWidths =
    barSum > 100 ? barWidths.map((width) => round1((width / barSum) * 100)) : barWidths.map(round1)

  const segments: KvCacheSegment[] = rawSegments.map((item, idx) => ({
    key: item.key,
    tokens: item.tokens,
    sharePct: round1(shares[idx]!),
    barWidthPct: item.tokens > 0 ? normalizedWidths[idx]! : 0,
  }))

  return {
    totalPromptTokens,
    totalAllTokens,
    cacheReadTokens,
    cacheWriteTokens,
    uncachedInputTokens,
    outputTokens,
    reasoningTokens,
    hitRatePct,
    tone,
    verdict,
    segments,
  }
}

export function computeContextWindowMetrics(input: {
  usedTokens: number
  limitTokens: number | null
}): ContextWindowMetrics {
  const usedTokens = finiteNonNegative(input.usedTokens)
  const limitTokens =
    input.limitTokens !== null && Number.isFinite(input.limitTokens) && input.limitTokens > 0
      ? input.limitTokens
      : null

  if (usedTokens <= 0) {
    return { usedTokens: 0, limitTokens, occupancyPct: null, tone: "neutral" }
  }
  if (!limitTokens) {
    return { usedTokens, limitTokens: null, occupancyPct: null, tone: "accent" }
  }

  const rawPct = (usedTokens / limitTokens) * 100
  const occupancyPct = Math.min(100, round1(rawPct))
  const tone: ContextPressureTone =
    occupancyPct >= CONTEXT_CRITICAL_THRESHOLD_PCT
      ? "bad"
      : occupancyPct >= CONTEXT_WARN_THRESHOLD_PCT
        ? "warn"
        : "accent"

  return { usedTokens, limitTokens, occupancyPct, tone }
}

/** Combine active session telemetry and global daily usage into one UI view model. */
export function deriveFloatingTelemetrySnapshot(input: FloatingTelemetryInput): FloatingTelemetrySnapshot {
  const sessionPromptTokens =
    finiteNonNegative(input.sessionUsage.inputTokens) +
    finiteNonNegative(input.sessionUsage.cacheReadTokens) +
    finiteNonNegative(input.sessionUsage.cacheWriteTokens)
  const sessionHasMetrics = sessionPromptTokens > 0 || finiteNonNegative(input.sessionUsage.tokens) > 0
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
    // Auto mode: show live session metrics whenever a conversation is open and has data
    // (or global has nothing yet); gracefully surface Today Global on Home / Mission Board / cold chats.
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
