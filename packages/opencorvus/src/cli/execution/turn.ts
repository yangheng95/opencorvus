import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { t } from "../interactive/i18n"
import { type Submission, validateSubmission, configure, interrupt, submit, type Policy } from "./actions"
import type { RunEvent } from "../output/jsonl"
import { projection, sessionOf, subscribe } from "./events"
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
  present?:
    | ((request: Pending) => void)
    | (Pick<ReturnType<typeof interactions>, "waiting"> & {
        receipt: (row: Awaited<ReturnType<typeof submit>>) => void
      }),
  accepted?: () => void,
) {
  validateSubmission(input.command, input.format)
  const { sessionID, messageID } = input
  const events = new AbortController()
  const request = new AbortController()
  const ready = Promise.withResolvers<void>()
  const output = typeof present === "object" ? undefined : projection(messageID, emit)
  // An interactive workspace already owns the session-tree observer.
  const local =
    typeof present === "object" ? undefined : interactions(sdk, sessionID, events.signal, emit, output!.owns, present)
  const waiting = typeof present === "object" ? present.waiting : local!.waiting
  let disconnected = false
  let last = Date.now()
  let submitted = false
  let active = false
  function markAccepted() {
    if (active) return
    active = true
    accepted?.()
  }
  let connected = false
  let settled = false
  let lifecycleError: Error | undefined
  let failure: unknown
  let stopping: Promise<unknown> | undefined
  function stop(reason: unknown) {
    if (failure) return
    failure = reason
    const needsInput = reason && typeof reason === "object" && "name" in reason && reason.name === "InteractionRequired"
    if (((signal.aborted && submitted) || (needsInput && active)) && !settled) {
      stopping = interrupt(sdk, sessionID, messageID).catch((error) => {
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
          if (present && (waiting.size || disconnected)) {
            last = Date.now()
            return
          }
          const age = Date.now() - last
          if (age >= timeout)
            stop({
              name: "event_stream_stalled",
              data: {
                message: t("streamStall", { age: Math.floor(age / 1000), timeout: Math.floor(timeout / 1000) }),
                elapsed: Math.floor(age / 1000),
                timeout: Math.floor(timeout / 1000),
              },
            })
        },
        Math.min(5000, Math.max(100, timeout / 5)),
      )
    : undefined
  timer?.unref()
  const stream = subscribe(
    sdk,
    events.signal,
    async (event) => {
      if (event.type === "server.connected") {
        await local?.snapshot()
        connected = true
      } else {
        if (sessionOf(event) !== sessionID) {
          if (present && local) {
            await local.observe(event)
            if (connected && !waiting.size) ready.resolve()
          }
          return
        }
        output?.observe(event)
        if (
          event.type === "message.updated" &&
          (event.properties.info.id === messageID ||
            (event.properties.info.role === "assistant" &&
              (event.properties.info.parentID === messageID ||
                event.properties.info.acceptedInputMessageIDs?.includes(messageID))))
        ) {
          markAccepted()
        }
        if (event.type === "agent.execution.lifecycle" && event.properties.inputMessageID === messageID) {
          markAccepted()
          const status = event.properties.status
          if (status.type === "terminal" || status.type === "idle") {
            if (status.type === "terminal" && (status.reason === "error" || status.reason === "aborted")) {
              lifecycleError = new Error(status.error ?? t(status.reason === "error" ? "runFailed" : "runAborted"))
            }
            settled = true
            events.abort()
          }
        }
        await local?.observe(event)
      }
      last = Date.now()
      if (connected && (!local || !waiting.size)) ready.resolve()
    },
    {
      reconnect: !!present,
      onState(state) {
        disconnected = state === "reconnecting"
        last = Date.now()
      },
    },
  ).catch((error) => {
    if (!events.signal.aborted) stop(error)
  })
  try {
    await ready.promise
    await configure(sdk, sessionID, policy, request.signal)
    request.signal.throwIfAborted()
    submitted = true
    const reply = await submit(sdk, input, request.signal)
    const correlated = reply.info.parentID === messageID || reply.info.acceptedInputMessageIDs?.includes(messageID)
    const replay = !active && reply.info.time?.completed !== undefined
    if (correlated) markAccepted()
    if (!correlated) throw new Error(t("wrongReply"))
    if (typeof present === "object") present.receipt(reply)
    if (reply.info.error) throw reply.info.error
    // A reconnect can miss the terminal event entirely. The HTTP response
    // above is already correlated with this input and includes its final parts.
    // A completed idempotent replay does not open another execution lifecycle.
    if (present || replay) events.abort()
    await stream
    if (failure) throw failure
    if (lifecycleError) throw lifecycleError
    if (output) {
      output.assistants.add(reply.info.id)
      for (const part of reply.parts) output.part(part, true)
    }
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
