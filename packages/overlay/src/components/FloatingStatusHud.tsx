// ── Composer & Global Telemetry Dock (aligned with DeepSeek Harness `dsh`) ──
//
// Three independent, whisper-quiet inline controls matching `dsh`'s
// `StatsPills.tsx` (ActivityPill, UsagePill) and `ContextMeter.tsx`:
//   1. Activity pill:   [gauge]    N turns M steps (· N active) -> Session statistics popover
//   2. Usage / KV pill: [database] 577K tok · Cache hit 64%     -> Token usage popover
//   3. Context meter:   [14px SVG ring] 21%                     -> Active context composition popover
//
// Primary variant ("composer") sits centered directly beneath the floating
// composer card inside `.chat-composer-stack` (exact `dsh` `InputBar.tsx`
// `.dock` geometry). Secondary variant ("floating") renders centered at the
// bottom only on non-composer workspace surfaces (e.g. Mission Board) and hides
// whenever Settings is open so it never overlaps scrolling configuration lists.

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js"
import { formatDurationCompact, formatTokensPerSecValue } from "@opencorvus-ai/util/token-throughput"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { cardTreeStore } from "../store/card-tree"
import { conversationAgentRecordsForSource } from "../store/conversation-agents"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { loadProviderInfo } from "../services/config-load"
import { hasOlderConversationHistory } from "../services/conversation"
import { currentPermissionMode } from "../services/permission-mode"
import {
  loadSessionContextDiagnostics,
  type ContextCategoryBreakdown,
  type ContextCategoryKey,
  type SessionContextComposition,
  type SessionContextDiagnosticsReport,
  type SubagentContextStatus,
} from "../services/session-context"
import { loadUsageStatistics, type UsageStatistics } from "../services/usage"
import { activeDirectory } from "../services/workspace"
import { conversationFactsVersion, projectedConversationMessageFacts, sessionThroughputState } from "../services/tree-writer"
import { formatDetailedCostUSD } from "../utils/format-usage"
import {
  deriveFloatingTelemetrySnapshot,
  formatCacheHitPercent,
  formatCompactTokens,
  formatExactTokens,
  latestPromptForSessionCards,
  resolveConversationContextSessionTarget,
  type ContextBarSegmentKey,
  type ContextCompositionBarSegment,
  type DisambiguatedSubagentContextRow,
  type TelemetryScope,
} from "../utils/floating-status-telemetry"
import { formatNumber, formatPercent, localeTag, t, tc } from "../utils/i18n"
import { Icon } from "./ui/Icon"
import { Popover } from "./ui/Popover"
import { StatusIndicator } from "./ui/StatusIndicator"

const GLOBAL_USAGE_SOFT_DEBOUNCE_MS = 12_000
const SESSION_CONTEXT_OPEN_SOFT_DEBOUNCE_MS = 4_000
const SESSION_CONTEXT_LIVE_DEBOUNCE_MS = 900
const LIVE_THROUGHPUT_TICK_MS = 250
/** Ring geometry matching `dsh` ContextMeter.tsx: 14px viewBox, r=5.5, 2px stroke. */
const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

type OpenPill = "activity" | "usage" | "context" | null

export interface FloatingStatusHudProps {
  variant: "composer" | "floating"
  goalHud?: () => JSX.Element
}

function activeConversationSessionTarget(): { sessionID: string; directory: string } | null {
  return resolveConversationContextSessionTarget({
    selectedSource: boardStore.selectedSource,
    board: boardStore.board,
    activeDirectory: activeDirectory(),
  })
}

function formatTokenCountCompact(value: number): string {
  return t("floating_hud.token_count", { count: formatCompactTokens(value) })
}

function formatTokenCountExact(value: number, locale: string): string {
  return t("floating_hud.token_count", { count: formatExactTokens(value, locale) })
}

function formatCompactChars(chars: number): string {
  return formatCompactTokens(chars)
}

function formatApproxTokens(tokens: number): string {
  if (tokens <= 0) return "0"
  return `~${formatCompactTokens(tokens)}`
}

function formatSharePercent(pct: number, tokens: number): string {
  if (tokens <= 0) return formatPercent(0)
  if (pct > 0 && pct < 0.1) return "<" + formatPercent(0.1)
  return formatPercent(pct)
}

function contextBarSegmentLabelKey(key: ContextBarSegmentKey): string {
  switch (key) {
    case "system":
      return "floating_hud.ctx.cat.system"
    case "user":
      return "floating_hud.ctx.cat.user"
    case "assistant":
      return "floating_hud.ctx.cat.assistant"
    case "compaction":
      return "floating_hud.ctx.cat.compaction"
    case "skill":
      return "floating_hud.ctx.cat.skill"
    case "tool":
      return "floating_hud.ctx.cat.tool"
    case "subagent":
      return "floating_hud.ctx.cat.subagent"
    case "free":
      return "floating_hud.ctx.cat.free"
    case "used":
      return "floating_hud.ctx.cat.used"
  }
}

function formatContextBarSegmentTitle(segment: ContextCompositionBarSegment, hasLimit: boolean): string {
  const label = t(contextBarSegmentLabelKey(segment.key))
  const tokens = formatApproxTokens(segment.tokens)
  if (segment.key === "free") {
    return t("floating_hud.ctx.segment_tooltip_free", {
      label,
      tokens,
      windowPct: formatSharePercent(segment.windowPct, segment.tokens),
    })
  }
  if (hasLimit) {
    return t("floating_hud.ctx.segment_tooltip_window", {
      label,
      tokens,
      windowPct: formatSharePercent(segment.windowPct, segment.tokens),
      sharePct: formatSharePercent(segment.sharePct, segment.tokens),
    })
  }
  return t("floating_hud.ctx.segment_tooltip_used", {
    label,
    tokens,
    sharePct: formatSharePercent(segment.sharePct, segment.tokens),
  })
}

function subagentStatusLabel(status: SubagentContextStatus): string {
  switch (status) {
    case "running":
      return t("floating_hud.ctx.status.running")
    case "completed":
      return t("floating_hud.ctx.status.completed")
    case "error":
      return t("floating_hud.ctx.status.error")
    case "idle":
      return t("floating_hud.ctx.status.idle")
  }
}

function isCategoryExpandable(
  key: ContextCategoryKey,
  comp: SessionContextComposition | null | undefined,
): boolean {
  if (!comp) return false
  switch (key) {
    case "system": {
      const prefTokens = comp.systemDetail.userPreferenceTokens ?? 0
      const nonZero =
        (comp.systemDetail.coreTokens > 0 ? 1 : 0) +
        (prefTokens > 0 ? 1 : 0) +
        (comp.systemDetail.memoryTokens > 0 ? 1 : 0) +
        (comp.systemDetail.runtimeTokens > 0 ? 1 : 0)
      return nonZero > 1
    }
    case "user":
      return comp.userDetail.mediaParts > 0 && comp.userDetail.textTokens > 0
    case "assistant":
      return comp.assistantDetail.reasoningTokens > 0
    case "compaction":
      return false
    case "skill":
      return (
        comp.skillDetail.skills.length > 0 ||
        comp.skillDetail.catalogTokens + comp.skillDetail.schemaTokens > 0
      )
    case "tool":
      return comp.toolDetail.tools.length > 0 || comp.toolDetail.schemaTokens > 0
    case "subagent":
      return comp.subagentDetail.subagents.length > 0 || comp.subagentDetail.schemaTokens > 0
  }
}

function formatCategoryMeta(
  cat: ContextCategoryBreakdown,
  comp: SessionContextComposition | null | undefined,
  locale: string,
): string {
  if (!comp) return ""
  switch (cat.key) {
    case "system": {
      const hasPrefs = (comp.systemDetail.userPreferenceTokens ?? 0) > 0
      const hasMem = comp.systemDetail.memoryTokens > 0
      if (hasPrefs && hasMem) return t("floating_hud.ctx.meta.has_preferences_and_memory")
      if (hasPrefs) return t("floating_hud.ctx.meta.has_preferences")
      if (hasMem) return t("floating_hud.ctx.meta.has_memory")
      return ""
    }
    case "user": {
      const count = comp.userDetail.activeMessages
      if (count <= 0) return ""
      const base = tc("floating_hud.ctx.meta.user_msgs", count, {
        count: count.toLocaleString(locale),
      })
      if (comp.userDetail.mediaParts > 0) {
        const media = tc("floating_hud.ctx.meta.media_parts", comp.userDetail.mediaParts, {
          count: comp.userDetail.mediaParts.toLocaleString(locale),
        })
        return `${base} · ${media}`
      }
      return base
    }
    case "assistant": {
      const steps = comp.assistantDetail.activeSteps
      if (steps <= 0) return ""
      const base = tc("floating_hud.steps_count", steps, {
        count: steps.toLocaleString(locale),
      })
      return comp.assistantDetail.reasoningTokens > 0
        ? `${base} · ${t("floating_hud.ctx.meta.has_reasoning")}`
        : base
    }
    case "compaction":
      return cat.itemCount > 0
        ? tc("floating_hud.ctx.meta.compactions", cat.itemCount, {
            count: cat.itemCount.toLocaleString(locale),
          })
        : ""
    case "skill": {
      const { loadedSkillsCount, mountedSkills } = comp.skillDetail
      if (loadedSkillsCount > 0) {
        return t("floating_hud.ctx.meta.skills_loaded_of", {
          loaded: loadedSkillsCount.toLocaleString(locale),
          mounted: Math.max(loadedSkillsCount, mountedSkills).toLocaleString(locale),
        })
      }
      if (mountedSkills > 0) {
        return t("floating_hud.ctx.meta.skills_mounted", {
          count: mountedSkills.toLocaleString(locale),
        })
      }
      return ""
    }
    case "tool": {
      const { exposedTools, activeToolCalls } = comp.toolDetail
      if (activeToolCalls > 0) {
        return t("floating_hud.ctx.meta.tools_defs_calls", {
          defs: exposedTools.toLocaleString(locale),
          calls: activeToolCalls.toLocaleString(locale),
        })
      }
      if (exposedTools > 0) {
        return t("floating_hud.ctx.meta.tools_defs_only", {
          defs: exposedTools.toLocaleString(locale),
        })
      }
      return ""
    }
    case "subagent": {
      const { totalSubagents, runningSubagents } = comp.subagentDetail
      if (totalSubagents <= 0) return ""
      const base = tc("floating_hud.ctx.meta.subagents_count", totalSubagents, {
        count: totalSubagents.toLocaleString(locale),
      })
      if (runningSubagents > 0) {
        const running = tc("floating_hud.meta.agents_running", runningSubagents, {
          count: runningSubagents.toLocaleString(locale),
        })
        return `${base} · ${running}`
      }
      return base
    }
  }
}

export function FloatingStatusHud(props: FloatingStatusHudProps): JSX.Element {
  const [openPill, setOpenPill] = createSignal<OpenPill>(null)
  const [preferredScope, setPreferredScope] = createSignal<TelemetryScope | "auto">("auto")
  const [usageReading, setUsageReading] = createSignal<{
    authorityRevision: number
    loadedAt: number
    stats: UsageStatistics
  }>()
  const globalToday = () => {
    const reading = usageReading()
    return reading?.authorityRevision === captureApiAuthority().revision ? reading : undefined
  }
  const [sessionContext, setSessionContext] = createSignal<SessionContextDiagnosticsReport | null>(null)
  const [sessionContextFetchedAt, setSessionContextFetchedAt] = createSignal(0)
  const [liveClockMs, setLiveClockMs] = createSignal(0)
  const [expandedCategories, setExpandedCategories] = createSignal<Partial<Record<ContextCategoryKey, boolean>>>({})

  let globalController: AbortController | undefined
  let contextController: AbortController | undefined
  let globalDebounceTimer: number | undefined
  let contextLiveDebounceTimer: number | undefined
  let lastContextLoadedKey = ""
  let lastContextLoadedAt = 0

  const selectedSource = createMemo(() => boardStore.selectedSource)
  const sessionTarget = createMemo(() => activeConversationSessionTarget())

  const agentInfo = createMemo(() => {
    const source = selectedSource()
    if (!source) return { active: 0, total: 0, signature: "" }
    const records = conversationAgentRecordsForSource(source)
    const sessions = new Map<string, string>()
    const sigParts: string[] = []
    for (const record of records) {
      sessions.set(record.sessionID, record.status)
      sigParts.push(`${record.sessionID}:${record.status}:${record.activity.length}`)
    }
    let active = 0
    for (const status of sessions.values()) {
      if (status === "running" || status === "pending") active += 1
    }
    return { active, total: sessions.size, signature: sigParts.join("|") }
  })

  const targetThroughputState = createMemo(() => {
    const target = sessionTarget()
    if (!target) return { live: null, latestSettled: null }
    return sessionThroughputState(target.sessionID)
  })

  createEffect(() => {
    const live = targetThroughputState().live
    if (!live?.active || live.firstDeltaAt === null) return
    setLiveClockMs(performance.now())
    const timer = window.setInterval(() => {
      setLiveClockMs(performance.now())
    }, LIVE_THROUGHPUT_TICK_MS)
    onCleanup(() => {
      window.clearInterval(timer)
    })
  })

  // Track message identities, settled usage revisions, and subagent execution
  // state so tool completions within an existing message and child subagent
  // progress both keep `sessionContext` current without polling.
  const messageIdentity = createMemo(() => {
    conversationFactsVersion()
    const target = sessionTarget()
    if (!target) return ""
    return projectedConversationMessageFacts([target.sessionID]).map(message => message.id).sort().join(",")
  })
  const contextRefreshTarget = createMemo(
    () => {
      const target = sessionTarget()
      const targetKey = appStore.connected && target ? JSON.stringify([captureApiAuthority().revision, target.sessionID, target.directory]) : ""
      const settledPartID = target ? (targetThroughputState().latestSettled?.partID ?? "") : ""
      const usageRev = targetKey
        ? `${cardTreeStore.usageAggregate.tokens}:${cardTreeStore.usageAggregate.latestPrompt?.orderKey ?? ""}:${settledPartID}`
        : ""
      const agentRev = targetKey ? agentInfo().signature : ""
      return {
        targetKey,
        revision: targetKey
          ? [
              messageIdentity(),
              usageRev,
              agentRev,
            ].join("::")
          : "",
      }
    },
    undefined,
    { equals: (previous, next) => previous.targetKey === next.targetKey && previous.revision === next.revision },
  )

  const targetSessionPrompt = createMemo(() => {
    conversationFactsVersion()
    const target = sessionTarget()
    if (!target) return undefined
    return latestPromptForSessionCards(cardTreeStore.cards, target.sessionID)
  })

  const snapshot = createMemo(() => {
    const rtThroughput = targetThroughputState()
    return deriveFloatingTelemetrySnapshot({
      preferredScope: preferredScope(),
      hasSelectedConversation: !!selectedSource(),
      sessionUsage: cardTreeStore.usageAggregate,
      hasTargetSession: !!sessionTarget(),
      targetSessionPrompt: targetSessionPrompt(),
      sessionComposition: sessionContext()?.composition ?? null,
      sessionThroughput: sessionContext()?.throughput ?? null,
      sessionThroughputFetchedAt: sessionContextFetchedAt(),
      liveThroughput: rtThroughput.live,
      settledThroughput: rtThroughput.latestSettled,
      liveNowMs: rtThroughput.live?.active && rtThroughput.live.firstDeltaAt !== null ? liveClockMs() : undefined,
      globalToday: globalToday()?.stats.current.summary ?? null,
      composerModel: appStore.composerModel,
      providerCatalog: appStore.providerCatalog,
      activeAgentCount: agentInfo().active,
      totalAgentCount: agentInfo().total,
      gitBranch: typeof boardStore.vcs?.branch === "string" ? boardStore.vcs.branch : "",
      permissionMode: currentPermissionMode() ?? null,
    })
  })

  function cancelGlobalRefresh(): void {
    if (globalDebounceTimer !== undefined) {
      window.clearTimeout(globalDebounceTimer)
      globalDebounceTimer = undefined
    }
    globalController?.abort()
    globalController = undefined
  }

  function cancelContextRefresh(): void {
    if (contextLiveDebounceTimer !== undefined) {
      window.clearTimeout(contextLiveDebounceTimer)
      contextLiveDebounceTimer = undefined
    }
    contextController?.abort()
    contextController = undefined
  }

  async function refreshGlobalToday(force = false): Promise<void> {
    if (!appStore.connected) return
    const cached = globalToday()
    if (!force && cached && Date.now() - cached.loadedAt < GLOBAL_USAGE_SOFT_DEBOUNCE_MS) return
    cancelGlobalRefresh()
    const controller = new AbortController()
    globalController = controller
    const authority = captureApiAuthority()
    try {
      const stats = await loadUsageStatistics({
        period: "day",
        signal: controller.signal,
        authority,
      })
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setUsageReading({ authorityRevision: authority.revision, loadedAt: Date.now(), stats })
    } catch {
      // Keep previous reading quietly if unavailable.
    } finally {
      if (globalController === controller) globalController = undefined
    }
  }

  async function refreshSessionContext(force = true): Promise<void> {
    const currentTarget = contextRefreshTarget()
    const cacheKey = `${currentTarget.targetKey}:${currentTarget.revision}`
    if (
      !force &&
      sessionContext() &&
      snapshot().activeAgentCount === 0 &&
      lastContextLoadedKey === cacheKey &&
      Date.now() - lastContextLoadedAt < SESSION_CONTEXT_OPEN_SOFT_DEBOUNCE_MS
    ) {
      return
    }
    if (contextLiveDebounceTimer !== undefined) {
      window.clearTimeout(contextLiveDebounceTimer)
      contextLiveDebounceTimer = undefined
    }
    contextController?.abort()
    contextController = undefined
    const target = sessionTarget()
    if (!appStore.connected || !target) {
      setSessionContext(null)
      lastContextLoadedKey = ""
      lastContextLoadedAt = 0
      return
    }
    const controller = new AbortController()
    contextController = controller
    const authority = captureApiAuthority()
    const requestStartedAt = performance.now()
    try {
      const report = await loadSessionContextDiagnostics({
        sessionID: target.sessionID,
        directory: target.directory,
        signal: controller.signal,
        authority,
      })
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setSessionContext(report)
      setSessionContextFetchedAt(requestStartedAt)
      lastContextLoadedKey = cacheKey
      lastContextLoadedAt = Date.now()
    } catch {
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setSessionContext(null)
      setSessionContextFetchedAt(0)
    } finally {
      if (contextController === controller) contextController = undefined
    }
  }

  createEffect(() => {
    if (!appStore.connected) {
      cancelGlobalRefresh()
      cancelContextRefresh()
      return
    }
    void refreshGlobalToday(false)
  })

  createEffect(() => {
    const tokens = cardTreeStore.usageAggregate.tokens
    if (!appStore.connected || tokens <= 0) return
    if (globalDebounceTimer !== undefined) window.clearTimeout(globalDebounceTimer)
    globalDebounceTimer = window.setTimeout(() => {
      globalDebounceTimer = undefined
      void refreshGlobalToday(false)
    }, GLOBAL_USAGE_SOFT_DEBOUNCE_MS)
  })

  createEffect(
    on(contextRefreshTarget, (current, previous) => {
      if (current.targetKey !== previous?.targetKey) {
        setSessionContext(null)
        setSessionContextFetchedAt(0)
        setExpandedCategories({})
        void refreshSessionContext(true)
        return
      }
      if (agentInfo().active > 0 && sessionContext() !== null) {
        if (contextLiveDebounceTimer !== undefined) window.clearTimeout(contextLiveDebounceTimer)
        contextLiveDebounceTimer = window.setTimeout(() => {
          contextLiveDebounceTimer = undefined
          void refreshSessionContext(true)
        }, SESSION_CONTEXT_LIVE_DEBOUNCE_MS)
        return
      }
      void refreshSessionContext(true)
    }),
  )

  createEffect(
    on([openPill, () => snapshot().effectiveScope], ([active, scope]) => {
      if (active === null) return
      if (active === "context" && appStore.connected && !appStore.providerCatalog) {
        void loadProviderInfo().catch(() => {
          // The measured input count remains available without a confirmed limit.
        })
      }
      if (active === "activity" || active === "context" || scope === "session") {
        void refreshSessionContext(false)
      }
      if (active === "usage" && scope === "global") {
        void refreshGlobalToday(false)
      }
    }),
  )

  onCleanup(() => {
    cancelGlobalRefresh()
    cancelContextRefresh()
  })

  const locale = createMemo(() => localeTag())
  const liveRunning = createMemo(() => snapshot().activeAgentCount > 0)
  const runningCountText = createMemo(() =>
    liveRunning()
      ? tc("floating_hud.meta.agents_running", snapshot().activeAgentCount, {
          count: snapshot().activeAgentCount.toLocaleString(locale()),
        })
      : "",
  )

  const activityCountsText = createMemo(() => {
    const diag = sessionContext()
    if (!diag) return ""
    return t("floating_hud.stats_counts", {
      turns: tc("floating_hud.turns_count", diag.userMessages, { count: diag.userMessages.toLocaleString(locale()) }),
      steps: tc("floating_hud.steps_count", diag.assistantMessages, {
        count: diag.assistantMessages.toLocaleString(locale()),
      }),
    })
  })

  const showActivityPill = createMemo(
    () => snapshot().canInspectSession && snapshot().effectiveScope === "session" && Boolean(activityCountsText()),
  )

  const hasUsageTokens = createMemo(
    () => snapshot().kv.billedInputTokens > 0 || snapshot().kv.outputTokens > 0 || snapshot().totalTokens > 0,
  )

  const showUsagePill = createMemo(() => hasUsageTokens() || Boolean(snapshot().throughput?.isLive))

  const speedPillText = createMemo(() => {
    const tput = snapshot().throughput
    if (!tput?.rateValue) return null
    return t("floating_hud.throughput.rate", { rate: tput.rateValue })
  })

  const throughputLatestDetail = createMemo(() => {
    const tput = snapshot().throughput
    if (!tput) return ""
    if (tput.isLive) {
      return t("floating_hud.throughput.live_detail", {
        tokens: formatCompactTokens(tput.liveEstimatedTokens),
        duration: formatDurationCompact(tput.liveElapsedMs),
      })
    }
    if (!tput.latest) return ""
    return t("floating_hud.throughput.step_detail", {
      tokens: formatExactTokens(tput.latest.outputTokens, locale()),
      duration: formatDurationCompact(tput.latest.generationMs),
    })
  })

  const throughputBasisTitle = createMemo(() => {
    const tput = snapshot().throughput
    if (!tput) return undefined
    if (tput.isLive) return t("floating_hud.throughput.basis_live_hint")
    if (!tput.latest) return undefined
    return tput.latest.basis === "decode"
      ? t("floating_hud.throughput.basis_decode_hint")
      : t("floating_hud.throughput.basis_step_hint")
  })

  const throughputAverageRateText = createMemo(() => {
    const tput = snapshot().throughput
    if (!tput || tput.averageTokensPerSec === null || tput.measuredSteps < 2) return null
    const formatted = formatTokensPerSecValue(tput.averageTokensPerSec)
    return formatted ? t("floating_hud.throughput.rate", { rate: formatted }) : null
  })

  const throughputAverageDetail = createMemo(() => {
    const tput = snapshot().throughput
    if (!tput || tput.averageTokensPerSec === null || tput.measuredSteps < 2) return ""
    return t("floating_hud.throughput.avg_detail", {
      tokens: formatCompactTokens(tput.totalOutputTokens),
      duration: formatDurationCompact(tput.totalGenerationMs),
      steps: tput.measuredSteps.toLocaleString(locale()),
    })
  })

  const throughputFirstTokenText = createMemo(() => {
    const tput = snapshot().throughput
    if (!tput || tput.isLive || !tput.latest || tput.latest.firstTokenMs === null) return null
    return formatDurationCompact(tput.latest.firstTokenMs)
  })

  const showContextMeter = createMemo(
    () =>
      snapshot().canInspectSession &&
      (snapshot().context.usedTokens > 0 || snapshot().context.subagents.length > 0),
  )

  const hasAnyPill = createMemo(() => showActivityPill() || showUsagePill() || showContextMeter())
  const shouldRenderDock = createMemo(() => Boolean(props.goalHud) || hasAnyPill())

  const partialUsage = () => snapshot().effectiveScope === "session" && hasOlderConversationHistory()
  const usageScopeLabel = () =>
    snapshot().effectiveScope === "global"
      ? t("floating_hud.scope.global_prefix")
      : partialUsage()
        ? t("floating_hud.scope.loaded")
        : ""
  const usageTotalCompact = createMemo(() => formatTokenCountCompact(snapshot().totalTokens))
  const usageTotalExact = createMemo(() => formatTokenCountExact(snapshot().totalTokens, locale()))

  const cacheHitPillText = createMemo(() => {
    const pct = snapshot().kv.hitRateCompact
    return pct === null ? null : t("floating_hud.cache_hit_pill", { percent: pct })
  })

  const contextReading = createMemo(() => {
    const ctx = snapshot().context
    if (ctx.occupancyPct !== null) return formatPercent(Number(ctx.occupancyPct), 6)
    if (ctx.usedTokens <= 0 && ctx.limitTokens) return "0%"
    return formatApproxTokens(ctx.usedTokens)
  })

  const contextFiguresTitle = createMemo(() => {
    const ctx = snapshot().context
    const loc = locale()
    if (ctx.limitTokens && ctx.usableLimitTokens) {
      return t("floating_hud.context_usable_hint", {
        used: formatExactTokens(ctx.usedTokens, loc),
        limit: formatExactTokens(ctx.limitTokens, loc),
        usable: formatExactTokens(ctx.usableLimitTokens, loc),
      })
    }
    return t("floating_hud.context_exact_hint", {
      used: formatExactTokens(ctx.usedTokens, loc),
    })
  })

  const ringStrokeDasharray = createMemo(() => {
    const pct = snapshot().context.occupancyPct
    if (pct === null) {
      if (snapshot().context.usedTokens <= 0) return `0 ${RING_CIRCUMFERENCE}`
      // Unknown capacity: subtle 28% accent arc so the ring reads cleanly without claiming a fake % limit.
      return `${RING_CIRCUMFERENCE * 0.28} ${RING_CIRCUMFERENCE}`
    }
    return `${(RING_CIRCUMFERENCE * pct) / 100} ${RING_CIRCUMFERENCE}`
  })

  const topTools = createMemo(() => (sessionContext()?.topToolsByOutputChars ?? []).slice(0, 3))

  function isCategoryOpen(key: ContextCategoryKey): boolean {
    const explicit = expandedCategories()[key]
    if (explicit !== undefined) return explicit
    const comp = sessionContext()?.composition
    if (!comp) return false
    // Auto-expand subagents when present and loaded skills when compact (<=4) so
    // per-subagent & loaded-skill stats are immediately scannable upon opening.
    if (key === "subagent" && comp.subagentDetail.subagents.length > 0) return true
    if (key === "skill" && comp.skillDetail.loadedSkillsCount > 0 && comp.skillDetail.loadedSkillsCount <= 4) {
      return true
    }
    return false
  }

  function toggleCategory(key: ContextCategoryKey): void {
    const current = isCategoryOpen(key)
    setExpandedCategories((prev) => ({ ...prev, [key]: !current }))
  }

  function setPillOpen(pill: Exclude<OpenPill, null>, next: boolean): void {
    setOpenPill(next ? pill : openPill() === pill ? null : openPill())
  }

  function handleScopeSwitch(next: TelemetryScope): void {
    setPreferredScope(next)
    if (next === "global") {
      void refreshGlobalToday(true)
    } else {
      void refreshSessionContext()
    }
  }

  function handleOpenFullUsage(): void {
    setOpenPill(null)
    void openConfigDialog("usage").catch(() => {})
  }

  function renderSubagentRow(sa: DisambiguatedSubagentContextRow): JSX.Element {
    const loc = locale()
    const handoffText =
      sa.parentContextTokens > 0
        ? t("floating_hud.ctx.sub.subagent_handoff", { tokens: formatCompactTokens(sa.parentContextTokens) })
        : t("floating_hud.ctx.sub.subagent_handoff_zero")
    const ownText = t("floating_hud.ctx.sub.subagent_own_ctx", {
      tokens: formatCompactTokens(sa.ownContextTokens),
    })
    const stepsText = tc("floating_hud.steps_count", sa.steps, {
      count: sa.steps.toLocaleString(loc),
    })
    const hitText =
      sa.cacheHitRatePct !== null && sa.totalPromptTokens > 0
        ? t("floating_hud.ctx.sub.subagent_cache_hit", { percent: formatPercent(Math.round(sa.cacheHitRatePct)) })
        : ""
    const tooltip = t("floating_hud.ctx.sub.subagent_tooltip", {
      label: sa.roleBadge ? `${sa.displayLabel} (${sa.roleBadge})` : sa.displayLabel,
      status: subagentStatusLabel(sa.status),
      handoff: formatExactTokens(sa.parentContextTokens, loc),
      own: formatExactTokens(sa.ownContextTokens, loc),
      total: formatExactTokens(sa.totalTokens, loc),
    })

    return (
      <div class="oc-ctx-subagent" data-ui="floating-status-hud-subagent-row" title={tooltip}>
        <div class="oc-ctx-subagent__top">
          <span class="oc-ctx-subagent__identity">
            <span class="oc-ctx-subagent__dot" data-status={sa.status} aria-hidden="true" />
            <span class="oc-ctx-subagent__name">{sa.displayLabel}</span>
            <Show when={sa.roleBadge}>
              {(badge) => <span class="oc-ctx-subagent__badge">{badge()}</span>}
            </Show>
          </span>
          <span class="oc-ctx-subagent__handoff">{handoffText}</span>
        </div>
        <div class="oc-ctx-subagent__meta">
          <span>{ownText}</span>
          <span class="oc-ctx-subagent__dot-sep" aria-hidden="true">
            ·
          </span>
          <span>{stepsText}</span>
          <Show when={hitText}>
            <span class="oc-ctx-subagent__dot-sep" aria-hidden="true">
              ·
            </span>
            <span>{hitText}</span>
          </Show>
        </div>
      </div>
    )
  }

  function renderCategoryBreakdown(key: ContextCategoryKey, comp: SessionContextComposition): JSX.Element {
    const loc = locale()
    switch (key) {
      case "system":
        return (
          <div class="oc-ctx-sublist" data-ui="floating-status-hud-system-breakdown">
            <Show when={comp.systemDetail.coreTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.system_core")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.systemDetail.coreTokens)}</span>
              </div>
            </Show>
            <Show when={(comp.systemDetail.userPreferenceTokens ?? 0) > 0}>
              <button
                type="button"
                class="oc-ctx-subrow oc-ctx-subrow--action"
                data-ui="floating-status-hud-open-preferences"
                aria-label={t("floating_hud.ctx.sub.system_preferences_open")}
                onClick={() => {
                  setOpenPill(null)
                  void openConfigDialog("personal-preferences")
                }}
              >
                <span class="oc-ctx-subrow__label">
                  <span>{t("floating_hud.ctx.sub.system_preferences")}</span>
                  <Icon name="open-external" size="compact" />
                </span>
                <span class="oc-ctx-subrow__val">
                  {formatApproxTokens(comp.systemDetail.userPreferenceTokens ?? 0)}
                </span>
              </button>
            </Show>
            <Show when={comp.systemDetail.memoryTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.system_memory")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.systemDetail.memoryTokens)}</span>
              </div>
            </Show>
            <Show when={comp.systemDetail.runtimeTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.system_runtime")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.systemDetail.runtimeTokens)}</span>
              </div>
            </Show>
          </div>
        )
      case "user":
        return (
          <div class="oc-ctx-sublist">
            <div class="oc-ctx-subrow">
              <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.user_text")}</span>
              <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.userDetail.textTokens)}</span>
            </div>
            <Show when={comp.userDetail.mediaParts > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">
                  {t("floating_hud.ctx.sub.user_media", {
                    count: comp.userDetail.mediaParts.toLocaleString(loc),
                  })}
                </span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.userDetail.mediaTokens)}</span>
              </div>
            </Show>
          </div>
        )
      case "assistant":
        return (
          <div class="oc-ctx-sublist">
            <div class="oc-ctx-subrow">
              <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.assistant_text")}</span>
              <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.assistantDetail.textTokens)}</span>
            </div>
            <Show when={comp.assistantDetail.reasoningTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.assistant_reasoning")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.assistantDetail.reasoningTokens)}</span>
              </div>
            </Show>
          </div>
        )
      case "compaction":
        return null
      case "skill": {
        const catalogAndSchema = comp.skillDetail.catalogTokens + comp.skillDetail.schemaTokens
        return (
          <div class="oc-ctx-sublist" data-ui="floating-status-hud-skill-breakdown">
            <Show when={catalogAndSchema > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">
                  {t("floating_hud.ctx.sub.skill_catalog", {
                    count: comp.skillDetail.mountedSkills.toLocaleString(loc),
                  })}
                </span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(catalogAndSchema)}</span>
              </div>
            </Show>
            <For each={comp.skillDetail.skills}>
              {(sk) => (
                <div class="oc-ctx-subrow">
                  <span class="oc-ctx-subrow__label">
                    <span class="oc-ctx-subrow__code">{sk.name}</span>
                    <span class="oc-ctx-subrow__meta">
                      {`${sk.calls}×`}
                      <Show when={sk.filesLoaded > 0}>
                        {` · ${tc("floating_hud.ctx.sub.skill_files", sk.filesLoaded, {
                          count: sk.filesLoaded.toLocaleString(loc),
                        })}`}
                      </Show>
                    </span>
                  </span>
                  <span class="oc-ctx-subrow__val">{formatApproxTokens(sk.tokens)}</span>
                </div>
              )}
            </For>
          </div>
        )
      }
      case "tool":
        return (
          <div class="oc-ctx-sublist" data-ui="floating-status-hud-tool-breakdown">
            <Show when={comp.toolDetail.schemaTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">
                  {t("floating_hud.ctx.sub.tool_schemas", {
                    count: comp.toolDetail.exposedTools.toLocaleString(loc),
                  })}
                </span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.toolDetail.schemaTokens)}</span>
              </div>
            </Show>
            <For each={comp.toolDetail.tools}>
              {(tool) => (
                <div class="oc-ctx-subrow">
                  <span class="oc-ctx-subrow__label">
                    <span class="oc-ctx-subrow__code">{tool.tool}</span>
                    <span class="oc-ctx-subrow__meta">
                      {`${formatNumber(tool.calls)}×`}
                      <Show when={tool.errors > 0}>
                        {` · ${t("floating_hud.ctx.sub.tool_errors", {
                          count: tool.errors.toLocaleString(loc),
                        })}`}
                      </Show>
                    </span>
                  </span>
                  <span class="oc-ctx-subrow__val">{formatApproxTokens(tool.tokens)}</span>
                </div>
              )}
            </For>
          </div>
        )
      case "subagent":
        return (
          <div class="oc-ctx-sublist oc-ctx-sublist--agents" data-ui="floating-status-hud-subagent-breakdown">
            <Show when={comp.subagentDetail.schemaTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.subagent_schemas")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.subagentDetail.schemaTokens)}</span>
              </div>
            </Show>
            <For each={snapshot().context.subagents}>{(sa) => renderSubagentRow(sa)}</For>
          </div>
        )
    }
  }

  const dockContent = () => (
    <div
      class={props.variant === "composer" ? "oc-composer-dock" : "oc-global-dock"}
      data-ui="floating-status-hud"
      data-variant={props.variant}
      role="region"
      aria-label={t("floating_hud.region_aria")}
    >
      {/* 0. Continuous Goal Pill — single-source owner control mounted in composer HUD */}
      {props.goalHud?.()}

      {/* 1. Activity Pill — exact dsh ActivityPill (`gauge` icon + turns/steps + running pulse) */}
      <Show when={showActivityPill()}>
        <Popover.Root
          open={openPill() === "activity"}
          onOpenChange={(next) => setPillOpen("activity", next)}
          placement="top"
          gutter={8}
        >
          <Popover.Trigger
            as="button"
            type="button"
            class="oc-stat-pill"
            data-ui="floating-status-hud-activity"
            data-running={String(liveRunning())}
            aria-label={[activityCountsText(), runningCountText()].filter(Boolean).join(" · ")}
          >
            <Icon name="gauge" size="standard" />
            <span class="oc-stat-pill__label">
              <span class="oc-stat-pill__counts">
                {activityCountsText()}
                <Show when={liveRunning()}>
                  <span class="oc-stat-pill__sep" aria-hidden="true">
                    ·
                  </span>
                </Show>
              </span>
              <Show when={runningCountText()}>
                {(running) => <span class="oc-stat-pill__live">{running()}</span>}
              </Show>
            </span>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content class="oc-stat-dialog" data-ui="floating-status-hud-activity-popover">
              <div class="oc-stat-dialog__title">
                <span class="oc-stat-dialog__title-label">
                  <Icon name="gauge" size="standard" />
                  <span>{t("floating_hud.activity_title")}</span>
                </span>
                <span class="oc-stat-dialog__title-value">{activityCountsText()}</span>
              </div>
              <div class="oc-stat-dialog__rule" aria-hidden="true" />
              <dl class="oc-stat-dialog__details">
                <dt>{t("floating_hud.meta.agents")}</dt>
                <dd class="oc-stat-dialog__agents" data-running={String(liveRunning())}>
                  <Show when={liveRunning()}>
                    <StatusIndicator
                      status="running"
                      label={runningCountText()}
                      appearance="dot"
                      aria-hidden="true"
                    />
                  </Show>
                  <span>
                    {liveRunning()
                      ? runningCountText()
                      : snapshot().totalAgentCount > 0
                        ? tc("floating_hud.meta.agents_idle", snapshot().totalAgentCount, {
                            count: snapshot().totalAgentCount,
                          })
                        : t("floating_hud.meta.idle")}
                  </span>
                </dd>
                <Show when={sessionContext()?.latestStep}>
                  {(step) => (
                    <>
                      <dt>{t("floating_hud.diag.latest_step")}</dt>
                      <dd>
                        <Show
                          when={formatCacheHitPercent(step().cacheRead, step().totalPromptTokens, 1)}
                          fallback={t("floating_hud.diag.no_usage")}
                        >
                          {(rate) => formatPercent(Number(rate()), 6)}
                        </Show>
                      </dd>
                    </>
                  )}
                </Show>
                <Show when={sessionContext()}>
                  {(diag) => (
                    <>
                      <dt>{t("floating_hud.diag.multi_turn")}</dt>
                      <dd>{diag().cacheHealth.multiTurnSteps}</dd>
                      <dt>{t("floating_hud.diag.stalled")}</dt>
                      <dd>{diag().cacheHealth.stalledCacheSteps}</dd>
                      <dt>{t("floating_hud.diag.compactions")}</dt>
                      <dd>{diag().compactionCount}</dd>
                    </>
                  )}
                </Show>
                <Show when={snapshot().gitBranch}>
                  <dt>{t("floating_hud.meta.branch")}</dt>
                  <dd class="oc-stat-dialog__mono">{snapshot().gitBranch}</dd>
                </Show>
              </dl>
              <Show when={topTools().length > 0}>
                <div class="oc-stat-dialog__subrule" aria-hidden="true" />
                <div class="oc-stat-dialog__subhead">
                  <span>{t("floating_hud.top_tools")}</span>
                  <span>{t("floating_hud.top_tools_hint")}</span>
                </div>
                <dl class="oc-stat-dialog__details">
                  <For each={topTools()}>
                    {(tool) => (
                      <>
                        <dt class="oc-stat-dialog__mono">{tool.tool}</dt>
                        <dd>{`${formatNumber(tool.calls)}× · ${formatCompactChars(tool.outputChars)} · ${formatPercent(tool.sharePct)}`}</dd>
                      </>
                    )}
                  </For>
                </dl>
              </Show>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </Show>

      {/* 2. Usage & KV Cache Pill — exact dsh UsagePill (`database` icon + total tok · Cache hit N%) */}
      <Show when={showUsagePill()}>
        <Popover.Root
          open={openPill() === "usage"}
          onOpenChange={(next) => setPillOpen("usage", next)}
          placement="top"
          gutter={8}
        >
          <Popover.Trigger
            as="button"
            type="button"
            class="oc-stat-pill"
            data-ui="floating-status-hud-trigger"
            aria-label={[
              usageScopeLabel(),
              hasUsageTokens() ? usageTotalCompact() : null,
              hasUsageTokens() ? cacheHitPillText() : null,
              speedPillText(),
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <Icon name="database" size="standard" />
            <span class="oc-stat-pill__label">
              <Show when={usageScopeLabel()}>
                <span>{usageScopeLabel()}</span>
                <Show when={hasUsageTokens() || speedPillText()}>
                  <span class="oc-stat-pill__sep" aria-hidden="true">
                    ·
                  </span>
                </Show>
              </Show>
              <Show when={hasUsageTokens()}>
                <span>{usageTotalCompact()}</span>
              </Show>
              <Show when={hasUsageTokens() && cacheHitPillText()}>
                {(hitText) => (
                  <span class="oc-stat-pill__cache">
                    <span class="oc-stat-pill__sep" aria-hidden="true">
                      ·
                    </span>
                    <span>{hitText()}</span>
                  </span>
                )}
              </Show>
              <Show when={speedPillText()}>
                {(rateText) => (
                  <span
                    class="oc-stat-pill__speed"
                    classList={{ "oc-stat-pill__live": Boolean(snapshot().throughput?.isLive) }}
                    data-ui="floating-status-hud-speed"
                    data-live={String(Boolean(snapshot().throughput?.isLive))}
                  >
                    <Show when={hasUsageTokens()}>
                      <span class="oc-stat-pill__sep" aria-hidden="true">
                        ·
                      </span>
                    </Show>
                    <span>{rateText()}</span>
                  </span>
                )}
              </Show>
            </span>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content class="oc-stat-dialog" data-ui="floating-status-hud-popover">
              <div class="oc-stat-dialog__title">
                <span class="oc-stat-dialog__title-label">
                  <Icon name="database" size="standard" />
                  <span>
                    {snapshot().effectiveScope === "session"
                      ? t(partialUsage() ? "floating_hud.usage_title_loaded" : "floating_hud.usage_title")
                      : t("floating_hud.usage_title_global")}
                  </span>
                </span>
                <Show when={hasUsageTokens()}>
                  <span class="oc-stat-dialog__title-value">{usageTotalExact()}</span>
                </Show>
              </div>
              <div class="oc-stat-dialog__rule" aria-hidden="true" />
              <dl class="oc-stat-dialog__details">
                <Show when={snapshot().modelFull}>
                  <dt>{t("floating_hud.meta.model")}</dt>
                  <dd class="oc-stat-dialog__route">{snapshot().modelFull}</dd>
                </Show>
                <Show when={hasUsageTokens()}>
                  <Show when={snapshot().kv.hitRateDetailed !== null}>
                    <dt>{t("floating_hud.kv_hit_rate")}</dt>
                    <dd>{formatPercent(Number(snapshot().kv.hitRateDetailed), 6)}</dd>
                  </Show>
                  <dt>{t("floating_hud.bucket.uncached_input")}</dt>
                  <dd>{formatTokenCountExact(snapshot().kv.uncachedInputTokens, locale())}</dd>
                  <dt>{t("floating_hud.bucket.cache_read")}</dt>
                  <dd>{formatTokenCountExact(snapshot().kv.cacheReadTokens, locale())}</dd>
                  <Show when={snapshot().kv.cacheWriteTokens !== 0}>
                    <dt>{t("floating_hud.bucket.cache_write")}</dt>
                    <dd>{formatTokenCountExact(snapshot().kv.cacheWriteTokens, locale())}</dd>
                  </Show>
                  <dt>{t("floating_hud.bucket.output")}</dt>
                  <dd>
                    {formatTokenCountExact(snapshot().kv.outputTokens, locale())}
                    <Show when={snapshot().kv.reasoningTokens > 0}>
                      <span class="oc-stat-dialog__reasoning">
                        {t("floating_hud.bucket.reasoning_inline", {
                          tokens: formatTokenCountExact(snapshot().kv.reasoningTokens, locale()),
                        })}
                      </span>
                    </Show>
                  </dd>
                </Show>
                <Show when={speedPillText()}>
                  {(rateText) => (
                    <>
                      <dt>{t("floating_hud.throughput.speed")}</dt>
                      <dd title={throughputBasisTitle()} data-ui="floating-status-hud-speed-detail">
                        <span classList={{ "oc-stat-dialog__speed-live": Boolean(snapshot().throughput?.isLive) }}>
                          {rateText()}
                        </span>
                        <Show when={throughputLatestDetail()}>
                          {(detail) => <span class="oc-stat-dialog__reasoning">{detail()}</span>}
                        </Show>
                      </dd>
                    </>
                  )}
                </Show>
                <Show when={throughputAverageRateText()}>
                  {(avgText) => (
                    <>
                      <dt>{t("floating_hud.throughput.session_avg")}</dt>
                      <dd data-ui="floating-status-hud-speed-avg">
                        <span>{avgText()}</span>
                        <Show when={throughputAverageDetail()}>
                          {(detail) => <span class="oc-stat-dialog__reasoning">{detail()}</span>}
                        </Show>
                      </dd>
                    </>
                  )}
                </Show>
                <Show when={throughputFirstTokenText()}>
                  {(ttftText) => (
                    <>
                      <dt>{t("floating_hud.throughput.first_token")}</dt>
                      <dd data-ui="floating-status-hud-ttft">{ttftText()}</dd>
                    </>
                  )}
                </Show>
                <Show when={snapshot().effectiveScope === "global" && snapshot().requests !== null}>
                  <dt>{t("floating_hud.meta.requests")}</dt>
                  <dd>{formatExactTokens(snapshot().requests!, locale())}</dd>
                </Show>
                <Show when={snapshot().costUSD > 0}>
                  <dt>{t("floating_hud.meta.cost")}</dt>
                  <dd>{formatDetailedCostUSD(snapshot().costUSD)}</dd>
                </Show>
              </dl>
              <div class="oc-stat-dialog__foot">
                <div class="oc-stat-dialog__scopes" role="group" aria-label={t("floating_hud.scope.aria")}>
                  <Show when={snapshot().canInspectSession}>
                    <button
                      type="button"
                      class="oc-stat-dialog__scope-btn"
                      data-active={String(snapshot().effectiveScope === "session")}
                      onClick={() => handleScopeSwitch("session")}
                    >
                      {t("floating_hud.scope.session")}
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="oc-stat-dialog__scope-btn"
                    data-active={String(snapshot().effectiveScope === "global")}
                    onClick={() => handleScopeSwitch("global")}
                  >
                    {t("floating_hud.scope.global")}
                  </button>
                </div>
                <button type="button" class="oc-stat-dialog__link" onClick={handleOpenFullUsage}>
                  <span>{t("floating_hud.open_usage")}</span>
                  <Icon name="arrow-up-right" size="compact" />
                </button>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </Show>

      {/* 3. Context Meter & Active Context Composition Popover */}
      <Show when={showContextMeter()}>
        <Popover.Root
          open={openPill() === "context"}
          onOpenChange={(next) => setPillOpen("context", next)}
          placement="top"
          gutter={8}
        >
          <Popover.Trigger
            as="button"
            type="button"
            class="oc-stat-pill oc-ctx-pill"
            data-ui="floating-status-hud-context"
            data-tone={snapshot().context.tone}
            aria-label={t("floating_hud.context_aria", { value: contextReading() })}
          >
            <svg class="oc-ctx-ring" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
              <circle class="oc-ctx-ring__track" cx="7" cy="7" r={RING_RADIUS} />
              <circle
                class="oc-ctx-ring__fill"
                cx="7"
                cy="7"
                r={RING_RADIUS}
                stroke-dasharray={ringStrokeDasharray()}
                transform="rotate(-90 7 7)"
              />
            </svg>
            <span>{contextReading()}</span>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              class="oc-ctx-dialog"
              data-ui="floating-status-hud-context-popover"
              onOpenAutoFocus={(event) => event.preventDefault()}
            >
              <div class="oc-ctx-dialog__header">
                <span class="oc-ctx-dialog__headline">
                  {snapshot().context.occupancyPct !== null
                    ? t("floating_hud.context_used_label")
                    : t("floating_hud.context_window")}
                </span>
                <Show when={snapshot().context.occupancyPct !== null}>
                  <span class="oc-ctx-dialog__percent" data-tone={snapshot().context.tone}>
                    {formatPercent(Number(snapshot().context.occupancyPct), 6)}
                  </span>
                </Show>
                <span class="oc-ctx-dialog__figures" title={contextFiguresTitle()}>
                  <Show
                    when={snapshot().context.limitTokens}
                    fallback={formatApproxTokens(snapshot().context.usedTokens)}
                  >
                    {(limit) =>
                      `${formatApproxTokens(snapshot().context.usedTokens)} / ${formatCompactTokens(limit())}`
                    }
                  </Show>
                </span>
              </div>

              <div class="oc-ctx-dialog__bar" aria-hidden="true">
                <For each={snapshot().context.barSegments}>
                  {(segment) => (
                    <div
                      class="oc-ctx-dialog__segment"
                      data-category={segment.key}
                      style={{ width: `${segment.widthPct}%` }}
                      title={formatContextBarSegmentTitle(segment, snapshot().context.limitTokens !== null)}
                    />
                  )}
                </For>
              </div>

              <div class="oc-ctx-dialog__body" data-ui="floating-status-hud-context-categories">
                <For each={snapshot().context.categories}>
                  {(cat) => {
                    const comp = () => sessionContext()?.composition
                    const expandable = () => isCategoryExpandable(cat.key, comp())
                    const open = () => expandable() && isCategoryOpen(cat.key)
                    const meta = () => formatCategoryMeta(cat, comp(), locale())
                    const empty = () =>
                      cat.tokens <= 0 &&
                      !(cat.key === "subagent" && (comp()?.subagentDetail.totalSubagents ?? 0) > 0)
                    const rowTitle = () =>
                      cat.tokens > 0
                        ? formatContextBarSegmentTitle(
                            {
                              key: cat.key,
                              tokens: cat.tokens,
                              sharePct: cat.sharePct,
                              windowPct: cat.windowPct,
                              widthPct: cat.windowPct,
                            },
                            snapshot().context.limitTokens !== null,
                          )
                        : undefined

                    const rowInner = () => (
                      <>
                        <span class="oc-ctx-cat__lead">
                          <span class="oc-ctx-dialog__swatch" data-category={cat.key} aria-hidden="true" />
                          <span class="oc-ctx-cat__name">{t(contextBarSegmentLabelKey(cat.key))}</span>
                          <Show when={meta()}>
                            {(metaText) => <span class="oc-ctx-cat__meta">{metaText()}</span>}
                          </Show>
                        </span>
                        <span class="oc-ctx-cat__stats">
                          <span class="oc-ctx-cat__pct">{formatSharePercent(cat.windowPct, cat.tokens)}</span>
                          <span class="oc-ctx-cat__tokens">{formatApproxTokens(cat.tokens)}</span>
                          <span class="oc-ctx-cat__chevron" data-visible={String(expandable())} aria-hidden="true">
                            <Show when={expandable()}>
                              <Icon name={open() ? "chevron-down" : "chevron"} size="compact" />
                            </Show>
                          </span>
                        </span>
                      </>
                    )

                    return (
                      <div
                        class="oc-ctx-cat"
                        data-category={cat.key}
                        data-empty={String(empty())}
                        data-open={String(open())}
                      >
                        <Show
                          when={expandable()}
                          fallback={
                            <div
                              class="oc-ctx-cat__row"
                              data-ui={`floating-status-hud-cat-${cat.key}`}
                              title={rowTitle()}
                            >
                              {rowInner()}
                            </div>
                          }
                        >
                          <button
                            type="button"
                            class="oc-ctx-cat__row oc-ctx-cat__trigger"
                            data-ui={`floating-status-hud-cat-${cat.key}`}
                            aria-expanded={open()}
                            title={rowTitle()}
                            onClick={() => toggleCategory(cat.key)}
                          >
                            {rowInner()}
                          </button>
                        </Show>
                        <Show when={open() && comp()}>
                          {(activeComp) => renderCategoryBreakdown(cat.key, activeComp())}
                        </Show>
                      </div>
                    )
                  }}
                </For>
                <Show when={snapshot().context.freeTokens !== null}>
                  {(_) => {
                    const freeTokens = () => snapshot().context.freeTokens ?? 0
                    const freePct = () => snapshot().context.freeWindowPct ?? 0
                    const compactHeadroom = () => {
                      const ctx = snapshot().context
                      if (
                        ctx.usableRemainingTokens !== null &&
                        ctx.usableLimitTokens !== null &&
                        ctx.limitTokens !== null &&
                        ctx.usableLimitTokens < ctx.limitTokens &&
                        freeTokens() > 0
                      ) {
                        return t("floating_hud.ctx.meta.free_to_compact", {
                          tokens: formatCompactTokens(ctx.usableRemainingTokens),
                        })
                      }
                      return ""
                    }
                    return (
                      <div
                        class="oc-ctx-cat oc-ctx-cat--free"
                        data-category="free"
                        data-empty={String(freeTokens() <= 0)}
                      >
                        <div class="oc-ctx-cat__row" data-ui="floating-status-hud-cat-free">
                          <span class="oc-ctx-cat__lead">
                            <span class="oc-ctx-dialog__swatch" data-category="free" aria-hidden="true" />
                            <span class="oc-ctx-cat__name">{t("floating_hud.ctx.cat.free")}</span>
                            <Show when={compactHeadroom()}>
                              {(metaText) => <span class="oc-ctx-cat__meta">{metaText()}</span>}
                            </Show>
                          </span>
                          <span class="oc-ctx-cat__stats">
                            <span class="oc-ctx-cat__pct">{formatSharePercent(freePct(), freeTokens())}</span>
                            <span class="oc-ctx-cat__tokens">{formatApproxTokens(freeTokens())}</span>
                            <span class="oc-ctx-cat__chevron" data-visible="false" aria-hidden="true" />
                          </span>
                        </div>
                      </div>
                    )
                  }}
                </Show>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </Show>
    </div>
  )

  return (
    <Show when={shouldRenderDock()}>
      <Show when={props.variant === "floating"} fallback={dockContent()}>
        <div class="oc-global-dock-layer">{dockContent()}</div>
      </Show>
    </Show>
  )
}
