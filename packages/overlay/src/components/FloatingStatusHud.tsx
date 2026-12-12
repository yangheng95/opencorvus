// ── Composer & Global Telemetry Dock (aligned with DeepSeek Harness `dsh`) ──
//
// Three independent, whisper-quiet inline controls matching `dsh`'s
// `StatsPills.tsx` (ActivityPill, UsagePill) and `ContextMeter.tsx`:
//   1. Activity pill:   [gauge]    N turns M steps (· N active) -> Session statistics popover
//   2. Usage / KV pill: [database] 577K tok · Cache hit 64%     -> Token usage popover
//   3. Context meter:   [14px SVG ring] 21%                     -> Context occupancy popover
//
// Primary variant ("composer") sits centered directly beneath the floating
// composer card inside `.chat-composer-stack` (exact `dsh` `InputBar.tsx`
// `.dock` geometry). Secondary variant ("floating") renders centered at the
// bottom only on non-composer workspace surfaces (e.g. Mission Board) and hides
// whenever Settings is open so it never overlaps scrolling configuration lists.

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { cardTreeStore, publishedCardTreeVersion } from "../store/card-tree"
import { conversationAgentRecordsForSource } from "../store/conversation-agents"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { loadProviderInfo } from "../services/config-load"
import { hasOlderConversationHistory } from "../services/conversation"
import { currentPermissionMode } from "../services/permission-mode"
import { loadSessionContextDiagnostics, type SessionContextDiagnosticsReport } from "../services/session-context"
import { loadUsageStatistics, type UsageStatistics } from "../services/usage"
import { activeDirectory } from "../services/workspace"
import { projectedConversationMessageFacts } from "../services/tree-writer"
import { formatDetailedCostUSD } from "../utils/format-usage"
import {
  deriveFloatingTelemetrySnapshot,
  formatCacheHitPercent,
  formatCompactTokens,
  formatExactTokens,
  resolveConversationContextSessionTarget,
  type ContextBreakdownSegment,
  type TelemetryScope,
} from "../utils/floating-status-telemetry"
import { localeTag, t, tc } from "../utils/i18n"
import { Icon } from "./ui/Icon"
import { Popover } from "./ui/Popover"
import { StatusIndicator } from "./ui/StatusIndicator"

const GLOBAL_USAGE_SOFT_DEBOUNCE_MS = 12_000
const SESSION_CONTEXT_OPEN_SOFT_DEBOUNCE_MS = 5_000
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

function contextSegmentLabelKey(key: ContextBreakdownSegment["key"]): string {
  switch (key) {
    case "cacheRead":
      return "floating_hud.bucket.cache_read"
    case "uncachedInput":
      return "floating_hud.bucket.uncached_input"
    case "cacheWrite":
      return "floating_hud.bucket.cache_write"
  }
}

export function FloatingStatusHud(props: FloatingStatusHudProps): JSX.Element {
  const [openPill, setOpenPill] = createSignal<OpenPill>(null)
  const [preferredScope, setPreferredScope] = createSignal<TelemetryScope | "auto">("auto")
  const [globalToday, setGlobalToday] = createSignal<UsageStatistics | null>(null)
  const [sessionContext, setSessionContext] = createSignal<SessionContextDiagnosticsReport | null>(null)

  let globalController: AbortController | undefined
  let contextController: AbortController | undefined
  let globalDebounceTimer: number | undefined
  let lastGlobalLoadedAt = 0
  let lastContextLoadedKey = ""
  let lastContextLoadedAt = 0

  const selectedSource = createMemo(() => boardStore.selectedSource)
  const sessionTarget = createMemo(() => activeConversationSessionTarget())
  // Loaded message identities invalidate the full-history report; their window
  // cardinality is never used as a conversation count.
  const contextRefreshTarget = createMemo(
    () => {
      publishedCardTreeVersion()
      const target = sessionTarget()
      const targetKey = appStore.connected && target ? JSON.stringify([target.sessionID, target.directory]) : ""
      return {
        targetKey,
        messageIDs: targetKey
          ? projectedConversationMessageFacts([target!.sessionID])
              .map((message) => message.id)
              .sort()
              .join(",")
          : "",
      }
    },
    undefined,
    { equals: (previous, next) => previous.targetKey === next.targetKey && previous.messageIDs === next.messageIDs },
  )

  const agentCounts = createMemo(() => {
    const source = selectedSource()
    if (!source) return { active: 0, total: 0 }
    // The activity rail retains every execution in timeline order. A reused
    // session contributes one agent, with the status of its latest execution.
    const sessions = new Map(conversationAgentRecordsForSource(source).map((record) => [record.sessionID, record.status]))
    let active = 0
    for (const status of sessions.values()) {
      if (status === "running" || status === "pending") active += 1
    }
    return { active, total: sessions.size }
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
    try {
      const stats = await loadUsageStatistics({
        period: "day",
        signal: controller.signal,
        authority,
      })
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setGlobalToday(stats)
      lastGlobalLoadedAt = Date.now()
    } catch {
      // Keep previous reading quietly if unavailable.
    } finally {
      if (globalController === controller) globalController = undefined
    }
  }

  async function refreshSessionContext(force = true): Promise<void> {
    const currentTarget = contextRefreshTarget()
    const cacheKey = `${currentTarget.targetKey}:${currentTarget.messageIDs}`
    if (
      !force &&
      sessionContext() &&
      snapshot().activeAgentCount === 0 &&
      lastContextLoadedKey === cacheKey &&
      Date.now() - lastContextLoadedAt < SESSION_CONTEXT_OPEN_SOFT_DEBOUNCE_MS
    ) {
      return
    }
    cancelContextRefresh()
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
    try {
      const report = await loadSessionContextDiagnostics({
        sessionID: target.sessionID,
        directory: target.directory,
        signal: controller.signal,
        authority,
      })
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setSessionContext(report)
      lastContextLoadedKey = cacheKey
      lastContextLoadedAt = Date.now()
    } catch {
      if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
      setSessionContext(null)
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
      if (current.targetKey !== previous?.targetKey) setSessionContext(null)
      void refreshSessionContext()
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
  const runningCountText = createMemo(() => liveRunning()
    ? tc("floating_hud.meta.agents_running", snapshot().activeAgentCount, {
        count: snapshot().activeAgentCount.toLocaleString(locale()),
      })
    : "")

  const activityCountsText = createMemo(() => {
    const diag = sessionContext()
    if (!diag) return ""
    return t("floating_hud.stats_counts", {
      turns: tc("floating_hud.turns_count", diag.userMessages, { count: diag.userMessages.toLocaleString(locale()) }),
      steps: tc("floating_hud.steps_count", diag.assistantMessages, { count: diag.assistantMessages.toLocaleString(locale()) }),
    })
  })

  const showActivityPill = createMemo(
    () => snapshot().canInspectSession && snapshot().effectiveScope === "session" && Boolean(activityCountsText()),
  )

  const showUsagePill = createMemo(
    () => snapshot().kv.billedInputTokens > 0 || snapshot().kv.outputTokens > 0 || snapshot().totalTokens > 0,
  )

  const showContextMeter = createMemo(() => snapshot().canInspectSession && snapshot().context.usedTokens > 0)

  const hasAnyPill = createMemo(() => showActivityPill() || showUsagePill() || showContextMeter())
  const shouldRenderDock = createMemo(() => Boolean(props.goalHud) || hasAnyPill())

  const partialUsage = () => snapshot().effectiveScope === "session" && hasOlderConversationHistory()
  const usageScopeLabel = () => snapshot().effectiveScope === "global"
    ? t("floating_hud.scope.global_prefix")
    : partialUsage() ? t("floating_hud.scope.loaded") : ""
  const usageTotalCompact = createMemo(() => formatTokenCountCompact(snapshot().totalTokens))
  const usageTotalExact = createMemo(() => formatTokenCountExact(snapshot().totalTokens, locale()))

  const cacheHitPillText = createMemo(() => {
    const pct = snapshot().kv.hitRateCompact
    return pct === null ? null : t("floating_hud.cache_hit_pill", { percent: pct })
  })

  const contextReading = createMemo(() => {
    const ctx = snapshot().context
    if (ctx.occupancyPct !== null) return `${ctx.occupancyPct}%`
    return `~${formatCompactTokens(ctx.usedTokens)}`
  })

  const ringStrokeDasharray = createMemo(() => {
    const pct = snapshot().context.occupancyPct
    if (pct === null) {
      // Unknown capacity: subtle 28% accent arc so the ring reads cleanly without claiming a fake % limit.
      return `${RING_CIRCUMFERENCE * 0.28} ${RING_CIRCUMFERENCE}`
    }
    return `${(RING_CIRCUMFERENCE * pct) / 100} ${RING_CIRCUMFERENCE}`
  })

  const topTools = createMemo(() => (sessionContext()?.topToolsByOutputChars ?? []).slice(0, 3))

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
                  <span class="oc-stat-pill__sep" aria-hidden="true">·</span>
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
                        <Show when={formatCacheHitPercent(step().cacheRead, step().totalPromptTokens, 1)}
                          fallback={t("floating_hud.diag.no_usage")}>
                          {(rate) => `${rate()}%`}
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
                        <dd>{`${tool.calls}× · ${formatCompactChars(tool.outputChars)} · ${tool.sharePct}%`}</dd>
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
            aria-label={[usageScopeLabel(), usageTotalCompact(), cacheHitPillText()].filter(Boolean).join(" · ")}
          >
            <Icon name="database" size="standard" />
            <span class="oc-stat-pill__label">
              <Show when={usageScopeLabel()}>
                <span>{usageScopeLabel()}</span>
                <span class="oc-stat-pill__sep" aria-hidden="true">
                  ·
                </span>
              </Show>
              <span>{usageTotalCompact()}</span>
              <Show when={cacheHitPillText()}>
                {(hitText) => (
                  <span class="oc-stat-pill__cache">
                    <span class="oc-stat-pill__sep" aria-hidden="true">
                      ·
                    </span>
                    <span>{hitText()}</span>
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
                <span class="oc-stat-dialog__title-value">{usageTotalExact()}</span>
              </div>
              <div class="oc-stat-dialog__rule" aria-hidden="true" />
              <dl class="oc-stat-dialog__details">
                <Show when={snapshot().modelFull}>
                  <dt>{t("floating_hud.meta.model")}</dt>
                  <dd class="oc-stat-dialog__route">{snapshot().modelFull}</dd>
                </Show>
                <Show when={snapshot().kv.hitRateDetailed !== null}>
                  <dt>{t("floating_hud.kv_hit_rate")}</dt>
                  <dd>{`${snapshot().kv.hitRateDetailed}%`}</dd>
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

      {/* 3. Context Meter — exact dsh ContextMeter (`14px SVG circular ring` + reading) */}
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
            <Popover.Content class="oc-ctx-dialog" data-ui="floating-status-hud-context-popover">
              <div class="oc-ctx-dialog__header">
                <span class="oc-ctx-dialog__headline">
                  {snapshot().context.occupancyPct !== null
                    ? t("floating_hud.context_used_label")
                    : t("floating_hud.context_window")}
                </span>
                <Show when={snapshot().context.occupancyPct !== null}>
                  <span class="oc-ctx-dialog__percent">{`${snapshot().context.occupancyPct}%`}</span>
                </Show>
                <span class="oc-ctx-dialog__figures">
                  <Show
                    when={snapshot().context.limitTokens}
                    fallback={`~${formatCompactTokens(snapshot().context.usedTokens)}`}
                  >
                    {(limit) =>
                      `~${formatCompactTokens(snapshot().context.usedTokens)} / ${formatCompactTokens(limit())}`
                    }
                  </Show>
                </span>
              </div>

              <div class="oc-ctx-dialog__bar" aria-hidden="true">
                <For each={snapshot().context.segments}>
                  {(segment) => (
                    <div
                      class="oc-ctx-dialog__segment"
                      data-bucket={segment.key}
                      style={{ width: `${segment.widthPct}%` }}
                    />
                  )}
                </For>
              </div>

              <dl class="oc-ctx-dialog__rows">
                <For each={snapshot().context.segments}>
                  {(segment) => (
                    <div class="oc-ctx-dialog__row">
                      <dt>
                        <span class="oc-ctx-dialog__swatch" data-bucket={segment.key} aria-hidden="true" />
                        <span>{t(contextSegmentLabelKey(segment.key))}</span>
                      </dt>
                      <dd>{`~${formatCompactTokens(segment.tokens)}`}</dd>
                    </div>
                  )}
                </For>
                <Show when={sessionContext()?.compactionCount}>
                  {(count) => (
                    <div class="oc-ctx-dialog__row">
                      <dt>{t("floating_hud.diag.compactions")}</dt>
                      <dd>{count()}</dd>
                    </div>
                  )}
                </Show>
              </dl>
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
