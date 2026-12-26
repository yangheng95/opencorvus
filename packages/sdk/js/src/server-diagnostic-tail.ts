export const SERVER_STARTUP_DIAGNOSTIC_LIMIT_BYTES = 64 * 1024

function utf8ByteLengthOfCodePoint(code: number): number {
  if (code <= 0x7f) return 1
  if (code <= 0x7ff) return 2
  if (code <= 0xffff) return 3
  return 4
}

function skipLeadingUtf8ContinuationBytes(bytes: Uint8Array): Uint8Array {
  let start = 0
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) {
    start += 1
  }
  return start === 0 ? bytes : bytes.subarray(start)
}

function trimUtf8TextToLastBytes(value: string, limit: number): string {
  let remainingBytes = Buffer.byteLength(value, "utf8")
  if (remainingBytes <= limit) return value
  let start = 0
  while (start < value.length && remainingBytes > limit) {
    const code = value.codePointAt(start)!
    remainingBytes -= utf8ByteLengthOfCodePoint(code)
    start += code > 0xffff ? 2 : 1
  }
  return value.slice(start)
}

/** One byte-bounded diagnostic tail shared by stdout and stderr. Human output
 * is evidence for startup failures only; framed receipts own readiness. */
export class BoundedDiagnosticTail {
  #bytes = Buffer.alloc(0)
  #truncated = false

  constructor(readonly limit = SERVER_STARTUP_DIAGNOSTIC_LIMIT_BYTES) {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("Diagnostic tail limit must be a positive integer")
  }

  /** Each physical pipe owns its incomplete UTF-8 sequence until the next read or EOF. */
  stream() {
    const decoder = new TextDecoder()
    return (chunk?: Uint8Array) => this.append(decoder.decode(chunk, { stream: chunk !== undefined }))
  }

  append(chunk: Buffer | Uint8Array | string): void {
    const next = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk)
    if (next.length === 0) return
    if (next.length >= this.limit) {
      if (this.#bytes.length > 0 || next.length > this.limit) {
        this.#truncated = true
      }
      this.#bytes = next.subarray(next.length - this.limit)
      return
    }
    const combined = Buffer.concat([this.#bytes, next])
    if (combined.length > this.limit) {
      this.#truncated = true
      this.#bytes = combined.subarray(combined.length - this.limit)
      return
    }
    this.#bytes = combined
  }

  clear(): void {
    this.#bytes = Buffer.alloc(0)
    this.#truncated = false
  }

  snapshot(): { text: string; truncated: boolean; retainedBytes: number } {
    const bytes = this.#truncated ? skipLeadingUtf8ContinuationBytes(this.#bytes) : this.#bytes
    const decoded = new TextDecoder().decode(bytes)
    const text = trimUtf8TextToLastBytes(decoded, this.limit)
    return {
      text,
      truncated: this.#truncated,
      retainedBytes: Buffer.byteLength(text, "utf8"),
    }
  }
}
