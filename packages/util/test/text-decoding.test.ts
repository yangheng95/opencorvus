import { describe, expect, test } from "bun:test"
import { createTextDecoder, decodeText, decodeUtf8Text, detectTextBOM, TextDecodingError } from "../src/text-decoding"

describe("original text decoding", () => {
  const text = "原文核对788\r\n中文与😀应完整显示。\r\n"

  test("UTF-8 preserves Chinese, emoji and line endings", () => {
    expect(decodeText(new TextEncoder().encode(text))).toBe(text)
  })

  test("UTF-8 BOM identifies the start of the document", () => {
    expect(decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)]))).toBe(text)
  })

  test.each(["utf-16le", "utf-16be"] as const)("%s BOM selects byte order", (encoding) => {
    const content = Buffer.from(text, "utf16le")
    const bytes =
      encoding === "utf-16le"
        ? Buffer.concat([Buffer.from([0xff, 0xfe]), content])
        : Buffer.concat([Buffer.from([0xfe, 0xff]), content.swap16()])
    expect(decodeText(bytes)).toBe(text)
  })

  test("empty bytes decode to an empty document", () => {
    expect(decodeText(new Uint8Array())).toBe("")
  })

  test.each([
    { encoding: "utf-8", bytes: [0xd6, 0xd0, 0xce, 0xc4] },
    { encoding: "utf-8", bytes: [0xe4, 0xb8] },
    { encoding: "utf-16le", bytes: [0xff, 0xfe, 0x41] },
    { encoding: "utf-16be", bytes: [0xfe, 0xff, 0xd8, 0x00] },
  ])("malformed $encoding returns the explicit decoding error", ({ encoding, bytes }) => {
    let error: unknown
    try {
      decodeText(Uint8Array.from(bytes))
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(TextDecodingError)
    expect(error).toMatchObject({ code: "INVALID_TEXT_ENCODING", encoding })
  })

  test.each([
    { mime: 'Text/Plain; title="semi;colon"; CHARSET="windows-1252"', bytes: [0x43, 0x61, 0x66, 0xe9, 0x20, 0x80], expected: "Café €" },
    { mime: "text/plain; charset=ISO-8859-1", bytes: [0x80, 0xe9], expected: "€é" },
    { mime: "application/schema+json; charset=gb18030", bytes: [0xd6, 0xd0, 0xce, 0xc4], expected: "中文" },
    { mime: "text/plain; charset=utf-16be", bytes: [0x4e, 0x2d, 0x65, 0x87], expected: "中文" },
    { mime: "text/plain; charset=utf-16le", bytes: [0x2d, 0x4e, 0x87, 0x65], expected: "中文" },
  ])("decodes the declared charset in $mime", ({ mime, bytes, expected }) => {
    expect(decodeText(Uint8Array.from(bytes), mime)).toBe(expected)
  })

  test.each([
    [0xef, 0xbb, 0xbf, 0x41],
    [0xff, 0xfe, 0x41, 0x00],
    [0xfe, 0xff, 0x00, 0x41],
  ])("uses the original BOM before a conflicting charset: %j", (...bytes) => {
    expect(decodeText(Uint8Array.from(bytes), "text/plain; charset=windows-1252")).toBe("A")
  })

  test.each(["x-owned-unsupported", "replacement", ""])("returns the explicit error for charset %j", (encoding) => {
    let error: unknown
    try {
      decodeText(new TextEncoder().encode("Plain source"), `text/plain; charset="${encoding}"`)
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(TextDecodingError)
    expect(error).toMatchObject({ code: "INVALID_TEXT_ENCODING", encoding })
  })

  test("decodes complete GB18030 characters at each budget boundary", () => {
    const bytes = Uint8Array.from([0x41, 0xd6, 0xd0, 0xce, 0xc4])
    expect([1, 2, 3, 4, 5].map((maxBytes) => decodeText(bytes, "text/plain; charset=gb18030", { maxBytes })))
      .toEqual(["A", "A", "A中", "A中", "A中文"])
  })

  test("retains complete UTF-16 surrogate pairs in a bounded document", () => {
    const bytes = Buffer.from("A😀Z", "utf16le")
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((maxBytes) => decodeText(bytes, "text/plain; charset=utf-16le", { maxBytes })))
      .toEqual(["", "A", "A", "A", "A", "A😀", "A😀", "A😀Z"])
  })
})

describe("UTF-8 mutation source decoding", () => {
  test("retains the full original BOM, literal replacement character, emoji and line endings", () => {
    const text = "\ufeffA�😀\r\n中文\r尾\n\0"
    expect(decodeUtf8Text(new TextEncoder().encode(text))).toBe(text)
    expect(decodeUtf8Text(new Uint8Array())).toBe("")
  })

  for (const bytes of [[0xff, 0xfe, 0x41, 0], [0xfe, 0xff, 0, 0x41], [0xe4, 0xb8], [0xed, 0xa0, 0x80]]) {
    test(`returns the explicit UTF-8 error for original bytes ${bytes.join(",")}`, () => {
      let failure: unknown
      try { decodeUtf8Text(Uint8Array.from(bytes)) } catch (error) { failure = error }
      expect(failure).toBeInstanceOf(TextDecodingError)
      expect(failure).toMatchObject({ code: "INVALID_TEXT_ENCODING", encoding: "utf-8" })
    })
  }
})

describe("shared original encoding facts and incremental decoder", () => {
  for (const encoding of ["utf-8", "utf-16le", "utf-16be"] as const) {
    test(`${encoding} has an exact original BOM fact and retains complete streamed characters`, () => {
      const text = "\ufeff原�😀\r\nAĀ"
      const le = Buffer.from(text, "utf16le")
      const bytes = encoding === "utf-8" ? Buffer.from(text) : encoding === "utf-16le" ? le : le.swap16()
      const bom = detectTextBOM(bytes)
      expect(bom?.encoding).toBe(encoding)
      expect(bom?.byteLength).toBe(encoding === "utf-8" ? 3 : 2)
      const decoder = createTextDecoder(encoding, { ignoreBOM: true })
      let result = ""
      for (const value of bytes) result += decoder.decode(Uint8Array.of(value), true)
      result += decoder.decode()
      expect(decoder.encoding).toBe(encoding)
      expect(result).toBe(text)
    })

    test(`${encoding} final flush returns the exact incomplete-source error`, () => {
      const decoder = createTextDecoder(encoding)
      const tail = Uint8Array.of(encoding === "utf-8" ? 0xe4 : 0x41)
      expect(decoder.decode(tail, true)).toBe("")
      let failure: unknown
      try { decoder.decode() } catch (error) { failure = error }
      expect(failure).toMatchObject({ name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding, cause: { name: "TypeError" } })
    })
  }

  test("the existing nonfatal replay option retains its explicit replacement result", () => {
    expect(decodeText(Uint8Array.from([0x41, 0xff]), undefined, { fatal: false, ignoreBOM: true })).toBe("A�")
  })
})


test("declared CSV charset preserves each source-byte prefix and its original separators", () => {
  const bytes = Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x2c, 0x80, 0x0d, 0x0a])
  const original = "Café,€\r\n", mime = 'Text/CSV; header=present; CHARSET="windows-1252"'
  for (let maxBytes = 0; maxBytes <= bytes.length; maxBytes++) {
    expect(decodeText(bytes, mime, { maxBytes })).toBe(original.slice(0, maxBytes))
  }
  expect(decodeText(bytes, mime)).toBe(original)
})

test("decodeText normalizes non-positive, NaN, fractional, and infinite maxBytes while preserving charset errors", () => {
  const bytes = new TextEncoder().encode("A中文B")
  expect(decodeText(bytes, "text/plain; charset=utf-8", { maxBytes: 0 })).toBe("")
  expect(decodeText(bytes, "text/plain; charset=utf-8", { maxBytes: -1 })).toBe("")
  expect(decodeText(bytes, "text/plain; charset=utf-8", { maxBytes: -100 })).toBe("")
  expect(decodeText(bytes, "text/plain; charset=utf-8", { maxBytes: Number.NaN })).toBe("")
  expect(decodeText(bytes, "text/plain; charset=utf-8", { maxBytes: 2.9 })).toBe("A")
  expect(decodeText(bytes, "text/plain; charset=utf-8", { maxBytes: 4.7 })).toBe("A中")
  expect(decodeText(bytes, "text/plain; charset=utf-8", { maxBytes: Number.POSITIVE_INFINITY })).toBe("A中文B")
  expect(() => decodeText(bytes, 'text/plain; charset="x-owned-unsupported"', { maxBytes: 0 })).toThrow(
    TextDecodingError,
  )
})
