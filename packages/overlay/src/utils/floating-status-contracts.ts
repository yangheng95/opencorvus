import { computeLiveStreamingTokensPerSec, type ResolvedStepThroughput } from "@opencorvus-ai/util/token-throughput"
import type { ContextCategoryBreakdown, ContextCategoryKey, SessionContextComposition, SessionThroughputSummary, SubagentContextBreakdown } from "../services/session-context"
import { type PromptUsage, type UsageAggregate } from "./format-usage"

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
  completeness: SessionContextComposition["completeness"] | null
  provenance: SessionContextComposition["provenance"] | null
  usedTokens: number
  limitTokens: number | null
  limitSource: ContextLimitSource
  usableLimitTokens: number | null
  /** A partial composition cannot establish remaining capacity. */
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

interface GlobalTodayTotalsLike {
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
  /** Canonical server-billed usage for the selected session (`GET /session/:id/usage`), excluding copied fork history (R6-07). */
  authoritativeSessionUsage?: GlobalTodayTotalsLike | null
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
  authoritativeSession: boolean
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
