import { type ArtifactReadInput } from "@opencorvus-ai/plugin/artifact-catalog"
import { ArtifactReadRangeError, type ArtifactReadResult } from "./model"

export class UTF8ChunkBudgetError extends ArtifactReadRangeError {
  override readonly name = "UTF8ChunkBudgetError"
  readonly code = "utf8_chunk_budget_too_small"

  constructor(input: { context: string; maxBytes: number; offset: number }) {
    super(
      `${input.context}: max_bytes ${input.maxBytes} cannot contain the complete UTF-8 code point at byte_offset ${input.offset}`,
    )
  }
}

class UTF8TextDecodingError extends Error {
  readonly code = "invalid_utf8_text"

  constructor(input: { context: string; offset: number }, options: ErrorOptions) {
    super(
      `${input.context}: UTF-8 decoding failed for the byte window starting at byte_offset ${input.offset}`,
      options,
    )
    this.name = "UTF8TextDecodingError"
  }
}

export function decodeUTF8Window(input: { bytes: Uint8Array; offset: number; maxBytes: number; context: string }): {
  text: string
  byteEnd: number
} {
  const end = Math.min(input.bytes.byteLength, input.maxBytes)
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(input.bytes.subarray(0, end), {
      stream: end < input.bytes.byteLength,
    })
  } catch (cause) {
    throw new UTF8TextDecodingError(input, { cause })
  }
  const byteEnd = input.offset + new TextEncoder().encode(text).byteLength
  if (byteEnd === input.offset && input.bytes.byteLength > 0) {
    throw new UTF8ChunkBudgetError({ context: input.context, maxBytes: input.maxBytes, offset: input.offset })
  }
  return { text, byteEnd }
}

export function utf8Chunk(input: { bytes: Uint8Array; offset: number; maxBytes: number; context: string }): {
  text: string
  byteEnd: number
} {
  if (input.offset > input.bytes.byteLength) {
    throw new ArtifactReadRangeError(`${input.context}: byte_offset ${input.offset} exceeds ${input.bytes.byteLength}`)
  }
  if (input.offset === input.bytes.byteLength) {
    return { text: "", byteEnd: input.offset }
  }
  if (input.offset > 0) {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    try {
      decoder.decode(input.bytes.subarray(0, input.offset), { stream: true })
    } catch (cause) {
      throw new UTF8TextDecodingError({ context: input.context, offset: 0 }, { cause })
    }
    try {
      decoder.decode()
    } catch (cause) {
      throw new ArtifactReadRangeError(`${input.context}: byte_offset ${input.offset} is not a UTF-8 boundary`, { cause })
    }
  }
  return decodeUTF8Window({ ...input, bytes: input.bytes.subarray(input.offset) })
}

export function textReadResult(input: {
  locator: ArtifactReadInput["locator"]
  bytes: Uint8Array
  totalBytes?: number
  sha256: string
  mediaType: string
  byteOffset: number
  maxBytes: number
  context: string
}): ArtifactReadResult {
  const totalBytes = input.totalBytes ?? input.bytes.byteLength
  if (input.totalBytes !== undefined && input.bytes.length && (input.bytes[0]! & 0xc0) === 0x80) {
    throw new ArtifactReadRangeError(`${input.context}: byte_offset ${input.byteOffset} is not a UTF-8 boundary`)
  }
  const page = (input.totalBytes === undefined ? utf8Chunk : decodeUTF8Window)({
    bytes: input.bytes,
    offset: input.byteOffset,
    maxBytes: input.maxBytes,
    context: input.context,
  })
  const complete = page.byteEnd === totalBytes
  return {
    chunk: {
      locator: input.locator,
      media_type: input.mediaType,
      byte_start: input.byteOffset,
      byte_end: page.byteEnd,
      next_offset: complete ? null : page.byteEnd,
      total_bytes: totalBytes,
      complete,
      sha256: input.sha256,
      text: page.text,
      attachment: false,
    },
  }
}
