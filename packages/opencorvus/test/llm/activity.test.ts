import { describe, expect, test } from "bun:test"
import { APICallError } from "ai"
import {
  DefaultLLMActivityPolicy,
  LLMActivityError,
  NonReplayableLLMActivityPolicy,
  chunkHeartbeatKind,
  chunkRequiresReplayProtection,
  collectLLMText,
  withLLMActivity,
  type LLMActivityEvent,
  type LLMActivityRun,
} from "@/llm/activity"
import { abortableIterable } from "@/util/stream-activity"
import { ProviderAuthRequiredError } from "@/provider/auth-required-error"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { Message } from "@/session/message"
import { SessionStatus } from "@/session/status"
import { ProviderError } from "@/provider/error"
import { isCompletedReplyToUserMessage } from "@/session/reply-boundary"
import { Identifier } from "@/id/id"

const policy = {
  ...DefaultLLMActivityPolicy,
  totalMs: 1_000,
  firstByteMs: 100,
  idleMs: 30,
  maxRetries: { default: 0, idle: 1 },
  backoffMs: () => 0,
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const rejectAbort = () => reject(signal.reason)
    if (signal.aborted) rejectAbort()
    else signal.addEventListener("abort", rejectAbort, { once: true })
  })
}

describe("LLM semantic activity", () => {
  test("the retry owns the Session monitor and its pause even when the prior attempt reports late progress", async () => {
    const sessionID = Identifier.ascending("session")
    const events: LLMActivityEvent[] = []
    let first!: LLMActivityRun
    try {
      const state = await withLLMActivity(
        { sessionID, provider: "test", model: "retry" },
        { ...policy, firstByteMs: 5_000, idleMs: 5_000, totalMs: 10_000, maxRetries: { default: 1 } },
        new AbortController().signal,
        async run => {
          if (run.attempt === 0) {
            first = run
            throw new Error("The socket connection was closed unexpectedly")
          }
          run.bump("first-byte")
          run.pause("live")
          first.bump("first-byte")
          first.resume("live")
          const during = SessionStatus.getActivity(sessionID)
          run.resume("live")
          return { during, after: SessionStatus.getActivity(sessionID) }
        },
        event => events.push(event),
        {
          beforeRetry: () => first.pause("retired"),
          publishActivityMonitor: monitor => SessionStatus.registerActivityMonitor(sessionID, monitor),
        },
      )
      expect(state).toMatchObject({
        during: { paused: true, pause_depth: 1, pause_owners: ["live"] },
        after: { paused: false, pause_depth: 0, pause_owners: [] },
      })
      expect(events.map(event => event.type)).toEqual(["started", "retry", "attempt", "heartbeat", "paused", "resumed", "terminal"])
    } finally {
      SessionStatus.release(sessionID)
    }
  })

  test.each(["publish", "active", "release"] as const)("the Session monitor reaches the current model attempt during %s", async phase => {
    const sessionID = Identifier.ascending("session")
    const stop = new Error("Stop this Session request")
    const events: LLMActivityEvent[] = []
    let transport!: AbortSignal
    const result = await withLLMActivity(
      { sessionID, provider: "test", model: "stream" },
      { ...policy, idleMs: 5_000, totalMs: 10_000 },
      new AbortController().signal,
      async run => {
        transport = run.signal
        run.bump("first-byte")
        if (phase === "active") SessionStatus.abortActivityMonitor(sessionID, stop)
        if (phase === "release") SessionStatus.release(sessionID)
        return "ended"
      },
      event => events.push(event),
      {
        publishActivityMonitor(monitor) {
          const unregister = SessionStatus.registerActivityMonitor(sessionID, monitor)
          if (phase === "publish") SessionStatus.abortActivityMonitor(sessionID, stop)
          return unregister
        },
      },
    ).catch(error => error)
    if (phase === "release") expect(transport.reason).toMatchObject({ name: "AbortError", message: "session deleted" })
    else expect(transport.reason).toBe(stop)
    expect(result).toMatchObject({ name: "LLMActivityAbortedError", cls: "external_abort" })
    expect(result.cause).toBe(transport.reason)
    expect(events.filter(event => event.type === "terminal")).toMatchObject([{ outcome: "aborted", attempts: 1 }])
  })

  test.each(["return", "replace"] as const)("a stalled transport that chooses to %s preserves the activity timeout", async exit => {
    const events: LLMActivityEvent[] = []
    let deadline: unknown
    const failure = await collectLLMText({
      context: { sessionID: "transport-end", provider: "test", model: "partial" },
      policy: { ...NonReplayableLLMActivityPolicy, idleMs: 50, totalMs: 5_000 },
      external: new AbortController().signal,
      sink: event => events.push(event),
      start: run => ({
        stream: (async function* () {
          yield { type: "text-delta", text: "Partial answer" }
          deadline = await waitForAbort(run.signal).catch(reason => reason)
          if (exit === "replace") throw new DOMException("Transport closed", "AbortError")
        })(),
      }),
    }).catch(error => error)
    expect(deadline).toMatchObject({ _activity_cause: "idle" })
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "failed", cls: "idle" })
    expect(failure.cause).toBe(deadline)
    expect(Message.fromError(failure, { providerID: "test" })).toMatchObject({
      name: "APIError", data: { metadata: { code: "idle" } },
    })
  })

  test("a silent first attempt that ends on timeout retries with its actual deadline", async () => {
    const events: LLMActivityEvent[] = []
    let deadline: unknown
    const result = await collectLLMText({
      context: { sessionID: "silent-end", provider: "test", model: "silent" },
      policy: { ...policy, firstByteMs: 50, totalMs: 5_000, maxRetries: { default: 1 } },
      external: new AbortController().signal,
      sink: event => events.push(event),
      start: run => ({
        stream: (async function* () {
          if (run.attempt === 0) {
            deadline = await waitForAbort(run.signal).catch(reason => reason)
            return
          }
          yield { type: "text-delta", text: "Recovered answer" }
          yield { type: "finish-step", finishReason: "stop" }
        })(),
      }),
    })
    expect(result).toBe("Recovered answer")
    expect(deadline).toMatchObject({ _activity_cause: "first_byte" })
    expect(events.filter(event => event.type === "retry")).toMatchObject([{ attempt: 1, cls: "first_byte" }])
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "done", attempts: 2 })
  })

  test.each(["first_byte", "idle", "total_timeout"] as const)("the %s deadline reaches both message consumers as a Provider failure", async cls => {
    const error = await withLLMActivity(
      { sessionID: "deadline-message", provider: "test", model: "stalled" },
      {
        ...policy, maxRetries: { default: 0 },
        firstByteMs: cls === "first_byte" ? 80 : 5_000,
        idleMs: cls === "idle" ? 80 : 5_000,
        totalMs: cls === "total_timeout" ? 80 : 5_000,
      },
      new AbortController().signal,
      async run => {
        if (cls === "idle") run.bump("first-byte")
        return waitForAbort(run.signal)
      },
      () => {},
    ).catch(error => error)
    expect(error.cls).toBe(cls)
    for (const failure of [error.cause, error]) {
      expect(Message.fromError(failure, { providerID: "test" })).toEqual({
        name: "APIError",
        data: { message: error.cause.message, isRetryable: cls !== "total_timeout", metadata: { code: cls } },
      })
    }
  })

  test("an in-flight attempt keeps the owner's exact cancellation even when an earlier listener consumes the event", async () => {
    const owner = new AbortController()
    const reason = new Error("The user stopped the active request")
    owner.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), { once: true })
    const events: LLMActivityEvent[] = []
    const failure = await withLLMActivity(
      { sessionID: "active-cancel", provider: "test", model: "active" },
      policy,
      owner.signal,
      (run) => {
        const waiting = waitForAbort(run.signal)
        owner.abort(reason)
        return waiting
      },
      (event) => events.push(event),
    ).catch((error) => error)
    expect(failure).toMatchObject({ name: "LLMActivityAbortedError", cls: "external_abort" })
    expect(failure.cause).toBe(reason)
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "aborted" })
  })

  test.each(["cleaned", "rejected"] as const)("a stop during retry cleanup owns the %s boundary", async boundary => {
    const owner = new AbortController()
    const reason = new DOMException("Stop before scheduling another stream", "AbortError")
    const events: LLMActivityEvent[] = []
    const failure = await withLLMActivity(
      { sessionID: "cleanup-cancel", provider: "test", model: "waiting" },
      { ...policy, maxRetries: { default: 1 } },
      owner.signal,
      async () => { throw new Error("The socket connection was closed unexpectedly") },
      event => events.push(event),
      {
        beforeRetry: async () => {
          await Promise.resolve()
          owner.abort(reason)
          if (boundary === "rejected") throw new Error("Committed tools prevent replay")
        },
      },
    ).catch(error => error)
    expect(events).toMatchObject([
      { type: "started" },
      { type: "terminal", outcome: "aborted", cls: "external_abort", attempts: 1 },
    ])
    expect(failure).toMatchObject({ name: "LLMActivityAbortedError", cls: "external_abort", attempts: 0 })
    expect(failure.cause).toBe(reason)
    expect(Message.fromError(failure, { providerID: "test" })).toEqual({
      name: "MessageAbortedError", data: { message: reason.message },
    })
  })

  test.each(["cleaned", "rejected", "cancelled"] as const)("the total deadline expires during %s retry cleanup", async boundary => {
    const owner = new AbortController()
    const stop = new DOMException("Stop while cleaning up", "AbortError")
    const events: LLMActivityEvent[] = []
    let attemptSignal!: AbortSignal
    let deadline: unknown
    const failure = await withLLMActivity(
      { sessionID: "cleanup-deadline", provider: "test", model: "waiting" },
      { ...policy, totalMs: 500, firstByteMs: 2_000, maxRetries: { default: 1 } },
      owner.signal,
      async run => {
        attemptSignal = run.signal
        throw new Error("The socket connection was closed unexpectedly")
      },
      event => events.push(event),
      {
        beforeRetry: async () => {
          deadline = await waitForAbort(attemptSignal).catch(reason => reason)
          if (boundary === "cancelled") owner.abort(stop)
          if (boundary !== "cleaned") throw new Error("Committed tools prevent replay")
        },
      },
    ).catch(error => error)
    const cancelled = boundary === "cancelled"
    const cls = cancelled ? "external_abort" : "total_timeout"
    expect(deadline).toMatchObject({ _activity_cause: "total_timeout" })
    expect(events).toMatchObject([
      { type: "started" },
      { type: "terminal", outcome: cancelled ? "aborted" : "failed", cls, attempts: 1 },
    ])
    expect(failure).toMatchObject({ cls, attempts: 0 })
    expect(failure.cause).toBe(cancelled ? stop : deadline)
  })

  test("cancellation during retry backoff settles the scheduled attempt with the original reason", async () => {
    const owner = new AbortController()
    const reason = new Error("Stop waiting for a replacement stream")
    owner.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), { once: true })
    const events: LLMActivityEvent[] = []
    const failure = await withLLMActivity(
      { sessionID: "backoff-cancel", provider: "test", model: "waiting" },
      { ...policy, maxRetries: { default: 1 }, backoffMs: () => 200 },
      owner.signal,
      async () => { throw new Error("The socket connection was closed unexpectedly") },
      (event) => {
        events.push(event)
        if (event.type === "retry") queueMicrotask(() => owner.abort(reason))
      },
    ).catch((error) => error)
    expect(events.map((event) => event.type)).toEqual(["started", "retry", "terminal"])
    expect(failure).toMatchObject({ name: "LLMActivityAbortedError", attempts: 1 })
    expect(failure.cause).toBe(reason)
  })

  test("collects streamed helper text through one semantic activity lifecycle", async () => {
    const events: LLMActivityEvent[] = []
    const deltas: string[] = []
    const result = await collectLLMText({
      context: { sessionID: "session-text-helper", provider: "test", model: "text-helper" },
      external: new AbortController().signal,
      policy,
      sink: (event) => events.push(event),
      onTextDelta: (delta) => {
        deltas.push(delta)
      },
      start: () => ({
        stream: (async function* () {
          yield { type: "start" }
          yield { type: "reasoning-delta", id: "reasoning-1", text: "working" }
          yield { type: "text-delta", id: "text-1", text: "bounded " }
          yield { type: "text-delta", id: "text-1", text: "result" }
          yield { type: "finish-step", finishReason: "stop" }
          yield { type: "finish" }
        })(),
      }),
    })

    expect({ result, deltas }).toEqual({ result: "bounded result", deltas: ["bounded ", "result"] })
    expect(events.filter((event) => event.type === "heartbeat").map((event) => event.kind)).toEqual([
      "first-byte",
      "reasoning-delta",
      "text-delta",
      "text-delta",
      "step-finish",
    ])
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "done" })
  })

  test.each([1, 2])("an unfinished final step reports an unknown finish after %i started steps", async steps => {
    await expect(collectLLMText({
      context: { sessionID: "session-incomplete", provider: "test", model: "text-helper" },
      external: new AbortController().signal,
      start: () => ({
        stream: (async function* () {
          for (let step = 1; step <= steps; step++) {
            yield { type: "start-step" }
            yield { type: "text-delta", text: "Section " + step }
            if (step < steps) yield { type: "finish-step", finishReason: "stop" }
          }
        })(),
      }),
    })).rejects.toThrow("Text generation ended with unknown")
  })

  test("restarts a helper stream once after a bounded first-byte stall", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    const result = await collectLLMText({
      context: { sessionID: "session-text-retry", provider: "test", model: "text-retry" },
      external: new AbortController().signal,
      policy: {
        ...policy,
        firstByteMs: 20,
        maxRetries: { default: 0, first_byte: 1 },
      },
      sink: (event) => events.push(event),
      start: (run) => {
        attempts += 1
        if (run.attempt === 0) {
          return {
            stream: (async function* () {
              await waitForAbort(run.signal)
            })(),
          }
        }
        return {
          stream: (async function* () {
            yield { type: "text-delta", id: "text-1", text: "recovered" }
            yield { type: "finish-step", finishReason: "stop" }
          })(),
        }
      },
    })

    expect({ result, attempts }).toEqual({ result: "recovered", attempts: 2 })
    expect(events.find((event) => event.type === "retry")).toMatchObject({
      type: "retry",
      attempt: 1,
      cls: "first_byte",
    })
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "done" })
  })

  test("settles a non-replayable helper stream on its first bounded timeout", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    await expect(
      collectLLMText({
        context: { sessionID: "session-non-replayable", provider: "test", model: "non-replayable" },
        external: new AbortController().signal,
        policy: {
          ...NonReplayableLLMActivityPolicy,
          totalMs: 1_000,
          firstByteMs: 20,
          idleMs: 30,
          backoffMs: () => 0,
        },
        sink: (event) => events.push(event),
        start: (run) => {
          attempts += 1
          return {
            stream: (async function* () {
              await waitForAbort(run.signal)
            })(),
          }
        },
      }),
    ).rejects.toMatchObject({ name: "LLMActivityError", cls: "first_byte", attempts: 0 })
    expect({ attempts, terminal: events.at(-1) }).toMatchObject({
      attempts: 1,
      terminal: { type: "terminal", outcome: "failed", cls: "first_byte" },
    })
  })

  test("recovers through the observed idle, network, idle transient sequence", async () => {
    const events: LLMActivityEvent[] = []
    const runs: Array<{ id: string; attempt: number }> = []
    let attempts = 0
    const result = await withLLMActivity(
      { sessionID: "session-mixed-transient-budget", provider: "openai", model: "gpt-5.6-sol" },
      {
        ...DefaultLLMActivityPolicy,
        totalMs: 1_000,
        idleMs: 20,
        firstByteMs: 20,
        backoffMs: () => 0,
      },
      new AbortController().signal,
      async (run) => {
        runs.push({ id: run.id, attempt: run.attempt })
        attempts += 1
        run.bump("text-delta")
        if (run.attempt === 1) {
          throw new Error("Cannot connect to API: The socket connection was closed unexpectedly")
        }
        if (run.attempt < 3) return waitForAbort(run.signal)
        return "recovered"
      },
      (event) => events.push(event),
    )

    expect({ result, attempts }).toEqual({ result: "recovered", attempts: 4 })
    expect(
      events.filter((event) => event.type === "retry").map((event) => ({ attempt: event.attempt, cls: event.cls })),
    ).toEqual([
      { attempt: 1, cls: "idle" },
      { attempt: 2, cls: "network" },
      { attempt: 3, cls: "idle" },
    ])
    const started = events.find((event) => event.type === "started")!
    expect(runs).toEqual([0, 1, 2, 3].map((attempt) => ({ id: started.id, attempt })))
    expect(events.at(-1)).toMatchObject({ type: "terminal", id: started.id, outcome: "done", attempts: 4 })
  })

  test("settles transport-only idle after the first-byte retry budget", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    await expect(
      withLLMActivity(
        { sessionID: "session-transport-only-idle", provider: "test", model: "transport-only-idle" },
        {
          ...DefaultLLMActivityPolicy,
          totalMs: 1_000,
          idleMs: 20,
          firstByteMs: 20,
          backoffMs: () => 0,
        },
        new AbortController().signal,
        async (run) => {
          attempts += 1
          run.bump("first-byte")
          return waitForAbort(run.signal)
        },
        (event) => events.push(event),
      ),
    ).rejects.toMatchObject({ name: "LLMActivityError", cls: "idle", attempts: 1 })
    expect({ attempts, retries: events.filter((event) => event.type === "retry") }).toMatchObject({
      attempts: 2,
      retries: [{ type: "retry", attempt: 1, cls: "idle" }],
    })
  })

  test("settles bracket-only reasoning framing through the semantic idle contract", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    await expect(
      collectLLMText({
        context: { sessionID: "session-reasoning-frame-idle", provider: "test", model: "reasoning-frame-idle" },
        external: new AbortController().signal,
        policy: {
          ...policy,
          idleMs: 20,
        },
        sink: (event) => events.push(event),
        start: (run) => {
          attempts += 1
          return {
            stream: (async function* () {
              yield { type: "reasoning-start", id: "reasoning-frame" }
              while (true) {
                await Bun.sleep(5)
                run.signal.throwIfAborted()
                yield { type: "reasoning-delta", id: "reasoning-frame", text: " [ ] \n" }
              }
            })(),
          }
        },
      }),
    ).rejects.toMatchObject({ name: "LLMActivityError", cls: "idle", attempts: 1 })
    expect({ attempts, retries: events.filter((event) => event.type === "retry") }).toMatchObject({
      attempts: 2,
      retries: [{ type: "retry", attempt: 1, cls: "idle" }],
    })
  })

  test("settles repeated first-byte stalls after its one retry budget", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    await expect(
      withLLMActivity(
        { sessionID: "session-first-byte-budget", provider: "test", model: "first-byte-budget" },
        {
          ...DefaultLLMActivityPolicy,
          totalMs: 1_000,
          idleMs: 20,
          firstByteMs: 20,
          backoffMs: () => 0,
        },
        new AbortController().signal,
        async (run) => {
          attempts += 1
          return waitForAbort(run.signal)
        },
        (event) => events.push(event),
      ),
    ).rejects.toMatchObject({ name: "LLMActivityError", cls: "first_byte", attempts: 1 })
    expect({ attempts, retries: events.filter((event) => event.type === "retry") }).toMatchObject({
      attempts: 2,
      retries: [{ type: "retry", attempt: 1, cls: "first_byte" }],
    })
  })

  test("terminates a typed missing Provider credential after one attempt", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    const data = { providerID: "openai", message: "OpenAI Codex OAuth credential is required" }
    const failure = await withLLMActivity(
      { sessionID: "session-auth-required", provider: "openai", model: "gpt-5.6-terra" },
      policy,
      new AbortController().signal,
      async () => {
        attempts += 1
        throw new ProviderAuthRequiredError(data)
      },
      (event) => events.push(event),
    ).catch((error: unknown) => error)
    expect(failure).toMatchObject({ name: "LLMActivityError", cls: "auth_required", attempts: 0 })
    expect(Message.fromError(failure, { providerID: data.providerID })).toEqual({ name: "ProviderAuthError", data })
    expect(attempts).toBe(1)
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "failed", cls: "auth_required" })
  })
  test("lets the idle authority preempt an immediately resolving no-op provider stream", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    const result = await withLLMActivity(
      { sessionID: "session-hot-semantic-idle", provider: "test", model: "hot-semantic-idle" },
      policy,
      new AbortController().signal,
      async (run) => {
        attempts += 1
        if (run.attempt > 0) {
          run.bump("text-delta")
          return "recovered"
        }
        run.bump("first-byte")
        const immediatelyResolvingNoOpStream = (async function* () {
          while (true) yield { type: "unknown-provider-keepalive" }
        })()
        for await (const _chunk of abortableIterable(immediatelyResolvingNoOpStream, run.signal)) {
          // No semantic heartbeat: the idle authority must win.
        }
        throw new Error("hot provider stream ended without the idle authority")
      },
      (event) => events.push(event),
    )

    expect({ result, attempts }).toEqual({ result: "recovered", attempts: 2 })
    expect(events.find((event) => event.type === "retry")).toMatchObject({
      type: "retry",
      attempt: 1,
      cls: "idle",
      lastHeartbeat: { kind: "first-byte" },
    })
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "done" })
  })

  test("retries an attempt whose transport emits only repeated no-op first-byte observations", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    const result = await withLLMActivity(
      { sessionID: "session-semantic-idle", provider: "test", model: "semantic-idle" },
      policy,
      new AbortController().signal,
      async (run) => {
        attempts += 1
        if (run.attempt > 0) {
          run.bump("text-delta")
          return "recovered"
        }
        run.bump("first-byte")
        const noOpTransport = setInterval(() => run.bump("first-byte"), 5)
        try {
          return await waitForAbort(run.signal)
        } finally {
          clearInterval(noOpTransport)
        }
      },
      (event) => events.push(event),
    )

    expect(result).toBe("recovered")
    expect(attempts).toBe(2)
    expect(events.filter((event) => event.type === "heartbeat" && event.kind === "first-byte")).toHaveLength(2)
    expect(events.find((event) => event.type === "retry")).toMatchObject({
      type: "retry",
      attempt: 1,
      cls: "idle",
      lastHeartbeat: { kind: "first-byte" },
    })
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "done" })
  })

  test("keeps one attempt alive while nonempty semantic deltas arrive inside the idle window", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    const result = await withLLMActivity(
      { sessionID: "session-semantic-progress", provider: "test", model: "semantic-progress" },
      policy,
      new AbortController().signal,
      async (run) => {
        attempts += 1
        run.bump("first-byte")
        for (let index = 0; index < 5; index += 1) {
          await new Promise((resolve) => setTimeout(resolve, 10))
          run.signal.throwIfAborted()
          run.bump("tool-input-delta")
        }
        return "completed"
      },
      (event) => events.push(event),
    )

    expect({ result, attempts }).toEqual({ result: "completed", attempts: 1 })
    expect(events.filter((event) => event.type === "heartbeat" && event.kind === "tool-input-delta")).toHaveLength(5)
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "done" })
  })

  test("classifies the observed OpenAI socket closure as network and recovers on the next attempt", async () => {
    const events: LLMActivityEvent[] = []
    let attempts = 0
    const result = await withLLMActivity(
      { sessionID: "session-openai-socket-close", provider: "openai", model: "gpt-5.6-terra" },
      {
        ...policy,
        maxRetries: { default: 0, network: 1 },
      },
      new AbortController().signal,
      async (run) => {
        attempts += 1
        run.bump("first-byte")
        if (run.attempt === 0) {
          throw new APICallError({
            message: "Failed to process successful response",
            url: "http://127.0.0.1/owned-checker",
            requestBodyValues: {},
            statusCode: 200,
            cause: new Error("The socket connection was closed unexpectedly"),
          })
        }
        run.bump("text-delta")
        return "recovered"
      },
      (event) => events.push(event),
    )

    expect({ result, attempts }).toEqual({ result: "recovered", attempts: 2 })
    expect(events.find((event) => event.type === "retry")).toMatchObject({
      type: "retry",
      attempt: 1,
      cls: "network",
      lastHeartbeat: { kind: "first-byte" },
    })
    expect(events.at(-1)).toMatchObject({ type: "terminal", outcome: "done" })
  })

  test("preserves the explicit failure contract through SDK response wrappers", () => {
    const wrap = (cause: unknown, statusCode = 200) => new APICallError({
      message: "Failed to process successful response",
      url: "http://127.0.0.1/owned-checker",
      requestBodyValues: {},
      statusCode,
      cause,
    })
    const network = new Error("The socket connection was closed unexpectedly")
    const reset = Object.assign(new Error("connection reset"), { code: "ECONNRESET" })
    const cyclic = wrap(undefined)
    Object.defineProperty(cyclic, "cause", { value: cyclic })
    expect([
      network,
      wrap(wrap(network)),
      reset,
      wrap(wrap(Object.assign(new TypeError("response interrupted"), { code: "UND_ERR_BODY_TIMEOUT" }))),
      Object.assign(new Error("写入中断"), { code: "EPIPE" }),
      wrap(reset, 404),
      wrap(new HostProcessingFaultError("Canonical write refused")),
      wrap({ type: "error", error: { type: "provider_error", message: "Provider rejected completion" } }),
      wrap(new Error("Unclassified response condition")),
      cyclic,
    ].map((error) => DefaultLLMActivityPolicy.classify(error, {}))).toEqual([
      "network", "network", "network", "network", "network",
      "client_4xx", "host_fault", "provider_stream_error", "unknown", "unknown",
    ])
  })

  test("classifies only accepted nonempty chunk payloads as semantic progress", () => {
    expect([
      chunkHeartbeatKind({ type: "start" }),
      chunkHeartbeatKind({ type: "tool-input-delta", id: "call-1", delta: "" }),
      chunkHeartbeatKind({ type: "tool-input-delta", id: "call-1", delta: " \t\n" }),
      chunkHeartbeatKind({ type: "text-delta", id: "text-1", text: " \t\n" }),
      chunkHeartbeatKind({ type: "reasoning-delta", id: "reasoning-1", text: "" }),
      chunkHeartbeatKind({ type: "reasoning-delta", id: "reasoning-1", text: " [ ] \n" }),
      chunkHeartbeatKind({ type: "unknown-provider-keepalive" }),
      chunkHeartbeatKind({ type: "reasoning-delta", id: "reasoning-1", text: "[working]" }),
      chunkHeartbeatKind({
        type: "tool-input-delta",
        id: "call-1",
        delta: '{"query":"NVDA"}',
      }),
      chunkHeartbeatKind({ type: "text-delta", id: "text-1", text: "NVIDIA" }),
    ]).toEqual([null, null, null, null, null, null, null, "reasoning-delta", "tool-input-delta", "text-delta"])
  })

  test("redacts credentials from retry and terminal events, treats anthropic.message_start as replay-safe, and shares ProviderError overflow classification", async () => {
    expect(chunkRequiresReplayProtection({ type: "custom", kind: "anthropic.message_start" })).toBe(false)
    expect(chunkRequiresReplayProtection({ type: "text-delta", text: "hi" })).toBe(true)

    // Anthropic 413 byte limit -> payload_too_large; Cerebras 413 no-body -> context_overflow; Google per-min 429 -> rate_limit
    expect(
      DefaultLLMActivityPolicy.classify(
        new APICallError({
          message: "Request exceeds the maximum size.",
          url: "https://api.anthropic.com/v1/messages",
          requestBodyValues: {},
          statusCode: 413,
          responseBody: JSON.stringify({ error: { type: "request_too_large", message: "Request exceeds the maximum size." } }),
        }),
        {},
      ),
    ).toBe("payload_too_large")
    expect(
      DefaultLLMActivityPolicy.classify(
        new APICallError({
          message: "413 (no body)",
          url: "https://api.cerebras.ai/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 413,
        }),
        {},
      ),
    ).toBe("context_overflow")
    expect(
      DefaultLLMActivityPolicy.classify(
        new APICallError({
          message: "Quota exceeded for metric requests per minute. Please retry in 15s.",
          url: "https://generativelanguage.googleapis.com/v1beta/models/gemini:streamGenerateContent",
          requestBodyValues: {},
          statusCode: 429,
          responseBody: JSON.stringify({
            error: {
              code: 429,
              status: "RESOURCE_EXHAUSTED",
              message: "Quota exceeded. Please retry in 15s.",
              details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "15s" }],
            },
          }),
        }),
        {},
      ),
    ).toBe("rate_limit")

    // Retryable Anthropic overloaded_error after anthropic.message_start recovers without exposing bearer tokens in retry/terminal events
    const retryEvents: LLMActivityEvent[] = []
    let attempts = 0
    const recovered = await withLLMActivity(
      { sessionID: "ses_w5", provider: "anthropic", model: "claude-sonnet-4-5" },
      {
        ...DefaultLLMActivityPolicy,
        totalMs: 10_000,
        firstByteMs: 5_000,
        idleMs: 5_000,
        backoffMs: () => 5,
      },
      new AbortController().signal,
      async (run) => {
        attempts++
        if (chunkRequiresReplayProtection({ type: "custom", kind: "anthropic.message_start" })) {
          run.markReplayUnsafe()
        }
        if (attempts === 1) {
          throw {
            type: "error",
            error: {
              type: "overloaded_error",
              message: "Overloaded while verifying authorization: Bearer sk-ant-secret-retry-canary",
            },
          }
        }
        run.bump("text-delta")
        return "recovered-after-overload"
      },
      (event) => retryEvents.push(event),
    )
    expect(recovered).toBe("recovered-after-overload")
    expect(attempts).toBe(2)
    expect(retryEvents.find((event) => event.type === "retry")).toMatchObject({
      type: "retry",
      cls: "provider_overload",
      reason: expect.stringContaining("authorization: <redacted>"),
    })

    // Terminal failure event redacts sensitive credential values in error.message
    const terminalEvents: LLMActivityEvent[] = []
    await expect(
      withLLMActivity(
        { sessionID: "ses_w5_fail", provider: "openai", model: "gpt-5.4" },
        {
          ...DefaultLLMActivityPolicy,
          totalMs: 10_000,
          firstByteMs: 5_000,
          idleMs: 5_000,
          maxRetries: { default: 0 },
        },
        new AbortController().signal,
        async () => {
          throw new APICallError({
            message: "HTTP 401 authorization: Bearer sk-live-terminal-canary",
            url: "https://api.openai.com/v1/responses",
            requestBodyValues: {},
            statusCode: 401,
          })
        },
        (event) => terminalEvents.push(event),
      ),
    ).rejects.toBeInstanceOf(LLMActivityError)
    expect(terminalEvents.at(-1)).toMatchObject({
      type: "terminal",
      outcome: "failed",
      error: { message: "HTTP 401 authorization: <redacted>" },
    })
  })

  test("collectLLMText emits a failed terminal activity event on incomplete finish and reply boundary rejects interrupted finish", async () => {
    const events: LLMActivityEvent[] = []
    const customIncomplete = new Error("truncated at length")
    await expect(
      collectLLMText({
        context: { sessionID: "ses_w6_text", provider: "openai", model: "gpt-5.4" },
        external: new AbortController().signal,
        policy: { ...DefaultLLMActivityPolicy, totalMs: 10_000, firstByteMs: 5_000, idleMs: 5_000, maxRetries: { default: 0 } },
        start: async () => ({
          stream: (async function* () {
            yield { type: "start-step" }
            yield { type: "text-delta", id: "t1", text: "partial" }
            yield { type: "finish-step", finishReason: "length" }
          })(),
        }),
        sink: (event) => events.push(event),
        incompleteError: () => customIncomplete,
      }),
    ).rejects.toBe(customIncomplete)
    expect(events.at(-1)).toMatchObject({
      type: "terminal",
      outcome: "failed",
      error: { message: "truncated at length" },
    })

    // Stream interruption error is retryable before replay-unsafe output
    expect(
      ProviderError.parseStreamError({
        type: "error",
        error: { type: "stream_error", code: "stream_interrupted", message: "ended early" },
      }),
    ).toMatchObject({ type: "api_error", isRetryable: true })

    // Reply boundary excludes interrupted finish from completed replies while accepting stop
    const makeReply = (finish: string) =>
      ({
        info: {
          id: "msg_a1",
          sessionID: "ses_1",
          role: "assistant",
          parentID: "msg_u1",
          providerID: "openai",
          modelID: "gpt-5.4",
          finish,
          time: { created: 1, completed: 2 },
        },
        parts: [{ id: "prt_1", sessionID: "ses_1", messageID: "msg_a1", type: "text", text: "partial" }],
      }) as never
    expect(isCompletedReplyToUserMessage(makeReply("interrupted"), "msg_u1")).toBe(false)
    expect(isCompletedReplyToUserMessage(makeReply("stop"), "msg_u1")).toBe(true)
  })

  test.each([undefined, false, 0] as const)("explicit caller idleMs remains authoritative with chunkTimeout %s", async (chunkTimeout) => {
    const started = Date.now()
    await expect(
      withLLMActivity(
        { sessionID: "ses_w6_idle", transport: { chunkTimeout }, provider: "openai", model: "gpt-5.4", protocol: "openai-chat" },
        { ...DefaultLLMActivityPolicy, idleMs: 60, maxRetries: { default: 0 } },
        new AbortController().signal,
        async (run) => {
          run.bump("text-delta")
          await new Promise<never>((_, reject) => {
            run.signal.addEventListener("abort", () => reject(run.signal.reason), { once: true })
          })
        },
        () => undefined,
      ),
    ).rejects.toMatchObject({ cls: "idle" })
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})
