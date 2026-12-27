import type { ProviderTransportOptions, LanguageProtocol } from "@/provider/protocol"
import type { StreamActivityMonitor } from "@/util/stream-activity"

/**
 * Mutually exclusive error categories. Priority (high → low) when multiple
 * abort sources fire near-simultaneously: external_abort > total_timeout > first_byte
 * > idle > everything else. Priority is enforced via AbortSignal.any()'s
 * spec'd behaviour (first source to abort wins) plus our `_activity_cause`
 * marker on the reason DOMException.
 */
export type ErrorClass =
  | "external_abort"
  | "total_timeout"
  | "first_byte"
  | "idle"
  | "rate_limit"
  | "quota_exhausted"
  | "tls"
  | "tls_cert"
  | "network"
  | "server_5xx"
  | "stream_protocol"
  | "provider_stream_error"
  | "provider_overload"
  | "client_4xx"
  | "request_timeout"
  | "payload_too_large"
  | "context_overflow"
  | "auth_required"
  | "host_fault"
  | "unknown"

/**
 * The provider adapter MUST emit one of these on every real upstream event
 * so the idle monitor has accurate liveness signal. Missing kinds is the most
 * common cause of false-positive idle trips, so this list is the canonical
 * boundary, not a suggestion. See HEARTBEAT_FIRST_BYTE for which kinds count
 * as the first byte that hands off from the first-byte timer to the idle monitor.
 */
export type HeartbeatKind =
  | "first-byte"
  | "text-delta"
  | "reasoning-delta"
  | "tool-input-start"
  | "tool-input-delta"
  | "tool-input-end"
  | "tool-call"
  | "tool-result"
  | "tool-error"
  | "step-start"
  | "step-finish"
  | "manual"

/** Match the Session reasoning writer's incremental-publication boundary. Providers
 * may stream bracket-only or whitespace-only reasoning frames; those bytes
 * keep the transport alive but do not publish observable incremental progress. */
export function reasoningDeltaHasSemanticContent(value: unknown): boolean {
  return typeof value === "string" && value.replace(/[\[\]\s]/g, "").length > 0
}

/**
 * Map AI SDK stream chunks to semantic progress. Physical transport
 * arrival is reported separately as `first-byte`: unknown, empty, and no-op
 * chunks prove only that bytes are moving and cannot extend semantic idle.
 */
export function chunkHeartbeatKind(chunk: Record<string, unknown>): HeartbeatKind | null {
  const nonEmpty = (value: unknown) => typeof value === "string" && value.length > 0
  const content = (value: unknown) => typeof value === "string" && value.trim().length > 0
  switch (chunk?.type) {
    case "start":
      return null
    case "start-step":
      return "step-start"
    case "finish-step":
      return "step-finish"
    case "finish":
      return null
    case "text-start":
    case "text-end":
      return nonEmpty(chunk.id) ? "text-delta" : null
    case "text-delta":
      return content(chunk.text) ? "text-delta" : null
    case "reasoning-start":
    case "reasoning-end":
      return nonEmpty(chunk.id) ? "reasoning-delta" : null
    case "reasoning-delta":
      return reasoningDeltaHasSemanticContent(chunk.text) ? "reasoning-delta" : null
    case "tool-input-start":
      return nonEmpty(chunk.id) && nonEmpty(chunk.toolName) ? "tool-input-start" : null
    case "tool-input-delta":
      return nonEmpty(chunk.id) && content(chunk.delta) ? "tool-input-delta" : null
    case "tool-input-end":
      return nonEmpty(chunk.id) ? "tool-input-end" : null
    case "tool-call":
      return nonEmpty(chunk.toolCallId) && nonEmpty(chunk.toolName) ? "tool-call" : null
    case "tool-result":
      return "tool-result"
    case "tool-error":
      return "tool-error"
    default:
      return null
  }
}

/** Replay safety is distinct from semantic liveness: source and unknown frames
 * can already reach consumers without refreshing the semantic idle monitor. */
export function chunkRequiresReplayProtection(chunk: Record<string, unknown>): boolean {
  if (chunk.type === "start" || chunk.type === "start-step" || chunk.type === "error") return false
  if (chunk.type === "custom" && chunk.kind === "anthropic.message_start") return false
  return true
}

/** Any of these counts as "first byte received" for the monitor handoff. */
export const HEARTBEAT_FIRST_BYTE: ReadonlySet<HeartbeatKind> = new Set([
  "first-byte",
  "text-delta",
  "reasoning-delta",
  "tool-input-start",
  "tool-input-delta",
  "tool-input-end",
  "tool-call",
  "tool-result",
  "tool-error",
  "step-start",
  "step-finish",
  "manual",
])

export type LLMActivityEvent =
  | {
      type: "started"
      id: string
      ts: number
      sessionID: string
      provider: string
      model: string
    }
  | { type: "heartbeat"; id: string; ts: number; kind: HeartbeatKind }
  | { type: "paused"; id: string; ts: number; reason: string }
  | { type: "resumed"; id: string; ts: number; reason: string }
  | {
      type: "retry"
      id: string
      ts: number
      attempt: number
      cls: ErrorClass
      backoffMs: number
      nextRetryAt: number
      reason: string
      lastHeartbeat?: { kind: HeartbeatKind; ts: number }
    }
  | {
      type: "terminal"
      id: string
      ts: number
      outcome: "done" | "failed" | "aborted"
      attempts?: number
      cls?: ErrorClass
      error?: { name: string; message: string }
    }

export interface LLMActivityContext {
  transport?: ProviderTransportOptions
  protocol?: LanguageProtocol
  sessionID: string
  provider: string
  model: string
}

interface ClassifyContext {
  httpStatus?: number
  bodyHead?: string
  abortReason?: unknown
  /** A current attempt's conservative output/side-effect observation. */
  replayUnsafe?: boolean
}

export interface LLMActivityPolicy {
  /** Hard cap from start to terminal across all retries + backoff sleeps.
   *  Once exceeded, the activity terminates as failed cls=total_timeout
   *  even if the attempt or sleep is still in flight. */
  totalMs: number

  /** Mid-stream silence threshold. Started lazily on first heartbeat;
   *  before that the first-byte timer is responsible. */
  idleMs: number
  /** Observation bound for an ungoverned pause or protocol handoff. A trusted
   * executor can supply its fixed finite execution/settlement deadline;
   * a bare pending Promise cannot disarm this guard. */
  maxPauseMs: number

  /** Maximum gap between request dispatch and first heartbeat. Once any
   *  heartbeat is observed, this timer is cleared and idle monitoring takes over. */
  firstByteMs: number

  /** Per-class retry caps. Classes this policy does not grant retryability to
   *  ignore these — the runner hard-rejects them before consulting a cap.
   *  A transport-only idle uses the first-byte cap because no semantic
   *  progress has yet distinguished it from a request that never began. */
  maxRetries: Partial<Record<ErrorClass, number>> & { default: number }

  classify(err: unknown, ctx: ClassifyContext): ErrorClass
  /** Pure-class retryability, expressed as a grant rather than a denial:
   *  return true only for classes a repeated identical request could survive,
   *  and false for everything else including `unknown`. The runner combines
   *  this with the attempt cap (from maxRetries) and the remaining total
   *  deadline — callers do NOT also re-implement those checks here. */
  isRetryable(cls: ErrorClass): boolean
  /** Must return ≤ remainingTotalMs; runner will additionally clamp to
   *  remaining and race the sleep against external+total deadlines. */
  backoffMs(cls: ErrorClass, attempt: number, remainingTotalMs: number, retryAfterMs?: number): number
}

const RETRY_AFTER_MS_RE = /^\d+(?:\.\d+)?$/
const RETRY_AFTER_SECONDS_RE = /^\d+$/
// RFC 9110 §5.6.7 HTTP-date formats: IMF-fixdate, obsolete RFC 850, and ANSI C asctime.
const HTTP_DATE_RE =
  /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT|(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?: \d|\d{2}) \d{2}:\d{2}:\d{2} \d{4})$/

/**
 * Parse RFC 9110 `Retry-After` (delta-seconds or HTTP-date) and provider
 * `retry-after-ms` headers into milliseconds. Returns `undefined` when absent,
 * malformed, or non-positive.
 */
export function parseRetryAfterMs(headers?: Record<string, string>, now = Date.now()): number | undefined {
  if (!headers) return undefined
  let retryAfterMsRaw: string | undefined
  let retryAfterRaw: string | undefined
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase()
    if (lower === "retry-after-ms") retryAfterMsRaw = value
    else if (lower === "retry-after") retryAfterRaw = value
  }
  if (retryAfterMsRaw !== undefined) {
    const trimmed = retryAfterMsRaw.trim()
    if (RETRY_AFTER_MS_RE.test(trimmed)) {
      const parsed = Number(trimmed)
      if (Number.isFinite(parsed) && parsed > 0) return Math.ceil(parsed)
    }
  }
  if (retryAfterRaw !== undefined) {
    const trimmed = retryAfterRaw.trim()
    if (trimmed.length > 0) {
      if (RETRY_AFTER_SECONDS_RE.test(trimmed)) {
        const numericSeconds = Number(trimmed)
        if (!Number.isFinite(numericSeconds) || numericSeconds <= 0) return undefined
        const ms = numericSeconds * 1_000
        return Number.isFinite(ms) ? Math.ceil(ms) : undefined
      }
      if (HTTP_DATE_RE.test(trimmed)) {
        const dateMs = Date.parse(trimmed)
        if (Number.isFinite(dateMs)) {
          const delta = dateMs - now
          return delta > 0 ? Math.ceil(delta) : undefined
        }
      }
    }
  }
  return undefined
}

export class LLMActivityError extends Error {
  override name: "LLMActivityError" | "LLMActivityAbortedError" = "LLMActivityError"
  constructor(
    public readonly cls: ErrorClass,
    public readonly attempts: number,
    public override readonly cause?: unknown,
    message?: string,
  ) {
    super(message ?? `LLMActivity failed cls=${cls} attempts=${attempts}`)
  }
}

export class LLMActivityAbortedError extends LLMActivityError {
  override name = "LLMActivityAbortedError" as const
  constructor(attempts: number, cause?: unknown) {
    super("external_abort", attempts, cause, "LLMActivity aborted by external signal")
  }
}

export interface LLMActivityRun {
  /** The existing logical activity occurrence that owns this attempt. */
  readonly id: string
  /** Composite signal: external | total | first-byte | idle. Each source
   *  carries an `_activity_cause` marker on its DOMException reason so
   *  classify() can recover the cause without string-matching. */
  signal: AbortSignal
  /** Refresh liveness on every real upstream event. */
  bump(kind: HeartbeatKind): void
  /** Record actual or potentially published output without inventing a heartbeat. */
  markReplayUnsafe(): void
  /** Suspend idle monitoring (e.g. while a long synchronous tool call runs).
   *  Distinct owners nest; acquiring the same owner again is idempotent.
   *  Pair each owner with one matching resume(). */
  pause(owner: string): void
  resume(owner: string): void
  /** 0-indexed attempt counter. */
  attempt: number
}

export interface LLMActivityRetryBoundary {
  event: Omit<Extract<LLMActivityEvent, { type: "retry" }>, "ts" | "nextRetryAt" | "backoffMs">
  error: unknown
  signal: AbortSignal
  backoffMs: () => number
}

export interface LLMActivityOptions {
  beforeRetry?: (input: LLMActivityRetryBoundary) => void | Promise<void>
  /**
   * Publish the idle monitor for the duration of this attempt, returning the
   * handle that retracts it. The retry layer sits below the Session, so it
   * hands the monitor upward instead of reaching into the Session's own
   * registry — which is what let a lower layer write a module-level singleton
   * owned by a higher one.
   */
  publishActivityMonitor?: (monitor: StreamActivityMonitor) => () => void
}
