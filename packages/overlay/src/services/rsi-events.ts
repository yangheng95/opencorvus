import { createSignal } from "solid-js"
import { AppLog } from "../utils/log"
import { assertApiAuthorityCurrent, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import type { StreamHandle } from "./host-transport"
import { getHostTransport } from "./host-transport-runtime"
import type { RsiAuditRecordedEvent, RsiGenomeEvolvedEvent } from "./rsi-genome"

const MAX_VISIBLE_BUBBLES = 4
const AUTO_DISMISS_MS = 18_000

const [rsiBubbleItemsSignal, setRsiBubbleItemsSignal] = createSignal<RsiGenomeEvolvedEvent[]>([])
const autoDismissTimers = new Map<string, ReturnType<typeof setTimeout>>()
const hoveredBubbles = new Set<string>()
const evolvedListeners = new Set<(event: RsiGenomeEvolvedEvent) => void>()
const auditListeners = new Set<(event: RsiAuditRecordedEvent) => void>()

let globalEventStream: { handle: StreamHandle; authority: ApiAuthority } | null = null
let globalEventRetryTimer: ReturnType<typeof setTimeout> | null = null

export const rsiBubbleItems = rsiBubbleItemsSignal

function shouldStayPinned(event: RsiGenomeEvolvedEvent): boolean {
  return event.requiresApproval || event.action === "circuit_breaker_rollback"
}

function clearBubbleTimer(eventID: string): void {
  const existing = autoDismissTimers.get(eventID)
  if (existing !== undefined) {
    clearTimeout(existing)
    autoDismissTimers.delete(eventID)
  }
}

function scheduleBubbleDismiss(event: RsiGenomeEvolvedEvent): void {
  clearBubbleTimer(event.eventID)
  if (shouldStayPinned(event) || hoveredBubbles.has(event.eventID)) return
  const timer = setTimeout(() => {
    autoDismissTimers.delete(event.eventID)
    if (!hoveredBubbles.has(event.eventID)) {
      dismissRsiBubble(event.eventID)
    }
  }, AUTO_DISMISS_MS)
  autoDismissTimers.set(event.eventID, timer)
}

export function setRsiBubbleHover(eventID: string, hovered: boolean): void {
  if (hovered) {
    hoveredBubbles.add(eventID)
    clearBubbleTimer(eventID)
    return
  }
  hoveredBubbles.delete(eventID)
  const item = rsiBubbleItemsSignal().find((entry) => entry.eventID === eventID)
  if (item) scheduleBubbleDismiss(item)
}

export function dismissRsiBubble(eventID: string): void {
  clearBubbleTimer(eventID)
  hoveredBubbles.delete(eventID)
  setRsiBubbleItemsSignal((prev) => prev.filter((item) => item.eventID !== eventID))
}

export function pushRsiEvolutionBubble(event: RsiGenomeEvolvedEvent): void {
  setRsiBubbleItemsSignal((prev) => {
    const withoutDup = prev.filter((item) => item.eventID !== event.eventID)
    const next = [event, ...withoutDup].slice(0, MAX_VISIBLE_BUBBLES)
    const keptIds = new Set(next.map((item) => item.eventID))
    for (const old of prev) {
      if (!keptIds.has(old.eventID)) {
        clearBubbleTimer(old.eventID)
        hoveredBubbles.delete(old.eventID)
      }
    }
    return next
  })
  scheduleBubbleDismiss(event)
}

export function subscribeRsiGenomeEvolved(handler: (event: RsiGenomeEvolvedEvent) => void): () => void {
  evolvedListeners.add(handler)
  return () => evolvedListeners.delete(handler)
}

export function subscribeRsiAuditRecorded(handler: (event: RsiAuditRecordedEvent) => void): () => void {
  auditListeners.add(handler)
  return () => auditListeners.delete(handler)
}

function dispatchGlobalEventFrame(rawData: string): void {
  let envelope: unknown
  try {
    envelope = JSON.parse(rawData)
  } catch {
    return
  }
  if (!envelope || typeof envelope !== "object") return
  const payload = (envelope as { payload?: { type?: unknown; properties?: unknown } }).payload
  if (!payload || typeof payload !== "object") return

  if (payload.type === "rsi.genome.evolved" && payload.properties && typeof payload.properties === "object") {
    const event = payload.properties as RsiGenomeEvolvedEvent
    if (typeof event.eventID !== "string" || typeof event.commitSha !== "string") return
    pushRsiEvolutionBubble(event)
    for (const listener of [...evolvedListeners]) {
      try {
        listener(event)
      } catch (err) {
        AppLog.warn("rsi-events", "genome evolved listener threw", { error: String(err) })
      }
    }
    return
  }

  if (payload.type === "rsi.audit.recorded" && payload.properties && typeof payload.properties === "object") {
    const entry = payload.properties as RsiAuditRecordedEvent
    if (typeof entry.id !== "string" || typeof entry.action !== "string") return
    for (const listener of [...auditListeners]) {
      try {
        listener(entry)
      } catch (err) {
        AppLog.warn("rsi-events", "audit recorded listener threw", { error: String(err) })
      }
    }
  }
}

export function startRsiEventsSSE(authority = captureApiAuthority()): void {
  assertApiAuthorityCurrent(authority)
  if (globalEventStream && isApiAuthorityCurrent(globalEventStream.authority)) return
  stopRsiEventsSSE()
  const transport = getHostTransport()
  const handle = transport.openStream(
    { path: "global/event", authority },
    {
      onEvent: (data) => {
        if (!isApiAuthorityCurrent(authority) || handle !== globalEventStream?.handle) return
        dispatchGlobalEventFrame(data)
      },
      onClose: (_reason, info) => {
        if (handle !== globalEventStream?.handle) return
        globalEventStream = null
        if (globalEventRetryTimer) clearTimeout(globalEventRetryTimer)
        if (info?.current === false || !isApiAuthorityCurrent(authority)) return
        globalEventRetryTimer = setTimeout(() => {
          globalEventRetryTimer = null
          if (isApiAuthorityCurrent(authority)) startRsiEventsSSE(authority)
        }, 4_000)
      },
      onError: () => {
        if (!isApiAuthorityCurrent(authority) || handle !== globalEventStream?.handle) return
        handle.close("transport-error")
      },
    },
  )
  globalEventStream = { handle, authority }
}

export function stopRsiEventsSSE(): void {
  if (globalEventRetryTimer) {
    clearTimeout(globalEventRetryTimer)
    globalEventRetryTimer = null
  }
  const handle = globalEventStream?.handle
  globalEventStream = null
  if (handle) handle.close("consumer-dispose")
}
