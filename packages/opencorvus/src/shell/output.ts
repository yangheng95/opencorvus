import { Buffer } from "node:buffer"
import { StringDecoder } from "node:string_decoder"
import { decodeUtf8Prefix, splitsSurrogatePair } from "@/util/utf8"
import { MAX_RETAINED_SHELL_OUTPUT_CHARS } from "./process-output"
import { redactInlinePayloads } from "@/util/inline-base64"
import {
  LIVE_OUTPUT_PREVIEW_BYTES,
  LIVE_PROGRESS_MIN_INTERVAL_MS,
  OUTPUT_TRUNCATION_MARKER,
  liveOutputPreview,
  liveOutputTail,
} from "@/tool/live-metadata-sink"

import { ProviderError } from "@/provider/error"

function redactProgress(text: string) {
  return ProviderError.redactSensitiveProviderText(redactInlinePayloads(text))
}

const MAX_METADATA_LENGTH = 30_000
export const SHELL_LIVE_PROGRESS_MIN_BYTES = 64 * 1_024

export function shellMetadataOutput(output: string): string {
  const safe = redactProgress(output)
  if (safe.length <= MAX_METADATA_LENGTH) return safe
  let end = MAX_METADATA_LENGTH
  if (splitsSurrogatePair(safe, end)) end -= 1
  return safe.slice(0, end) + OUTPUT_TRUNCATION_MARKER
}

/** Bounded visible output plus a real monotone coordinate that continues to
 * change after the preview reaches its truncation limit. */
export function shellLiveProgressMetadata(
  preview: string,
  outputBytes: number,
  description?: string,
  knownPreviewBytes?: number,
  tail = preview,
) {
  const safe = redactProgress(preview)
  const previewBytes = knownPreviewBytes ?? Buffer.byteLength(preview, "utf8")
  const safeBytes = safe === preview ? previewBytes : Buffer.byteLength(safe, "utf8")
  return {
    output: liveOutputPreview(safe, outputBytes > previewBytes, safeBytes),
    tail: liveOutputTail(tail === preview ? safe : redactProgress(tail)),
    output_bytes: outputBytes,
    description,
  }
}

type StreamBuffer = {
  decoder: StringDecoder
  chunks: string[]
  head: number
  chars: number
  droppedBytes: number
}

/** Own each pipe's decoded text with a bounded retention cap; live consumers can
 * observe returned chunks in arrival order and detach memory retention after
 * background handoff while preserving seamless UTF-8 decoding. */
export class ShellOutputAccumulator {
  private readonly maxRetainedChars: number
  private readonly streams: Record<"stdout" | "stderr", StreamBuffer> = {
    stdout: { decoder: new StringDecoder("utf8"), chunks: [], head: 0, chars: 0, droppedBytes: 0 },
    stderr: { decoder: new StringDecoder("utf8"), chunks: [], head: 0, chars: 0, droppedBytes: 0 },
  }
  private bytesValue = 0
  private ended = false
  private detached = false
  private lastProgressAt = 0
  private lastProgressBytes = 0
  private previewValue = ""
  private previewBytes = 0
  private previewFull = false
  private tailWindow = ""

  constructor(maxRetainedChars = MAX_RETAINED_SHELL_OUTPUT_CHARS) {
    this.maxRetainedChars = Math.max(1024, maxRetainedChars)
  }

  private appendPreview(text: string): void {
    if (!text || this.detached) return
    // Retain one extra preview of context so credentials crossing the visible
    // cut are redacted before clipping. Never retain a partial leading token.
    const window = this.tailWindow + text
    const cut = window.length - 2 * LIVE_OUTPUT_PREVIEW_BYTES
    this.tailWindow = cut <= 0 ? window : window.slice(cut).replace(/^\S+/, "")
    if (this.previewFull) return
    const nextRaw = this.previewValue + text
    const nextBytes = this.previewBytes + Buffer.byteLength(text, "utf8")
    if (nextBytes <= LIVE_OUTPUT_PREVIEW_BYTES) {
      this.previewValue = nextRaw
      this.previewBytes = nextBytes
      if (nextBytes >= LIVE_OUTPUT_PREVIEW_BYTES) this.previewFull = true
      return
    }
    this.previewValue = decodeUtf8Prefix(Buffer.from(nextRaw, "utf8"), LIVE_OUTPUT_PREVIEW_BYTES)
    this.previewBytes = Buffer.byteLength(this.previewValue, "utf8")
    this.previewFull = true
  }

  metadata(description?: string) {
    return shellLiveProgressMetadata(this.previewValue, this.outputBytes, description, this.previewBytes, this.tailWindow)
  }

  /** A first decoded chunk, then real byte growth or elapsed time with new output. */
  takeProgress(description?: string, now = Date.now()) {
    if (this.detached || !this.previewValue || this.bytesValue === this.lastProgressBytes) return
    if (
      this.lastProgressBytes > 0 &&
      now - this.lastProgressAt < LIVE_PROGRESS_MIN_INTERVAL_MS &&
      this.bytesValue - this.lastProgressBytes < SHELL_LIVE_PROGRESS_MIN_BYTES
    ) return
    this.lastProgressAt = now
    this.lastProgressBytes = this.bytesValue
    return this.metadata(description)
  }

  private pushChunk(value: StreamBuffer, text: string): void {
    if (!text) return
    value.chunks.push(text)
    value.chars += text.length
    // Drop whole oldest chunks in O(1) amortized whenever the remaining tail
    // still covers maxRetainedChars, avoiding O(N * C) string slice copies.
    while (value.head < value.chunks.length) {
      const first = value.chunks[value.head]!
      if (value.chars - first.length < this.maxRetainedChars) break
      value.droppedBytes += Buffer.byteLength(first, "utf8")
      value.chars -= first.length
      value.head += 1
    }
    if (value.head > 64 && value.head * 2 >= value.chunks.length) {
      value.chunks = value.chunks.slice(value.head)
      value.head = 0
    }
  }

  private trimToCap(value: StreamBuffer): void {
    if (value.chars <= this.maxRetainedChars || value.head >= value.chunks.length) return
    const first = value.chunks[value.head]!
    let overflow = value.chars - this.maxRetainedChars
    if (overflow < first.length && splitsSurrogatePair(first, overflow)) overflow += 1
    const dropped = overflow >= first.length ? first : first.slice(0, overflow)
    value.droppedBytes += Buffer.byteLength(dropped, "utf8")
    value.chars -= dropped.length
    if (overflow >= first.length) {
      value.head += 1
    } else {
      value.chunks[value.head] = first.slice(overflow)
    }
  }

  private renderStreamText(value: StreamBuffer): string {
    this.trimToCap(value)
    if (value.head >= value.chunks.length) return ""
    if (value.head === value.chunks.length - 1) return value.chunks[value.head]!
    const joined = value.chunks.slice(value.head).join("")
    value.chunks = [joined]
    value.head = 0
    return joined
  }

  append(stream: "stdout" | "stderr", chunk: Buffer): string {
    if (this.ended) throw new Error("Shell output accumulator is already ended")
    const value = this.streams[stream]
    const text = value.decoder.write(chunk)
    if (this.detached) return text
    this.bytesValue += chunk.length
    if (text) {
      this.pushChunk(value, text)
      this.appendPreview(text)
    }
    return text
  }

  /** Release retained stream buffers after background handoff while keeping UTF-8 decoders alive. */
  detach(): void {
    this.detached = true
    this.tailWindow = ""
    this.previewValue = ""
    this.previewBytes = 0
    for (const value of [this.streams.stdout, this.streams.stderr]) {
      value.chunks = []
      value.head = 0
      value.chars = 0
    }
  }

  end(): string {
    if (this.ended) return ""
    this.ended = true
    let tail = ""
    for (const value of [this.streams.stdout, this.streams.stderr]) {
      const text = value.decoder.end()
      if (!this.detached) {
        if (text) this.pushChunk(value, text)
        this.trimToCap(value)
      }
      tail += text
    }
    this.appendPreview(tail)
    return tail
  }

  get outputBytes() {
    return this.bytesValue
  }

  get droppedBytes() {
    this.trimToCap(this.streams.stdout)
    this.trimToCap(this.streams.stderr)
    return this.streams.stdout.droppedBytes + this.streams.stderr.droppedBytes
  }

  get result(): string {
    const formatStream = (name: "stdout" | "stderr") => {
      const s = this.streams[name]
      const text = this.renderStreamText(s)
      return s.droppedBytes > 0
        ? `[... ${s.droppedBytes} bytes truncated from earlier ${name} ...]\n${text}`
        : text
    }
    const stdout = formatStream("stdout")
    const stderr = formatStream("stderr")
    return stdout || stderr ? JSON.stringify({ stdout, stderr }, null, 2) : ""
  }
}
