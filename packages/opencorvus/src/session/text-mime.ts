import { decodeText } from "@opencorvus-ai/util/text-decoding"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { fileURLToPath } from "node:url"
import { parseValidMimeType } from "@/storage/attachment-names"
import { assertRawBase64Payload } from "@/util/base64"
import type { FilePart } from "./message-content-parts"

export { decodeRawBase64Payload } from "@/util/base64"

/**
 * Maximum bytes to decode from a text attachment.
 * Files larger than this are truncated — a note is appended so the model
 * knows content was cut off rather than silently receiving incomplete data.
 */
export const MAX_TEXT_DECODE_BYTES = 200_000

export function decodeTextBytes(raw: Uint8Array, mime?: string): string {
  const text = decodeText(raw, mime, { maxBytes: MAX_TEXT_DECODE_BYTES, fatal: false, ignoreBOM: true })
  if (raw.byteLength > MAX_TEXT_DECODE_BYTES) {
    return `${text}\n\n[... truncated — file exceeds ${MAX_TEXT_DECODE_BYTES / 1024}KB limit ...]`
  }
  return text
}

/** Validate before admission. Only byte consumers allocate a decoded buffer. */
function parseDataUrl(dataUrl: string, context: string) {
  const header = typeof dataUrl === "string" && /^data:([^,]+);base64,/i.exec(dataUrl)
  if (!header) throw new Error(`${context}: expected data URL of form "data:<mime>;base64,<bytes>"`)
  const mime = parseValidMimeType(header[1]!)
  if (!mime) throw new Error(`${context}: invalid data URL media type`)
  const payload = dataUrl.slice(header[0].length)
  assertRawBase64Payload(payload, context)
  return {
    mime,
    payload,
    get bytes() {
      return Buffer.from(payload, "base64")
    },
  }
}

export function assertValidDataUrlBase64(dataUrl: string, context: string): void {
  parseDataUrl(dataUrl, context)
}

/**
 * Validate a `data:<mime>;base64,<payload>` URL against a separately declared
 * media type in one shared boundary so every transport enforces the exact same
 * MIME-identity and base64 rules before durable admission.
 */
export function parseDataUrlWithDeclaredMime(dataUrl: string, declaredMime: string, context: string) {
  const mime = parseValidMimeType(declaredMime)
  if (!mime) throw new Error(`Invalid attachment media type: ${declaredMime}`)
  const data = parseDataUrl(dataUrl, context)
  if (data.mime !== mime) throw new Error(`${context}: data URL media type ${data.mime} does not match ${mime}`)
  return {
    mime,
    payload: data.payload,
    get bytes() {
      return data.bytes
    },
  }
}

export function decodeDataUrlBase64(dataUrl: string, context: string): string {
  return parseDataUrl(dataUrl, context).payload
}

export function decodeDataUrlBase64Bytes(dataUrl: string, context: string): Buffer {
  return parseDataUrl(dataUrl, context).bytes
}

type PromptFile = Pick<FilePart, "type" | "mime" | "url" | "source">

export function classifyPromptFile(part: PromptFile, context: string) {
  const mime = parseValidMimeType(part.mime)
  if (!mime) throw new Error(`Invalid attachment media type: ${part.mime}`)
  if (part.source?.type === "resource") return { kind: "resource", source: part.source } as const
  if (attachmentNameFromUrl(part.url)) return { kind: "stored" } as const
  if (/^data:/i.test(part.url)) {
    const data = parseDataUrlWithDeclaredMime(part.url, mime, context)
    return { kind: "data", data } as const
  }
  if (/^file:/i.test(part.url)) {
    const url = new URL(part.url)
    return { kind: "file", url, filepath: fileURLToPath(url) } as const
  }
  throw new Error(`${context}: unsupported file source`)
}

export function promptFileRejection(parts: readonly (PromptFile | { type: "text" })[], context: string): string | undefined {
  try {
    for (const part of parts) {
      if (part.type === "file") classifyPromptFile(part, context)
    }
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
