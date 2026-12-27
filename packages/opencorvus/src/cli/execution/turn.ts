import { awaitWithAbort } from "@/util/abort"
import { runErrorObject } from "../run-error"
import { setTimeout as delay } from "node:timers/promises"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { t } from "../interactive/i18n"
import {
  interruptionMessage,
  type Submission,
  validateSubmission,
  configure,
  interrupt,
  submit,
  type Policy,
} from "./actions"
import type { RunEvent } from "../output/jsonl"
import { acceptsInput, projection, sessionOf, subscribe } from "./events"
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
  onInterruption?: (receipt: Awaited<ReturnType<typeof interrupt>>, executingInput: string) => void,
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
  const terminal = Promise.withResolvers<void>()
  let executingInput = messageID
  let failure: unknown
  let stopping: ReturnType<typeof interrupt> | undefined
  function stop(reason: unknown) {
    if (failure || settled) return
    failure = reason
    const needsInput = reason && typeof reason === "object" && "name" in reason && reason.name === "InteractionRequired"
    if ((signal.aborted && submitted) || (needsInput && active)) {
      const expected = executingInput
      stopping = interrupt(sdk, sessionID, expected).then(receipt => {
        onInterruption?.(receipt, expected)
        return receipt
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
          if (local && (present || submitted || waiting.size)) {
            await local.observe(event)
            if (connected && !waiting.size) ready.resolve()
          }
          return
        }
        output?.observe(event)
        if (
          event.type === "message.updated" &&
          (event.properties.info.id === messageID ||
            (event.properties.info.role === "assistant" && acceptsInput(event.properties.info, messageID)))
        ) {
          if (event.properties.info.role === "assistant") executingInput = event.properties.info.parentID
          markAccepted()
        }
        if (event.type === "agent.execution.lifecycle" && event.properties.inputMessageID === executingInput) {
          markAccepted()
          if (event.properties.status.type === "terminal") terminal.resolve()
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
    if (!events.signal.aborted && (!submitted || (error as { name?: string })?.name === "InteractionRequired"))
      stop(error)
  })
  try {
    await ready.promise
    await configure(sdk, sessionID, policy, request.signal)
    request.signal.throwIfAborted()
    submitted = true
    const reply = await awaitWithAbort(submit(sdk, input, request.signal), request.signal)
    if (failure) throw failure
    if (reply.info.sessionID !== sessionID || !acceptsInput(reply.info, messageID)) throw new Error(t("wrongReply"))
    if (reply.info.error) throw reply.info.error
    if (reply.info.time.completed === undefined) throw new Error(t("noAssistant"))
    settled = true
    if (timer) clearInterval(timer)
    const replay = !active
    markAccepted()
    if (typeof present === "object") present.receipt(reply)
    // The HTTP receipt settles the logical request. Allow already published
    // frames a bounded drain even when the stream loses its final lifecycle.
    if (!present && !replay) await Promise.race([terminal.promise, stream, delay(100)])
    events.abort()
    await stream
    if (output) {
      output.assistants.add(reply.info.id)
      for (const part of reply.parts) output.part(part, true)
    }
    return reply
  } catch (cause) {
    if (stopping) {
      const receipt = await stopping
      const reason = runErrorObject(failure ?? cause)
      const interrupted = signal.aborted && reason.name !== "TimeoutError"
      const retiredInteractionMessage =
        !interrupted && reason.name === "InteractionRequired" && receipt.outcome === "accepted"
          ? t(reason.data?.kind === "permission" ? "retiredPermission" : "retiredQuestion", {
              requestID: String(reason.data?.requestID ?? ""),
              sessionID: String(reason.data?.sessionID ?? sessionID),
            })
          : undefined
      throw {
        name: !interrupted
          ? reason.name
          : receipt.outcome === "accepted"
            ? "Interrupted"
            : receipt.outcome === "transport_failed" || receipt.outcome === "uncertain"
              ? "InterruptionFailed"
              : "InterruptionDeclined",
        data: {
          ...reason.data,
          ...(interrupted && { message: interruptionMessage(receipt) }),
          ...(retiredInteractionMessage && { message: retiredInteractionMessage }),
          inputMessageID: messageID,
          expectedInputMessageID: executingInput,
          interruption: receipt,
        },
      }
    }
    throw failure ?? cause
  } finally {
    signal.removeEventListener("abort", cancel)
    if (timer) clearInterval(timer)
    events.abort()
    await Promise.all([stream, stopping])
  }
}
