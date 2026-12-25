/**
 * LLMActivity — single-source lifecycle for one logical LLM provider call,
 * including all internal retries, heartbeat monitoring, error classification,
 * backoff, and terminal events.
 *
 * Design: LLM activity redesign contract
 *
 * Composition:
 *   - Reuses util/stream-activity.ts as the inner mid-stream idle monitor;
 *     the activity layer adds first-byte timer, total deadline (across
 *     retries + sleeps), retry scheduler with classified backoff, and
 *     three-state terminal events.
 *
 * Strict invariants enforced by this module:
 *   1. Exactly one `started` and one `terminal` per activity ID.
 *   2. terminal outcome ∈ { "done", "failed", "aborted" }, mutually exclusive.
 *   3. heartbeat / paused / resumed events do not appear after terminal.
 *   4. retry attempts are monotonically increasing (1, 2, 3, …).
 *   5. winner cause (which abort source fired first) is preserved on the abort
 *     reason via the `_activity_cause` marker; classify() reads it from
 *     there, NEVER from string-matching AbortError.message.
 *
 * Why this exists: see incident report on tasks tsk_ddc529dfd0011ajJTgBqdlroyk
 * (G3 quota-exceeded infinite retry, G4 TLS terminal-event triple-fire).
 * Both fed back to the same root cause — there was no single layer that
 * owned "one LLM call, end to end, with bounded retries and one terminal".
 */

import { transportTimeouts, type ProviderTransportOptions, type LanguageProtocol } from "@/provider/protocol"
import { Identifier } from "@/id/id"
import { sleepAbortable } from "@/util/abort"
import { transportErrorFacts, withStreamActivity, type StreamActivityMonitor } from "@/util/stream-activity"
import { APICallError } from "ai"
import { ProviderError } from "@/provider/error"
import { ProviderAuthRequiredError } from "@/provider/auth-required-error"
import { isHostProcessingFault } from "./host-fault"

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
const HEARTBEAT_FIRST_BYTE: ReadonlySet<HeartbeatKind> = new Set([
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
    const parsed = Number(retryAfterMsRaw.trim())
    if (Number.isFinite(parsed) && parsed > 0) return Math.ceil(parsed)
  }
  if (retryAfterRaw !== undefined) {
    const trimmed = retryAfterRaw.trim()
    if (trimmed.length > 0) {
      const numericSeconds = Number(trimmed)
      if (Number.isFinite(numericSeconds)) {
        return numericSeconds > 0 ? Math.ceil(numericSeconds * 1_000) : undefined
      }
      const dateMs = Date.parse(trimmed)
      if (Number.isFinite(dateMs)) {
        const delta = dateMs - now
        return delta > 0 ? Math.ceil(delta) : undefined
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

// ---- Default policy --------------------------------------------------------

function classify(err: unknown, ctx: ClassifyContext, seen = new Set<unknown>()): ErrorClass {
  if (seen.has(err)) return "unknown"
  seen.add(err)
  // Highest priority — the abort reason carries an explicit cause marker
  // we set ourselves (no string-matching).
  const cause = readAbortCause(ctx.abortReason)
  if (cause) return cause
  // A Host-origin fault is deterministic and never a transient provider
  // condition; it must not fall through to the retryable "unknown" default.
  if (isHostProcessingFault(err)) return "host_fault"
  if (ProviderAuthRequiredError.isInstance(err)) return "auth_required"

  // Stream errors are not HTTP failures. A declared temporary overload can
  // recover only when this attempt has not exposed output or side effects.
  const streamError = ProviderError.parseStreamError(err)
  if (streamError) {
    if (streamError.type === "context_overflow") return "context_overflow"
    return streamError.isRetryable && ctx.replayUnsafe === false ? "provider_overload" : "provider_stream_error"
  }

  // HTTP status — APICallError carries it directly; ctx.httpStatus is the
  // explicit override path for callers that already extracted it.
  let httpStatus = ctx.httpStatus
  let responseBody = ctx.bodyHead
  const message = err instanceof Error ? err.message : String(err)
  if (APICallError.isInstance(err)) {
    httpStatus = httpStatus ?? err.statusCode
    responseBody = err.responseBody ?? responseBody
  }
  if (typeof httpStatus === "number") {
    if (httpStatus === 408) return "request_timeout"
    if (httpStatus === 413) {
      return ProviderError.isContextOverflowError({ statusCode: httpStatus, responseBody, message })
        ? "context_overflow"
        : "payload_too_large"
    }
    if (httpStatus === 429) {
      if (
        ProviderError.quotaExhaustedSignal({
          statusCode: httpStatus,
          responseBody,
          message,
        })
      ) {
        return "quota_exhausted"
      }
      return "rate_limit"
    }
    if (httpStatus >= 500 && httpStatus < 600) return "server_5xx"
    if (httpStatus >= 400 && httpStatus < 500) {
      if (ProviderError.isContextOverflowError({ statusCode: httpStatus, responseBody, message })) {
        return "context_overflow"
      }
      return "client_4xx"
    }
  }

  if (ProviderError.isContextOverflowError({ responseBody, message })) {
    return "context_overflow"
  }
  // Deterministic TLS certificate/trust-store verification errors will fail identically
  // on every retry; reserve retryable "tls" for transient handshake/connection errors.
  if (
    /self.signed|CERT_|UNABLE_TO_VERIFY|ERR_TLS_CERT_ALTNAME|HOSTNAME_MISMATCH|unable to get local issuer|certificate verify failed|invalid certificate|expired certificate|certificate has expired/i.test(
      message,
    )
  ) {
    return "tls_cert"
  }
  if (/certificate|TLS|SSL|handshake/i.test(message)) return "tls"
  if (/Unexpected end|Unterminated|invalid SSE|tool_use missing|malformed stream|invalid frame/i.test(message)) {
    return "stream_protocol"
  }
  if (
    transportErrorFacts(err).code !== undefined ||
    /ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|ENOTFOUND|ECONNREFUSED|getaddrinfo|socket connection was closed unexpectedly/i.test(
      message,
    )
  ) {
    return "network"
  }
  // SDK response readers retain transport failures as the typed API error's
  // cause, including after HTTP 200 headers. Classify that cause with the same
  // policy; the wrapper's retry hint alone does not establish replay safety.
  if (APICallError.isInstance(err) && err.cause !== undefined) {
    return classify(err.cause, { abortReason: ctx.abortReason }, seen)
  }
  return "unknown"
}

/**
 * Retryability is granted, never assumed.
 *
 * Every member names a specific transport or provider condition that an
 * identical later request can plausibly survive. `unknown` is deliberately
 * absent. It is the fall-through for errors this classifier did not recognize,
 * and every genuine transient provider failure above already has an explicit
 * branch (HTTP status, transport error code or text, abort cause marker) — so what
 * actually lands in `unknown` is overwhelmingly the Host's own deterministic
 * invariants, which a retry replays byte for byte. Treating those as transient
 * turned one deterministic conflict into five attempts with backoff, and the
 * only defence was an opt-in `HostProcessingFaultError` wrapper applied at 8
 * of the several thousand `throw` sites that can reach here.
 *
 * A new ErrorClass therefore defaults to non-retryable. Add one here only with
 * a reason that repeating the request could change the outcome.
 */
const RETRYABLE_CLASSES: ReadonlySet<ErrorClass> = new Set<ErrorClass>([
  "rate_limit",
  "request_timeout",
  "server_5xx",
  "provider_overload",
  "network",
  "tls",
  "stream_protocol",
  "first_byte",
  "idle",
])

function isRetryable(cls: ErrorClass): boolean {
  return RETRYABLE_CLASSES.has(cls)
}

function backoffMs(cls: ErrorClass, attempt: number, remainingTotalMs: number, retryAfterMs?: number): number {
  const maxRemain = Math.max(0, remainingTotalMs)
  if (
    retryAfterMs !== undefined &&
    Number.isFinite(retryAfterMs) &&
    retryAfterMs > 0 &&
    (cls === "rate_limit" || cls === "server_5xx" || cls === "provider_overload" || cls === "request_timeout")
  ) {
    return Math.min(retryAfterMs, maxRemain)
  }
  const baseByCls: Partial<Record<ErrorClass, number>> = {
    rate_limit: 5_000,
    request_timeout: 1_500,
    tls: 1_000,
    network: 1_000,
    server_5xx: 2_000,
    provider_overload: 2_000,
    stream_protocol: 1_500,
    idle: 1_000,
    first_byte: 1_000,
    unknown: 2_000,
  }
  const capByCls: Partial<Record<ErrorClass, number>> = { rate_limit: 60_000 }
  const base = baseByCls[cls] ?? 2_000
  const cap = capByCls[cls] ?? 30_000
  const exp = Math.min(cap, base * Math.pow(2, attempt))
  const jittered = exp + Math.random() * Math.min(1_000, exp * 0.2)
  return Math.min(jittered, maxRemain)
}

export const DefaultLLMActivityPolicy: LLMActivityPolicy = {
  totalMs: 60 * 60_000,
  idleMs: transportTimeouts("").chunkMs,
  maxPauseMs: 15 * 60_000,
  firstByteMs: transportTimeouts("").headerMs,
  // Semantic mid-stream idle uses the shared transient budget. First-byte and
  // transport-only idle both keep the one-retry request-start boundary.
  maxRetries: { default: 5, rate_limit: 15, first_byte: 1 },
  classify,
  isRetryable,
  backoffMs,
}

/**
 * Bounded activity policy for streams whose incremental output is already
 * externally visible and therefore cannot be replayed without duplicating
 * deltas. It keeps the same first-byte, semantic-idle, total-deadline, and
 * classification authority while making every failure terminal.
 */
export const NonReplayableLLMActivityPolicy: LLMActivityPolicy = {
  ...DefaultLLMActivityPolicy,
  maxRetries: { default: 0 },
}

// ---- Internals -------------------------------------------------------------

interface MarkedReason extends DOMException {
  _activity_cause: ErrorClass
}

function makeAbortReason(cause: ErrorClass, message: string): MarkedReason {
  const e = new DOMException(message, "AbortError") as MarkedReason
  Object.defineProperty(e, "_activity_cause", { value: cause, enumerable: true })
  return e
}

function readAbortCause(reason: unknown) {
  if (!reason || typeof reason !== "object" || !("_activity_cause" in reason)) return
  const cause = reason._activity_cause
  if (cause === "external_abort" || cause === "total_timeout" || cause === "first_byte" || cause === "idle") return cause
}

/** Keep the activity wrapper for diagnostics when the attempt supplied no cause. */
export function activityFailureCause(error: unknown) {
  return error instanceof LLMActivityError ? error.cause ?? error : error
}

export function activityTimeout(reason: unknown) {
  if (!(reason instanceof DOMException)) return
  const code = readAbortCause(reason)
  if (!code || code === "external_abort") return
  return { code, message: reason.message, isRetryable: isRetryable(code) }
}

// ---- Public runner ---------------------------------------------------------

export async function withLLMActivity<T>(
  ctx: LLMActivityContext,
  policy: LLMActivityPolicy,
  caller: AbortSignal,
  attemptFn: (run: LLMActivityRun) => Promise<T>,
  sink: (event: LLMActivityEvent) => void,
  options: LLMActivityOptions = {},
): Promise<T> {
  // SDK stream-start events can precede the physical response headers.
  // Align default activity clocks with the configured transport phase while
  // honoring an explicit caller idle window (such as EngineConfig.activity.session_llm_idle_ms)
  // unless the provider transport explicitly overrides chunk/request timeout.
  if (ctx.protocol || ctx.transport || policy === DefaultLLMActivityPolicy || policy === NonReplayableLLMActivityPolicy) {
    const { headerMs, chunkMs } = transportTimeouts(ctx.provider, ctx.transport, ctx.protocol)
    const hasCustomFirstByte = policy.firstByteMs !== DefaultLLMActivityPolicy.firstByteMs
    const hasCustomIdle = policy !== DefaultLLMActivityPolicy && policy !== NonReplayableLLMActivityPolicy
    const hasExplicitTransportChunk =
      chunkMs > 0 && (ctx.transport?.chunkTimeout !== undefined || ctx.transport?.timeout !== undefined)
    const firstByteMs = hasCustomFirstByte ? policy.firstByteMs : headerMs || policy.totalMs
    const idleMs = !hasCustomIdle
      ? Math.max(policy.idleMs, firstByteMs, chunkMs || policy.totalMs)
      : hasExplicitTransportChunk
        ? Math.max(policy.idleMs, chunkMs)
        : policy.idleMs
    policy = { ...policy, firstByteMs, idleMs, totalMs: Math.max(policy.totalMs, firstByteMs + idleMs) }
  }
  // Surface bad numeric config loudly. firstByteMs and idleMs intentionally
  // have no ordering constraint: first-byte runs before the first upstream
  // event, while idle starts only after that event.
  if (!Number.isFinite(policy.totalMs) || policy.totalMs <= 0) {
    throw new Error(`LLMActivityPolicy.totalMs must be positive (got ${policy.totalMs})`)
  }
  if (!Number.isFinite(policy.idleMs) || policy.idleMs <= 0) {
    throw new Error(`LLMActivityPolicy.idleMs must be positive (got ${policy.idleMs})`)
  }
  if (!Number.isFinite(policy.firstByteMs) || policy.firstByteMs <= 0) {
    throw new Error(`LLMActivityPolicy.firstByteMs must be positive (got ${policy.firstByteMs})`)
  }

  const id = Identifier.ascending("activity")
  const startedAt = Date.now()
  let pausedStartedAt: number | undefined
  let pausedTotalMs = 0
  const pauseOwners = new Set<string>()
  let totalTimer: ReturnType<typeof setTimeout> | undefined
  const activeElapsedMs = () => {
    const livePausedMs = pausedStartedAt === undefined ? 0 : Date.now() - pausedStartedAt
    return Math.max(0, Date.now() - startedAt - pausedTotalMs - livePausedMs)
  }
  const remainingTotalMs = () => Math.max(0, policy.totalMs - activeElapsedMs())

  let terminalEmitted = false
  let attempt = 0

  const emitStarted = () => {
    sink({
      type: "started",
      id,
      ts: startedAt,
      sessionID: ctx.sessionID,
      provider: ctx.provider,
      model: ctx.model,
    })
  }

  const emitTerminal = (outcome: "done" | "failed" | "aborted", cls?: ErrorClass, err?: unknown) => {
    if (terminalEmitted) return
    terminalEmitted = true
    sink({
      type: "terminal",
      id,
      ts: Date.now(),
      outcome,
      attempts: attempt + 1,
      cls,
      error:
        err instanceof Error
          ? { name: err.name, message: ProviderError.redactSensitiveProviderText(err.message) }
          : undefined,
    })
  }

  emitStarted()

  // Total deadline — single timer across the whole activity's active LLM time.
  // `run.pause()` marks periods where the provider stream is waiting for a
  // tool/sub-agent and no LLM inactivity has occurred; those periods do not
  // consume totalMs. Retry backoff is not a pause and remains counted.
  // A Session stop owns the whole activity. Idle expiry owns one attempt.
  const monitorStop = new AbortController()
  const external = AbortSignal.any([caller, monitorStop.signal])
  const totalCtrl = new AbortController()
  const lifetime = AbortSignal.any([external, totalCtrl.signal])
  const expire = () => totalCtrl.abort(makeAbortReason("total_timeout", `LLMActivity total deadline ${policy.totalMs}ms exceeded`))

  // A timer can be queued behind the very work it bounds. Check elapsed
  // active time as well as the signal at each handoff.
  const requireBudget = (index = attempt, abortClass: ErrorClass = "external_abort") => {
    if (external.aborted) {
      emitTerminal("aborted", abortClass, external.reason)
      throw new LLMActivityAbortedError(index, external.reason)
    }
    const remain = remainingTotalMs()
    if (remain > 0 && !totalCtrl.signal.aborted) return remain
    if (!totalCtrl.signal.aborted) expire()
    emitTerminal("failed", "total_timeout", totalCtrl.signal.reason)
    throw new LLMActivityError("total_timeout", index, totalCtrl.signal.reason)
  }

  const armTotalTimer = () => {
    if (totalTimer) clearTimeout(totalTimer)
    totalTimer = undefined
    if (totalCtrl.signal.aborted || pauseOwners.size > 0) return
    const remain = remainingTotalMs()
    if (remain <= 0) return expire()
    totalTimer = setTimeout(expire, remain)
  }
  const beginPause = (owner: string) => {
    if (pauseOwners.has(owner)) return false
    pauseOwners.add(owner)
    if (pauseOwners.size !== 1) return true
    pausedStartedAt = Date.now()
    if (totalTimer) clearTimeout(totalTimer)
    totalTimer = undefined
    return true
  }
  const endPause = (owner: string) => {
    if (!pauseOwners.delete(owner)) return false
    if (pauseOwners.size !== 0) return true
    if (pausedStartedAt !== undefined) {
      pausedTotalMs += Date.now() - pausedStartedAt
      pausedStartedAt = undefined
    }
    armTotalTimer()
    return true
  }
  const closePauseWindow = () => {
    if (pauseOwners.size <= 0) return
    if (pausedStartedAt !== undefined) {
      pausedTotalMs += Date.now() - pausedStartedAt
      pausedStartedAt = undefined
    }
    pauseOwners.clear()
    armTotalTimer()
  }
  armTotalTimer()

  try {
    while (true) {
      requireBudget(attempt, readAbortCause(external.reason))

      // Per-attempt: first-byte timer + lazy idle monitor.
      const firstByteCtrl = new AbortController()
      const firstByteTimer = setTimeout(() => {
        firstByteCtrl.abort(makeAbortReason("first_byte", `LLMActivity first byte > ${policy.firstByteMs}ms`))
      }, policy.firstByteMs)
      let firstByteSeen = false
      let replayUnsafe = false

      let idleMonitor: StreamActivityMonitor | undefined
      let unregisterActivityMonitor: (() => void) | undefined
      const idleCtrl = new AbortController()
      let lastHeartbeat: { kind: HeartbeatKind; ts: number } | undefined
      let settled = false

      const composed = AbortSignal.any([lifetime, firstByteCtrl.signal, idleCtrl.signal])

      const startIdleMonitor = () => {
        if (idleMonitor) return
        const monitor = withStreamActivity({
          idleMs: policy.idleMs,
          maxPauseMs: policy.maxPauseMs,
          label: `act:${id}`,
          describePause: () => Array.from(pauseOwners).join(", "),
          onAbort(cause, timedOut) {
            if (settled) return
            if (!timedOut) return monitorStop.abort(cause)
            const reason = makeAbortReason("idle", cause instanceof Error ? cause.message : String(cause))
            Object.defineProperty(reason, "cause", { value: cause })
            idleCtrl.abort(reason)
          },
        })
        idleMonitor = monitor
        for (const _owner of pauseOwners) monitor.pause()
        unregisterActivityMonitor = options.publishActivityMonitor?.(monitor)
      }

      const run: LLMActivityRun = {
        id,
        signal: composed,
        attempt,
        markReplayUnsafe() {
          if (!settled) replayUnsafe = true
        },
        bump: (kind: HeartbeatKind) => {
          if (settled) return
          if (kind === "first-byte" && firstByteSeen) return
          if (!firstByteSeen && HEARTBEAT_FIRST_BYTE.has(kind)) {
            firstByteSeen = true
            clearTimeout(firstByteTimer)
            startIdleMonitor()
            const ts = Date.now()
            lastHeartbeat = { kind: "first-byte", ts }
            sink({ type: "heartbeat", id, ts, kind: "first-byte" })
            // Fall through and also emit the original kind unless caller
            // explicitly bumped "first-byte" (in which case we already did).
            if (kind === "first-byte") return
          }
          idleMonitor?.observe()
          const ts = Date.now()
          lastHeartbeat = { kind, ts }
          sink({ type: "heartbeat", id, ts, kind })
        },
        pause: (owner: string) => {
          if (settled || !beginPause(owner)) return
          idleMonitor?.pause()
          sink({ type: "paused", id, ts: Date.now(), reason: owner })
        },
        resume: (owner: string) => {
          if (settled || !endPause(owner)) return
          idleMonitor?.resume()
          sink({ type: "resumed", id, ts: Date.now(), reason: owner })
        },
      }

      const finishAttempt = () => {
        // A retry keeps the activity alive, but callbacks belong to one attempt.
        settled = true
        closePauseWindow()
        clearTimeout(firstByteTimer)
        unregisterActivityMonitor?.()
        unregisterActivityMonitor = undefined
        idleMonitor?.dispose()
        idleMonitor = undefined
      }
      let value: T
      try {
        value = await attemptFn(run)
        // A transport may end the iterator instead of throwing on abort.
        composed.throwIfAborted()
      } catch (error) {
        finishAttempt()
        requireBudget()

        // Determine cause. Priority: composed.reason marker > APICallError
        // status > thrown error message.
        const apiErr = APICallError.isInstance(error) ? error : undefined
        const cls = policy.classify(error, {
          httpStatus: apiErr?.statusCode,
          abortReason: composed.reason,
          replayUnsafe,
        })
        const err = readAbortCause(composed.reason) === cls ? composed.reason : error

        const configuredCap = policy.maxRetries[cls] ?? policy.maxRetries.default
        const cap =
          cls === "idle" && lastHeartbeat?.kind === "first-byte"
            ? (policy.maxRetries.first_byte ?? configuredCap)
            : configuredCap
        if (!policy.isRetryable(cls) || attempt >= cap) {
          emitTerminal("failed", cls, err)
          throw new LLMActivityError(cls, attempt, err)
        }

        const retryDelay = () => {
          const remaining = requireBudget()
          const retryAfterMs = parseRetryAfterMs(apiErr?.responseHeaders)
          return Math.max(0, Math.min(policy.backoffMs(cls, attempt, remaining, retryAfterMs), remaining))
        }
        const parsedStreamReason = ProviderError.parseStreamError(err)
        const rawRetryReason =
          err instanceof Error
            ? `${err.name}: ${err.message}`
            : parsedStreamReason
              ? parsedStreamReason.message
              : String(err)
        const retryEvent: LLMActivityRetryBoundary["event"] = {
          type: "retry",
          id,
          attempt: attempt + 1,
          cls,
          reason: ProviderError.redactSensitiveProviderText(rawRetryReason).slice(0, 200),
          ...(lastHeartbeat ? { lastHeartbeat } : {}),
        }

        if (options.beforeRetry) {
          try {
            await options.beforeRetry({ event: retryEvent, error: err, signal: lifetime, backoffMs: retryDelay })
          } catch (retryBoundaryError) {
            requireBudget()
            emitTerminal("failed", cls, retryBoundaryError)
            throw new LLMActivityError(cls, attempt, retryBoundaryError)
          }
        }

        const backoffMs = retryDelay()
        const ts = Date.now()
        const nextRetryAt = ts + backoffMs
        sink({ ...retryEvent, ts, backoffMs, nextRetryAt })

        await sleepAbortable(Math.max(0, nextRetryAt - Date.now()), lifetime)
        requireBudget(attempt + 1)
        attempt++
        continue
      }
      finishAttempt()
      requireBudget()
      emitTerminal("done")
      return value
    }
  } finally {
    if (totalTimer) clearTimeout(totalTimer)
    if (!terminalEmitted) {
      // Defensive guard — every path above should have emitted, but if a
      // synchronous throw bypassed them, guarantee one terminal so
      // downstream subscribers can clean up.
      emitTerminal("failed", "unknown")
    }
  }
}

interface LLMTextActivityStream {
  stream: AsyncIterable<Record<string, unknown>>
}

export interface CollectLLMTextInput {
  context: LLMActivityContext
  external: AbortSignal
  start: (run: LLMActivityRun) => Promise<LLMTextActivityStream> | LLMTextActivityStream
  policy?: LLMActivityPolicy
  sink?: (event: LLMActivityEvent) => void
  onTextDelta?: (delta: string) => void | Promise<void>
  onReasoningDelta?: (delta: string) => void | Promise<void>
  /** Attach the owning message to an incomplete result when the caller has one. */
  incompleteError?: (finish: string | undefined) => Error | undefined
  options?: LLMActivityOptions
}

/**
 * Canonical activity boundary for production helpers that need only streamed
 * text rather than the Session processor's full tool/reasoning state machine.
 * Every retry creates a fresh Provider stream; callers with externally visible
 * delta side effects must select NonReplayableLLMActivityPolicy.
 */
export async function collectLLMText(input: CollectLLMTextInput): Promise<string> {
  let incompleteFailure: Error | undefined
  try {
    return await withLLMActivity(
      input.context,
      input.policy ?? DefaultLLMActivityPolicy,
      input.external,
      async (run) => {
        const stream = await input.start(run)
        let text = ""
        let finish: string | undefined
        for await (const chunk of stream.stream) {
          run.bump("first-byte")
          run.signal.throwIfAborted()
          if (chunk.type === "error") throw chunk.error
          if (chunkRequiresReplayProtection(chunk)) run.markReplayUnsafe()
          const heartbeat = chunkHeartbeatKind(chunk)
          if (heartbeat) run.bump(heartbeat)
          if (chunk.type === "start-step") finish = undefined
          if (chunk.type === "finish-step") finish = typeof chunk.finishReason === "string" ? chunk.finishReason : undefined
          if (chunk.type === "reasoning-delta" && typeof chunk.text === "string" && chunk.text.length > 0)
            await input.onReasoningDelta?.(chunk.text)
          if (chunk.type !== "text-delta" || typeof chunk.text !== "string" || chunk.text.length === 0) continue
          text += chunk.text
          await input.onTextDelta?.(chunk.text)
        }
        if (finish !== "stop") {
          incompleteFailure =
            input.incompleteError?.(finish) ??
            new Error(`Text generation ended with ${finish ?? "unknown"}. A complete stop is required.`)
          throw incompleteFailure
        }
        return text
      },
      input.sink ?? (() => undefined),
      input.options,
    )
  } catch (error) {
    if (incompleteFailure && error instanceof LLMActivityError && error.cause === incompleteFailure) {
      throw incompleteFailure
    }
    throw error
  }
}
