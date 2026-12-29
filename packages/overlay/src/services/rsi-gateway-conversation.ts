import { createSignal } from "solid-js"
import { isPlainObject } from "../utils/tool-payload-format"
import { isApiAuthorityCurrent, type ApiAuthority } from "./api-state"
import { STREAM_RECONNECT_DELAY_MS, StreamRejection, type StreamHandle } from "./host-transport"
import { scheduleStreamReconnect } from "./stream-reconnect"
import { getHostTransport } from "./host-transport-runtime"
import type {
  RsiConversationMessage,
  RsiConversationSnapshot,
  RsiConversationStreamEvent,
  RsiScope,
} from "./rsi-genome"

export interface RsiGatewayConversationTarget {
  correlationID?: string
  scope: RsiScope
  projectID: string | null
  projectDirectory?: string
  opener?: HTMLElement | null
  panelRoot?: HTMLElement | null
  returnFocus?: () => HTMLElement | null | undefined
}

const [rsiGatewayConversationTarget, setTarget] = createSignal<RsiGatewayConversationTarget | null>(null)
export { rsiGatewayConversationTarget }
export const rsiGatewayConversationOpen = () => rsiGatewayConversationTarget() !== null

type PendingRsiReturnFocus = {
  opener: HTMLElement | null
  panelRoot: HTMLElement | null
  returnFocus?: () => HTMLElement | null | undefined
}

let pendingReturnFocus: PendingRsiReturnFocus | null = null

function isFocusableReturnTarget(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element?.isConnected) return false
  if (element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true") return false
  if (element.closest('[inert], [hidden], [aria-hidden="true"]')) return false
  return typeof element.getClientRects !== "function" || element.getClientRects().length > 0
}

export function openRsiGatewayConversation(target: RsiGatewayConversationTarget) {
  const capturedOpener =
    target.opener !== undefined
      ? target.opener
      : typeof document !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
  pendingReturnFocus = {
    opener: capturedOpener,
    panelRoot: target.panelRoot ?? null,
    returnFocus: target.returnFocus,
  }
  setTarget({ ...target, opener: capturedOpener })
}

export function closeRsiGatewayConversation() {
  setTarget(null)
}

/**
 * Single-source return-focus resolver for the Evolution gateway modal.
 * Returns the original invoking control while connected, visible and enabled;
 * otherwise falls back to a neutral focusable Evolution heading rather than
 * an unrelated action button. Must remain idempotent because Dialog calls
 * `returnFocusTarget()` both during Kobalte close handoff and close autofocus.
 */
export function resolveRsiGatewayReturnFocus(): HTMLElement | null {
  const current = rsiGatewayConversationTarget()
  const state: PendingRsiReturnFocus | null =
    pendingReturnFocus ??
    (current ? { opener: current.opener ?? null, panelRoot: current.panelRoot ?? null, returnFocus: current.returnFocus } : null)
  if (isFocusableReturnTarget(state?.opener)) return state.opener
  const explicit = state?.returnFocus?.()
  if (isFocusableReturnTarget(explicit)) return explicit
  const root = state?.panelRoot?.isConnected ? state.panelRoot : typeof document !== "undefined" ? document : null
  const neutralHeading = root?.querySelector<HTMLElement>('[data-ui="rsi-panel-heading"]')
  if (isFocusableReturnTarget(neutralHeading)) return neutralHeading
  return null
}

export function selectRsiGatewayConversation(correlationID: string) {
  setTarget((target) => target && { ...target, correlationID })
}

function bySequence(a: RsiConversationMessage, b: RsiConversationMessage) {
  return a.seq - b.seq
}

export function applyRsiConversationStreamEvent(
  current: RsiConversationSnapshot | null,
  event: RsiConversationStreamEvent,
): RsiConversationSnapshot | null {
  if (event.type === "conversation.connected" || event.type === "state.updated") {
    const snapshot = event.snapshot
    const streaming = new Map<string, RsiConversationMessage>()
    if (event.type === "state.updated" && current?.correlationID === snapshot.correlationID) {
      for (const message of current.messages) {
        if (message.status === "streaming") streaming.set(message.id, message)
      }
    }
    let updatedAt = snapshot.updatedAt
    const messages = snapshot.messages.map((message) => {
      const live = streaming.get(message.id)
      if (message.status !== "streaming" || !live || live.timeUpdated <= message.timeUpdated) return message
      updatedAt = Math.max(updatedAt, live.timeUpdated)
      return { ...message, content: live.content, reasoning: live.reasoning, timeUpdated: live.timeUpdated }
    })
    return { ...snapshot, updatedAt, messages: messages.sort(bySequence) }
  }
  if (!current) return null
  const change = event.type === "message.upsert" ? event.message : event
  if (change.correlationID !== current.correlationID) return current
  const index = current.messages.findIndex((message) => message.id === change.id)
  const messages = current.messages.slice()
  if (event.type === "message.upsert") {
    if (index === -1) messages.push(event.message)
    else messages[index] = event.message
    messages.sort(bySequence)
  } else {
    const message = messages[index]
    if (!message) return current
    messages[index] = { ...message, [event.field]: message[event.field] + event.delta, timeUpdated: event.timeUpdated }
  }
  return {
    ...current,
    messages,
    messageCount: messages.length,
    updatedAt: Math.max(current.updatedAt, change.timeUpdated),
  }
}

const RSI_CHECK_MODES = new Set(["curate", "crystallize", "prune", "qualify", "ablate"])

/**
 * Resolve the user-action label key for an RSI gateway request bubble from
 * both explicit decision `action` and canonical `mode`, so a readiness check
 * (`mode: "curate"` with no explicit decision) never renders as "Start evolution".
 */
export function resolveRsiUserActionKey(action: unknown, mode: unknown): string {
  switch (action) {
    case "approve":
      return "rsi.chat.request.approve"
    case "reject":
      return "rsi.chat.request.reject"
    case "cancel":
      return "rsi.chat.request.cancel"
    default:
      return typeof mode === "string" && RSI_CHECK_MODES.has(mode)
        ? `rsi.chat.mode.${mode}`
        : "rsi.chat.request.start"
  }
}

export interface RsiAssistantDisplay {
  action?: string
  verdict?: "approved" | "rejected" | "inconclusive"
  title?: string
  summary?: string
  hypothesis?: string
  versionNotes?: string
  reason?: string
  notes?: string
  mode?: string
  targetModules?: string[]
  editPaths?: string[]
}

function decisionFromContent(content: string): unknown {
  const body = /```(?:json)?\s*([\s\S]*?)```/i.exec(content)?.[1] ?? content
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    return null
  }
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

export function parseRsiAssistantDisplay(
  message: Pick<RsiConversationMessage, "participant" | "content" | "metadata">,
): RsiAssistantDisplay | null {
  const structured = message.metadata.structuredDecision
  const decision = isPlainObject(structured) ? structured : decisionFromContent(message.content)
  if (!isPlainObject(decision)) return null
  const result: RsiAssistantDisplay = {}
  for (const key of ["action", "title", "summary", "hypothesis", "versionNotes", "reason", "notes", "mode"] as const) {
    const value = decision[key]
    if (nonempty(value)) result[key] = value
  }
  if (message.participant === "crystallizer" && !result.summary && nonempty(decision.description)) {
    result.summary = decision.description
  }
  const verdict = decision.verdict
  if (verdict === "approved" || verdict === "rejected" || verdict === "inconclusive") result.verdict = verdict
  const modules = Array.isArray(decision.targetModules) ? decision.targetModules.filter(nonempty) : []
  if (modules.length) result.targetModules = modules
  const paths = Array.isArray(decision.edits)
    ? decision.edits
        .filter(isPlainObject)
        .map((edit) => edit.path)
        .filter(nonempty)
    : []
  if (paths.length) result.editPaths = paths
  else if (nonempty(decision.skillName)) result.editPaths = [decision.skillName]
  return Object.keys(result).length ? result : null
}

// The evaluator emits [development base, development candidate, holdout base, holdout candidate].
export function rsiReplayScores(reports: unknown) {
  if (!Array.isArray(reports)) return []
  const scores = []
  for (const [index, side] of ["base", "candidate"].entries()) {
    let passed = 0
    let total = 0
    let measured = false
    for (const report of [reports[index], reports[index + 2]]) {
      if (!isPlainObject(report) || typeof report.passed !== "number" || typeof report.total !== "number") continue
      measured = true
      passed += report.passed
      total += report.total
    }
    if (measured) scores.push({ side, passed, total })
  }
  return scores
}

export function rsiConversationSettled(status: RsiConversationSnapshot["status"]) {
  return status === "activated" || status === "cancelled" || status === "failed" ||
    status === "rejected" || status === "noop"
}

export function isPermanentRsiStreamRejection(error: unknown): boolean {
  if (!(error instanceof StreamRejection)) return false
  if (error.responseMessage) {
    try {
      const parsed = JSON.parse(error.responseMessage) as { error?: { retryable?: unknown }; retryable?: unknown }
      if (parsed?.error?.retryable === false || parsed?.retryable === false) return true
    } catch {
      // Non-JSON response body; fall through to HTTP status classification.
    }
  }
  return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429
}

export function connectRsiConversationStream(
  correlationID: string,
  authority: ApiAuthority,
  handlers: {
    onEvent: (event: RsiConversationStreamEvent) => RsiConversationSnapshot | null | undefined
    onConnection: (connected: boolean) => void
    onError: (error: unknown) => void
    onPermanentFailure?: (error: unknown) => void
  },
) {
  let disposed = false
  let permanentFailure = false
  let handle: StreamHandle | undefined
  let cancelRetry: (() => void) | undefined
  let retryAttempts = 0
  const current = () => !disposed && isApiAuthorityCurrent(authority)
  function reconnect() {
    if (!current() || permanentFailure) return
    handlers.onConnection(false)
    cancelRetry?.()
    cancelRetry = scheduleStreamReconnect({
      authority,
      attempt: retryAttempts++,
      baseDelayMs: STREAM_RECONNECT_DELAY_MS,
      reconnect: connect,
    })
  }
  function connect() {
    if (!current() || permanentFailure) return
    try {
      const opened = getHostTransport().openStream(
        { path: `global/rsi/conversations/${encodeURIComponent(correlationID)}/stream`, authority },
        {
          onOpen() {
            if (current()) {
              retryAttempts = 0
              handlers.onConnection(true)
            }
          },
          onEvent(data) {
            if (!data || !data.trim() || !current()) return
            let event: RsiConversationStreamEvent
            try {
              event = JSON.parse(data)
            } catch (error) {
              handlers.onError(error)
              handle?.close("transport-error")
              return
            }
            const accepted = handlers.onEvent(event)
            if (accepted && rsiConversationSettled(accepted.status)) dispose()
          },
          onError(error) {
            if (!current()) return
            if (isPermanentRsiStreamRejection(error)) {
              permanentFailure = true
              dispose()
              handlers.onPermanentFailure?.(error)
              return
            }
            handlers.onError(error)
          },
          onClose(_reason, info) {
            if (!permanentFailure && info?.current !== false) reconnect()
          },
        },
      )
      if (disposed) opened.close("consumer-dispose")
      else handle = opened
    } catch (error) {
      if (current()) {
        if (isPermanentRsiStreamRejection(error)) {
          permanentFailure = true
          dispose()
          handlers.onPermanentFailure?.(error)
          return
        }
        handlers.onError(error)
      }
      reconnect()
    }
  }
  connect()
  return dispose
  function dispose() {
    if (disposed) return
    disposed = true
    cancelRetry?.()
    cancelRetry = undefined
    handle?.close("consumer-dispose")
  }
}
