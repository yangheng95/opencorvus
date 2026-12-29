import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { appStore } from "../store/app"
import { boardStore, currentProjectVcs } from "../store/board"
import { cardTreeStore } from "../store/card-tree"
import { conversationAgentRecordsForSource } from "../store/conversation-agents"
import { runningConversationInputs } from "../utils/agent-activity"
import { workLedgerSessionExecution } from "../services/work-ledger"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { loadProviderInfo } from "../services/config-load"
import { currentPermissionMode } from "../services/permission-mode"
import {
  loadSessionContextDiagnostics,
  type ContextCategoryKey,
  type SessionContextDiagnosticsReport,
} from "../services/session-context"
import {
  cancelSharedDailyUsageRefresh,
  currentDailyUsageReading,
  dailyUsageInvalidationVersion,
  loadSessionUsage,
  refreshSharedDailyUsage,
  sessionUsageInvalidationVersion,
  setCurrentSessionUsageReading,
  type SessionUsageSummary,
} from "../services/usage"
import { activeDirectory } from "../services/workspace"
import {
  conversationFactsVersion,
  projectedConversationMessageFacts,
  sessionThroughputState,
} from "../services/tree-writer"
import {
  deriveFloatingTelemetrySnapshot, createContextRefreshQueue, latestPromptForSessionCards,
  resolveConversationContextSessionTarget, resolveHudConversationSource,
  type HudSurfaceVariant, type TelemetryScope,
} from "../utils/floating-status-telemetry"
import { createVisibilityInterval } from "../utils/visibility-interval"

const GLOBAL_USAGE_SOFT_DEBOUNCE_MS = 12_000
const SESSION_CONTEXT_OPEN_SOFT_DEBOUNCE_MS = 4_000
const SESSION_CONTEXT_LIVE_DEBOUNCE_MS = 900
const LIVE_THROUGHPUT_TICK_MS = 250

export type OpenPill = "activity" | "usage" | "context" | null

function activeConversationSessionTarget(): { sessionID: string; directory: string } | null {
  return resolveConversationContextSessionTarget({
    selectedSource: boardStore.selectedSource,
    board: boardStore.board,
    activeDirectory: activeDirectory(),
  })
}

export function createHudReadings(variant: () => HudSurfaceVariant = () => "composer") {
  const [openPill, setOpenPill] = createSignal<OpenPill>(null)
  const [preferredScope, setPreferredScope] = createSignal<TelemetryScope | "auto">("auto")
  const globalToday = () => currentDailyUsageReading()
  const [sessionContext, setSessionContext] = createSignal<SessionContextDiagnosticsReport | null>(null)
  const [sessionUsage, setSessionUsage] = createSignal<{ sessionID: string; summary: SessionUsageSummary } | null>(null)
  const [sessionContextFetchedAt, setSessionContextFetchedAt] = createSignal(0)
  const [liveClockMs, setLiveClockMs] = createSignal(0)
  const [expandedCategories, setExpandedCategories] = createSignal<Partial<Record<ContextCategoryKey, boolean>>>({})

  let globalDebounceTimer: number | undefined
  let lastContextLoadedKey = ""
  let lastContextLoadedAt = 0

  const selectedSource = createMemo(() => resolveHudConversationSource(variant(), boardStore.selectedSource))
  const sessionTarget = createMemo(() => (selectedSource() ? activeConversationSessionTarget() : null))

  const agentInfo = createMemo(() => {
    const source = selectedSource()
    if (!source) return { active: 0, total: 0, signature: "" }
    const records = conversationAgentRecordsForSource(source)
    const execution = source.kind === "session" ? workLedgerSessionExecution(source.id) : null
    const running = runningConversationInputs(records, execution?.kind === "chat" ? execution : undefined)
    const sessions = new Set<string>()
    const sigParts: string[] = []
    for (const record of records) {
      sessions.add(record.sessionID)
      sigParts.push(`${record.sessionID}:${record.inputMessageID}:${record.status}:${record.activity.length}`)
    }
    return { active: running.size, total: sessions.size, signature: `${running.size}|${sigParts.join("|")}` }
  })

  const targetThroughputState = createMemo(() => {
    const target = sessionTarget()
    if (!target) return { live: null, latestSettled: null }
    return sessionThroughputState(target.sessionID)
  })

  createEffect(() => {
    const live = targetThroughputState().live
    if (!live?.active || live.firstDeltaAt === null) return
    const tick = () => setLiveClockMs(performance.now())
    tick()
    const interval = createVisibilityInterval(tick, LIVE_THROUGHPUT_TICK_MS, { onVisible: tick })
    interval.start()
    onCleanup(() => {
      interval.dispose()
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
      const sessionUsageRev = target ? sessionUsageInvalidationVersion(target.sessionID) : 0
      const usageRev = targetKey
        ? `${cardTreeStore.usageAggregate.tokens}:${cardTreeStore.usageAggregate.latestPrompt?.orderKey ?? ""}:${settledPartID}:${sessionUsageRev}`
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
    const target = sessionTarget()
    const currentUsage = sessionUsage()
    const authoritativeSessionUsage =
      target && currentUsage && currentUsage.sessionID === target.sessionID ? currentUsage.summary : null
    return deriveFloatingTelemetrySnapshot({
      preferredScope: preferredScope(),
      hasSelectedConversation: !!selectedSource(),
      sessionUsage: cardTreeStore.usageAggregate,
      authoritativeSessionUsage,
      hasTargetSession: !!target,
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
      gitBranch: currentProjectVcs(activeDirectory())?.branch ?? "",
      permissionMode: currentPermissionMode() ?? null,
    })
  })

  function cancelGlobalRefresh(): void {
    if (globalDebounceTimer !== undefined) {
      window.clearTimeout(globalDebounceTimer)
      globalDebounceTimer = undefined
    }
    cancelSharedDailyUsageRefresh()
  }

  const contextRefresh = createContextRefreshQueue(readSessionContext, SESSION_CONTEXT_LIVE_DEBOUNCE_MS, (run, ms) => {
    const timer = window.setTimeout(run, ms)
    return () => window.clearTimeout(timer)
  })

  async function refreshGlobalToday(force = false, invalidationVersion?: number): Promise<void> {
    if (!appStore.connected) return
    await refreshSharedDailyUsage({
      force,
      softDebounceMs: GLOBAL_USAGE_SOFT_DEBOUNCE_MS,
      invalidationVersion,
      authority: captureApiAuthority(),
    })
  }

  function refreshSessionContext(force = true) {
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
    contextRefresh.request(false)
  }

  async function readSessionContext(signal: AbortSignal) {
    const currentTarget = contextRefreshTarget()
    const cacheKey = `${currentTarget.targetKey}:${currentTarget.revision}`
    const target = sessionTarget()
    if (!target) {
      setSessionContext(null)
      setSessionUsage(null)
      setCurrentSessionUsageReading(null)
      lastContextLoadedKey = ""
      lastContextLoadedAt = 0
      return
    }
    if (!appStore.connected) {
      // Preserve the last confirmed server-authoritative usage summary for this
      // exact session during a disconnect rather than silently falling back to
      // the smaller rendered-card subtotal.
      const existingUsage = sessionUsage()
      if (!existingUsage || existingUsage.sessionID !== target.sessionID) {
        setSessionUsage(null)
        setCurrentSessionUsageReading(null)
      }
      setSessionContext(null)
      lastContextLoadedKey = ""
      lastContextLoadedAt = 0
      return
    }
    const authority = captureApiAuthority()
    const requestStartedAt = performance.now()
    const [contextResult, usageResult] = await Promise.allSettled([
      loadSessionContextDiagnostics({
        sessionID: target.sessionID,
        directory: target.directory,
        signal,
        authority,
      }),
      loadSessionUsage({
        sessionID: target.sessionID,
        directory: target.directory,
        signal,
        authority,
      }),
    ])
    if (signal.aborted || !isApiAuthorityCurrent(authority)) return
    if (contextResult.status === "fulfilled") {
      setSessionContext(contextResult.value)
      setSessionContextFetchedAt(requestStartedAt)
      lastContextLoadedKey = cacheKey
      lastContextLoadedAt = Date.now()
    } else {
      setSessionContext(null)
      setSessionContextFetchedAt(0)
    }
    if (usageResult.status === "fulfilled") {
      setSessionUsage({ sessionID: target.sessionID, summary: usageResult.value })
      setCurrentSessionUsageReading({
        authorityRevision: authority.revision,
        sessionID: target.sessionID,
        summary: usageResult.value,
      })
    } else if (sessionUsage()?.sessionID !== target.sessionID) {
      setSessionUsage(null)
      setCurrentSessionUsageReading(null)
    }
  }

  createEffect(() => {
    if (!appStore.connected) {
      cancelGlobalRefresh()
      contextRefresh.cancel()
      return
    }
    void refreshGlobalToday(false)
  })

  createEffect(
    on([() => appStore.connected, dailyUsageInvalidationVersion], ([connected, version]) => {
      if (!connected || version === 0) return
      void refreshGlobalToday(true, version)
    }),
  )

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
        contextRefresh.cancel()
        setSessionContext(null)
        setSessionContextFetchedAt(0)
        setExpandedCategories({})
        void refreshSessionContext(true)
        return
      }
      contextRefresh.request(agentInfo().active > 0 && sessionContext() !== null)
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
    contextRefresh.cancel()
  })

  return {
    openPill, setOpenPill, setPreferredScope, sessionContext, expandedCategories, setExpandedCategories, snapshot,
    refreshGlobalToday, refreshSessionContext,
  }
}
