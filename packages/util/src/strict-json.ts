const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true })

export const JSON_MEDIA_TYPE_PATTERN = /^application\/(?:[a-z0-9.+-]+\+)?json$/i

export function isJsonMediaType(contentType: string | null | undefined): boolean {
  const mediaType = contentType?.split(";", 1)[0]?.trim() ?? ""
  return JSON_MEDIA_TYPE_PATTERN.test(mediaType)
}

/**
 * Scan strict JSON text (RFC 8259) and return the dotted path of the first
 * duplicate key within any JSON object, or `undefined` if all object keys are unique.
 */
export function findDuplicateJsonObjectKey(rawText: string): string | undefined {
  let index = 0
  const length = rawText.length

  const skipWhitespace = () => {
    while (index < length) {
      const ch = rawText.charCodeAt(index)
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) index += 1
      else break
    }
  }

  const readString = (): string | undefined => {
    if (rawText.charCodeAt(index) !== 0x22) return undefined
    const start = index
    index += 1
    while (index < length) {
      const ch = rawText.charCodeAt(index)
      if (ch === 0x5c) {
        index += 2
        continue
      }
      if (ch === 0x22) {
        index += 1
        try {
          return JSON.parse(rawText.slice(start, index)) as string
        } catch {
          return undefined
        }
      }
      index += 1
    }
    return undefined
  }

  const skipPrimitive = (): boolean => {
    const start = index
    while (index < length) {
      const ch = rawText.charCodeAt(index)
      if (
        ch === 0x20 ||
        ch === 0x09 ||
        ch === 0x0a ||
        ch === 0x0d ||
        ch === 0x2c ||
        ch === 0x5d ||
        ch === 0x7d
      ) {
        break
      }
      index += 1
    }
    return index > start
  }

  const walkValue = (path: readonly string[]): string | undefined => {
    skipWhitespace()
    if (index >= length) return undefined
    const ch = rawText.charCodeAt(index)
    if (ch === 0x7b) {
      index += 1
      const keys = new Set<string>()
      skipWhitespace()
      if (rawText.charCodeAt(index) === 0x7d) {
        index += 1
        return undefined
      }
      while (index < length) {
        skipWhitespace()
        const key = readString()
        if (key === undefined) return undefined
        if (keys.has(key)) return [...path, key].join(".")
        keys.add(key)
        skipWhitespace()
        if (rawText.charCodeAt(index) !== 0x3a) return undefined
        index += 1
        const nested = walkValue([...path, key])
        if (nested !== undefined) return nested
        skipWhitespace()
        const next = rawText.charCodeAt(index)
        if (next === 0x2c) {
          index += 1
          continue
        }
        if (next === 0x7d) {
          index += 1
          return undefined
        }
        return undefined
      }
      return undefined
    }
    if (ch === 0x5b) {
      index += 1
      skipWhitespace()
      if (rawText.charCodeAt(index) === 0x5d) {
        index += 1
        return undefined
      }
      while (index < length) {
        const nested = walkValue(path)
        if (nested !== undefined) return nested
        skipWhitespace()
        const next = rawText.charCodeAt(index)
        if (next === 0x2c) {
          index += 1
          continue
        }
        if (next === 0x5d) {
          index += 1
          return undefined
        }
        return undefined
      }
      return undefined
    }
    if (ch === 0x22) {
      readString()
      return undefined
    }
    skipPrimitive()
    return undefined
  }

  return walkValue([])
}

export type StrictJsonRequestResult =
  | { ok: true; value: unknown }
  | { ok: false; code: "invalid_content_type" | "invalid_utf8" | "duplicate_key" | "invalid_json"; message: string; key?: string }

export async function readStrictJsonRequest(req: Request): Promise<StrictJsonRequestResult> {
  let bytes: ArrayBuffer
  let text: string
  try {
    bytes = await req.arrayBuffer()
    text = fatalUtf8Decoder.decode(bytes)
  } catch {
    return { ok: false, code: "invalid_utf8", message: "Request body must be valid UTF-8 JSON" }
  }
  if (bytes.byteLength === 0) {
    return { ok: false, code: "invalid_json", message: "Malformed JSON in request body" }
  }
  if (!isJsonMediaType(req.headers.get("content-type"))) {
    return { ok: false, code: "invalid_content_type", message: "Request body must use Content-Type: application/json" }
  }
  const duplicateKey = findDuplicateJsonObjectKey(text)
  if (duplicateKey !== undefined) {
    return {
      ok: false,
      code: "duplicate_key",
      key: duplicateKey,
      message: `Duplicate JSON object key at "${duplicateKey}"`,
    }
  }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, code: "invalid_json", message: "Malformed JSON in request body" }
  }
}
