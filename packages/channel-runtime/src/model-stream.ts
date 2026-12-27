import { STREAM_EVENT_MAX_BYTES, StreamEventOverflowError } from "@opencorvus-ai/transport-protocol"
import { isRecord } from "@opencorvus-ai/util/is-record"

// Bound aggregate provider output independently of the per-event framing limit.
const streamMaxBytes = 4 * STREAM_EVENT_MAX_BYTES

/** Decode server-sent events without assuming that chunks end on line or character boundaries. */
export async function* modelStream(response: Response, signal: AbortSignal, provider: string, requireDone = false) {
  if (!response.body) throw new Error(provider + " missing stream body")
  const reader = response.body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let cancelled: Promise<void> | undefined
  const cancel = () => {
    cancelled ??= reader.cancel().catch(() => {})
  }
  signal.addEventListener("abort", cancel, { once: true })
  let bytes = new Uint8Array(4096)
  let used = 0
  let total = 0
  let previousCR = false
  let lineStart = true
  let complete = false

  function takeEvent() {
    const block = decoder.decode(bytes.subarray(0, used))
    used = 0
    complete = false
    return block
  }

  function* blocks(chunk: Uint8Array | undefined) {
    for (const byte of chunk ?? []) {
      const continuation = previousCR && byte === 10
      if (complete && !continuation) yield takeEvent()
      if (used === STREAM_EVENT_MAX_BYTES) throw new StreamEventOverflowError()
      if (++total > streamMaxBytes) throw new RangeError(provider + " stream exceeds " + streamMaxBytes + " bytes")
      if (used === bytes.length) {
        const larger = new Uint8Array(Math.min(bytes.length * 2, STREAM_EVENT_MAX_BYTES))
        larger.set(bytes)
        bytes = larger
      }
      bytes[used++] = byte
      previousCR = byte === 13
      if (!continuation) {
        const newline = previousCR || byte === 10
        complete = lineStart && newline
        lineStart = newline
      }
      // A terminating CR may still be followed by LF in the next chunk.
      if (complete && !previousCR) yield takeEvent()
    }
    if (!chunk && complete) yield takeEvent()
  }

  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      for (const block of blocks(value)) {
        const data: string[] = []
        let event = ""
        for (const line of block.split(/\r\n?|\n/)) {
          if (line.startsWith("event:")) event = line.slice(6).trim()
          if (line.startsWith("data:")) data.push(line.slice(5).trimStart())
        }
        if (event === "error") throw new Error(provider + " stream error")
        if (!data.length) continue
        const payload = data.join("\n")
        if (payload.trim() === "[DONE]") return
        const chunk: unknown = JSON.parse(payload)
        if (!isRecord(chunk)) throw new Error(provider + " returned non-object JSON response")
        if (chunk.error) throw new Error(provider + " stream error")
        yield chunk
      }
      if (done) {
        if (used && takeEvent().trim()) throw new Error(provider + " incomplete stream")
        if (requireDone) throw new Error(provider + " stream ended before [DONE]")
        return
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel)
    cancel()
    await cancelled
    reader.releaseLock()
  }
}
