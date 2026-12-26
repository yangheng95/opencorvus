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

import { For, Show, createMemo, type JSX } from "solid-js"
import { openConfigDialog } from "../services/config-dialog-control"
import { hasOlderConversationHistory } from "../services/conversation"
import type { ContextCategoryKey } from "../services/session-context"
import { formatDetailedCostUSD } from "../utils/format-usage"
import { formatCacheHitPercent, formatExactTokens, type TelemetryScope } from "../utils/floating-status-telemetry"
import {
  formatTokenRate,
  formatDurationCompact,
  formatNumber,
  formatPercent,
  localeTag,
  t,
  tc,
} from "../utils/i18n"
import { Icon } from "./ui/Icon"
import { Popover, focusPopoverContainer } from "./ui/Popover"
import { StatusIndicator } from "./ui/StatusIndicator"
import {
  formatCompactTokens,
  formatTokenCountCompact,
  formatTokenCountExact,
  formatCompactChars,
  formatApproxTokens,
  formatSharePercent,
  contextBarSegmentLabelKey,
  formatContextBarSegmentTitle,
  isCategoryExpandable,
  formatCategoryMeta,
} from "./FloatingStatusHud.format"
import { createCategoryRenderer } from "./FloatingStatusHud.categories"
import { createHudReadings, type OpenPill } from "./hud-readings"

/** Ring geometry matching `dsh` ContextMeter.tsx: 14px viewBox, r=5.5, 2px stroke. */
const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

export interface FloatingStatusHudProps {
  variant: "composer" | "floating"
  goalHud?: () => JSX.Element
}

export function FloatingStatusHud(props: FloatingStatusHudProps): JSX.Element {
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
    return pct === null ? null : t("floating_hud.cache_hit_pill", { percent: formatPercent(Number(pct), 6) })
  })
  const cacheHitHealthy = createMemo(() => {
    const pct = snapshot().kv.hitRateCompact
    return pct !== null && Number(pct) >= 70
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
    void openConfigDialog("usage").catch(() => {})
  }

  const renderCategoryBreakdown = createCategoryRenderer({ locale, closePill: () => setOpenPill(null), snapshot })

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
          fitViewport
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
            <Popover.Content
              class="oc-stat-dialog"
              data-ui="floating-status-hud-activity-popover"
              onOpenAutoFocus={focusPopoverContainer}
            >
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
                            count: formatNumber(snapshot().totalAgentCount),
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
                      <dd>{formatNumber(diag().cacheHealth.multiTurnSteps)}</dd>
                      <dt>{t("floating_hud.diag.stalled")}</dt>
                      <dd>{formatNumber(diag().cacheHealth.stalledCacheSteps)}</dd>
                      <dt>{t("floating_hud.diag.compactions")}</dt>
                      <dd>{formatNumber(diag().compactionCount)}</dd>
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
          fitViewport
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
                  <span
                    class="oc-stat-pill__cache"
                    data-cache-health={cacheHitHealthy() ? "good" : undefined}
                  >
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
            <Popover.Content
              class="oc-stat-dialog"
              data-ui="floating-status-hud-popover"
              onOpenAutoFocus={focusPopoverContainer}
            >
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
                      aria-pressed={snapshot().effectiveScope === "session"}
                      onClick={() => handleScopeSwitch("session")}
                    >
                      {t("floating_hud.scope.session")}
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="oc-stat-dialog__scope-btn"
                    data-active={String(snapshot().effectiveScope === "global")}
                    aria-pressed={snapshot().effectiveScope === "global"}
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
          placement="top-end"
          gutter={8}
          fitViewport
        >
          <Popover.Trigger
            as="button"
            type="button"
            class="oc-stat-pill oc-ctx-pill"
            data-ui="floating-status-hud-context"
            data-tone={snapshot().context.tone}
            aria-label={t(
              snapshot().context.limitSource === "runtime_budget"
                ? "floating_hud.context_budget_aria"
                : "floating_hud.context_aria",
              { value: contextReading() },
            )}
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
              onOpenAutoFocus={focusPopoverContainer}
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
                      title={formatContextBarSegmentTitle(segment, snapshot().context.limitSource)}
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
                            snapshot().context.limitSource,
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
                    const freeMeta = () => {
                      const ctx = snapshot().context
                      if (ctx.limitSource === "runtime_budget") {
                        return t("floating_hud.ctx.meta.runtime_budget")
                      }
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
                        <div
                          class="oc-ctx-cat__row"
                          data-ui="floating-status-hud-cat-free"
                          title={snapshot().context.limitSource === "runtime_budget" ? contextFiguresTitle() : undefined}
                        >
                          <span class="oc-ctx-cat__lead">
                            <span class="oc-ctx-dialog__swatch" data-category="free" aria-hidden="true" />
                            <span class="oc-ctx-cat__name">{t("floating_hud.ctx.cat.free")}</span>
                            <Show when={freeMeta()}>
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
