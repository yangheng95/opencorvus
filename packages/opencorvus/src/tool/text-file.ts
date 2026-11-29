import { createReadStream } from "node:fs"
import * as fs from "node:fs/promises"
import path from "node:path"
import { createInterface } from "node:readline"
import { Readable } from "node:stream"
import { finished } from "node:stream/promises"
import { TextDecodingError } from "@opencorvus-ai/util/text-decoding"

export const DEFAULT_TEXT_FILE_LIMIT = 2000
const MAX_LINE_LENGTH = 2000
const MAX_BYTES = 50 * 1024
const MAX_BYTES_LABEL = `${MAX_BYTES / 1024} KB`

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
}

type TextFilePageInput = { offset?: number; limit?: number; column?: number }

function textFileDecoder() {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  return (bytes?: Uint8Array, stream = false) => {
    try {
      return decoder.decode(bytes, { stream })
    } catch (cause) {
      throw new TextDecodingError(decoder.encoding, cause)
    }
  }
}

function textFilePageCollector(input: TextFilePageInput) {
  const limit = input.limit ?? DEFAULT_TEXT_FILE_LIMIT
  const offset = input.offset ?? 1
  const column = input.column ?? 1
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
      if (bytes + size > MAX_BYTES) {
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
  const decode = textFileDecoder()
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
): TextFilePage {
  const page = textFilePageCollector(input)
  const text = typeof content === "string" ? content : textFileDecoder()(content)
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
    output += `\n\n(Output capped at ${MAX_BYTES_LABEL}. Showing lines ${page.offset}-${page.lastReadLine}. Use offset=${page.nextOffset} to continue.)`
  } else if (page.truncated) {
    output += `\n\n(Showing lines ${page.offset}-${page.lastReadLine} of ${page.totalLines}. Use offset=${page.nextOffset} to continue.)`
  } else {
    output += `\n\n(End of file - total ${page.totalLines} lines)`
  }
  return output
}

export async function isBinaryFile(filepath: string, fileSize: number): Promise<boolean> {
  const ext = path.extname(filepath).toLowerCase()
  switch (ext) {
    case ".zip":
    case ".tar":
    case ".gz":
    case ".exe":
    case ".dll":
    case ".so":
    case ".class":
    case ".jar":
    case ".war":
    case ".7z":
    case ".doc":
    case ".docx":
    case ".xls":
    case ".xlsx":
    case ".ppt":
    case ".pptx":
    case ".odt":
    case ".ods":
    case ".odp":
    case ".bin":
    case ".dat":
    case ".obj":
    case ".o":
    case ".a":
    case ".lib":
    case ".wasm":
    case ".pyc":
    case ".pyo":
      return true
    default:
      break
  }

  if (fileSize === 0) return false

  const handle = await fs.open(filepath, "r")
  try {
    const sampleSize = Math.min(4096, fileSize)
    const bytes = Buffer.alloc(sampleSize)
    const result = await handle.read(bytes, 0, sampleSize, 0)
    if (result.bytesRead === 0) return false

    let nonPrintableCount = 0
    for (let index = 0; index < result.bytesRead; index++) {
      if (bytes[index] === 0) return true
      if (bytes[index] < 9 || (bytes[index] > 13 && bytes[index] < 32)) {
        nonPrintableCount++
      }
    }
    return nonPrintableCount / result.bytesRead > 0.3
  } finally {
    await handle.close()
  }
}

export function isBinaryBytes(filepath: string, bytes: Uint8Array): boolean {
  const ext = path.extname(filepath).toLowerCase()
  if ([".zip", ".tar", ".gz", ".exe", ".dll", ".so", ".class", ".jar", ".war", ".7z", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".bin", ".dat", ".obj", ".o", ".a", ".lib", ".wasm", ".pyc", ".pyo"].includes(ext)) return true
  const sample = bytes.subarray(0, Math.min(4096, bytes.byteLength))
  if (sample.byteLength === 0) return false
  let nonPrintable = 0
  for (const value of sample) {
    if (value === 0) return true
    if (value < 9 || (value > 13 && value < 32)) nonPrintable++
  }
  return nonPrintable / sample.byteLength > 0.3
}
