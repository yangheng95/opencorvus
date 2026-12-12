import { createReadStream } from "node:fs"
import path from "node:path"
import { createInterface } from "node:readline"
import { Readable } from "node:stream"
import { finished } from "node:stream/promises"
import { createTextDecoder, textEncoding } from "@opencorvus-ai/util/text-decoding"

export const DEFAULT_TEXT_FILE_LIMIT = 2000
const MAX_LINE_LENGTH = 2000
export const MAX_TEXT_FILE_PAGE_BYTES = 50 * 1024
const MAX_BYTES = MAX_TEXT_FILE_PAGE_BYTES

function formatByteCapLabel(byteCap: number): string {
  return byteCap % 1024 === 0 ? `${byteCap / 1024} KB` : `${byteCap} bytes`
}

export type TextFilePage = {
  raw: string[]
  numbered: string[]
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

type TextFilePageInput = { offset?: number; limit?: number; column?: number; maxBytes?: number }

export class BinaryTextFileError extends Error {
  readonly code = "BINARY_TEXT_FILE"

  constructor(
    readonly reason: "extension" | "nul" | "control-bytes",
    filepath?: string,
    readonly byteOffset?: number,
  ) {
    const detail = reason === "nul"
      ? `NUL byte at offset ${byteOffset}`
      : reason === "extension" ? "binary extension" : "binary control-byte sample"
    super(`Cannot read binary file${filepath ? `: ${filepath}` : ""} (${detail})`)
    this.name = "BinaryTextFileError"
  }
}

function assertTextFileExtension(filepath?: string) {
  const binaryExtension = filepath !== undefined && [
    ".zip", ".tar", ".gz", ".exe", ".dll", ".so", ".class", ".jar", ".war", ".7z",
    ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".bin",
    ".dat", ".obj", ".o", ".a", ".lib", ".wasm", ".pyc", ".pyo",
  ].includes(path.extname(filepath).toLowerCase())
  if (binaryExtension) throw new BinaryTextFileError("extension", filepath)
}

function textFileByteGuard(filepath?: string, encoding: "utf-8" | "utf-16le" | "utf-16be" = "utf-8") {
  let position = 0
  let sampled = 0
  let nonPrintable = 0
  let leadingByte: number | undefined
  function checkSample() {
    assertTextFileExtension(filepath)
    if (sampled > 0 && nonPrintable / sampled > 0.3) throw new BinaryTextFileError("control-bytes", filepath)
  }
  return {
    add(bytes: Uint8Array) {
      assertTextFileExtension(filepath)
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

function assertTextFileBytes(bytes: Uint8Array, filepath?: string) {
  const guard = textFileByteGuard(filepath)
  guard.add(bytes)
  guard.finish()
}

export function createTextFileDecoder(filepath?: string, options: { ignoreBOM?: boolean; mime?: string } = {}) {
  let prefix = new Uint8Array(0)
  let guard: ReturnType<typeof textFileByteGuard>
  let decoder: ReturnType<typeof createTextDecoder> | undefined
  function consume(bytes?: Uint8Array, stream = false): string {
    if (bytes !== undefined) guard.add(bytes)
    if (!stream) guard.finish()
    return decoder!.decode(bytes, stream)
  }
  return (bytes?: Uint8Array, stream = false): string => {
    assertTextFileExtension(filepath)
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

function textFilePageCollector(input: TextFilePageInput) {
  const limit = input.limit ?? DEFAULT_TEXT_FILE_LIMIT
  const offset = input.offset ?? 1
  const column = input.column ?? 1
  const maxBytes = input.maxBytes !== undefined && input.maxBytes > 0 ? input.maxBytes : MAX_BYTES
  if (!Number.isSafeInteger(column) || column < 1) throw new Error("Column must be a positive safe integer")
  const start = offset - 1
  const raw: string[] = []
  let bytes = 0
  let lines = 0
  let truncatedByBytes = false
  let lastReadColumn = 0
  let lineContinues = false
  return {
    add(text: string) {
      lines += 1
      // Count the whole input while keeping one contiguous, bounded page.
      if (lines <= start || raw.length >= limit || truncatedByBytes || lineContinues || (column > 1 && raw.length > 0)) return
      const begin = lines === offset ? column - 1 : 0
      if (begin >= Math.max(1, text.length)) {
        throw new Error(`Column ${column} is out of range for line ${offset} (${text.length} UTF-16 code units)`)
      }
      const preceding = text.charCodeAt(begin - 1)
      const first = text.charCodeAt(begin)
      if (preceding >= 0xd800 && preceding <= 0xdbff && first >= 0xdc00 && first <= 0xdfff) {
        throw new Error(`Column ${column} splits a Unicode character on line ${offset}`)
      }
      let end = Math.min(text.length, begin + MAX_LINE_LENGTH)
      // The code-unit budget must end between complete Unicode code points.
      const last = text.charCodeAt(end - 1)
      const next = text.charCodeAt(end)
      if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
      const line = text.slice(begin, end)
      const size = Buffer.byteLength(line, "utf8") + (raw.length > 0 ? 1 : 0)
      if (bytes + size > maxBytes) {
        truncatedByBytes = true
        return
      }

      raw.push(line)
      bytes += size
      lastReadColumn = end
      lineContinues = end < text.length
    },
    finish(): TextFilePage {
      if (lines < offset && !(lines === 0 && offset === 1)) {
        throw new Error(`Offset ${offset} is out of range for this file (${lines} lines)`)
      }
      if (lines === 0 && column > 1) throw new Error(`Column ${column} is out of range for an empty file`)
      const lastReadLine = offset + raw.length - 1
      return {
        raw,
        numbered: raw.map((line, index) => `${index + offset}: ${line}`),
        offset,
        column,
        lines: raw.length,
        totalLines: lines,
        lastReadLine,
        lastReadColumn,
        nextOffset: lineContinues ? lastReadLine : lastReadLine + 1,
        nextColumn: lineContinues ? lastReadColumn + 1 : 1,
        lineContinues,
        truncated: lineContinues || lastReadLine < lines,
        truncatedByBytes,
        maxBytes,
      }
    },
  }
}

export async function readTextFilePage(
  filepath: string,
  input: TextFilePageInput,
): Promise<TextFilePage> {
  const page = textFilePageCollector(input)
  const source = createReadStream(filepath)
  const decode = createTextFileDecoder(filepath)
  async function* decodedChunks() {
    for await (const bytes of source) yield decode(bytes, true)
    yield decode()
  }
  const stream = Readable.from(decodedChunks())
  const reader = createInterface({
    input: stream,
    // CR LF means Carriage Return + Line Feed. Treat the pair as one line ending.
    crlfDelay: Infinity,
  })
  try {
    // readline's async iterator does not forward every input-stream error.
    await new Promise<void>((resolve, reject) => {
      reader.on("line", (text) => {
        try {
          page.add(text)
        } catch (cause) {
          reject(cause)
        }
      })
      reader.once("close", resolve)
      reader.once("error", reject)
      stream.once("error", reject)
    })
  } finally {
    reader.close()
    stream.destroy()
    source.destroy()
    await Promise.allSettled([finished(stream, { cleanup: true }), finished(source, { cleanup: true })])
  }
  return page.finish()
}

export function readTextFilePageContent(
  content: string | Uint8Array,
  input: TextFilePageInput,
  filepath?: string,
  mime?: string,
): TextFilePage {
  const page = textFilePageCollector(input)
  if (typeof content === "string") assertTextFileBytes(Buffer.from(content, "utf8"), filepath)
  const text = typeof content === "string" ? content : createTextFileDecoder(filepath, { mime })(content)
  const lines = text.length === 0 ? [] : text.split(/\r\n|[\r\n]/)
  if (/[\r\n]$/.test(text)) lines.pop()
  for (const line of lines) page.add(line)
  return page.finish()
}

export function renderTextFilePage(page: TextFilePage) {
  let output = page.numbered.join("\n")
  if (page.lineContinues) {
    output += `\n\n(Showing text through line ${page.lastReadLine}, column ${page.lastReadColumn} of ${page.totalLines} lines. Use offset=${page.nextOffset}, column=${page.nextColumn} to continue.)`
  } else if (page.column > 1) {
    const end = page.truncated
      ? `Use offset=${page.nextOffset} to continue.`
      : `End of file - total ${page.totalLines} lines`
    output += `\n\n(Showing line ${page.offset}, columns ${page.column}-${page.lastReadColumn}. ${end})`
  } else if (page.truncatedByBytes) {
    const capLabel = formatByteCapLabel(page.maxBytes ?? MAX_BYTES)
    output += `\n\n(Output capped at ${capLabel}. Showing lines ${page.offset}-${page.lastReadLine}. Use offset=${page.nextOffset} to continue.)`
  } else if (page.truncated) {
    output += `\n\n(Showing lines ${page.offset}-${page.lastReadLine} of ${page.totalLines}. Use offset=${page.nextOffset} to continue.)`
  } else {
    output += `\n\n(End of file - total ${page.totalLines} lines)`
  }
  return output
}
