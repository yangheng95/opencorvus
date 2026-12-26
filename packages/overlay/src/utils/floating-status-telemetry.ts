// ── Composer & Global Telemetry Kernel (aligned with DeepSeek Harness `dsh`) ──
//
// Pure calculations for the Key-Value (KV) prefix cache hit rate, session
// activity counts, context-window occupancy meter, and active context
// composition breakdown. Independent of SolidJS and the Document Object Model
// (DOM) for deterministic unit testing.

import {
  computeLiveStreamingTokensPerSec,
  type ResolvedStepThroughput,
} from "@opencorvus-ai/util/token-throughput"
import type {
  ContextCategoryBreakdown,
  ContextCategoryKey,
  SessionContextComposition,
  SessionThroughputSummary,
  SubagentContextBreakdown,
} from "../services/session-context"
import { distinctIdentitySuffix } from "./identity-suffix"
import { formatTokenCount, latestPromptUsage, promptTokenCount, type PromptUsage, type UsageAggregate } from "./format-usage"

export type TelemetryScope = "session" | "global"
export type ContextPressureTone = "normal" | "warn" | "bad"
export type ContextBarSegmentKey = ContextCategoryKey | "used" | "free"
export type ContextLimitSource = "model" | "runtime_budget" | null

export interface TokenBucketSnapshot {
  totalTokens: number
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface ContextCompositionBarSegment {
  key: ContextBarSegmentKey
  tokens: number
  /** Percentage of active used context tokens (0–100); 0 for `free`. */
  sharePct: number
  /** Percentage of total model context window when limit is known (0–100), else share of used tokens. */
  windowPct: number
  /** Proportional width percentage along the full bar track (0–100). */
  widthPct: number
}

export interface ContextCategoryRowMetrics extends ContextCategoryBreakdown {
  /** Percentage of total model context window when limit is known (0–100), else `sharePct`. */
  windowPct: number
}

export interface DisambiguatedSubagentContextRow extends SubagentContextBreakdown {
  displayLabel: string
  roleBadge: string | null
  suffix: string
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
  healthy: boolean
  /** Detailed honest percentage string (up to 1 decimal place, extending precision on near-100 partial hits), or null. */
  hitRateDetailed: string | null
}

export interface ContextWindowMetrics {
  usedTokens: number
  limitTokens: number | null
  limitSource: ContextLimitSource
  usableLimitTokens: number | null
  /** Remaining unused tokens (`Math.max(0, limitTokens - usedTokens)`) when `limitTokens` is known, or `null`. */
  freeTokens: number | null
  /** Remaining unused percentage of the full window (`0–100`) when `limitTokens` is known, or `null`. */
  freeWindowPct: number | null
  /** Remaining tokens before auto-compaction budget (`Math.max(0, usableLimitTokens - usedTokens)`) when known, or `null`. */
  usableRemainingTokens: number | null
  /** Whole-number occupancy percentage (0–100) when model context limit is known, or null. */
  occupancyPct: number | null
  tone: ContextPressureTone
  barSegments: ContextCompositionBarSegment[]
  categories: ContextCategoryRowMetrics[]
  subagents: DisambiguatedSubagentContextRow[]
  hasComposition: boolean
}

export interface LiveThroughputInput {
  readonly active: boolean
  readonly messageID: string
  readonly firstDeltaAt: number | null
  readonly lastDeltaAt: number | null
  readonly estimatedTokens: number
}

export interface SettledThroughputInput extends ResolvedStepThroughput {
  readonly partID: string
  readonly messageID: string
  readonly source: "sse" | "hydrated"
  readonly receivedAt: number
}

export interface ThroughputDisplayMetrics {
  /** Numeric rate. The selected locale and live marker belong to the display. */
  readonly rateValue: number
  /** True while displaying a live client-estimated streaming rate (`~tok/s`). */
  readonly isLive: boolean
  /** Latest settled step throughput when available. */
  readonly latest: ResolvedStepThroughput | null
  /** Weighted multi-step session average `tok/s` when `measuredSteps >= 2`, else `null`. */
  readonly averageTokensPerSec: number | null
  readonly measuredSteps: number
  readonly totalOutputTokens: number
  readonly totalGenerationMs: number
  readonly averageFirstTokenMs: number | null
  /** Live streaming numerator/denominator when `isLive` is true. */
  readonly liveEstimatedTokens: number
  readonly liveElapsedMs: number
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
    models?: Record<string, { id?: string; limit?: { context?: number; input?: number } } | undefined>
  }>
}

export interface FloatingTelemetryInput {
  preferredScope: TelemetryScope | "auto"
  hasSelectedConversation: boolean
  sessionUsage: UsageAggregate
  /** Target conversation session's own latest prompt (excludes child subagent cards so subagents never pollute parent context occupancy). */
  targetSessionPrompt?: PromptUsage
  /** Whether a concrete target conversation sessionID has been resolved (when true, missing targetSessionPrompt means 0 rather than child-card fallback). */
  hasTargetSession?: boolean
  /** Authoritative active context composition from `GET /session/:id/context` when available. */
  sessionComposition?: SessionContextComposition | null
  /** Authoritative multi-step throughput summary from `GET /session/:id/context` when available. */
  sessionThroughput?: SessionThroughputSummary | null
  /** Monotonic timestamp (`performance.now()`) when `sessionThroughput` started loading. */
  sessionThroughputFetchedAt?: number
  /** Live streaming throughput state for the target conversation session only. */
  liveThroughput?: LiveThroughputInput | null
  /** Latest settled `step-finish` throughput observed via SSE or hydration for the target session. */
  settledThroughput?: SettledThroughputInput | null
  /** Current monotonic clock (`performance.now()`) for live streaming rate evaluation. */
  liveNowMs?: number
  globalToday?: GlobalTodayTotalsLike | null
  composerModel: string
  providerCatalog?: ProviderCatalogLike | null
  activeAgentCount: number
  totalAgentCount: number
  gitBranch?: string | null
  permissionMode?: "ask" | "workspace_auto" | "full_access" | null
}

export interface FloatingTelemetrySnapshot {
  effectiveScope: TelemetryScope
  canInspectSession: boolean
  kv: KvCacheMetrics
  context: ContextWindowMetrics
  throughput: ThroughputDisplayMetrics | null
  totalTokens: number
  costUSD: number
  estimated: boolean
  requests: number | null
  modelFull: string
  modelCompact: string
  activeAgentCount: number
  totalAgentCount: number
  gitBranch: string
  permissionMode: "ask" | "workspace_auto" | "full_access" | null
}

export const CONTEXT_WARN_THRESHOLD_PCT = 75
export const CONTEXT_CRITICAL_THRESHOLD_PCT = 90

const CANONICAL_CATEGORY_ORDER: readonly ContextCategoryKey[] = [
  "system",
  "user",
  "assistant",
  "compaction",
  "skill",
  "tool",
  "subagent",
]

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

/** Use the locale's compact thresholds, including Chinese ten-thousands. */
export function formatCompactTokens(value: number, locale: string): string {
  return formatTokenCount(finiteNonNegative(value), locale)
}

export function createContextRefreshQueue(
  read: (signal: AbortSignal) => Promise<void>,
  delay: number,
  schedule: (run: () => void, ms: number) => () => void,
) {
  let active: AbortController | undefined
  let cancelTimer: (() => void) | undefined
  let pending = false
  async function drain() {
    cancelTimer?.()
    cancelTimer = undefined
    if (active) {
      pending = true
      return
    }
    const controller = new AbortController()
    active = controller
    try {
      await read(controller.signal)
    } finally {
      if (active === controller) {
        active = undefined
        if (pending) {
          pending = false
          void drain()
        }
      }
    }
  }
  return {
    request(coalesce: boolean) {
      if (!coalesce) return void drain()
      // The first revision owns the deadline. Later changes share the read.
      cancelTimer ??= schedule(() => void drain(), delay)
    },
    cancel() {
      cancelTimer?.()
      cancelTimer = undefined
      pending = false
      active?.abort()
      active = undefined
    },
  }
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
  models: Record<string, { id?: string; limit?: { context?: number; input?: number } } | undefined> | undefined,
  modelID: string,
): number | null {
  if (!models) return null
  // Match session diagnostics: display the raw window separately from the
  // server's usableLimitTokens (after output reserve, input and config caps).
  const windowSize = (limit?: { context?: number; input?: number }) =>
    finiteNonNegative(limit?.context) || finiteNonNegative(limit?.input)
  const direct = windowSize(models[modelID]?.limit)
  if (direct > 0) return direct
  for (const key of Object.keys(models)) {
    const entry = models[key]
    if (entry?.id === modelID) {
      const limit = windowSize(entry.limit)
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
    return limit
  }

  for (const provider of providers) {
    const limit = lookupProviderModelContextLimit(provider?.models, modelID)
    if (limit) return limit
  }
  return null
}

/**
 * Extract the latest single-session PromptUsage strictly from cards owned by
 * `targetSessionID` so child subagent turns never overwrite the parent window's
 * context occupancy reading before backend diagnostics settle.
 */
export function latestPromptForSessionCards(
  cards: Record<string, { sessionID?: string; usage?: { latestPrompt?: PromptUsage } } | undefined>,
  targetSessionID: string,
): PromptUsage | undefined {
  const target = targetSessionID.trim()
  if (!target) return undefined
  let latest: PromptUsage | undefined
  for (const card of Object.values(cards)) {
    if (!card || card.sessionID !== target) continue
    latest = latestPromptUsage(latest, card.usage?.latestPrompt)
  }
  return latest
}

export function disambiguateSubagentCompositionRows(
  subagents: readonly SubagentContextBreakdown[],
): DisambiguatedSubagentContextRow[] {
  return subagents.map((entry) => {
    const cleanTitle = String(entry.title || "").trim()
    const cleanAgent = String(entry.agentID || "").trim() || entry.kind || "subagent"
    const hasDistinctTitle = Boolean(cleanTitle) && cleanTitle.toLowerCase() !== cleanAgent.toLowerCase()
    const baseLabel = hasDistinctTitle ? cleanTitle : cleanAgent
    const peerIDs = subagents
      .filter((peer) => {
        const peerTitle = String(peer.title || "").trim()
        const peerAgent = String(peer.agentID || "").trim() || peer.kind || "subagent"
        const peerHasDistinct = Boolean(peerTitle) && peerTitle.toLowerCase() !== peerAgent.toLowerCase()
        const peerBase = peerHasDistinct ? peerTitle : peerAgent
        return peerBase === baseLabel
      })
      .map((peer) => peer.sessionID)
    const suffix = peerIDs.length > 1 ? distinctIdentitySuffix(entry.sessionID, peerIDs) : ""
    return {
      ...entry,
      displayLabel: suffix ? `${baseLabel} · ${suffix}` : baseLabel,
      roleBadge: hasDistinctTitle ? cleanAgent : null,
      suffix,
    }
  })
}

export function computeKvCacheMetrics(buckets: TokenBucketSnapshot): KvCacheMetrics {
  const uncachedInputTokens = finiteNonNegative(buckets.inputTokens)
  const outputTokens = finiteNonNegative(buckets.outputTokens)
  const reasoningTokens = finiteNonNegative(buckets.reasoningTokens)
  const cacheReadTokens = finiteNonNegative(buckets.cacheReadTokens)
  const cacheWriteTokens = finiteNonNegative(buckets.cacheWriteTokens)

  const billedInputTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens
  return {
    billedInputTokens,
    totalAllTokens: finiteNonNegative(buckets.totalTokens),
    cacheReadTokens,
    cacheWriteTokens,
    uncachedInputTokens,
    outputTokens,
    reasoningTokens,
    healthy: billedInputTokens > 0 && cacheReadTokens / billedInputTokens >= 0.7,
    hitRateCompact: formatCacheHitPercent(cacheReadTokens, billedInputTokens, 0),
    hitRateDetailed: formatCacheHitPercent(cacheReadTokens, billedInputTokens, 1),
  }
}

export function computeContextWindowMetrics(input: {
  composition?: SessionContextComposition | null
  prompt?: PromptUsage
  limitTokens: number | null
}): ContextWindowMetrics {
  const comp = input.composition ?? null
  const hasComposition = Boolean(
    comp &&
      (comp.totalTokens > 0 ||
        comp.hasActivePrefix ||
        comp.subagentDetail.totalSubagents > 0 ||
        comp.categories.some((c) => c.tokens > 0 || c.itemCount > 0)),
  )

  const usedTokens = hasComposition && comp
    ? finiteNonNegative(comp.totalTokens)
    : input.prompt
      ? promptTokenCount(input.prompt)
      : 0

  const resolvedLimit = comp?.contextLimitTokens ?? input.limitTokens
  const modelLimitTokens =
    resolvedLimit !== null && Number.isFinite(resolvedLimit) && resolvedLimit > 0 ? resolvedLimit : null
  const usableRaw = comp?.usableLimitTokens ?? null
  const usableLimitTokens =
    usableRaw !== null && Number.isFinite(usableRaw) && usableRaw > 0 ? usableRaw : null
  const limitTokens = modelLimitTokens ?? usableLimitTokens
  const limitSource: ContextLimitSource =
    modelLimitTokens !== null ? "model" : usableLimitTokens !== null ? "runtime_budget" : null

  const occupancyPct =
    usedTokens > 0 && limitTokens ? Math.min(100, Math.round((usedTokens / limitTokens) * 100)) : null

  const tone: ContextPressureTone =
    occupancyPct !== null && occupancyPct >= CONTEXT_CRITICAL_THRESHOLD_PCT
      ? "bad"
      : occupancyPct !== null && occupancyPct >= CONTEXT_WARN_THRESHOLD_PCT
        ? "warn"
        : "normal"

  const byCategory = new Map<ContextCategoryKey, ContextCategoryBreakdown>()
  for (const cat of comp?.categories ?? []) {
    byCategory.set(cat.key, cat)
  }

  const positiveSum = CANONICAL_CATEGORY_ORDER.reduce(
    (sum, key) => sum + finiteNonNegative(byCategory.get(key)?.tokens),
    0,
  )
  const effectiveUsedTokens = positiveSum > 0 ? positiveSum : usedTokens
  const windowDenominator =
    limitTokens !== null
      ? Math.max(limitTokens, effectiveUsedTokens)
      : effectiveUsedTokens
  const freeTokens = limitTokens !== null ? Math.max(0, limitTokens - effectiveUsedTokens) : null
  const freeWindowPct =
    freeTokens !== null && windowDenominator > 0 ? (freeTokens / windowDenominator) * 100 : null
  const usableRemainingTokens =
    usableLimitTokens !== null ? Math.max(0, usableLimitTokens - effectiveUsedTokens) : null

  const categories: ContextCategoryRowMetrics[] = []
  for (const key of CANONICAL_CATEGORY_ORDER) {
    const existing = byCategory.get(key)
    if (existing) {
      const tokens = finiteNonNegative(existing.tokens)
      const windowPct =
        windowDenominator > 0
          ? (tokens / windowDenominator) * 100
          : existing.sharePct
      categories.push({ ...existing, windowPct })
    } else if (key !== "compaction") {
      categories.push({ key, tokens: 0, chars: 0, sharePct: 0, windowPct: 0, itemCount: 0 })
    }
  }

  const barSegments: ContextCompositionBarSegment[] = []
  if (positiveSum > 0 && windowDenominator > 0) {
    for (const key of CANONICAL_CATEGORY_ORDER) {
      const cat = byCategory.get(key)
      const tokens = finiteNonNegative(cat?.tokens)
      if (tokens <= 0) continue
      const sharePct = cat?.sharePct ?? Math.round((tokens / positiveSum) * 1000) / 10
      const windowPct = (tokens / windowDenominator) * 100
      barSegments.push({
        key,
        tokens,
        sharePct,
        windowPct,
        widthPct: windowPct,
      })
    }
  } else if (usedTokens > 0 && windowDenominator > 0) {
    const windowPct = (usedTokens / windowDenominator) * 100
    barSegments.push({
      key: "used",
      tokens: usedTokens,
      sharePct: 100,
      windowPct,
      widthPct: windowPct,
    })
  }
  if (freeTokens !== null && freeTokens > 0 && windowDenominator > 0) {
    const windowPct = (freeTokens / windowDenominator) * 100
    barSegments.push({
      key: "free",
      tokens: freeTokens,
      sharePct: 0,
      windowPct,
      widthPct: windowPct,
    })
  }

  const subagents = comp ? disambiguateSubagentCompositionRows(comp.subagentDetail.subagents) : []

  return {
    usedTokens,
    limitTokens,
    limitSource,
    usableLimitTokens,
    freeTokens,
    freeWindowPct,
    usableRemainingTokens,
    occupancyPct,
    tone,
    barSegments,
    categories,
    subagents,
    hasComposition,
  }
}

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

export function computeThroughputDisplayMetrics(input: {
  sessionThroughput?: SessionThroughputSummary | null
  sessionThroughputFetchedAt?: number
  liveStream?: LiveThroughputInput | null
  latestSettled?: SettledThroughputInput | null
  nowMs?: number
}): ThroughputDisplayMetrics | null {
  const { sessionThroughput, liveStream, latestSettled } = input
  const fetchedAt =
    typeof input.sessionThroughputFetchedAt === "number" && Number.isFinite(input.sessionThroughputFetchedAt)
      ? input.sessionThroughputFetchedAt
      : 0

  const sseIsNewer = Boolean(latestSettled && latestSettled.source === "sse" && latestSettled.receivedAt > fetchedAt)
  const latest: ResolvedStepThroughput | null = sseIsNewer
    ? latestSettled!
    : (sessionThroughput?.latest ?? latestSettled ?? null)

  const measuredSteps = sessionThroughput ? sessionThroughput.measuredSteps : latest ? 1 : 0
  const totalOutputTokens = sessionThroughput ? sessionThroughput.totalOutputTokens : (latest?.outputTokens ?? 0)
  const totalGenerationMs = sessionThroughput ? sessionThroughput.totalGenerationMs : (latest?.generationMs ?? 0)
  const averageTokensPerSec =
    sessionThroughput && sessionThroughput.measuredSteps >= 2 ? sessionThroughput.averageTokensPerSec : null
  const averageFirstTokenMs = sessionThroughput
    ? sessionThroughput.averageFirstTokenMs
    : (latest?.firstTokenMs ?? null)

  if (liveStream?.active && liveStream.firstDeltaAt !== null) {
    const fallbackNow = liveStream.lastDeltaAt ?? liveStream.firstDeltaAt
    const now = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : fallbackNow
    const liveElapsedMs = Math.max(0, now - liveStream.firstDeltaAt, fallbackNow - liveStream.firstDeltaAt)
    const liveRate = computeLiveStreamingTokensPerSec({
      estimatedTokens: liveStream.estimatedTokens,
      elapsedMs: liveElapsedMs,
    })
    if (liveRate !== null && liveRate > 0) {
      return {
        rateValue: liveRate,
        isLive: true,
        latest,
        averageTokensPerSec,
        measuredSteps,
        totalOutputTokens,
        totalGenerationMs,
        averageFirstTokenMs,
        liveEstimatedTokens: liveStream.estimatedTokens,
        liveElapsedMs,
      }
    }
  }

  if (!latest) return null
  if (!Number.isFinite(latest.tokensPerSec) || latest.tokensPerSec <= 0) return null
  return {
    rateValue: latest.tokensPerSec,
    isLive: false,
    latest,
    averageTokensPerSec,
    measuredSteps,
    totalOutputTokens,
    totalGenerationMs,
    averageFirstTokenMs,
    liveEstimatedTokens: 0,
    liveElapsedMs: 0,
  }
}

export type HudSurfaceVariant = "composer" | "floating"

/**
 * Non-conversation overview surfaces (`floating`, e.g. the Mission Board) always
 * report Global Today telemetry rather than leaking a hidden background
 * conversation's turns, tokens, or context meter.
 */
export function resolveHudConversationSource<T>(
  variant: HudSurfaceVariant,
  selectedSource: T | null,
): T | null {
  return variant === "composer" ? selectedSource : null
}

export function deriveFloatingTelemetrySnapshot(input: FloatingTelemetryInput): FloatingTelemetrySnapshot {
  const sessionBilled =
    finiteNonNegative(input.sessionUsage.inputTokens) +
    finiteNonNegative(input.sessionUsage.cacheReadTokens) +
    finiteNonNegative(input.sessionUsage.cacheWriteTokens)
  const sessionThroughputMetrics = input.hasSelectedConversation
    ? computeThroughputDisplayMetrics({
        sessionThroughput: input.sessionThroughput,
        sessionThroughputFetchedAt: input.sessionThroughputFetchedAt,
        liveStream: input.liveThroughput,
        latestSettled: input.settledThroughput,
        nowMs: input.liveNowMs,
      })
    : null
  const sessionHasMetrics =
    sessionBilled > 0 ||
    finiteNonNegative(input.sessionUsage.tokens) > 0 ||
    Boolean(sessionThroughputMetrics?.isLive)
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

  const sessionModel = input.sessionUsage.latestModel || input.composerModel.trim()
  const modelFull = effectiveScope === "session" ? sessionModel : ""
  const modelCompact = formatCompactModelName(modelFull)
  const prompt = canInspectSession
    ? input.hasTargetSession
      ? input.targetSessionPrompt
      : (input.targetSessionPrompt ?? input.sessionUsage.latestPrompt)
    : undefined
  const context = computeContextWindowMetrics({
    composition: canInspectSession ? input.sessionComposition : null,
    prompt,
    limitTokens: resolveModelContextLimit(input.providerCatalog, prompt?.model ?? sessionModel),
  })
  const daily = effectiveScope === "global"
  const today = input.globalToday?.tokens
  const kv = computeKvCacheMetrics(
    daily
      ? {
          totalTokens: today?.total ?? 0,
          inputTokens: today?.input ?? 0,
          outputTokens: today?.output ?? 0,
          reasoningTokens: today?.reasoning ?? 0,
          cacheReadTokens: today?.cacheRead ?? 0,
          cacheWriteTokens: today?.cacheWrite ?? 0,
        }
      : { ...input.sessionUsage, totalTokens: input.sessionUsage.tokens },
  )

  return {
    effectiveScope,
    canInspectSession,
    kv,
    context,
    throughput: daily ? null : sessionThroughputMetrics,
    totalTokens: kv.totalAllTokens,
    costUSD: finiteNonNegative(daily ? input.globalToday?.costUSD : input.sessionUsage.costUSD),
    estimated: !daily && Boolean(input.sessionUsage.estimated),
    requests: daily && input.globalToday ? finiteNonNegative(input.globalToday.calls) : null,
    modelFull,
    modelCompact,
    activeAgentCount: Math.max(0, Math.floor(input.activeAgentCount)),
    totalAgentCount: Math.max(0, Math.floor(input.totalAgentCount)),
    gitBranch: String(input.gitBranch || "").trim(),
    permissionMode: input.permissionMode ?? null,
  }
}
