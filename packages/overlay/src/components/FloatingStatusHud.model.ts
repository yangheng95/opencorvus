import { createMemo, type JSX } from "solid-js"
import { appStore } from "../store/app"
import { openConfigDialog } from "../services/config-dialog-control"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import { hasOlderConversationHistory } from "../services/conversation"
import type { ContextCategoryKey } from "../services/session-context"
import { formatExactTokens, resolveContextBreakdownUnavailableKey, type TelemetryScope } from "../utils/floating-status-telemetry"
import { formatTokenRate, formatDurationCompact, formatPercent, localeTag, t, tc } from "../utils/i18n"
import { formatTokenCountCompact, formatTokenCountExact, formatApproxTokens } from "./FloatingStatusHud.format"
import { createCategoryRenderer } from "./FloatingStatusHud.categories"
import { createHudReadings, type OpenPill } from "./hud-readings"

/** Ring geometry matching `dsh` ContextMeter.tsx: 14px viewBox, r=5.5, 2px stroke. */
export const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

export interface FloatingStatusHudProps {
  variant: "composer" | "floating"
  goalHud?: () => JSX.Element
}

export function createHudModel(props: FloatingStatusHudProps) {
  const {
    openPill, setOpenPill, setPreferredScope, sessionContext, expandedCategories, setExpandedCategories, snapshot,
    refreshGlobalToday, refreshSessionContext,
  } = createHudReadings(() => props.variant)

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
    return t("floating_hud.throughput.rate", { rate: (tput.isLive ? "~" : "") + formatTokenRate(tput.rateValue) })
  })

  const throughputLatestDetail = createMemo(() => {
    const tput = snapshot().throughput
    if (!tput) return ""
    if (tput.isLive) {
      return t("floating_hud.throughput.live_detail", {
        tokens: formatTokenCountCompact(tput.liveEstimatedTokens),
        duration: formatDurationCompact(tput.liveElapsedMs),
      })
    }
    if (!tput.latest) return ""
    return t("floating_hud.throughput.step_detail", {
      tokens: formatTokenCountExact(tput.latest.outputTokens, locale()),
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
    const formatted = formatTokenRate(tput.averageTokensPerSec)
    return formatted ? t("floating_hud.throughput.rate", { rate: formatted }) : null
  })

  const throughputAverageDetail = createMemo(() => {
    const tput = snapshot().throughput
    if (!tput || tput.averageTokensPerSec === null || tput.measuredSteps < 2) return ""
    return t("floating_hud.throughput.avg_detail", {
      tokens: formatTokenCountCompact(tput.totalOutputTokens),
      duration: formatDurationCompact(tput.totalGenerationMs),
      steps: tc("floating_hud.steps_count", tput.measuredSteps, {
        count: tput.measuredSteps.toLocaleString(locale()),
      }),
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
      (snapshot().context.usedTokens > 0 || snapshot().context.subagents.length > 0 ||
        snapshot().context.completeness === "partial" && Boolean(snapshot().context.provenance?.checkpointMessageID)),
  )

  const hasAnyPill = createMemo(() => showActivityPill() || showUsagePill() || showContextMeter())
  const shouldRenderDock = createMemo(() => Boolean(props.goalHud) || hasAnyPill())

  const partialUsage = () =>
    snapshot().effectiveScope === "session" &&
    (hasOlderConversationHistory() || (!snapshot().authoritativeSession && hasUsageTokens()))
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
    return pct === null ? null : t("floating_hud.cache_hit_pill", { percent: formatPercent(Number(pct), 6) })
  })
  const cacheHitHealthy = createMemo(() => snapshot().kv.healthy)

  const contextReading = createMemo(() => {
    const ctx = snapshot().context
    const value = ctx.occupancyPct !== null ? formatPercent(ctx.occupancyPct) : formatApproxTokens(ctx.usedTokens)
    if (ctx.completeness === "partial") return t("floating_hud.context_partial", { value })
    return ctx.provenance?.source === "prefix_estimate" && ctx.occupancyPct !== null ? `≈${value}` : value
  })

  const contextProvenance = createMemo(() => {
    const { completeness, provenance } = snapshot().context
    if (completeness === "partial") {
      return t(provenance?.checkpointMessageID ? "floating_hud.context_after_compaction" : "floating_hud.context_messages")
    }
    if (provenance?.source === "prefix_estimate") return t("floating_hud.context_prefix")
    if (provenance?.source === "request_calibrated") return t("floating_hud.context_calibrated")
  })

  const contextFiguresTitle = createMemo(() => {
    const ctx = snapshot().context
    const loc = locale()
    if (ctx.completeness === "partial") return contextProvenance()
    if (ctx.limitTokens && ctx.limitSource === "runtime_budget") {
      return t("floating_hud.context_runtime_budget_hint", {
        used: formatExactTokens(ctx.usedTokens, loc),
        limit: formatExactTokens(ctx.limitTokens, loc),
      })
    }
    if (ctx.limitTokens && ctx.usableLimitTokens) {
      return t("floating_hud.context_usable_hint", {
        used: formatExactTokens(ctx.usedTokens, loc),
        limit: formatExactTokens(ctx.limitTokens, loc),
        usable: formatExactTokens(ctx.usableLimitTokens, loc),
      })
    }
    if (ctx.limitTokens) {
      return t("floating_hud.context_model_hint", {
        used: formatExactTokens(ctx.usedTokens, loc),
        limit: formatExactTokens(ctx.limitTokens, loc),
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
    void openConfigDialog("usage").catch((cause: unknown) => {
      reportError({
        title: t("common.error"),
        message: formatErrorSummary(cause),
        details: formatErrorDetails(cause),
      })
    })
  }

  const contextUnavailableKey = createMemo(() =>
    resolveContextBreakdownUnavailableKey({
      connected: appStore.connected,
      usedTokens: snapshot().context.usedTokens,
    }),
  )

  const renderCategoryBreakdown = createCategoryRenderer({ locale, closePill: () => setOpenPill(null), snapshot })
  return {
    openPill, sessionContext, snapshot, locale, liveRunning, runningCountText, activityCountsText,
    showActivityPill, hasUsageTokens, partialUsage, showUsagePill, speedPillText, throughputLatestDetail,
    throughputBasisTitle, throughputAverageRateText, throughputAverageDetail, throughputFirstTokenText,
    showContextMeter, shouldRenderDock, usageScopeLabel, usageTotalCompact, usageTotalExact,
    cacheHitPillText, cacheHitHealthy, contextReading, contextFiguresTitle, contextProvenance,
    contextUnavailableKey, ringStrokeDasharray, topTools,
    isCategoryOpen, toggleCategory, setPillOpen, handleScopeSwitch, handleOpenFullUsage,
    renderCategoryBreakdown,
  }
}
