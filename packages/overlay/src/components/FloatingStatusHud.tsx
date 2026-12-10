// ── Floating Status HUD ──
//
// Globally visible floating frosted-glass telemetry capsule inspired by
// DeepSeek Harness (`dsh`), elevated to OpenCorvus's multi-theme design
// language. Surfaces real-time Key-Value (KV) prefix cache hit rate, context
// window occupancy, active model & running agent pulse, cumulative tokens/cost,
// and an interactive diagnostic Popover with stacked bucket breakdown and
// on-demand session context diagnostics.

import { For, Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { cardTreeStore } from "../store/card-tree"
import { conversationAgentRecordsForSource } from "../store/conversation-agents"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { currentPermissionMode } from "../services/permission-mode"
import {
  loadSessionContextDiagnostics,
  type SessionContextDiagnosticsReport,
} from "../services/session-context"
import { loadUsageStatistics, type UsageStatistics } from "../services/usage"
import { activeDirectory } from "../services/workspace"
import { formatCostUSD, formatDetailedCostUSD, formatTokenCount } from "../utils/format-usage"
import {
  deriveFloatingTelemetrySnapshot,
  type KvCacheSegment,
  type TelemetryScope,
} from "../utils/floating-status-telemetry"
import { localeTag, t, tc } from "../utils/i18n"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Popover } from "./ui/Popover"
import { SegmentedControl, type SegmentedControlOption } from "./ui/SegmentedControl"

const COLLAPSED_STORAGE_KEY = "oc.floatingStatusHud.collapsed"
const GLOBAL_USAGE_SOFT_DEBOUNCE_MS = 12_000

export interface FloatingStatusHudProps {
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
}

export function readInitialFloatingHudCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_STORAGE_KEY) === "1"
  } catch {
    return false
  }
}

export function persistFloatingHudCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0")
  } catch {
    // Ignore restricted storage contexts.
  }
}

function formatPercent(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: value >= 100 || Number.isInteger(value) ? 0 : 1,
    maximumFractionDigits: 1,
  }).format(value) + "%"
}

function formatExactInteger(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(value))
}

function formatCharacterCount(chars: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    compactDisplay: "short",
    maximumFractionDigits: 1,
  }).format(chars)
}

function activeConversationSessionTarget(): { sessionID: string; directory: string } | null {
  const source = boardStore.selectedSource
  if (!source) return null
  const board = boardStore.board
  if (source.kind === "session") {
    const directory = String(source.directory || activeDirectory() || "").trim()
    return directory ? { sessionID: source.id, directory } : null
  }
  const task = board?.task
  const sessionID =
    task && typeof task === "object" && String(task.id || "").trim() === source.id
      ? String(task.sessionID || "").trim()
      : ""
  const directory = String(task?.directory || source.directory || activeDirectory() || "").trim()
  return sessionID && directory ? { sessionID, directory } : null
}

function segmentLabelKey(key: KvCacheSegment["key"]): string {
  switch (key) {
    case "cacheRead":
      return "floating_hud.bucket.cache_read"
    case "cacheWrite":
      return "floating_hud.bucket.cache_write"
    case "uncachedInput":
      return "floating_hud.bucket.uncached_input"
    case "output":
      return "floating_hud.bucket.output"
  }
}

function kvVerdictBadgeTone(verdict: string): "ok" | "warn" | "bad" | "muted" {
  switch (verdict) {
    case "healthy":
      return "ok"
    case "degraded":
      return "warn"
    case "cold":
      return "bad"
    default:
      return "muted"
  }
}

function kvVerdictLabelKey(verdict: string): string {
  switch (verdict) {
    case "healthy":
      return "floating_hud.verdict.healthy"
    case "degraded":
      return "floating_hud.verdict.degraded"
    case "cold":
      return "floating_hud.verdict.cold"
    default:
      return "floating_hud.verdict.warming"
  }
}

export function FloatingStatusHud(props: FloatingStatusHudProps): JSX.Element {
  const [popoverOpen, setPopoverOpen] = createSignal(false)
  const [preferredScope, setPreferredScope] = createSignal<TelemetryScope | "auto">("auto")
  const [globalToday, setGlobalToday] = createSignal<UsageStatistics | null>(null)
  const [globalLoading, setGlobalLoading] = createSignal(false)
  const [globalError, setGlobalError] = createSignal("")
  const [sessionContext, setSessionContext] = createSignal<SessionContextDiagnosticsReport | null>(null)
  const [sessionContextLoading, setSessionContextLoading] = createSignal(false)

  let globalController: AbortController | undefined
  let contextController: AbortController | undefined
  let globalDebounceTimer: number | undefined
  let lastGlobalLoadedAt = 0

  const selectedSource = createMemo(() => boardStore.selectedSource)
  const sessionTarget = createMemo(() => activeConversationSessionTarget())

  const agentCounts = createMemo(() => {
    const source = selectedSource()
    if (!source) return { active: 0, total: 0 }
    const records = conversationAgentRecordsForSource(source)
    let active = 0
    for (const record of records) {
      if (record.status === "running" || record.status === "pending") active += 1
    }
    return { active, total: records.length }
  })

  const snapshot = createMemo(() =>
    deriveFloatingTelemetrySnapshot({
      preferredScope: preferredScope(),
      hasSelectedConversation: !!selectedSource(),
      sessionUsage: cardTreeStore.usageAggregate,
      globalToday: globalToday()?.current.summary ?? null,
      composerModel: appStore.composerModel,
      providerCatalog: appStore.providerCatalog,
      activeAgentCount: agentCounts().active,
      totalAgentCount: agentCounts().total,
      gitBranch: typeof boardStore.vcs?.branch === "string" ? boardStore.vcs.branch : "",
      permissionMode: currentPermissionMode() ?? null,
    }),
  )

  function cancelGlobalRefresh(): void {
    if (globalDebounceTimer !== undefined) {
      window.clearTimeout(globalDebounceTimer)
      globalDebounceTimer = undefined
    }
    globalController?.abort()
    globalController = undefined
  }

  function cancelContextRefresh(): void {
    contextController?.abort()
    contextController = undefined
  }

  async function refreshGlobalToday(force = false): Promise<void> {
    if (!appStore.connected) return
    if (!force && Date.now() - lastGlobalLoadedAt < GLOBAL_USAGE_SOFT_DEBOUNCE_MS && globalToday()) return
    cancelGlobalRefresh()
    const controller = new AbortController()
    globalController = controller
    const authority = captureApiAuthority()
    setGlobalLoading(true)
    setGlobalError("")
    try {
      const stats = await loadUsageStatistics({
        period: "day",
        signal: controller.signal,
        authority,
      })
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setGlobalToday(stats)
      lastGlobalLoadedAt = Date.now()
    } catch (error) {
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setGlobalError(error instanceof Error ? error.message : String(error || ""))
    } finally {
      if (globalController === controller) {
        globalController = undefined
        setGlobalLoading(false)
      }
    }
  }

  async function refreshSessionContext(): Promise<void> {
    const target = sessionTarget()
    if (!appStore.connected || !target) {
      setSessionContext(null)
      return
    }
    cancelContextRefresh()
    const controller = new AbortController()
    contextController = controller
    const authority = captureApiAuthority()
    setSessionContextLoading(true)
    try {
      const report = await loadSessionContextDiagnostics({
        sessionID: target.sessionID,
        directory: target.directory,
        signal: controller.signal,
        authority,
      })
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setSessionContext(report)
    } catch {
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setSessionContext(null)
    } finally {
      if (contextController === controller) {
        contextController = undefined
        setSessionContextLoading(false)
      }
    }
  }

  // Initial load of global daily totals when the server connects.
  createEffect(() => {
    if (!appStore.connected) {
      cancelGlobalRefresh()
      cancelContextRefresh()
      return
    }
    void refreshGlobalToday(false)
  })

  // Gently refresh global totals after conversation usage advances (debounced so live streams stay zero-overhead).
  createEffect(() => {
    const tokens = cardTreeStore.usageAggregate.tokens
    if (!appStore.connected || tokens <= 0) return
    if (globalDebounceTimer !== undefined) window.clearTimeout(globalDebounceTimer)
    globalDebounceTimer = window.setTimeout(() => {
      globalDebounceTimer = undefined
      void refreshGlobalToday(false)
    }, GLOBAL_USAGE_SOFT_DEBOUNCE_MS)
  })

  // Reset cached session diagnostics whenever the selected session changes.
  createEffect(() => {
    const key = sessionTarget()
    void key
    setSessionContext(null)
    if (popoverOpen() && snapshot().effectiveScope === "session") {
      void refreshSessionContext()
    }
  })

  // On-demand diagnostics fetch ONLY when the user opens the Popover.
  createEffect(() => {
    if (!popoverOpen()) {
      cancelContextRefresh()
      return
    }
    if (snapshot().effectiveScope === "session") {
      void refreshSessionContext()
    } else {
      void refreshGlobalToday(true)
    }
  })

  onCleanup(() => {
    cancelGlobalRefresh()
    cancelContextRefresh()
  })

  const scopeOptions = createMemo<SegmentedControlOption<TelemetryScope>[]>(() => [
    {
      value: "session",
      label: t("floating_hud.scope.session"),
      title: snapshot().canInspectSession
        ? t("floating_hud.scope.session_hint")
        : t("floating_hud.scope.session_unavailable"),
      disabled: !snapshot().canInspectSession,
    },
    {
      value: "global",
      label: t("floating_hud.scope.global"),
      title: t("floating_hud.scope.global_hint"),
    },
  ])

  const locale = createMemo(() => localeTag())

  const kvHitRateDisplay = createMemo(() => {
    const pct = snapshot().kv.hitRatePct
    return pct === null ? "—" : formatPercent(pct, locale())
  })

  const compactTokensDisplay = createMemo(() => {
    const total = snapshot().totalTokens
    if (total <= 0) return ""
    const prefix = snapshot().estimated ? "~" : ""
    return `${prefix}${formatTokenCount(total, locale())}`
  })

  const compactCostDisplay = createMemo(() => {
    const cost = snapshot().costUSD
    return cost > 0 ? formatCostUSD(cost) : ""
  })

  const detailedCostDisplay = createMemo(() => {
    const cost = snapshot().costUSD
    return cost > 0 ? formatDetailedCostUSD(cost) : "$0"
  })

  const contextOccupancyDisplay = createMemo(() => {
    const ctx = snapshot().context
    if (ctx.occupancyPct !== null) return formatPercent(ctx.occupancyPct, locale())
    if (ctx.usedTokens > 0) return formatTokenCount(ctx.usedTokens, locale())
    return ""
  })

  const activePermissionLabel = createMemo(() => {
    const mode = snapshot().permissionMode
    if (mode === "full_access") return t("permissions.mode_full_access")
    if (mode === "ask") return t("permissions.mode_ask")
    return "—"
  })

  const liveRunning = createMemo(() => snapshot().activeAgentCount > 0)

  const summaryAriaLabel = createMemo(() =>
    t("floating_hud.trigger_aria", {
      hitRate: kvHitRateDisplay(),
      scope:
        snapshot().effectiveScope === "session"
          ? t("floating_hud.scope.session")
          : t("floating_hud.scope.global"),
    }),
  )

  const effectiveVerdict = createMemo(() => {
    if (snapshot().effectiveScope === "session") {
      const diag = sessionContext()?.cacheHealth.status
      if (diag === "healthy" || diag === "degraded" || diag === "cold") return diag
      if (diag === "insufficient_data" && snapshot().kv.hitRatePct === null) return "warming"
    }
    return snapshot().kv.verdict
  })

  const latestStepInfo = createMemo(() =>
    snapshot().effectiveScope === "session" ? sessionContext()?.latestStep ?? null : null,
  )

  const topTools = createMemo(() =>
    snapshot().effectiveScope === "session"
      ? (sessionContext()?.topToolsByOutputChars ?? []).slice(0, 3)
      : [],
  )

  function handleScopeChange(next: TelemetryScope): void {
    setPreferredScope(next)
    if (next === "global") {
      void refreshGlobalToday(true)
    } else if (popoverOpen()) {
      void refreshSessionContext()
    }
  }

  function handleToggleCollapsed(event: MouseEvent): void {
    event.stopPropagation()
    const next = !props.collapsed
    persistFloatingHudCollapsed(next)
    props.onCollapsedChange(next)
  }

  function handleOpenFullUsage(): void {
    setPopoverOpen(false)
    void openConfigDialog("usage").catch(() => {})
  }

  function handleManualRefresh(): void {
    if (snapshot().effectiveScope === "session") {
      void refreshSessionContext()
      void refreshGlobalToday(true)
    } else {
      void refreshGlobalToday(true)
    }
  }

  return (
    <div
      class="floating-status-hud-layer"
      data-ui="floating-status-hud"
      data-collapsed={String(props.collapsed)}
      data-tone={snapshot().kv.tone}
      data-running={String(liveRunning())}
    >
      <Popover.Root
        open={popoverOpen()}
        onOpenChange={setPopoverOpen}
        placement="top-end"
        gutter={10}
      >
        <div class="floating-status-hud__dock" role="region" aria-label={t("floating_hud.region_aria")}>
          <Popover.Trigger
            as="button"
            type="button"
            class="floating-status-hud__trigger"
            data-ui="floating-status-hud-trigger"
            data-tone={snapshot().kv.tone}
            data-running={String(liveRunning())}
            aria-label={summaryAriaLabel()}
            title={t("floating_hud.trigger_tooltip")}
          >
            <span class="floating-status-hud__kv-segment">
              <span class="floating-status-hud__dot" aria-hidden="true" />
              <span class="floating-status-hud__kv-tag">{t("floating_hud.kv_short")}</span>
              <span class="floating-status-hud__kv-value">{kvHitRateDisplay()}</span>
            </span>

            <Show when={!props.collapsed}>
              <Show when={snapshot().context.usedTokens > 0}>
                <span class="floating-status-hud__divider" aria-hidden="true" />
                <span
                  class="floating-status-hud__context-segment"
                  data-tone={snapshot().context.tone}
                >
                  <span class="floating-status-hud__metric-tag">{t("floating_hud.ctx_short")}</span>
                  <Show when={snapshot().context.occupancyPct !== null}>
                    <span class="floating-status-hud__context-track" aria-hidden="true">
                      <span
                        class="floating-status-hud__context-fill"
                        style={{ width: `${snapshot().context.occupancyPct ?? 0}%` }}
                      />
                    </span>
                  </Show>
                  <span class="floating-status-hud__mono">{contextOccupancyDisplay()}</span>
                </span>
              </Show>

              <Show when={snapshot().modelCompact || liveRunning()}>
                <span class="floating-status-hud__divider" aria-hidden="true" />
                <span class="floating-status-hud__model-segment">
                  <Show when={snapshot().modelCompact}>
                    <span class="floating-status-hud__model-name">{snapshot().modelCompact}</span>
                  </Show>
                  <Show when={liveRunning()}>
                    <span class="floating-status-hud__agent-pill">
                      <span class="floating-status-hud__agent-pulse" aria-hidden="true" />
                      <span>{snapshot().activeAgentCount}</span>
                    </span>
                  </Show>
                </span>
              </Show>

              <Show when={compactTokensDisplay() || compactCostDisplay()}>
                <span class="floating-status-hud__divider" aria-hidden="true" />
                <span class="floating-status-hud__usage-segment floating-status-hud__mono">
                  <Show when={compactTokensDisplay()}>
                    <span>{compactTokensDisplay()}</span>
                  </Show>
                  <Show when={compactTokensDisplay() && compactCostDisplay()}>
                    <span class="floating-status-hud__dot-sep" aria-hidden="true">·</span>
                  </Show>
                  <Show when={compactCostDisplay()}>
                    <span class="floating-status-hud__cost">{compactCostDisplay()}</span>
                  </Show>
                </span>
              </Show>
            </Show>
          </Popover.Trigger>

          <span class="floating-status-hud__divider floating-status-hud__divider--edge" aria-hidden="true" />

          <button
            type="button"
            class="floating-status-hud__collapse-btn"
            data-ui="floating-status-hud-collapse"
            aria-label={props.collapsed ? t("floating_hud.expand") : t("floating_hud.collapse")}
            title={props.collapsed ? t("floating_hud.expand") : t("floating_hud.collapse")}
            onClick={handleToggleCollapsed}
          >
            <Icon name={props.collapsed ? "chevron-up" : "chevron-down"} size="compact" />
          </button>
        </div>

        <Popover.Portal>
          <Popover.Content class="floating-status-hud__popover" data-ui="floating-status-hud-popover">
            <header class="floating-status-hud__pop-head">
              <div class="floating-status-hud__pop-title-wrap">
                <span class="floating-status-hud__pop-icon" aria-hidden="true">
                  <Icon name="usage-metrics" size="standard" />
                </span>
                <div class="floating-status-hud__pop-titles">
                  <h2 class="floating-status-hud__pop-title">{t("floating_hud.title")}</h2>
                  <span class="floating-status-hud__pop-subtitle">
                    {snapshot().effectiveScope === "session"
                      ? t("floating_hud.subtitle.session")
                      : t("floating_hud.subtitle.global")}
                  </span>
                </div>
              </div>
              <SegmentedControl
                size="sm"
                class="floating-status-hud__scope-switch"
                ariaLabel={t("floating_hud.scope.aria")}
                options={scopeOptions()}
                value={snapshot().effectiveScope}
                onChange={handleScopeChange}
              />
            </header>

            <section class="floating-status-hud__hero" data-tone={snapshot().kv.tone}>
              <div class="floating-status-hud__hero-top">
                <div class="floating-status-hud__hero-metric">
                  <span class="floating-status-hud__hero-value">{kvHitRateDisplay()}</span>
                  <span class="floating-status-hud__hero-label">{t("floating_hud.kv_hit_rate")}</span>
                </div>
                <div class="floating-status-hud__hero-badges">
                  <Badge tone={kvVerdictBadgeTone(effectiveVerdict())}>
                    {t(kvVerdictLabelKey(effectiveVerdict()))}
                  </Badge>
                  <Show when={snapshot().kv.cacheReadTokens > 0}>
                    <span class="floating-status-hud__saved-chip floating-status-hud__mono">
                      {t("floating_hud.cached_saved", {
                        count: formatTokenCount(snapshot().kv.cacheReadTokens, locale()),
                      })}
                    </span>
                  </Show>
                </div>
              </div>

              <div
                class="floating-status-hud__stack-bar"
                role="img"
                aria-label={t("floating_hud.stack_bar_aria")}
              >
                <Show
                  when={snapshot().kv.totalAllTokens > 0}
                  fallback={<div class="floating-status-hud__stack-empty" />}
                >
                  <For each={snapshot().kv.segments}>
                    {(segment) => (
                      <Show when={segment.tokens > 0}>
                        <div
                          class="floating-status-hud__stack-seg"
                          data-bucket={segment.key}
                          style={{ width: `${segment.barWidthPct}%` }}
                          title={`${t(segmentLabelKey(segment.key))}: ${formatExactInteger(segment.tokens, locale())} (${formatPercent(segment.sharePct, locale())})`}
                        />
                      </Show>
                    )}
                  </For>
                </Show>
              </div>

              <div class="floating-status-hud__buckets">
                <For each={snapshot().kv.segments}>
                  {(segment) => (
                    <div class="floating-status-hud__bucket-row">
                      <span class="floating-status-hud__bucket-name">
                        <span
                          class="floating-status-hud__bucket-swatch"
                          data-bucket={segment.key}
                          aria-hidden="true"
                        />
                        <span>{t(segmentLabelKey(segment.key))}</span>
                      </span>
                      <span
                        class="floating-status-hud__bucket-count floating-status-hud__mono"
                        title={formatExactInteger(segment.tokens, locale())}
                      >
                        {formatTokenCount(segment.tokens, locale())}
                      </span>
                      <span class="floating-status-hud__bucket-pct floating-status-hud__mono">
                        {snapshot().kv.totalAllTokens > 0 ? formatPercent(segment.sharePct, locale()) : "—"}
                      </span>
                    </div>
                  )}
                </For>
              </div>

              <Show when={snapshot().kv.reasoningTokens > 0}>
                <div class="floating-status-hud__reasoning-note">
                  <span>{t("floating_hud.bucket.reasoning")}</span>
                  <span class="floating-status-hud__mono">
                    {formatTokenCount(snapshot().kv.reasoningTokens, locale())}
                  </span>
                </div>
              </Show>
            </section>

            <Show when={snapshot().effectiveScope === "session" && (snapshot().context.usedTokens > 0 || sessionContext())}>
              <section class="floating-status-hud__section">
                <div class="floating-status-hud__section-head">
                  <span class="floating-status-hud__section-label">{t("floating_hud.context_window")}</span>
                  <span class="floating-status-hud__mono floating-status-hud__section-val">
                    <Show
                      when={snapshot().context.limitTokens}
                      fallback={formatTokenCount(snapshot().context.usedTokens, locale())}
                    >
                      {(limit) => (
                        <>
                          {formatTokenCount(snapshot().context.usedTokens, locale())} /{" "}
                          {formatTokenCount(limit(), locale())}
                          <Show when={snapshot().context.occupancyPct !== null}>
                            {" "}({formatPercent(snapshot().context.occupancyPct!, locale())})
                          </Show>
                        </>
                      )}
                    </Show>
                  </span>
                </div>

                <Show when={snapshot().context.occupancyPct !== null}>
                  <div class="floating-status-hud__ctx-bar" data-tone={snapshot().context.tone}>
                    <div
                      class="floating-status-hud__ctx-fill"
                      style={{ width: `${snapshot().context.occupancyPct ?? 0}%` }}
                    />
                  </div>
                </Show>

                <Show when={sessionContext()}>
                  {(diag) => (
                    <div class="floating-status-hud__diag-chips">
                      <Show when={latestStepInfo()}>
                        {(step) => (
                          <span class="floating-status-hud__diag-chip">
                            <span class="floating-status-hud__diag-key">{t("floating_hud.diag.latest_step")}</span>
                            <strong class="floating-status-hud__mono">
                              {formatPercent(step().cacheHitRatePct, locale())}
                            </strong>
                          </span>
                        )}
                      </Show>
                      <span class="floating-status-hud__diag-chip">
                        <span class="floating-status-hud__diag-key">{t("floating_hud.diag.multi_turn")}</span>
                        <strong class="floating-status-hud__mono">{diag().cacheHealth.multiTurnSteps}</strong>
                      </span>
                      <span
                        class="floating-status-hud__diag-chip"
                        data-alert={String(diag().cacheHealth.stalledCacheSteps > 0)}
                      >
                        <span class="floating-status-hud__diag-key">{t("floating_hud.diag.stalled")}</span>
                        <strong class="floating-status-hud__mono">{diag().cacheHealth.stalledCacheSteps}</strong>
                      </span>
                      <span class="floating-status-hud__diag-chip">
                        <span class="floating-status-hud__diag-key">{t("floating_hud.diag.compactions")}</span>
                        <strong class="floating-status-hud__mono">{diag().compactionCount}</strong>
                      </span>
                    </div>
                  )}
                </Show>
              </section>
            </Show>

            <section class="floating-status-hud__meta-grid">
              <div class="floating-status-hud__meta-tile">
                <span class="floating-status-hud__meta-label">
                  <Icon name="model-metadata" size="compact" />
                  <span>{t("floating_hud.meta.model")}</span>
                </span>
                <span
                  class="floating-status-hud__meta-value floating-status-hud__mono"
                  title={snapshot().modelFull || undefined}
                >
                  {snapshot().modelFull || "—"}
                </span>
              </div>

              <div class="floating-status-hud__meta-tile">
                <span class="floating-status-hud__meta-label">
                  <Icon name="status-active" size="compact" />
                  <span>
                    {snapshot().effectiveScope === "session"
                      ? t("floating_hud.meta.agents")
                      : t("floating_hud.meta.requests")}
                  </span>
                </span>
                <span class="floating-status-hud__meta-value floating-status-hud__mono">
                  <Show
                    when={snapshot().effectiveScope === "session"}
                    fallback={
                      snapshot().requests !== null
                        ? formatExactInteger(snapshot().requests!, locale())
                        : "—"
                    }
                  >
                    {liveRunning()
                      ? tc("floating_hud.meta.agents_running", snapshot().activeAgentCount, {
                          count: snapshot().activeAgentCount,
                        })
                      : snapshot().totalAgentCount > 0
                        ? tc("floating_hud.meta.agents_idle", snapshot().totalAgentCount, {
                            count: snapshot().totalAgentCount,
                          })
                        : t("floating_hud.meta.idle")}
                  </Show>
                </span>
              </div>

              <div class="floating-status-hud__meta-tile">
                <span class="floating-status-hud__meta-label">
                  <Icon name="git-branch" size="compact" />
                  <span>{t("floating_hud.meta.branch")}</span>
                </span>
                <span
                  class="floating-status-hud__meta-value floating-status-hud__mono"
                  title={snapshot().gitBranch || undefined}
                >
                  {snapshot().gitBranch || "—"}
                </span>
              </div>

              <div class="floating-status-hud__meta-tile">
                <span class="floating-status-hud__meta-label">
                  <Icon
                    name={
                      snapshot().permissionMode === "full_access"
                        ? "permission-full-access"
                        : "interaction-permission"
                    }
                    size="compact"
                  />
                  <span>{t("floating_hud.meta.permission_cost")}</span>
                </span>
                <span class="floating-status-hud__meta-value" title={detailedCostDisplay()}>
                  <span>{activePermissionLabel()}</span>
                  <Show when={snapshot().costUSD > 0}>
                    <span class="floating-status-hud__dot-sep" aria-hidden="true">·</span>
                    <span class="floating-status-hud__mono">{compactCostDisplay()}</span>
                  </Show>
                </span>
              </div>
            </section>

            <Show when={topTools().length > 0}>
              <section class="floating-status-hud__section floating-status-hud__tools">
                <div class="floating-status-hud__section-head">
                  <span class="floating-status-hud__section-label">{t("floating_hud.top_tools")}</span>
                  <span class="floating-status-hud__section-hint">{t("floating_hud.top_tools_hint")}</span>
                </div>
                <div class="floating-status-hud__tool-list">
                  <For each={topTools()}>
                    {(tool) => (
                      <div class="floating-status-hud__tool-row">
                        <span class="floating-status-hud__tool-name floating-status-hud__mono">{tool.tool}</span>
                        <span class="floating-status-hud__tool-meta floating-status-hud__mono">
                          {tool.calls}× · {formatCharacterCount(tool.outputChars, locale())} ·{" "}
                          {formatPercent(tool.sharePct, locale())}
                        </span>
                      </div>
                    )}
                  </For>
                </div>
              </section>
            </Show>

            <Show when={globalError() && snapshot().effectiveScope === "global"}>
              <p class="floating-status-hud__error">{t("floating_hud.global_unavailable")}</p>
            </Show>

            <footer class="floating-status-hud__pop-foot">
              <div class="floating-status-hud__pop-foot-left">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  class="floating-status-hud__foot-btn"
                  disabled={globalLoading() || sessionContextLoading() || !appStore.connected}
                  aria-label={t("floating_hud.refresh")}
                  title={t("floating_hud.refresh")}
                  onClick={handleManualRefresh}
                >
                  <Icon
                    name="refresh"
                    size="compact"
                    class={globalLoading() || sessionContextLoading() ? "floating-status-hud__spin" : undefined}
                  />
                  <span>
                    {snapshot().effectiveScope === "session"
                      ? t("floating_hud.live_stream")
                      : t("floating_hud.refresh")}
                  </span>
                </Button>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                class="floating-status-hud__foot-btn floating-status-hud__foot-link"
                onClick={handleOpenFullUsage}
              >
                <span>{t("floating_hud.open_usage")}</span>
                <Icon name="arrow-up-right" size="compact" />
              </Button>
            </footer>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
