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

export class ToolLiveMetadataSink<T> {
  private latest: T | undefined
  private draining: Promise<void> | undefined
  private firstError: unknown
  private closed = false

  constructor(private readonly write: (value: T) => Promise<void>) {}

  update(value: T): void {
    if (this.closed) return
    this.latest = value
    this.startDrain()
  }

  private startDrain(): void {
    if (this.draining || this.latest === undefined || this.firstError !== undefined) return
    this.draining = this.drain()
      .catch((error) => {
        this.firstError ??= error
        this.latest = undefined
      })
      .finally(() => {
        this.draining = undefined
        if (!this.closed && this.latest !== undefined && this.firstError === undefined) {
          this.startDrain()
        }
      })
  }

  private async drain(): Promise<void> {
    for (;;) {
      const value = this.latest
      if (value === undefined) return
      this.latest = undefined
      await this.write(value)
    }
  }

  async flush(): Promise<void> {
    for (;;) {
      if (this.firstError !== undefined) break
      this.startDrain()
      const active = this.draining
      if (active) await active
      if (!this.draining && this.latest === undefined) break
    }
    if (this.firstError !== undefined) throw this.firstError
  }

  async close(): Promise<void> {
    this.closed = true
    await this.flush()
  }
}
