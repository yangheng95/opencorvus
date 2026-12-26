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
          typeof statusText !== "string" || /[\r\n\0]/.test(statusText) ||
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

/** Per event, including its SSE framing. A socket frame can carry many events. */
export const STREAM_EVENT_MAX_BYTES = 8 * 1024 * 1024

export class StreamEventOverflowError extends RangeError {
  constructor() {
    super(`Stream event exceeds ${STREAM_EVENT_MAX_BYTES} bytes`)
    this.name = "StreamEventOverflowError"
  }
}

// Scan each incoming byte once. UTF-8 continuation bytes cannot be line breaks,
// so decoding complete blocks also preserves characters split across frames.
function createEventReader(deliver: (data: string) => void) {
  const decoder = new TextDecoder()
  let buffer = new Uint8Array(4096)
  let used = 0

  function flush() {
    if (!used) return
    const block = decoder.decode(buffer.subarray(0, used))
    used = 0
    const data = block.split(/\r?\n/)
      .filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).replace(/^ /, ""))
      .join("\n")
    if (data) deliver(data)
  }

  function push(frame: ArrayBuffer) {
    const bytes = new Uint8Array(frame)
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]
      if (used === STREAM_EVENT_MAX_BYTES) throw new StreamEventOverflowError()
      if (used === buffer.length) {
        const next = new Uint8Array(Math.min(buffer.length * 2, STREAM_EVENT_MAX_BYTES))
        next.set(buffer)
        buffer = next
      }
      buffer[used++] = byte
      if (byte === 10 && (buffer[used - 2] === 10 ||
          (buffer[used - 2] === 13 && buffer[used - 3] === 10))) flush()
    }
  }

  return { push, flush }
}

/** Per-socket wire ordering. Dispatch can fail before a response or while reading its body. */
export function createStreamSocketDecoder(onEvent: (data: string) => void = () => {}) {
  const reader = createEventReader(onEvent)
  let phase: "waiting" | "streaming" | "rejected" | "ended" = "waiting"
  return (frame: unknown): StreamSocketControl | { type: "data"; bytes: ArrayBuffer } => {
    if (phase === "ended") throw new TypeError("Stream frame after termination")
    if (frame instanceof ArrayBuffer) {
      if (phase !== "streaming") throw new TypeError("Stream data requires a streaming response")
      try {
        reader.push(frame)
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
      if (control.type === "end") reader.flush()
    }
    return control
  }
}
