import { decodeText } from "@opencorvus-ai/util/text-decoding"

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

/**
 * Strictly extract the raw base64 payload from a `data:<mime>;base64,<bytes>`
 * URL. Throws when the input is anything other than a base64 data URL — the
 * caller is forwarding bytes to a strict downstream that rejects empty or
 * garbled buffers (e.g. `Buffer.from(undefined, "base64")` returns an empty
 * buffer that AttachmentStore.write would happily persist as "the user's
 * reference image"). Rule 7 — no silent fallback for binary attachments.
 *
 * Accepts `data:image/png;base64,<bytes>` and the percent-encoded variant
 * with optional padding; rejects URL-encoded payloads, http(s):// URLs, and
 * server-relative `/attachment/...` URLs (those are stored attachments and
 * should NEVER reach this helper — call AttachmentStore lookup instead).
 */
const DATA_URL_BASE64_PATTERN = /^data:[^;,]+(?:;[^;,]+)*;base64,/i

function extractDataUrlBase64Payload(dataUrl: string, context: string): string {
  if (typeof dataUrl !== "string" || !DATA_URL_BASE64_PATTERN.test(dataUrl)) {
    const preview = typeof dataUrl === "string" && dataUrl.length > 60 ? `${dataUrl.slice(0, 60)}…` : String(dataUrl)
    throw new Error(
      `${context}: expected data URL of form "data:<mime>;base64,<bytes>", got ${JSON.stringify(preview)}`,
    )
  }
  return dataUrl.slice(dataUrl.indexOf(",") + 1)
}

/** Zero-allocation strict validation for `data:<mime>;base64,<bytes>` URLs. */
export function assertValidDataUrlBase64(dataUrl: string, context: string): void {
  assertRawBase64Payload(extractDataUrlBase64Payload(dataUrl, context), context)
}

export function decodeDataUrlBase64(dataUrl: string, context: string): string {
  const payload = extractDataUrlBase64Payload(dataUrl, context)
  assertRawBase64Payload(payload, context)
  return payload
}

export function decodeDataUrlBase64Bytes(dataUrl: string, context: string): Buffer {
  return decodeRawBase64Payload(extractDataUrlBase64Payload(dataUrl, context), context)
}

import { assertRawBase64Payload, decodeRawBase64Payload } from "@/util/base64"
export { assertRawBase64Payload, decodeRawBase64Payload } from "@/util/base64"
