import { setTimeout as delay } from "node:timers/promises"
import type { Event, OpenCorvusClient, Part, SessionStatus, SessionConversationResponse } from "@opencorvus-ai/sdk"
import { compareTimelineOrderKeys } from "../../timeline/order"
import { runRequest } from "../cmd/run-client"
import type { interactions } from "./interactions"
import { t } from "../interactive/i18n"
import type { RunEvent } from "../output/jsonl"

type Observe = (event: Event) => Promise<void>
type Connection = "connected" | "reconnecting"
type Options = { reconnect?: boolean; onState?: (state: Connection) => void }
type Channel = {
  controller: AbortController
  connected?: Event
  readers: Map<Observe, Options>
  done: Promise<void>
}

// Each directory-bound SDK client owns a single live connection. A second
// observer joins that connection and reconciles its own snapshot before
// consuming subsequent events. Interactive snapshot failures reconnect the
// channel. A headless observer releases only its own reader on failure.
const channels = new WeakMap<OpenCorvusClient, Channel>()

export async function subscribe(sdk: OpenCorvusClient, signal: AbortSignal, observe: Observe, options: Options = {}) {
  signal.throwIfAborted()
  let channel = channels.get(sdk)
  if (!channel) {
    const controller = new AbortController()
    const readers = new Map<Observe, Options>()
    const opened: Channel = {
      controller,
      readers,
      done: listen(),
    }
    async function listen() {
      let retry = 250
      while (!controller.signal.aborted) {
        const attempt = new AbortController()
        try {
          await readStream(sdk, AbortSignal.any([controller.signal, attempt.signal]), async (event) => {
            if (event.type === "server.connected") opened.connected = event
            await Promise.all([...readers.keys()].map((read) => read(event)))
            if (event.type === "server.connected") {
              for (const reader of readers.values()) reader.onState?.("connected")
            } else retry = 250
          })
        } catch (error) {
          if (controller.signal.aborted) return
          if (![...readers.values()].some((reader) => reader.reconnect)) throw error
          attempt.abort()
          opened.connected = undefined
          for (const reader of readers.values()) reader.onState?.("reconnecting")
          await delay(retry, undefined, { signal: controller.signal }).catch(() => {})
          retry = Math.min(4000, retry * 2)
        }
      }
    }
    channel = opened
    channels.set(sdk, channel)
  }
  const closed = Promise.withResolvers<void>()
  const leave = () => closed.resolve()
  signal.addEventListener("abort", leave, { once: true })
  let initial: Promise<void> | undefined
  const receive = async (event: Event) => {
    try {
      await initial
      if (!signal.aborted) await observe(event)
    } catch (error) {
      if (options.reconnect && !signal.aborted) throw error
      closed.reject(error)
    }
  }
  channel.readers.set(receive, options)
  if (channel.connected) {
    const snapshot = channel.connected
    initial = observe(snapshot)
      .then(() => {
        if (channel.connected === snapshot && !signal.aborted) options.onState?.("connected")
      })
      .catch((error) => closed.reject(error))
  }
  try {
    await Promise.race([channel.done, closed.promise])
  } finally {
    signal.removeEventListener("abort", leave)
    channel.readers.delete(receive)
    if (!channel.readers.size) {
      channels.delete(sdk)
      channel.controller.abort()
      // Some transports ignore cancellation while a read is pending. The
      // reader is already detached and the channel cannot be reused.
      void channel.done.catch(() => {})
    }
  }
}

async function readStream(sdk: OpenCorvusClient, signal: AbortSignal, observe: Observe) {
  const events = await sdk.event.subscribe(
    {},
    {
      signal,
      sseMaxRetryAttempts: 1,
      onSseError(cause) {
        if (!signal.aborted) throw cause
      },
    },
  )
  for await (const event of events.stream) {
    if (signal.aborted) return
    await observe(event)
  }
  if (!signal.aborted) throw new Error(t("streamClosed"))
}

export function sessionOf(event: Event) {
  if (event.type === "message.updated") return event.properties.info.sessionID
  if (event.type === "message.part.updated") return event.properties.part.sessionID
  if ("sessionID" in event.properties) return event.properties.sessionID
}

export async function reconcile(
  sdk: OpenCorvusClient,
  sessionID: string,
  signal: AbortSignal,
  pending: ReturnType<typeof interactions>,
) {
  const [messages, statuses, inbox, tree, todos] = await Promise.all([
    runRequest("session.messages", sdk.session.messages({ sessionID }, { signal })),
    runRequest("session.status", sdk.session.status({}, { signal })),
    runRequest("session.inbox.get", sdk.session.inbox.get({ sessionID }, { signal })),
    pending.snapshot(),
    runRequest("session.todo", sdk.session.todo({ sessionID }, { signal })),
  ])
  signal.throwIfAborted()
  return { messages, todos, status: statuses[sessionID], inbox, events: tree?.events ?? [] }
}

export class Activity {
  status?: SessionStatus
  private order?: string
  // null means a busy status snapshot whose input isn't in the retained tail.
  inputMessageID?: string | null
  get busy() {
    return this.inputMessageID !== undefined
  }
  snapshot(sessionID: string, status: SessionStatus | undefined, events: SessionConversationResponse["events"]) {
    const latest = events.findLast(
      (event) => event.session_id === sessionID && event.type === "agent.execution.lifecycle",
    )
    const id = latest?.payload.inputMessageID
    this.status = status
    this.order = latest?.orderKey
    this.inputMessageID =
      status?.type === "streaming" || status?.type === "retry" ? (typeof id === "string" ? id : null) : undefined
  }
  observe({ inputMessageID, orderKey, status }: Extract<Event, { type: "agent.execution.lifecycle" }>["properties"]) {
    if (this.order && compareTimelineOrderKeys(orderKey, this.order) < 0) return false
    if (status.type === "streaming" || status.type === "retry") this.inputMessageID = inputMessageID
    else {
      if (this.inputMessageID && this.inputMessageID !== inputMessageID) return false
      this.inputMessageID = undefined
    }
    this.status = status
    this.order = orderKey
    return true
  }
}

export function acceptsInput(info: { parentID: string; acceptedInputMessageIDs?: string[] }, inputID: string) {
  return info.acceptedInputMessageIDs?.includes(inputID) ?? info.parentID === inputID
}

export function projection(inputID: string | undefined, emit: (event: RunEvent) => void) {
  const assistants = new Set<string>()
  const complete = new Map<string, string>()
  const tools = new Set<string>()
  const streamed = new Map<string, string>()
  const owns = (messageID: string) => assistants.has(messageID)
  function part(part: Part, settled = false) {
    if (complete.has(part.id)) return
    if (part.messageID === inputID && part.type === "file") {
      emit({ type: "file", part })
    } else if (!owns(part.messageID)) return
    else if (part.type === "tool") {
      if (part.state.status === "completed" || part.state.status === "error") emit({ type: "tool_use", part })
      else {
        emit({ type: tools.has(part.id) ? "tool_update" : "tool_start", part })
        tools.add(part.id)
        return
      }
    } else if (part.type === "text" || part.type === "reasoning") {
      const previous = streamed.get(part.id) ?? ""
      // A session snapshot may correct an in-flight prefix. Headless deltas
      // stay append-only, while the interactive view owns a replaceable value.
      if (part.text !== previous && (inputID === undefined || part.text.startsWith(previous))) {
        emit({
          type: part.type === "text" ? "text_delta" : "reasoning_delta",
          sessionID: part.sessionID,
          messageID: part.messageID,
          partID: part.id,
          partType: part.type,
          field: "text",
          value: part.text,
          delta: part.text.startsWith(previous) ? part.text.slice(previous.length) : part.text,
        })
        streamed.set(part.id, part.text)
      }
      if (!settled && part.time?.end === undefined) return
      emit({ type: part.type, part })
      streamed.delete(part.id)
    } else if (part.type === "step-start" || part.type === "step-finish")
      emit({ type: part.type === "step-start" ? "step_start" : "step_finish", part })
    else if (part.type === "file") emit({ type: "file", part })
    else return
    complete.set(part.id, part.messageID)
    tools.delete(part.id)
  }
  function observe(event: Event) {
    if (event.type === "message.updated") {
      const info = event.properties.info
      if (info.role === "assistant" && (!inputID || acceptsInput(info, inputID))) assistants.add(info.id)
    } else if (event.type === "message.part.updated") part(event.properties.part)
    else if (event.type === "message.part.delta") {
      const delta = event.properties
      if (!owns(delta.messageID) || complete.has(delta.partID) || streamed.get(delta.partID) === delta.value) return
      streamed.set(delta.partID, delta.value)
      emit({ type: delta.partType === "text" ? "text_delta" : "reasoning_delta", ...delta })
    }
  }
  function remove(id: string) {
    complete.delete(id)
    tools.delete(id)
    streamed.delete(id)
  }
  return { owns, observe, part, assistants, complete, remove }
}
