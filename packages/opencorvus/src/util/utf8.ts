export function splitsSurrogatePair(text: string, offset: number): boolean {
  const before = text.charCodeAt(offset - 1)
  const after = text.charCodeAt(offset)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/** Slice a nonnegative UTF-16 range, moving split surrogate pairs inside the range. */
export function sliceUtf16(text: string, start: number, end = text.length): string {
  let from = Math.max(0, Math.trunc(start))
  let to = Math.min(text.length, Math.trunc(end))
  if (splitsSurrogatePair(text, from)) from++
  if (splitsSurrogatePair(text, to)) to--
  return from >= to ? "" : text.slice(from, to)
}

/** Decode a byte-bounded prefix. A budget cut is not the input's real EOF. */
export function decodeUtf8Prefix(bytes: Uint8Array, maxBytes: number): string {
  if (Number.isNaN(maxBytes) || maxBytes <= 0) return ""
  const limit = maxBytes === Number.POSITIVE_INFINITY ? bytes.byteLength : Math.floor(maxBytes)
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, limit), {
    stream: bytes.byteLength > limit,
  })
}
