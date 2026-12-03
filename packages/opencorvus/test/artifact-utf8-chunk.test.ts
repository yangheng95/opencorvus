import { expect, test } from "bun:test"
import { utf8Chunk } from "../src/artifact-catalog"

const encoder = new TextEncoder()
const context = "UTF-8 resource contract"

function read(bytes: Uint8Array, offset: number, maxBytes: number) {
  return utf8Chunk({ bytes, offset, maxBytes, context })
}

function failure(bytes: Uint8Array, offset: number, maxBytes: number): unknown {
  try {
    return read(bytes, offset, maxBytes)
  } catch (error) {
    return error
  }
}

test.each([
  { text: "A", bytes: 1 },
  { text: "é", bytes: 2 },
  { text: "中", bytes: 3 },
  { text: "🙂", bytes: 4 },
])("reads a complete $bytes-byte code point in its exact budget", ({ text, bytes }) => {
  expect(read(encoder.encode(text), 0, bytes)).toEqual({ text, byteEnd: bytes })
})

test("reconstructs BOM, Unicode and CRLF through precise short UTF-8 windows", () => {
  const bytes = encoder.encode("\uFEFF中🙂\r\n")
  const chunks: string[] = []
  let offset = 0
  for (const expected of [
    { text: "\uFEFF", byteEnd: 3 },
    { text: "中", byteEnd: 6 },
    { text: "🙂\r", byteEnd: 11 },
    { text: "\n", byteEnd: 12 },
  ]) {
    const chunk = read(bytes, offset, 5)
    expect(chunk).toEqual(expected)
    chunks.push(chunk.text)
    offset = chunk.byteEnd
  }
  expect(encoder.encode(chunks.join(""))).toEqual(bytes)
  expect(read(bytes, offset, 5)).toEqual({ text: "", byteEnd: 12 })
  expect(read(new Uint8Array(), 0, 5)).toEqual({ text: "", byteEnd: 0 })
})

test.each([1, 2, 3])("returns the precise budget error for a four-byte character with budget %s", (maxBytes) => {
  expect(failure(encoder.encode("🙂"), 0, maxBytes)).toMatchObject({
    name: "UTF8ChunkBudgetError",
    code: "utf8_chunk_budget_too_small",
    message: `${context}: max_bytes ${maxBytes} cannot contain the complete UTF-8 code point at byte_offset 0`,
  })
})

test.each([
  { name: "invalid leading byte", bytes: [0xff] },
  { name: "invalid byte after a valid prefix", bytes: [0x61, 0xff, 0x62] },
  { name: "invalid continuation", bytes: [0xf0, 0x28, 0x8c, 0xbc] },
  { name: "overlong sequence", bytes: [0xc0, 0xaf] },
  { name: "surrogate code point", bytes: [0xed, 0xa0, 0x80] },
  { name: "code point above Unicode", bytes: [0xf4, 0x90, 0x80, 0x80] },
  { name: "truncated two-byte EOF", bytes: [0xc2] },
  { name: "truncated three-byte EOF", bytes: [0xe2, 0x82] },
  { name: "truncated four-byte EOF", bytes: [0xf0, 0x9f] },
])("returns the UTF-8 decoding contract for $name", ({ bytes }) => {
  expect(failure(Uint8Array.from(bytes), 0, 64)).toMatchObject({
    name: "UTF8TextDecodingError",
    code: "invalid_utf8_text",
    cause: expect.any(TypeError),
  })
})

test("reports the actual UTF-16LE note as an explicit UTF-8 decoding error", () => {
  const bytes = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from("# 合成归档核验说明\r\n\r\n原件保留，不重编码。仓库北/仓库南只是合成验收数据。\r\n", "utf16le"),
  ])
  expect(bytes.byteLength).toBe(86)
  expect(failure(bytes, 0, 6144)).toMatchObject({
    name: "UTF8TextDecodingError",
    code: "invalid_utf8_text",
    cause: expect.any(TypeError),
  })
})

test("reads a valid requested window before reporting malformed bytes in its continuation", () => {
  const bytes = Uint8Array.of(0x61, 0xff, 0x62)
  expect(read(bytes, 0, 1)).toEqual({ text: "a", byteEnd: 1 })
  expect(failure(bytes, 1, 2)).toMatchObject({
    name: "UTF8TextDecodingError",
    code: "invalid_utf8_text",
    cause: expect.any(TypeError),
  })
  expect(failure(bytes, 2, 1)).toMatchObject({
    name: "UTF8TextDecodingError",
    code: "invalid_utf8_text",
    cause: expect.any(TypeError),
  })
})

test("preserves exact boundary and range errors for valid UTF-8", () => {
  expect(failure(encoder.encode("中🙂"), 1, 64)).toMatchObject({
    name: "Error",
    message: `${context}: byte_offset 1 is not a UTF-8 boundary`,
    cause: expect.any(TypeError),
  })
  expect(failure(encoder.encode("中🙂"), 8, 64)).toMatchObject({
    name: "Error",
    message: `${context}: byte_offset 8 exceeds 7`,
  })
})
