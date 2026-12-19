import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { type Submission, configure, interrupt, submit, type Policy } from "./actions"
import type { RunEvent } from "../output/jsonl"
import { projection, sessionOf, subscribe } from "./events"
import { runRequest } from "../cmd/run-client"
import { interactions, type Pending } from "./interactions"

export function stallTimeout() {
  const ms = Number(process.env.OPENCORVUS_RUN_STALL_TIMEOUT_MS ?? 300000)
  return Number.isFinite(ms) ? Math.max(0, ms) : 300000
}

/** A subscription is live before the snapshot. The response belongs to the
 * submitted message, whereas session.error alone carries no occurrence ID. */
export async function turn(
  sdk: OpenCorvusClient,
  input: Submission,
  policy: Policy,
  emit: (event: RunEvent) => void,
  signal: AbortSignal,
  present?: (request: Pending) => void,
) {
  const { sessionID, messageID } = input
  const events = new AbortController()
  const request = new AbortController()
  const ready = Promise.withResolvers<void>()
  const output = projection(messageID, emit)
  const pending = interactions(sdk, sessionID, events.signal, emit, output.owns, present)
  let last = Date.now()
  let active = false
  let connected = false
  let settled = false
  let lifecycleError: Error | undefined
  let failure: unknown
  let stopping: Promise<unknown> | undefined
  function stop(reason: unknown) {
    if (failure) return
    failure = reason
    if (active && !settled) {
      stopping = interrupt(sdk, sessionID).catch((error) => {
        if (
          reason &&
          typeof reason === "object" &&
          "data" in reason &&
          reason.data &&
          typeof reason.data === "object"
        ) {
          Object.assign(reason.data, { abortError: String(error) })
        }
      })
    }
    ready.reject(reason)
    events.abort()
    request.abort(reason)
  }
  const cancel = () => stop(signal.reason)
  signal.throwIfAborted()
  signal.addEventListener("abort", cancel, { once: true })
  const timeout = stallTimeout()
  const timer = timeout
    ? setInterval(
        () => {
          const age = Date.now() - last
          if (age >= timeout)
            stop({
              name: "event_stream_stalled",
              data: {
                message: `Event stream stalled for ${Math.floor(age / 1000)}s (timeout ${Math.floor(timeout / 1000)}s)`,
                elapsed: Math.floor(age / 1000),
                timeout: Math.floor(timeout / 1000),
              },
            })
        },
        Math.min(5000, Math.max(100, timeout / 5)),
      )
    : undefined
  timer?.unref()
  const stream = subscribe(sdk, events.signal, async (event) => {
    if (event.type === "server.connected") {
      await pending.snapshot()
      connected = true
    } else {
      if (sessionOf(event) !== sessionID) return
      output.observe(event)
      if (
        event.type === "message.updated" &&
        (event.properties.info.id === messageID || output.owns(event.properties.info.id))
      )
        active = true
      if (event.type === "agent.execution.lifecycle" && event.properties.inputMessageID === messageID) {
        active = true
        const status = event.properties.status
        if (status.type === "terminal" || status.type === "idle") {
          if (status.type === "terminal" && (status.reason === "error" || status.reason === "aborted")) {
            lifecycleError = new Error(status.error ?? "Run " + status.reason)
          }
          settled = true
          events.abort()
        }
      }
      await pending.observe(event)
    }
    last = Date.now()
    if (connected && !pending.waiting.size) ready.resolve()
  }).catch((error) => {
    if (!events.signal.aborted) stop(error)
  })
  try {
    await ready.promise
    if (policy.preset || policy.permissionMode || policy.sandbox) {
      // A session policy is live for every tool invocation. Never change an
      // attached operator's policy while that operator still owns a turn.
      const status = (await runRequest("session.status", sdk.session.status({}, { signal: request.signal })))[sessionID]
      if (status?.type === "streaming" || status?.type === "retry") {
        throw new Error("Wait for the active turn to settle before changing session security")
      }
      await configure(sdk, sessionID, policy, request.signal)
    }
    const reply = await submit(sdk, input, request.signal)
    if (reply.info.error) throw reply.info.error
    if (reply.info.parentID !== messageID && !reply.info.acceptedInputMessageIDs?.includes(messageID))
      throw new Error("Reply belongs to another input")
    // A completed HTTP reply is also a canonical snapshot. The lifecycle
    // receipt closes the live subscription in event order before reconciliation.
    await stream
    if (failure) throw failure
    if (lifecycleError) throw lifecycleError
    output.assistants.add(reply.info.id)
    for (const part of reply.parts) output.part(part)
    return reply
  } catch (cause) {
    throw failure ?? cause
  } finally {
    signal.removeEventListener("abort", cancel)
    if (timer) clearInterval(timer)
    events.abort()
    await Promise.all([stream, stopping])
  }
}
