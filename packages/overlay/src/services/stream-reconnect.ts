import { isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { STREAM_RECONNECT_DELAY_MS } from "./host-transport"

export const STREAM_RECONNECT_MAX_DELAY_MS = 30_000

/**
 * Compute bounded exponential backoff for SSE stream reconnect attempts
 * (`3s -> 6s -> 12s -> 24s -> 30s`) while backend reachability is uncertain.
 */
export function computeStreamReconnectDelayMs(
  attempt: number,
  baseDelayMs = STREAM_RECONNECT_DELAY_MS,
  maxDelayMs = STREAM_RECONNECT_MAX_DELAY_MS,
): number {
  const safeBase = Number.isFinite(baseDelayMs) && baseDelayMs > 0 ? baseDelayMs : STREAM_RECONNECT_DELAY_MS
  const safeMax = Math.max(safeBase, Number.isFinite(maxDelayMs) && maxDelayMs > 0 ? maxDelayMs : STREAM_RECONNECT_MAX_DELAY_MS)
  const clampedAttempt = Number.isFinite(attempt) ? Math.min(Math.max(0, Math.floor(attempt)), 6) : 0
  return Math.min(safeMax, safeBase * 2 ** clampedAttempt)
}

interface PendingReconnect {
  readonly authority: ApiAuthority
  readonly reconnect: () => void
  timer: ReturnType<typeof setTimeout> | null
  canceled: boolean
}

const activeTimerReconnects = new Set<PendingReconnect>()
const pausedOfflineReconnects = new Set<PendingReconnect>()
let backendOfflineConfirmed = false
let offlineProbe: (() => void) | null = null
let offlineProbeQueued = false

export function isBackendKnownOffline(): boolean {
  return backendOfflineConfirmed
}

/**
 * Register the connection monitor's immediate health probe so a sudden stream
 * disconnect or network-level transport failure confirms backend unavailability
 * immediately rather than letting background streams hammer a dead loopback
 * port until the next 10 s periodic tick.
 */
export function registerOfflineProbe(probe: (() => void) | null): void {
  offlineProbe = probe
  if (!probe) offlineProbeQueued = false
}

/** Request one coalesced health probe when transport activity detects a drop. */
export function requestOfflineProbe(): void {
  if (backendOfflineConfirmed || !offlineProbe || offlineProbeQueued) return
  offlineProbeQueued = true
  queueMicrotask(() => {
    offlineProbeQueued = false
    if (backendOfflineConfirmed || !offlineProbe) return
    offlineProbe()
  })
}

/**
 * Coordinate an SSE reconnect timer with backend reachability:
 * - While the backend is confirmed offline (`connectionStatus === "offline"`),
 *   park the reconnect instead of issuing doomed retries every few seconds.
 * - While online/connecting, back off exponentially up to 30 s.
 * - When the connection monitor confirms backend recovery, parked subscribers
 *   wake once immediately in `notifyBackendOnline()`.
 */
export function scheduleStreamReconnect(options: {
  authority: ApiAuthority
  attempt: number
  baseDelayMs?: number
  maxDelayMs?: number
  reconnect: () => void
}): () => void {
  if (!isApiAuthorityCurrent(options.authority)) return () => {}
  const entry: PendingReconnect = {
    authority: options.authority,
    reconnect: options.reconnect,
    timer: null,
    canceled: false,
  }
  const cancel = () => {
    if (entry.canceled) return
    entry.canceled = true
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    activeTimerReconnects.delete(entry)
    pausedOfflineReconnects.delete(entry)
  }

  if (isBackendKnownOffline()) {
    pausedOfflineReconnects.add(entry)
    return cancel
  }

  requestOfflineProbe()
  const delay = computeStreamReconnectDelayMs(options.attempt, options.baseDelayMs, options.maxDelayMs)
  activeTimerReconnects.add(entry)
  entry.timer = setTimeout(() => {
    entry.timer = null
    activeTimerReconnects.delete(entry)
    if (entry.canceled || !isApiAuthorityCurrent(entry.authority)) return
    if (isBackendKnownOffline()) {
      pausedOfflineReconnects.add(entry)
      return
    }
    entry.reconnect()
  }, delay)
  return cancel
}

/** Pause all pending SSE backoff timers once backend health confirms offline. */
export function notifyBackendOffline(): void {
  backendOfflineConfirmed = true
  for (const entry of [...activeTimerReconnects]) {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    activeTimerReconnects.delete(entry)
    if (!entry.canceled && isApiAuthorityCurrent(entry.authority)) {
      pausedOfflineReconnects.add(entry)
    }
  }
}

/** Resume every still-current parked SSE subscriber once backend health recovers. */
export function notifyBackendOnline(): void {
  backendOfflineConfirmed = false
  flushOfflineTransportWarningSummary()
  const waiting = [...pausedOfflineReconnects]
  pausedOfflineReconnects.clear()
  for (const entry of waiting) {
    if (entry.canceled || !isApiAuthorityCurrent(entry.authority)) continue
    entry.reconnect()
  }
}

export function pausedStreamReconnectCountForTest(): number {
  return pausedOfflineReconnects.size
}

export function resetStreamReconnectStateForTest(): void {
  backendOfflineConfirmed = false
  offlineProbe = null
  offlineProbeQueued = false
  for (const entry of [...activeTimerReconnects]) {
    if (entry.timer !== null) clearTimeout(entry.timer)
    entry.canceled = true
  }
  activeTimerReconnects.clear()
  for (const entry of [...pausedOfflineReconnects]) {
    entry.canceled = true
  }
  pausedOfflineReconnects.clear()
  offlineWarningTracker.clear()
}

interface OfflineWarningState {
  origin: string
  authorityRevision: number
  suppressed: number
}

const offlineWarningTracker = new Map<string, OfflineWarningState>()

/**
 * Deduplicate network transport failure warnings while the backend is confirmed
 * offline so sustained outages log one initial transition warning plus a bounded
 * recovery summary instead of flooding the console on every background poll.
 */
export function classifyTransportFailureLogLevel(input: {
  origin: string
  authorityRevision: number
  status: number | undefined
  aborted: boolean
  offline: boolean
}): "warn" | "debug" {
  if (input.aborted) return "debug"
  if (!input.offline || input.status !== undefined) return "warn"
  const key = `${input.origin}#${input.authorityRevision}`
  const existing = offlineWarningTracker.get(key)
  if (!existing) {
    offlineWarningTracker.set(key, {
      origin: input.origin,
      authorityRevision: input.authorityRevision,
      suppressed: 0,
    })
    return "warn"
  }
  existing.suppressed += 1
  return "debug"
}

export function flushOfflineTransportWarningSummary(): void {
  if (offlineWarningTracker.size === 0) return
  const entries = [...offlineWarningTracker.values()]
  offlineWarningTracker.clear()
  for (const entry of entries) {
    if (entry.suppressed > 0) {
      console.info(
        "[transport.http.recovered]",
        JSON.stringify({
          origin: entry.origin,
          authorityRevision: entry.authorityRevision,
          suppressedOfflineFailures: entry.suppressed,
        }),
      )
    }
  }
}
