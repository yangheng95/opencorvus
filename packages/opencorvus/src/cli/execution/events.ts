import type { Event, OpenCorvusClient, Part } from "@opencorvus-ai/sdk"
import type { RunEvent } from "../output/jsonl"

type Observe = (event: Event) => Promise<void>
type Channel = {
  controller: AbortController
  connected?: Event
  readers: Set<Observe>
  done: Promise<void>
}

// Each directory-bound SDK client owns a single live connection. A second
// observer joins that connection and reconciles its own snapshot before
// consuming subsequent events. An observer failure only releases its reader.
const channels = new WeakMap<OpenCorvusClient, Channel>()

export async function subscribe(sdk: OpenCorvusClient, signal: AbortSignal, observe: Observe) {
  signal.throwIfAborted()
  let channel = channels.get(sdk)
  if (!channel) {
    const controller = new AbortController()
    const readers = new Set<Observe>()
    const opened: Channel = {
      controller,
      readers,
      done: readStream(sdk, controller.signal, async (event) => {
        if (event.type === "server.connected") opened.connected = event
        await Promise.all([...readers].map((read) => read(event)))
      }),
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
      closed.reject(error)
    }
  }
  channel.readers.add(receive)
  if (channel.connected) initial = receive(channel.connected)
  try {
    await Promise.race([channel.done, closed.promise])
  } finally {
    signal.removeEventListener("abort", leave)
    channel.readers.delete(receive)
    if (!channel.readers.size) {
      channels.delete(sdk)
      channel.controller.abort()
      await channel.done.catch(() => {})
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
  if (!signal.aborted) throw new Error("Event stream ended before the run settled")
}

export function sessionOf(event: Event) {
  if (event.type === "message.updated") return event.properties.info.sessionID
  if (event.type === "message.part.updated") return event.properties.part.sessionID
  if ("sessionID" in event.properties) return event.properties.sessionID
}

export function projection(inputID: string | undefined, emit: (event: RunEvent) => void) {
  const assistants = new Set<string>()
  const complete = new Set<string>()
  const tools = new Set<string>()
  const streamed = new Map<string, string>()
  const owns = (messageID: string) => assistants.has(messageID)
  function part(part: Part) {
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
      if (part.text.length > previous.length && part.text.startsWith(previous)) {
        emit({
          type: part.type === "text" ? "text_delta" : "reasoning_delta",
          sessionID: part.sessionID,
          messageID: part.messageID,
          partID: part.id,
          partType: part.type,
          field: "text",
          value: part.text,
          delta: part.text.slice(previous.length),
        })
        streamed.set(part.id, part.text)
      }
      if (part.time?.end === undefined) return
      emit({ type: part.type, part })
      streamed.delete(part.id)
    } else if (part.type === "step-start" || part.type === "step-finish")
      emit({ type: part.type === "step-start" ? "step_start" : "step_finish", part })
    else if (part.type === "file") emit({ type: "file", part })
    else return
    complete.add(part.id)
  }
  function observe(event: Event) {
    if (event.type === "message.updated") {
      const info = event.properties.info
      if (
        info.role === "assistant" &&
        (!inputID || info.parentID === inputID || info.acceptedInputMessageIDs?.includes(inputID))
      )
        assistants.add(info.id)
    } else if (event.type === "message.part.updated") part(event.properties.part)
    else if (event.type === "message.part.delta") {
      const delta = event.properties
      if (!owns(delta.messageID) || complete.has(delta.partID) || streamed.get(delta.partID) === delta.value) return
      streamed.set(delta.partID, delta.value)
      emit({ type: delta.partType === "text" ? "text_delta" : "reasoning_delta", ...delta })
    }
  }
  return { owns, observe, part, assistants }
}
