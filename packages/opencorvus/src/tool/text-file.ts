import { createReadStream } from "node:fs"
import path from "node:path"
import { finished } from "node:stream/promises"
import { createTextDecoder, textEncoding } from "@opencorvus-ai/util/text-decoding"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { decodeUtf8Prefix, sliceUtf16, splitsSurrogatePair } from "../util/utf8"

export const DEFAULT_TEXT_FILE_LIMIT = 2000
const MAX_LINE_LENGTH = 2000
export const MAX_TEXT_FILE_PAGE_BYTES = 50 * 1024

function formatByteCapLabel(byteCap: number): string {
  return byteCap % 1024 === 0 ? `${byteCap / 1024} KB` : `${byteCap} bytes`
}

export type TextFilePage = {
  raw: string[]
  offset: number
  column: number
  lines: number
  totalLines: number
  lastReadLine: number
  lastReadColumn: number
  nextOffset: number
  nextColumn: number
  lineContinues: boolean
  truncated: boolean
  truncatedByBytes: boolean
  maxBytes?: number
}

type TextFilePageInput = {
  offset?: number
  limit?: number
  column?: number
  maxBytes?: number
  mime?: string
  signal?: AbortSignal
  onBytes?: (bytes: Uint8Array) => void
  stream?: (consume: (bytes: Uint8Array) => void) => Promise<void>
}

export class BinaryTextFileError extends Error {
  readonly code = "BINARY_TEXT_FILE"
  readonly detail: string

  constructor(
    readonly reason: "extension" | "nul" | "control-bytes",
    filepath?: string,
    readonly byteOffset?: number,
    message?: string,
  ) {
    const detail = reason === "nul"
      ? `NUL byte at offset ${byteOffset}`
      : reason === "extension" ? "binary extension" : "binary control-byte sample"
    super(message ?? `Cannot read binary file${filepath ? `: ${filepath}` : ""} (${detail})`)
    this.detail = detail
    this.name = "BinaryTextFileError"
  }
}

const BINARY_TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  ".zip", ".tar", ".gz", ".exe", ".dll", ".so", ".class", ".jar", ".war", ".7z",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".bin",
  ".dat", ".obj", ".o", ".a", ".lib", ".wasm", ".pyc", ".pyo",
])

function assertTextFileExtension(filepath?: string) {
  if (filepath !== undefined && BINARY_TEXT_EXTENSIONS.has(path.extname(filepath).toLowerCase())) {
    throw new BinaryTextFileError("extension", filepath)
  }
}

function textFileByteGuard(filepath?: string, encoding: "utf-8" | "utf-16le" | "utf-16be" = "utf-8") {
  let position = 0
  let sampled = 0
  let nonPrintable = 0
  let leadingByte: number | undefined
  function checkSample() {
    if (sampled > 0 && nonPrintable / sampled > 0.3) throw new BinaryTextFileError("control-bytes", filepath)
  }
  return {
    add(bytes: Uint8Array) {
      if (encoding !== "utf-8") {
        for (const value of bytes) {
          if (leadingByte === undefined) {
            leadingByte = value
            position++
            continue
          }
          const unit = encoding === "utf-16le" ? leadingByte + (value << 8) : (leadingByte << 8) + value
          leadingByte = undefined
          const byteOffset = position - 1
          position++
          if (unit === 0) throw new BinaryTextFileError("nul", filepath, byteOffset)
          if (sampled < 2048) {
            if (unit < 9 || (unit > 13 && unit < 32)) nonPrintable++
            sampled++
            if (sampled === 2048) checkSample()
          }
        }
        return
      }
      const nul = bytes.indexOf(0)
      if (nul >= 0) throw new BinaryTextFileError("nul", filepath, position + nul)
      const sample = bytes.subarray(0, Math.min(4096 - sampled, bytes.byteLength))
      for (const value of sample) {
        if (value < 9 || (value > 13 && value < 32)) nonPrintable++
      }
      sampled += sample.byteLength
      position += bytes.byteLength
      if (sampled === 4096) checkSample()
    },
    finish: checkSample,
  }
}

export function assertTextBytesNotBinary(bytes: Uint8Array, filepath?: string) {
  const guard = textFileByteGuard(filepath)
  guard.add(bytes)
  guard.finish()
}

function assertTextFileBytes(bytes: Uint8Array, filepath?: string) {
  assertTextFileExtension(filepath)
  assertTextBytesNotBinary(bytes, filepath)
}

export function createTextFileDecoder(filepath?: string, options: { ignoreBOM?: boolean; mime?: string } = {}) {
  let extensionChecked = false
  let prefix = new Uint8Array(0)
  let guard: ReturnType<typeof textFileByteGuard>
  let decoder: ReturnType<typeof createTextDecoder> | undefined
  function consume(bytes?: Uint8Array, stream = false): string {
    if (bytes !== undefined) guard.add(bytes)
    if (!stream) guard.finish()
    return decoder!.decode(bytes, stream)
  }
  return (bytes?: Uint8Array, stream = false): string => {
    if (!extensionChecked) {
      if (!options.mime || !isDecodableText(options.mime)) {
        assertTextFileExtension(filepath)
      }
      extensionChecked = true
    }
    if (decoder) return consume(bytes, stream)
    const input = bytes ?? new Uint8Array(0)
    const taken = Math.min(3 - prefix.length, input.length)
    const head = new Uint8Array(prefix.length + taken)
    head.set(prefix)
    head.set(input.subarray(0, taken), prefix.length)
    prefix = head
    const rest = input.subarray(taken)
    if (prefix.length < 3 && stream) return ""
    decoder = createTextDecoder(textEncoding(prefix, options.mime), { ignoreBOM: options.ignoreBOM ?? true })
    // UTF-16 padding is admitted as code units; other supported encodings use
    // the existing original-byte admission and source byte offsets.
    guard = textFileByteGuard(filepath,
      decoder.encoding === "utf-16le" || decoder.encoding === "utf-16be" ? decoder.encoding : "utf-8")
    const first = consume(prefix, rest.length > 0 || stream)
    prefix = new Uint8Array(0)
    return first + (rest.length > 0 ? consume(rest, stream) : "")
  }
}

function textPage(
  raw: string[],
  offset: number,
  column: number,
  totalLines: number,
  lineContinues: boolean,
  truncatedByBytes: boolean,
  maxBytes: number,
): TextFilePage {
  const lastReadLine = offset + raw.length - 1
  const lastReadColumn = (raw.at(-1)?.length ?? 0) + (raw.length === 1 ? column - 1 : 0)
  return {
    raw,
    offset,
    column,
    lines: raw.length,
    totalLines,
    lastReadLine,
    lastReadColumn,
    nextOffset: lineContinues ? lastReadLine : lastReadLine + 1,
    nextColumn: lineContinues ? lastReadColumn + 1 : 1,
    lineContinues,
    truncated: lineContinues || lastReadLine < totalLines,
    truncatedByBytes,
    maxBytes,
  }
}

/** Reduce a single observed page without reading a newer file revision. */
export function limitTextFilePage(page: TextFilePage, window: { lines: number; bytes: number; byteLimited: boolean }) {
  const partial = window.lines === 1 && Buffer.byteLength(page.raw[0]!) > window.bytes
  if (!partial && window.lines === page.lines) return page
  const raw = partial ? [decodeUtf8Prefix(Buffer.from(page.raw[0]!), window.bytes)] : page.raw.slice(0, window.lines)
  return textPage(raw, page.offset, page.column, page.totalLines, partial, partial || window.byteLimited, window.bytes)
}

/**
 * Enforce a strict UTF-8 byte ceiling on the rendered tool output (including
 * wrappers, line-number prefixes, separators, and continuation notices) while
 * deriving `nextOffset` / `nextColumn` from the exact rows actually emitted.
 */
export function fitTextFilePageToRenderedBytes(
  page: TextFilePage,
  render: (candidate: TextFilePage) => string,
  maxRenderedBytes: number,
  capLabelBytes = maxRenderedBytes,
): TextFilePage {
  if (page.raw.length === 0 || Buffer.byteLength(render(page), "utf8") <= maxRenderedBytes) {
    return page
  }
  const makeLineCandidate = (count: number): TextFilePage => {
    const truncatedByBytes = page.truncatedByBytes || count < page.raw.length
    const lineContinues = count === page.raw.length ? page.lineContinues : false
    return textPage(
      page.raw.slice(0, count),
      page.offset,
      page.column,
      page.totalLines,
      lineContinues,
      truncatedByBytes,
      capLabelBytes,
    )
  }
  let low = 1
  let high = page.raw.length
  let bestCount = 0
  while (low <= high) {
    const mid = (low + high) >>> 1
    if (Buffer.byteLength(render(makeLineCandidate(mid)), "utf8") <= maxRenderedBytes) {
      bestCount = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  if (bestCount >= 1) {
    return makeLineCandidate(bestCount)
  }
  // Even the first whole line plus envelope exceeds maxRenderedBytes; slice
  // line 1 cleanly along a UTF-8 boundary so column continuation always advances.
  const firstBuf = Buffer.from(page.raw[0]!, "utf8")
  let byteLow = 1
  let byteHigh = firstBuf.byteLength
  let bestPrefix = ""
  while (byteLow <= byteHigh) {
    const mid = (byteLow + byteHigh) >>> 1
    const prefix = decodeUtf8Prefix(firstBuf, mid)
    if (!prefix) {
      byteLow = mid + 1
      continue
    }
    const candidate = textPage([prefix], page.offset, page.column, page.totalLines, true, true, capLabelBytes)
    if (Buffer.byteLength(render(candidate), "utf8") <= maxRenderedBytes) {
      bestPrefix = prefix
      byteLow = mid + 1
    } else {
      byteHigh = mid - 1
    }
  }
  if (!bestPrefix) return makeLineCandidate(1)
  return textPage([bestPrefix], page.offset, page.column, page.totalLines, true, true, capLabelBytes)
}

function textFilePageCollector(input: TextFilePageInput) {
  const limit = input.limit ?? DEFAULT_TEXT_FILE_LIMIT
  const offset = input.offset ?? 1
  const column = input.column ?? 1
  const maxBytes = input.maxBytes !== undefined && input.maxBytes > 0 ? input.maxBytes : MAX_TEXT_FILE_PAGE_BYTES
  if (!Number.isSafeInteger(column) || column < 1) throw new Error("Column must be a positive safe integer")
  const start = offset - 1
  const raw: string[] = []
  let bytes = 0
  let lines = 0
  let truncatedByBytes = false
  let lineContinues = false
  return {
    // Retain at most the requested window and one adjacent code unit on each
    // side, even for a single line spanning the entire file.
    startColumn() { return lines === start ? column - 1 : 0 },
    needsNextLine() {
      const nextLine = lines + 1
      return !(
        nextLine <= start ||
        raw.length >= limit ||
        truncatedByBytes ||
        lineContinues ||
        (column > 1 && raw.length > 0)
      )
    },
    skipLine() {
      lines += 1
    },
    add(text: string, skipped: number) {
      lines += 1
      const begin = (lines === offset ? column - 1 : 0) - skipped
      if (begin >= Math.max(1, text.length)) {
        throw new Error(`Column ${column} is out of range for line ${offset} (${text.length + skipped} UTF-16 code units)`)
      }
      if (splitsSurrogatePair(text, begin)) {
        throw new Error(`Column ${column} splits a Unicode character on line ${offset}`)
      }
      let line = sliceUtf16(text, begin, begin + MAX_LINE_LENGTH)
      const size = Buffer.byteLength(line, "utf8") + (raw.length > 0 ? 1 : 0)
      if (bytes + size > maxBytes) {
        truncatedByBytes = true
        // Prefer complete lines. A small batch share must still advance the first line.
        if (raw.length) return
        line = decodeUtf8Prefix(Buffer.from(line), maxBytes)
        if (!line) throw new Error(`Byte limit ${maxBytes} cannot fit the character at line ${offset}, column ${column}`)
      } else bytes += size

      raw.push(line)
      lineContinues = begin + line.length < text.length
    },
    finish(): TextFilePage {
      if (lines < offset && !(lines === 0 && offset === 1)) {
        throw new Error(`Offset ${offset} is out of range for this file (${lines} lines)`)
      }
      if (lines === 0 && column > 1) throw new Error(`Column ${column} is out of range for an empty file`)
      return textPage(raw, offset, column, lines, lineContinues, truncatedByBytes, maxBytes)
    },
  }
}

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason
  if (reason instanceof Error) return reason
  const error = new Error(typeof reason === "string" && reason ? reason : "The operation was aborted.")
  error.name = "AbortError"
  return error
}

function createLineChunkScanner(page: ReturnType<typeof textFilePageCollector>) {
  let pendingCR = false
  let hasContentInLine = false
  let currentLine = ""
  let skipped = 0
  function append(piece: string) {
    const drop = Math.min(piece.length, Math.max(0, page.startColumn() - 1 - skipped))
    skipped += drop
    const keep = MAX_LINE_LENGTH + 2 - currentLine.length
    if (keep > 0) currentLine += piece.slice(drop, drop + keep)
  }

  return {
    consume(text: string) {
      if (!text) return
      let segStart = 0
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i)
        if (pendingCR) {
          pendingCR = false
          if (code === 10) {
            // Consume LF of a CRLF pair split across chunks or characters.
            segStart = i + 1
            continue
          }
        }
        if (code === 10 || code === 13) {
          if (page.needsNextLine()) {
            const piece = i > segStart ? text.slice(segStart, i) : ""
            append(piece)
            page.add(currentLine, skipped)
            skipped = 0
            currentLine = ""
          } else {
            page.skipLine()
            if (currentLine) currentLine = ""
          }
          hasContentInLine = false
          pendingCR = code === 13
          segStart = i + 1
        } else {
          hasContentInLine = true
        }
      }
      if (segStart < text.length) {
        if (page.needsNextLine()) {
          append(text.slice(segStart))
        } else if (currentLine) {
          currentLine = ""
        }
      }
    },
    finish() {
      if (hasContentInLine) {
        if (page.needsNextLine()) {
          page.add(currentLine, skipped)
        } else {
          page.skipLine()
        }
        currentLine = ""
        hasContentInLine = false
      }
    },
  }
}

export async function readTextFilePage(
  filepath: string,
  input: TextFilePageInput,
): Promise<TextFilePage> {
  const signal = input.signal
  if (signal?.aborted) throw abortReason(signal)
  const page = textFilePageCollector(input)
  const scanner = createLineChunkScanner(page)
  const decode = createTextFileDecoder(filepath, { mime: input.mime })
  const consume = (bytes: Uint8Array) => {
    if (signal?.aborted) throw abortReason(signal)
    input.onBytes?.(bytes)
    scanner.consume(decode(bytes, true))
  }
  if (input.stream) await input.stream(consume)
  else {
    const source = createReadStream(filepath, { signal })
    try {
      for await (const bytes of source) consume(bytes as Uint8Array)
    } finally {
      source.destroy()
      await Promise.allSettled([finished(source, { cleanup: true })])
    }
  }
  if (signal?.aborted) throw abortReason(signal)
  scanner.consume(decode())
  scanner.finish()
  return page.finish()
}

export function readTextFilePageContent(
  content: string | Uint8Array,
  input: TextFilePageInput,
  filepath?: string,
  mime?: string,
): TextFilePage {
  const page = textFilePageCollector(input)
  const scanner = createLineChunkScanner(page)
  if (typeof content === "string") assertTextFileBytes(Buffer.from(content, "utf8"), filepath)
  const text = typeof content === "string" ? content : createTextFileDecoder(filepath, { mime })(content)
  scanner.consume(text)
  scanner.finish()
  return page.finish()
}

export function renderTextFilePage(page: TextFilePage) {
  let output = page.raw.map((line, index) => `${index + page.offset}: ${line}`).join("\n")
  if (page.lineContinues) {
    output += `\n\n(Showing text through line ${page.lastReadLine}, column ${page.lastReadColumn} of ${page.totalLines} lines. Use offset=${page.nextOffset}, column=${page.nextColumn} to continue.)`
  } else if (page.column > 1) {
    const end = page.truncated
      ? `Use offset=${page.nextOffset} to continue.`
      : `End of file - total ${page.totalLines} lines`
    output += `\n\n(Showing line ${page.offset}, columns ${page.column}-${page.lastReadColumn}. ${end})`
  } else if (page.truncatedByBytes) {
    const capLabel = formatByteCapLabel(page.maxBytes ?? MAX_TEXT_FILE_PAGE_BYTES)
    output += `\n\n(Output capped at ${capLabel}. Showing lines ${page.offset}-${page.lastReadLine}. Use offset=${page.nextOffset} to continue.)`
  } else if (page.truncated) {
    output += `\n\n(Showing lines ${page.offset}-${page.lastReadLine} of ${page.totalLines}. Use offset=${page.nextOffset} to continue.)`
  } else {
    output += `\n\n(End of file - total ${page.totalLines} lines)`
  }
  return output
}
