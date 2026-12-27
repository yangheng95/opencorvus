import { createEventReader, type ParsedStreamEvent } from "./stream-event"
export { type ParsedStreamEvent, STREAM_EVENT_MAX_BYTES, StreamEventOverflowError } from "./stream-event"

/** Physical UI stream transport. Business routes and SSE payloads keep their contracts. */
export const STREAM_SOCKET_PATH = "/global/transport/stream"
export const STREAM_SOCKET_PROTOCOL = "opencorvus.stream.v1"
export const STREAM_SOCKET_TICKET_PREFIX = "ticket."
export const STREAM_SOCKET_TARGET_HEADER = "x-opencorvus-stream-target"
export const STREAM_SOCKET_METHOD_HEADER = "x-opencorvus-stream-method"
export const STREAM_SOCKET_OPEN_TIMEOUT_MS = 10_000

export type StreamSocketControl =
  | { type: "response"; status: number; statusText: string; streaming: boolean }
  | { type: "error"; message: string }
  | { type: "end" }

export function decodeStreamSocketAdmission(value: unknown): { ticket: string } {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("ticket" in value) ||
      typeof value.ticket !== "string" || !/^[A-Za-z0-9_-]+$/.test(value.ticket))
    throw new TypeError("Invalid stream socket ticket")
  return { ticket: value.ticket }
}

export function decodeStreamSocketControl(value: unknown): StreamSocketControl {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("type" in value))
    throw new TypeError("Invalid stream socket control")
  switch (value.type) {
    case "response": {
      if (!("status" in value && "statusText" in value && "streaming" in value))
        throw new TypeError("Incomplete stream socket response")
      const { status, statusText, streaming } = value
      if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599 ||
          typeof statusText !== "string" || /[^\t\x20-\x7e\x80-\xff]/.test(statusText) ||
          typeof streaming !== "boolean" || (streaming && (status >= 300 || status === 204 || status === 205)))
        throw new TypeError("Invalid stream socket response")
      return { type: "response", status, statusText, streaming }
    }
    case "error":
      if (!("message" in value) || typeof value.message !== "string")
        throw new TypeError("Invalid stream socket error")
      return { type: "error", message: value.message }
    case "end":
      return { type: "end" }
    default:
      throw new TypeError("Unknown stream socket control")
  }
}

/** Per-socket wire ordering. Dispatch can fail before a response or while reading its body. */
export function createStreamSocketDecoder(onEvent: (data: string, parsed: ParsedStreamEvent) => void = () => {}) {
  const reader = createEventReader()
  let lastEventId: string | undefined
  let retry: number | undefined
  function deliver(bytes?: Uint8Array) {
    for (const event of reader(bytes)) {
      if (event.id !== undefined) lastEventId = event.id
      if (event.retry !== undefined) retry = event.retry
      if (event.data !== undefined) {
        onEvent(event.data, {
          ...event,
          ...(lastEventId !== undefined ? { id: lastEventId } : {}),
          ...(retry !== undefined ? { retry } : {}),
        })
      }
    }
  }
  let phase: "waiting" | "streaming" | "rejected" | "ended" = "waiting"
  return (frame: unknown): StreamSocketControl | { type: "data"; bytes: ArrayBuffer } => {
    if (phase === "ended") throw new TypeError("Stream frame after termination")
    if (frame instanceof ArrayBuffer) {
      if (phase !== "streaming") throw new TypeError("Stream data requires a streaming response")
      try {
        deliver(new Uint8Array(frame))
      } catch (error) {
        phase = "ended"
        throw error
      }
      return { type: "data", bytes: frame }
    }
    if (typeof frame !== "string") throw new TypeError("Invalid stream socket frame")
    const control = decodeStreamSocketControl(JSON.parse(frame))
    if (control.type === "response") {
      if (phase !== "waiting") throw new TypeError("Duplicate stream socket response")
      phase = control.streaming ? "streaming" : "rejected"
    } else {
      if (control.type === "end" && phase !== "streaming")
        throw new TypeError("Stream end requires a streaming response")
      phase = "ended"
      if (control.type === "end") deliver()
    }
    return control
  }
}
