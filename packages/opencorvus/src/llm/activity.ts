import { DefaultLLMActivityPolicy, NonReplayableLLMActivityPolicy, isRetryable, readAbortCause } from "./activity-policy"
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
import { transportTimeouts } from "@/provider/protocol"
import { Identifier } from "@/id/id"
import { awaitWithAbort, sleepAbortable } from "@/util/abort"
import { withStreamActivity, type StreamActivityMonitor } from "@/util/stream-activity"
import { APICallError } from "ai"
import { ProviderError } from "@/provider/error"
import { recordStandaloneUnmeasuredAttempt } from "@/usage/unmeasured-attempt"
import {
  type ErrorClass,
  type HeartbeatKind,
  chunkHeartbeatKind,
  chunkRequiresReplayProtection,
  HEARTBEAT_FIRST_BYTE,
  type LLMActivityEvent,
  type LLMActivityContext,
  type LLMActivityPolicy,
  LLMActivityError,
  LLMActivityAbortedError,
  type LLMActivityRun,
  type LLMActivityRetryBoundary,
  type LLMActivityOptions,
} from "./activity-contract"
export {
  type ErrorClass,
  type HeartbeatKind,
  reasoningDeltaHasSemanticContent,
  chunkHeartbeatKind,
  chunkRequiresReplayProtection,
  type LLMActivityEvent,
  type LLMActivityContext,
  type LLMActivityPolicy,
  parseRetryAfterMs,
  LLMActivityError,
  LLMActivityAbortedError,
  type LLMActivityRun,
  type LLMActivityRetryBoundary,
  type LLMActivityOptions,
} from "./activity-contract"

export { DefaultLLMActivityPolicy, NonReplayableLLMActivityPolicy }

// ---- Internals -------------------------------------------------------------

interface MarkedReason extends DOMException {
  _activity_cause: ErrorClass
}

function makeAbortReason(cause: ErrorClass, message: string): MarkedReason {
  const e = new DOMException(message, "AbortError") as MarkedReason
  Object.defineProperty(e, "_activity_cause", { value: cause, enumerable: true })
  return e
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
  // Surface bad numeric config loudly before resolving transport defaults so an
  // invalid caller deadline is never masked by transport phase math.
  if (!Number.isFinite(policy.totalMs) || policy.totalMs <= 0) {
    throw new Error(`LLMActivityPolicy.totalMs must be positive (got ${policy.totalMs})`)
  }
  if (!Number.isFinite(policy.idleMs) || policy.idleMs <= 0) {
    throw new Error(`LLMActivityPolicy.idleMs must be positive (got ${policy.idleMs})`)
  }
  if (!Number.isFinite(policy.firstByteMs) || policy.firstByteMs <= 0) {
    throw new Error(`LLMActivityPolicy.firstByteMs must be positive (got ${policy.firstByteMs})`)
  }

  // SDK stream-start events can precede the physical response headers.
  // Resolve transport phase defaults separately while preserving the caller's
  // validated totalMs as the single upper bound.
  if (ctx.protocol || ctx.transport || policy === DefaultLLMActivityPolicy || policy === NonReplayableLLMActivityPolicy) {
    const { headerMs, chunkMs } = transportTimeouts(ctx.provider, ctx.transport, ctx.protocol)
    const hasCustomFirstByte = policy.firstByteMs !== DefaultLLMActivityPolicy.firstByteMs
    const hasCustomIdle = policy !== DefaultLLMActivityPolicy && policy !== NonReplayableLLMActivityPolicy
    const hasExplicitTransportChunk =
      chunkMs > 0 && (ctx.transport?.chunkTimeout !== undefined || ctx.transport?.timeout !== undefined)
    const resolvedFirstByte = hasCustomFirstByte ? policy.firstByteMs : headerMs || policy.totalMs
    const resolvedIdle = !hasCustomIdle
      ? Math.max(policy.idleMs, resolvedFirstByte, chunkMs || policy.totalMs)
      : hasExplicitTransportChunk
        ? Math.max(policy.idleMs, chunkMs)
        : policy.idleMs
    const { totalMs } = policy
    const firstByteMs = Math.min(resolvedFirstByte, totalMs)
    const idleMs = Math.min(resolvedIdle, totalMs)
    policy = { ...policy, firstByteMs, idleMs, totalMs }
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
      sessionID: ctx.sessionID ?? "",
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
      const remainingBeforeAttempt = requireBudget(attempt, readAbortCause(external.reason))
      if (attempt > 0) {
        sink({ type: "attempt", id, ts: Date.now(), attempt: attempt + 1 })
      }

      // Per-attempt: first-byte timer + lazy idle monitor, bounded by remaining total budget.
      const firstByteBudgetMs = Math.min(policy.firstByteMs, remainingBeforeAttempt)
      const firstByteCtrl = new AbortController()
      const firstByteTimer = setTimeout(() => {
        firstByteCtrl.abort(makeAbortReason("first_byte", `LLMActivity first byte > ${policy.firstByteMs}ms`))
      }, firstByteBudgetMs)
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
          idleMs: Math.min(policy.idleMs, remainingBeforeAttempt),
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
        const attemptPromise = Promise.resolve(attemptFn(run))
        // Observe any late rejection from an uncooperative attempt after abort settlement.
        void attemptPromise.catch(() => undefined)
        value = await awaitWithAbort(attemptPromise, composed)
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
        const attemptsStarted = attempt + 1
        if (!policy.isRetryable(cls) || attempt >= cap) {
          emitTerminal("failed", cls, err)
          throw new LLMActivityError(cls, attemptsStarted, err)
        }

        const providerRetryAfterMs = ProviderError.parseProviderRetryDelayMs({
          responseHeaders: apiErr?.responseHeaders,
          responseBody: apiErr?.responseBody,
          message: err instanceof Error ? err.message : undefined,
        })
        const remainingBeforeRetry = requireBudget()
        if (
          providerRetryAfterMs !== undefined &&
          (cls === "rate_limit" || cls === "server_5xx" || cls === "provider_overload" || cls === "request_timeout") &&
          providerRetryAfterMs > remainingBeforeRetry
        ) {
          emitTerminal("failed", cls, err)
          throw new LLMActivityError(
            cls,
            attemptsStarted,
            err,
            `LLMActivity failed cls=${cls} attempts=${attemptsStarted}: provider requested retry after ${providerRetryAfterMs}ms, exceeding remaining budget ${remainingBeforeRetry}ms`,
          )
        }

        const retryDelay = () => {
          const remaining = requireBudget()
          return Math.max(0, Math.min(policy.backoffMs(cls, attempt, remaining, providerRetryAfterMs), remaining))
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
            // An idle or first-byte timeout retires only the failed attempt.
            // Cleanup still has the activity's external and total deadlines.
            const cleanup = options.beforeRetry({ event: retryEvent, error: err, signal: lifetime, backoffMs: retryDelay })
            await awaitWithAbort(Promise.resolve(cleanup), composed.aborted ? lifetime : composed)
          } catch (retryBoundaryError) {
            requireBudget()
            emitTerminal("failed", cls, retryBoundaryError)
            throw new LLMActivityError(cls, attemptsStarted, retryBoundaryError)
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
  const accountingSink = (event: LLMActivityEvent) => {
    if (event.type === "retry") {
      recordStandaloneUnmeasuredAttempt({
        activityID: event.id,
        attemptOrdinal: Math.max(1, event.attempt),
        occurredAt: event.ts,
        outcome: "failed",
        projectID: input.context.projectID,
        sessionID: input.context.sessionID,
        providerID: input.context.provider,
        modelID: input.context.model,
        agentID: input.context.agentID,
      })
    } else if (event.type === "terminal" && event.outcome !== "done") {
      recordStandaloneUnmeasuredAttempt({
        activityID: event.id,
        attemptOrdinal: Math.max(1, event.attempts ?? 1),
        occurredAt: event.ts,
        outcome: event.outcome === "aborted" ? "aborted" : "failed",
        projectID: input.context.projectID,
        sessionID: input.context.sessionID,
        providerID: input.context.provider,
        modelID: input.context.model,
        agentID: input.context.agentID,
      })
    }
    input.sink?.(event)
  }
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
      accountingSink,
      input.options,
    )
  } catch (error) {
    if (incompleteFailure && error instanceof LLMActivityError && error.cause === incompleteFailure) {
      throw incompleteFailure
    }
    throw error
  }
}
