import { parse } from "content-type"

export class TextDecodingError extends Error {
  readonly code = "INVALID_TEXT_ENCODING"

  constructor(
    readonly encoding: string,
    cause: unknown,
  ) {
    super(`Invalid ${encoding} text`, { cause })
    this.name = "TextDecodingError"
  }
}

/** Decode original text using its BOM, declared charset, or the UTF-8 default. */
export function decodeText(
  bytes: Uint8Array,
  mime?: string,
  options: { maxBytes?: number; fatal?: boolean; ignoreBOM?: boolean } = {},
): string {
  return decodeBytes(bytes, textEncoding(bytes, mime), options)
}

/** Select the original BOM, declared charset, or UTF-8 without guessing. */
export function textEncoding(bytes: Uint8Array, mime?: string): string {
  return detectTextBOM(bytes)?.encoding ?? (mime ? parse(mime).parameters.charset : undefined) ?? "utf-8"
}

/** Complete textual HTTP metadata without changing the published media declaration or bytes. */
export function textContentType(bytes: Uint8Array, mime: string): string {
  const declared = parse(mime)
  if (!declared.type.startsWith("text/") || declared.parameters.charset !== undefined) return mime
  return `${mime}; charset=${textEncoding(bytes, mime)}`
}

/** Identify only an explicit Unicode byte-order mark in the original prefix. */
export function detectTextBOM(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: "utf-16le", byteLength: 2 } as const
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: "utf-16be", byteLength: 2 } as const
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { encoding: "utf-8", byteLength: 3 } as const
}

/** Verify a JS string contains no unpaired UTF-16 surrogates before UTF-8 persistence. */
export function isWellFormedUnicode(value: string): boolean {
  return value.isWellFormed()
}

export function assertWellFormedUnicode(value: string, context = "text"): string {
  if (!value.isWellFormed()) {
    throw new TextDecodingError("utf-8", new RangeError(`${context} contains an unpaired UTF-16 surrogate`))
  }
  return value
}

/** Read a UTF-8 mutation source exactly, retaining its BOM and rejecting lossy decoding. */
export function decodeUtf8Text(bytes: Uint8Array): string {
  return decodeBytes(bytes, "utf-8", { ignoreBOM: true })
}

function decodeBytes(
  bytes: Uint8Array,
  encoding: string,
  options: { maxBytes?: number; fatal?: boolean; ignoreBOM?: boolean },
): string {
  const decoder = createTextDecoder(encoding, options)
  const rawMax = options.maxBytes ?? bytes.byteLength
  if (Number.isNaN(rawMax) || rawMax <= 0) return ""
  const maxBytes = rawMax === Number.POSITIVE_INFINITY ? bytes.byteLength : Math.floor(rawMax)
  return decoder.decode(bytes.subarray(0, maxBytes), bytes.byteLength > maxBytes)
}

/** One native decoder and error contract for complete or incremental source reads. */
export function createTextDecoder(
  encoding: string,
  options: { fatal?: boolean; ignoreBOM?: boolean } = {},
) {
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(encoding, { fatal: options.fatal ?? true, ignoreBOM: options.ignoreBOM ?? false })
  } catch (cause) {
    throw new TextDecodingError(encoding, cause)
  }
  return {
    encoding: decoder.encoding,
    decode(bytes?: Uint8Array, stream = false) {
      try {
        return decoder.decode(bytes, { stream })
      } catch (cause) {
        throw new TextDecodingError(decoder.encoding, cause)
      }
    },
  }
}
