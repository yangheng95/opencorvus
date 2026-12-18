import { Buffer } from "node:buffer"
import type { ToolResultDelivery } from "@/tool/execution-mode"
import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"
import { PROCESS_WAIT_MAX_MS } from "./timeout"

export const MAX_RETAINED_SHELL_OUTPUT_CHARS = 512 * 1024
export const MIN_PROCESS_PAGE_CHARS = 256
export const MAX_PROCESS_PAGE_CHARS = 64 * 1024

export interface ProcessReadOptions {
  cursor?: number
  maxChars?: number
  waitMs?: number
  abort?: AbortSignal
  delivery?: Pick<ToolResultDelivery, "onDelivered">
}

export function collectProcessReceipt(collect: (() => void) | undefined, delivery: ProcessReadOptions["delivery"]) {
  if (!collect) return
  if (delivery) delivery.onDelivered(collect)
  else collect()
}

/** One decoded stream for a process, including the time before background handoff.
 * Cursors are absolute UTF-16 offsets. Byte counts describe the UTF-8 transcript. */
export class ProcessOutput {
  private chunks: string[] = []
  private head = 0
  private readonly waiters = new Set<() => void>()
  start = 0
  end = 0
  outputBytes = 0
  droppedBytes = 0

  get retainedBytes() {
    return this.outputBytes - this.droppedBytes
  }

  append(text: string) {
    if (!text) return
    // Keep fragmented writes cheap to page without delaying reader wakeups.
    const last = this.chunks.length - 1
    if (last >= this.head && this.chunks[last]!.length + text.length <= MIN_PROCESS_PAGE_CHARS) {
      this.chunks[last] += text
    } else this.chunks.push(text)
    this.end += text.length
    this.outputBytes += Buffer.byteLength(text)
    const earliest = this.end - MAX_RETAINED_SHELL_OUTPUT_CHARS
    while (this.start < earliest) {
      const first = this.chunks[this.head]!
      let cut = Math.min(earliest - this.start, first.length)
      if (splitsSurrogatePair(first, cut)) cut++
      this.droppedBytes += Buffer.byteLength(first.slice(0, cut))
      this.start += cut
      this.chunks[this.head] = first.slice(cut)
      if (cut === first.length) this.head++
    }
    if (this.head >= 64 && this.head * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.head)
      this.head = 0
    }
    this.notify()
  }

  private range(from: number, to: number) {
    let pos = this.start
    const parts: string[] = []
    for (let i = this.head; i < this.chunks.length && pos < to; i++) {
      const text = this.chunks[i]!
      const next = pos + text.length
      if (next > from) parts.push(text.slice(Math.max(0, from - pos), to - pos))
      pos = next
    }
    return parts.join("")
  }

  text() {
    return this.range(this.start, this.end)
  }

  page(cursor: number, limit = MAX_PROCESS_PAGE_CHARS) {
    if (cursor === this.end) return { output: "", nextCursor: cursor, hasMore: false, truncated: false }
    const max = Math.max(MIN_PROCESS_PAGE_CHARS, Math.min(limit, MAX_PROCESS_PAGE_CHARS))
    // Look one unit either side to align both ends in a single traversal.
    const from = Math.max(cursor, this.start)
    const base = Math.max(this.start, from - 1)
    const window = this.range(base, from + max + 1)
    let offset = from - base
    if (splitsSurrogatePair(window, offset)) offset--
    const output = sliceUtf16(window, offset, offset + max)
    const nextCursor = base + offset + output.length
    return { output, nextCursor, hasMore: nextCursor < this.end, truncated: cursor < this.start }
  }

  notificationTail(from = 0) {
    // Include an entire character that overlaps the beginning of the preview.
    return this.page(Math.max(from, this.end - 1600), 1601).output
  }

  stopPage() {
    const budget = 8192
    const tail = this.range(Math.max(this.start, this.end - budget - 1), this.end)
    const output = sliceUtf16(tail, Math.max(0, tail.length - budget))
    return { output, nextCursor: this.end, hasMore: false, truncated: output.length < this.end }
  }

  get activeWaiters() {
    return this.waiters.size
  }

  notify() {
    for (const done of this.waiters) done()
  }

  waitAtEnd(label: string, running: boolean, input: ProcessReadOptions) {
    const cursor = input.cursor ?? 0
    if (cursor > this.end) {
      throw new RangeError(
        `${label} cursor ${cursor} exceeds current output end ${this.end} (retained range ${this.start}–${this.end}).`,
      )
    }
    if (running && cursor === this.end) return this.wait(input.waitMs ?? 0, input.abort)
  }

  wait(ms: number, abort?: AbortSignal) {
    if (ms <= 0 || abort?.aborted) return
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.waiters.delete(done)
        abort?.removeEventListener("abort", done)
        resolve()
      }
      const timer = setTimeout(done, Math.min(ms, PROCESS_WAIT_MAX_MS))
      timer.unref?.()
      this.waiters.add(done)
      abort?.addEventListener("abort", done, { once: true })
    })
  }
}
