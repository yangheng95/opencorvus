// ── Composer & Global Telemetry Kernel (aligned with DeepSeek Harness `dsh`) ──
//
// Pure calculations for the Key-Value (KV) prefix cache hit rate, session
// activity counts, context-window occupancy meter, and active context
// composition breakdown. Independent of SolidJS and the Document Object Model
// (DOM) for deterministic unit testing.

import type { ContextCategoryBreakdown, ContextCategoryKey, SessionContextComposition, SubagentContextBreakdown } from "../services/session-context"
import { distinctIdentitySuffix } from "./identity-suffix"
import { formatTokenCount, latestPromptUsage, promptTokenCount, type PromptUsage } from "./format-usage"
import {
  type TelemetryScope,
  type ContextPressureTone,
  type ContextLimitSource,
  type TokenBucketSnapshot,
  type ContextCompositionBarSegment,
  type ContextCategoryRowMetrics,
  type DisambiguatedSubagentContextRow,
  type KvCacheMetrics,
  type ContextWindowMetrics,
  type ProviderCatalogLike,
  type FloatingTelemetryInput,
  type FloatingTelemetrySnapshot,
  CONTEXT_WARN_THRESHOLD_PCT,
  CONTEXT_CRITICAL_THRESHOLD_PCT,
  computeThroughputDisplayMetrics,
} from "./floating-status-contracts"
export {
  type TelemetryScope,
  type ContextBarSegmentKey,
  type ContextLimitSource,
  type ContextCompositionBarSegment,
  type DisambiguatedSubagentContextRow,
  type FloatingTelemetryInput,
  type FloatingTelemetrySnapshot,
  createContextRefreshQueue,
  resolveConversationContextSessionTarget,
  type HudSurfaceVariant,
  resolveHudConversationSource,
} from "./floating-status-contracts"

const CANONICAL_CATEGORY_ORDER: readonly ContextCategoryKey[] = [
  "system",
  "user",
  "assistant",
  "compaction",
  "skill",
  "tool",
  "subagent",
  "unattributed_prefix",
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

export function formatExactTokens(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(finiteNonNegative(value)))
}

/** Strip leading provider prefix for compact resting display (`openai/gpt-6.2-sol` -> `gpt-6.2-sol`). */
function formatCompactModelName(modelRef: string): string {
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

function disambiguateSubagentCompositionRows(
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

export type ContextBreakdownUnavailableKey =
  | "floating_hud.ctx.no_breakdown_yet"
  | "floating_hud.ctx.breakdown_pending"
  | "floating_hud.ctx.breakdown_unavailable"

/** Select the context-composition fallback copy from live connectivity and token state. */
export function resolveContextBreakdownUnavailableKey(input: {
  connected: boolean
  usedTokens: number
}): ContextBreakdownUnavailableKey {
  if (input.usedTokens <= 0) return "floating_hud.ctx.no_breakdown_yet"
  return input.connected ? "floating_hud.ctx.breakdown_pending" : "floating_hud.ctx.breakdown_unavailable"
}

export function computeContextWindowMetrics(input: {
  composition?: SessionContextComposition | null
  prompt?: PromptUsage
  limitTokens: number | null
}): ContextWindowMetrics {
  const comp = input.composition ?? null
  // Even an empty post-checkpoint composition supersedes the prior window's prompt.
  const hasComposition = comp !== null
  const partial = comp?.completeness === "partial"
  const rawUsedTokens = comp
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

  const byCategory = new Map<ContextCategoryKey, ContextCategoryBreakdown>()
  for (const cat of comp?.categories ?? []) {
    byCategory.set(cat.key, cat)
  }

  const knownCategorySum = CANONICAL_CATEGORY_ORDER.reduce(
    (sum, key) => sum + finiteNonNegative(byCategory.get(key)?.tokens),
    0,
  )
  const usedTokens = Math.max(rawUsedTokens, knownCategorySum)
  const residualTokens = hasComposition && !partial ? Math.max(0, usedTokens - knownCategorySum) : 0
  if (residualTokens > 0) {
    const existing = byCategory.get("unattributed_prefix")
    const combinedTokens = finiteNonNegative(existing?.tokens) + residualTokens
    byCategory.set("unattributed_prefix", {
      key: "unattributed_prefix",
      tokens: combinedTokens,
      chars: finiteNonNegative(existing?.chars),
      sharePct: usedTokens > 0 ? Math.round((combinedTokens / usedTokens) * 1000) / 10 : 0,
      itemCount: finiteNonNegative(existing?.itemCount),
    })
  }

  const occupancyPct =
    usedTokens > 0 && limitTokens ? Math.min(100, Math.round((usedTokens / limitTokens) * 100)) : null

  const tone: ContextPressureTone =
    occupancyPct !== null && occupancyPct >= CONTEXT_CRITICAL_THRESHOLD_PCT
      ? "bad"
      : occupancyPct !== null && occupancyPct >= CONTEXT_WARN_THRESHOLD_PCT
        ? "warn"
        : "normal"

  const positiveSum = CANONICAL_CATEGORY_ORDER.reduce(
    (sum, key) => sum + finiteNonNegative(byCategory.get(key)?.tokens),
    0,
  )
  const windowDenominator =
    limitTokens !== null
      ? Math.max(limitTokens, usedTokens)
      : usedTokens
  const freeTokens = !partial && limitTokens !== null ? Math.max(0, limitTokens - usedTokens) : null
  const freeWindowPct =
    freeTokens !== null && windowDenominator > 0 ? (freeTokens / windowDenominator) * 100 : null
  const usableRemainingTokens =
    !partial && usableLimitTokens !== null ? Math.max(0, usableLimitTokens - usedTokens) : null

  const categories: ContextCategoryRowMetrics[] = []
  if (hasComposition) {
    for (const key of CANONICAL_CATEGORY_ORDER) {
      const existing = byCategory.get(key)
      if (existing) {
        const tokens = finiteNonNegative(existing.tokens)
        if (key === "unattributed_prefix" && tokens <= 0) continue
        const windowPct =
          windowDenominator > 0
            ? (tokens / windowDenominator) * 100
            : existing.sharePct
        categories.push({ ...existing, tokens, windowPct })
      } else if (key !== "compaction" && key !== "unattributed_prefix") {
        categories.push({ key, tokens: 0, chars: 0, sharePct: 0, windowPct: 0, itemCount: 0 })
      }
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
    completeness: comp?.completeness ?? null,
    provenance: comp?.provenance ?? null,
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

export function deriveFloatingTelemetrySnapshot(input: FloatingTelemetryInput): FloatingTelemetrySnapshot {
  const authoritativeSession = input.authoritativeSessionUsage ?? null
  const sessionBilled = authoritativeSession
    ? finiteNonNegative(authoritativeSession.tokens.input) +
      finiteNonNegative(authoritativeSession.tokens.cacheRead) +
      finiteNonNegative(authoritativeSession.tokens.cacheWrite)
    : finiteNonNegative(input.sessionUsage.inputTokens) +
      finiteNonNegative(input.sessionUsage.cacheReadTokens) +
      finiteNonNegative(input.sessionUsage.cacheWriteTokens)
  const sessionTotalTokens = authoritativeSession
    ? finiteNonNegative(authoritativeSession.tokens.total)
    : finiteNonNegative(input.sessionUsage.tokens)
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
    sessionTotalTokens > 0 ||
    (authoritativeSession !== null && finiteNonNegative(authoritativeSession.calls) > 0) ||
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
      : authoritativeSession
        ? {
            totalTokens: authoritativeSession.tokens.total,
            inputTokens: authoritativeSession.tokens.input,
            outputTokens: authoritativeSession.tokens.output,
            reasoningTokens: authoritativeSession.tokens.reasoning,
            cacheReadTokens: authoritativeSession.tokens.cacheRead,
            cacheWriteTokens: authoritativeSession.tokens.cacheWrite,
          }
        : { ...input.sessionUsage, totalTokens: input.sessionUsage.tokens },
  )

  return {
    effectiveScope,
    canInspectSession,
    authoritativeSession: !daily && authoritativeSession !== null,
    kv,
    context,
    throughput: daily ? null : sessionThroughputMetrics,
    totalTokens: kv.totalAllTokens,
    costUSD: finiteNonNegative(
      daily ? input.globalToday?.costUSD : authoritativeSession ? authoritativeSession.costUSD : input.sessionUsage.costUSD,
    ),
    estimated: !daily && !authoritativeSession && Boolean(input.sessionUsage.estimated),
    requests: daily
      ? input.globalToday
        ? finiteNonNegative(input.globalToday.calls)
        : null
      : authoritativeSession
        ? finiteNonNegative(authoritativeSession.calls)
        : null,
    modelFull,
    modelCompact,
    activeAgentCount: Math.max(0, Math.floor(input.activeAgentCount)),
    totalAgentCount: Math.max(0, Math.floor(input.totalAgentCount)),
    gitBranch: String(input.gitBranch || "").trim(),
    permissionMode: input.permissionMode ?? null,
  }
}
