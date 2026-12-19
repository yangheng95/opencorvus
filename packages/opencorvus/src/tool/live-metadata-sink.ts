import type { Log } from "@/util/log"
import { decodeUtf8Prefix } from "@/util/utf8"

export const LIVE_OUTPUT_PREVIEW_BYTES = 4_096
export const LIVE_PROGRESS_MIN_INTERVAL_MS = 5_000
export const OUTPUT_TRUNCATION_MARKER = "\n\n..."
const prefixBytes = LIVE_OUTPUT_PREVIEW_BYTES - Buffer.byteLength(OUTPUT_TRUNCATION_MARKER)

/** Clip already redacted progress text without splitting a UTF-8 code point. */
export function liveOutputPreview(text: string, omitted = false, bytes = Buffer.byteLength(text)) {
  if (!omitted && bytes <= LIVE_OUTPUT_PREVIEW_BYTES) return text
  const prefix = bytes > prefixBytes ? decodeUtf8Prefix(Buffer.from(text), prefixBytes) : text
  return prefix + OUTPUT_TRUNCATION_MARKER
}

/** The tail is clipped after redaction. Skip continuation bytes at the cut. */
export function liveOutputTail(text: string) {
  const bytes = Buffer.from(text)
  let start = Math.max(0, bytes.length - LIVE_OUTPUT_PREVIEW_BYTES)
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++
  return bytes.toString("utf8", start)
}

export class ToolLiveMetadataSink<T> {
  private latest?: { value: T }
  private draining?: Promise<void>
  private failure?: { reason: unknown }
  private closed = false

  constructor(private readonly write: (value: T) => Promise<void>) {}

  update(value: T): void {
    if (this.closed || this.failure) return
    if (this.draining) {
      this.latest = { value }
      return
    }
    // Install the owner before the first write can synchronously publish another update.
    this.draining = Promise.resolve().then(() => this.drain(value))
  }

  private async drain(value: T): Promise<void> {
    try {
      for (;;) {
        await this.write(value)
        if (!this.latest) return
        value = this.latest.value
        this.latest = undefined
      }
    } catch (reason) {
      this.failure = { reason }
      this.latest = undefined
    } finally {
      this.draining = undefined
    }
  }

  async flush(): Promise<void> {
    while (this.draining) await this.draining
    if (this.failure) throw this.failure.reason
  }

  async close(): Promise<void> {
    this.closed = true
    await this.flush()
  }

  /** Only previews are diagnostic. Admission writes must settle before execution. */
  async closeDiagnostics(log: Pick<Log.Logger, "warn">, owner: { sessionID: string; callID: string; tool: string }) {
    try {
      await this.close()
    } catch (error) {
      log.warn("tool progress write failed", {
        ...owner, errorName: error instanceof Error ? error.name : typeof error,
      })
    }
  }
}
