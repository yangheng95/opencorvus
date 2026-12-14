import { Buffer } from "node:buffer"
import { StringDecoder } from "node:string_decoder"
import { splitsSurrogatePair } from "@/util/utf8"

export const MAX_RETAINED_SHELL_OUTPUT_CHARS = 512 * 1024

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

  constructor(maxRetainedChars = MAX_RETAINED_SHELL_OUTPUT_CHARS) {
    this.maxRetainedChars = Math.max(1024, maxRetainedChars)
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
    if (text) this.pushChunk(value, text)
    return text
  }

  /** Release retained stream buffers after background handoff while keeping UTF-8 decoders alive. */
  detach(): void {
    this.detached = true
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
