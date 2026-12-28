import { transportTimeouts } from "@/provider/protocol"
import { transportErrorFacts } from "@/util/stream-activity"
import { APICallError, InvalidResponseDataError, JSONParseError } from "ai"
import { ProviderError } from "@/provider/error"
import { ProviderAuthRequiredError } from "@/provider/auth-required-error"
import { isHostProcessingFault } from "./host-fault"
import type { ErrorClass, LLMActivityPolicy } from "./activity"

type ClassifyContext = Parameters<LLMActivityPolicy["classify"]>[1]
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
  let responseHeaders: Record<string, string> | undefined
  const message = err instanceof Error ? err.message : String(err)
  if (APICallError.isInstance(err)) {
    httpStatus = httpStatus ?? err.statusCode
    responseBody = err.responseBody ?? responseBody
    responseHeaders = err.responseHeaders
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
          responseHeaders,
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
  if (
    InvalidResponseDataError.isInstance(err) ||
    (err instanceof Error && err.name === "AI_InvalidResponseDataError") ||
    JSONParseError.isInstance(err) ||
    (err instanceof Error && err.name === "AI_JSONParseError") ||
    /Unexpected end|Unterminated|invalid SSE|tool_use missing|malformed stream|invalid frame|ended without a finish reason/i.test(
      message,
    )
  ) {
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

export function isRetryable(cls: ErrorClass): boolean {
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

export function readAbortCause(reason: unknown) {
  if (!reason || typeof reason !== "object" || !("_activity_cause" in reason)) return
  const cause = reason._activity_cause
  if (cause === "external_abort" || cause === "total_timeout" || cause === "first_byte" || cause === "idle") return cause
}
