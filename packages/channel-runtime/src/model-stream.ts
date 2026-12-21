import { isRecord } from "@opencorvus-ai/util/is-record"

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
  let buffer = ""
  let data: string[] = []
  let event = ""
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      buffer += decoder.decode(value, { stream: !done })
      let end: number
      while ((end = buffer.search(/[\r\n]/)) >= 0) {
        if (!done && end + 1 === buffer.length && buffer[end] === "\r") break
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + (buffer.startsWith("\r\n", end) ? 2 : 1))
        if (line.startsWith("event:")) event = line.slice(6).trim()
        if (line.startsWith("data:")) data.push(line.slice(5).trimStart())
        if (line !== "") continue
        if (event === "error") throw new Error(provider + " stream error")
        event = ""
        if (!data.length) continue
        const payload = data.join("\n")
        data = []
        if (payload.trim() === "[DONE]") return
        const chunk: unknown = JSON.parse(payload)
        if (!isRecord(chunk)) throw new Error(provider + " returned non-object JSON response")
        if (chunk.error) throw new Error(provider + " stream error")
        yield chunk
      }
      if (done) {
        if (data.length || buffer.trim() || event === "error") throw new Error(provider + " incomplete stream")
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
