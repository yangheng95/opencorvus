/** Per event, including its SSE framing. A socket frame can carry many events. */
export const STREAM_EVENT_MAX_BYTES = 8 * 1024 * 1024

export type ParsedStreamEvent = { data?: string; event?: string; id?: string; retry?: number }

export class StreamEventOverflowError extends RangeError {
  constructor() {
    super(`Stream event exceeds ${STREAM_EVENT_MAX_BYTES} bytes`)
    this.name = "StreamEventOverflowError"
  }
}

// UTF-8 continuation bytes cannot be line breaks. Keep raw bytes until a
// complete block arrives, including a final unterminated block at clean EOF.
export function createEventReader() {
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let buffer = new Uint8Array(4096)
  let used = 0
  let atLineStart = true
  let previousCR = false
  let pendingEnd = false

  function flush(): ParsedStreamEvent {
    const block = decoder.decode(buffer.subarray(0, used))
    used = 0
    pendingEnd = false
    atLineStart = true
    const data: string[] = []
    let event: string | undefined
    let id: string | undefined
    let retry: number | undefined
    for (const line of block.split(/\r\n?|\n/)) {
      const colon = line.indexOf(":")
      const field = colon < 0 ? line : line.slice(0, colon)
      const value = colon < 0 ? "" : line.slice(colon + (line[colon + 1] === " " ? 2 : 1))
      if (field === "data") data.push(value)
      else if (field === "event") event = value
      else if (field === "id" && !value.includes("\0")) id = value
      else if (field === "retry" && /^\d+$/.test(value)) {
        const parsed = Number(value)
        if (Number.isSafeInteger(parsed) && parsed >= 0) retry = parsed
      }
    }
    return { data: data.length ? data.join("\n") : undefined, event, id, retry }
  }

  return function* read(bytes?: Uint8Array) {
    if (!bytes) {
      if (used) yield flush()
      return
    }
    for (const byte of bytes) {
      // A CR at the byte limit may still be the first half of CRLF.
      // Keep that block private until the following byte or clean EOF.
      if (pendingEnd) {
        if (byte === 10) throw new StreamEventOverflowError()
        yield flush()
      }
      const continuation = previousCR && byte === 10
      previousCR = byte === 13
      if (continuation && !used) continue
      if (used === STREAM_EVENT_MAX_BYTES) throw new StreamEventOverflowError()
      if (used === buffer.length) {
        const next = new Uint8Array(Math.min(buffer.length * 2, STREAM_EVENT_MAX_BYTES))
        next.set(buffer)
        buffer = next
      }
      buffer[used++] = byte
      if (continuation) continue
      const lineBreak = byte === 10 || byte === 13
      if (lineBreak && atLineStart) {
        pendingEnd = previousCR && used === STREAM_EVENT_MAX_BYTES
        if (!pendingEnd) yield flush()
      }
      atLineStart = lineBreak
    }
  }
}
