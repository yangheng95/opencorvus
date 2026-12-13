import { Buffer } from "node:buffer"
import { StringDecoder } from "node:string_decoder"
import { splitsSurrogatePair } from "@/util/utf8"

export const MAX_RETAINED_SHELL_OUTPUT_CHARS = 512 * 1024

/** Own each pipe's decoded text with a bounded retention cap; live consumers can
 * observe returned chunks in arrival order and detach memory retention after
 * background handoff while preserving seamless UTF-8 decoding. */
export class ShellOutputAccumulator {
  private readonly maxRetainedChars: number
  private readonly streams = {
    stdout: { decoder: new StringDecoder("utf8"), text: "", droppedBytes: 0 },
    stderr: { decoder: new StringDecoder("utf8"), text: "", droppedBytes: 0 },
  }
  private bytesValue = 0
  private ended = false
  private detached = false

  constructor(maxRetainedChars = MAX_RETAINED_SHELL_OUTPUT_CHARS) {
    this.maxRetainedChars = Math.max(1024, maxRetainedChars)
  }

  append(stream: "stdout" | "stderr", chunk: Buffer): string {
    if (this.ended) throw new Error("Shell output accumulator is already ended")
    const value = this.streams[stream]
    const text = value.decoder.write(chunk)
    if (this.detached) return text
    this.bytesValue += chunk.length
    if (text) {
      value.text += text
      if (value.text.length > this.maxRetainedChars) {
        let overflow = value.text.length - this.maxRetainedChars
        if (splitsSurrogatePair(value.text, overflow)) overflow++
        value.droppedBytes += Buffer.byteLength(value.text.slice(0, overflow), "utf8")
        value.text = value.text.slice(overflow)
      }
    }
    return text
  }

  /** Release retained stream buffers after background handoff while keeping UTF-8 decoders alive. */
  detach(): void {
    this.detached = true
    this.streams.stdout.text = ""
    this.streams.stderr.text = ""
  }

  end(): string {
    if (this.ended) return ""
    this.ended = true
    let tail = ""
    for (const value of [this.streams.stdout, this.streams.stderr]) {
      const text = value.decoder.end()
      if (!this.detached && text) {
        value.text += text
        if (value.text.length > this.maxRetainedChars) {
          let overflow = value.text.length - this.maxRetainedChars
          if (splitsSurrogatePair(value.text, overflow)) overflow++
          value.droppedBytes += Buffer.byteLength(value.text.slice(0, overflow), "utf8")
          value.text = value.text.slice(overflow)
        }
      }
      tail += text
    }
    return tail
  }

  get outputBytes() {
    return this.bytesValue
  }

  get droppedBytes() {
    return this.streams.stdout.droppedBytes + this.streams.stderr.droppedBytes
  }

  get result(): string {
    const formatStream = (name: "stdout" | "stderr") => {
      const s = this.streams[name]
      return s.droppedBytes > 0
        ? `[... ${s.droppedBytes} bytes truncated from earlier ${name} ...]\n${s.text}`
        : s.text
    }
    const stdout = formatStream("stdout")
    const stderr = formatStream("stderr")
    return stdout || stderr ? JSON.stringify({ stdout, stderr }, null, 2) : ""
  }
}
