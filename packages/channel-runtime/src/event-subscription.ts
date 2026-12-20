import type { Event, OpenCorvusClient } from "@opencorvus-ai/sdk"
import { abortableSleep } from "./adapters/http"
import { canonicalDirectory } from "./shared-session"

export async function subscribeEvents(
  client: OpenCorvusClient,
  directory: string,
  signal: AbortSignal,
  consume: (event: Event) => Promise<void>,
) {
  const project = canonicalDirectory(directory)
  let delay = 1000
  while (!signal.aborted) {
    try {
      // The SDK iterator is lazy. A parsed frame proves establishment.
      const { stream } = await client.global.event({
        signal,
        sseMaxRetryAttempts: 1,
        onSseEvent: () => {
          delay = 1000
        },
        onSseError: (error) => {
          if (!signal.aborted) console.warn("[ChannelRuntime] stream error", error)
        },
      })
      if (signal.aborted) {
        await stream.return?.(undefined)
        break
      }
      for await (const envelope of stream) {
        if (signal.aborted) break
        if (!envelope?.directory || !envelope.payload || canonicalDirectory(envelope.directory) !== project) continue
        try {
          await consume(envelope.payload)
        } catch (error) {
          if (!signal.aborted) console.error("[ChannelRuntime] event handler error", error)
        }
      }
    } catch (error) {
      if (!signal.aborted) console.error("[ChannelRuntime] event stream failed", error)
    }
    await abortableSleep(delay, signal)
    delay = Math.min(delay * 2, 60_000)
  }
}
