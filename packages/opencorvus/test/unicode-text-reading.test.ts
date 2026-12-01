import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { createTextFileDecoder, readTextFilePage, readTextFilePageContent } from "@/tool/text-file"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

function encoded(text: string, endian: "LE" | "BE") {
  const bytes = Buffer.from(text, "utf16le")
  return endian === "LE" ? bytes : bytes.swap16()
}

for (const endian of ["LE", "BE"] as const) {
  test(`BOM UTF-16${endian} complete pages and incremental chunks preserve the original Unicode text`, async () => {
    await using project = await memoryProject("unicode-pages")
    const file = path.join(project.path, "原件.txt")
    for (const text of ["\ufeff", "\ufeffA Ā�😀\r\n第二行\n尾行\r", "\ufeff\r\n\r尾😀"]) {
      const bytes = encoded(text, endian)
      await fs.writeFile(file, bytes)
      const expected = readTextFilePageContent(text, {})
      expect(readTextFilePageContent(bytes, {}, file)).toEqual(expected)
      expect(await readTextFilePage(file, {})).toEqual(expected)
      for (const width of [1, 3, 7]) {
        const decode = createTextFileDecoder(file)
        let actual = ""
        for (let start = 0; start < bytes.length; start += width) actual += decode(bytes.subarray(start, start + width), true)
        actual += decode()
        expect(actual).toBe(text)
      }
      expect(await fs.readFile(file)).toEqual(bytes)
    }
  })

  test(`BOM UTF-16${endian} file stream continues the original surrogate pair at its actual column`, async () => {
    await using project = await memoryProject("unicode-stream-column")
    const file = path.join(project.path, "长行.txt")
    const text = "\ufeff" + "a".repeat(32766) + "😀tail\r\n第二行\r\n"
    const bytes = encoded(text, endian)
    await fs.writeFile(file, bytes)
    const input = { column: 32768 }
    const expected = readTextFilePageContent(text, input)
    expect(expected).toMatchObject({ raw: ["😀tail"], column: 32768, lastReadColumn: 32773, totalLines: 2, nextOffset: 2 })
    expect(readTextFilePageContent(bytes, input, file)).toEqual(expected)
    expect(await readTextFilePage(file, input)).toEqual(expected)
    expect(await fs.readFile(file)).toEqual(bytes)
  })

  test(`BOM UTF-16${endian} complete sources report actual NUL byte positions and strict final encoding errors`, async () => {
    await using project = await memoryProject("unicode-source-errors")
    const file = path.join(project.path, "原件.txt")
    const prefix = encoded("\ufefffirst\n" + "x".repeat(70000), endian)
    const nul = Buffer.concat([prefix, Buffer.from([0, 0]), encoded("尾", endian)])
    await fs.writeFile(file, nul)
    const expected = { name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason: "nul", byteOffset: prefix.length }
    let outcome: unknown
    try { readTextFilePageContent(nul, { limit: 1 }, file) } catch (error) { outcome = error }
    expect(outcome).toMatchObject(expected)
    expect(await readTextFilePage(file, { limit: 1 }).catch(error => error)).toMatchObject(expected)
    expect(await fs.readFile(file)).toEqual(nul)
    for (const tail of [Buffer.from([0x41]), encoded("\ud800", endian), encoded("\udc00", endian)]) {
      const bytes = Buffer.concat([prefix, tail])
      await fs.writeFile(file, bytes)
      const failure = { name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: `utf-16${endian.toLowerCase()}` }
      outcome = undefined
      try { readTextFilePageContent(bytes, { limit: 1 }, file) } catch (error) { outcome = error }
      expect(outcome).toMatchObject(failure)
      expect(await readTextFilePage(file, { limit: 1 }).catch(error => error)).toMatchObject(failure)
      expect(await fs.readFile(file)).toEqual(bytes)
    }
  })

  test(`BOM UTF-16${endian} text admission reports explicit extension and code-unit control contracts`, async () => {
    await using project = await memoryProject("unicode-admission")
    for (const [name, text, reason] of [
      ["original.bin", "\ufeffA😀", "extension"],
      ["controls.txt", "\ufeff" + "\x01".repeat(3) + "A".repeat(5), "control-bytes"],
    ] as const) {
      const file = path.join(project.path, name), bytes = encoded(text, endian)
      await fs.writeFile(file, bytes)
      let outcome: unknown
      try { readTextFilePageContent(bytes, {}, file) } catch (error) { outcome = error }
      expect(outcome).toMatchObject({ name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason })
      expect(await readTextFilePage(file, {}).catch(error => error)).toMatchObject({ name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason })
      expect(await fs.readFile(file)).toEqual(bytes)
    }
    const file = path.join(project.path, "threshold.txt"), text = "\ufeff" + "\x01".repeat(3) + "A".repeat(6)
    await fs.writeFile(file, encoded(text, endian))
    expect(await readTextFilePage(file, {})).toMatchObject({ raw: [text], lines: 1, totalLines: 1 })
  })
}


for (const { mime, bytes, expected } of [
  { mime: 'Text/CSV; CHARSET="windows-1252"; header=present', bytes: Buffer.concat([Buffer.from("heading\r\nCaf"), Buffer.from([0xe9, 0x20, 0x80]), Buffer.from("\r\n")]), expected: "heading\r\nCafé €\r\n" },
  { mime: "text/csv; charset=gb18030", bytes: Buffer.concat([Buffer.from("heading\r\n"), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from("\r\n")]), expected: "heading\r\n中文\r\n" },
  { mime: "text/csv; charset=utf-16be", bytes: Buffer.from("heading\r\n中文\r\n", "utf16le").swap16(), expected: "heading\r\n中文\r\n" },
]) {
  test(`declared ${mime} retains complete incremental characters and exact text pages`, () => {
    const decode = createTextFileDecoder("declared.csv", { mime })
    let text = ""
    for (const byte of bytes) text += decode(Uint8Array.of(byte), true)
    text += decode()
    expect(text).toBe(expected)
    expect(readTextFilePageContent(bytes, { offset: 2, limit: 1 }, "declared.csv", mime)).toMatchObject({
      raw: [expected.split("\r\n")[1]], offset: 2, lines: 1, totalLines: 2, lastReadLine: 2,
    })
  })
}

test("declared source decoding preserves original BOM precedence and exact encoded NUL offsets", () => {
  const bomText = "\ufeffA�😀\r\n中文\r\n"
  const bytes = Buffer.from(bomText, "utf16le")
  expect(readTextFilePageContent(bytes, {}, "bom.csv", "text/csv; charset=x-owned-unsupported").raw).toEqual(["\ufeffA�😀", "中文"])
  const prefix = Buffer.from("first\r\n" + "x".repeat(70000), "utf16le")
  const nul = Buffer.concat([prefix, Buffer.from([0, 0]), Buffer.from("尾", "utf16le")])
  let failure: unknown
  try { readTextFilePageContent(nul, { limit: 1 }, "original.csv", "text/csv; charset=utf-16le") } catch (error) { failure = error }
  expect(failure).toMatchObject({ name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason: "nul", byteOffset: prefix.length })
})

test("declared charset errors validate the complete original beyond the requested page", () => {
  const prefix = Buffer.concat([Buffer.from("first\r\n"), Buffer.from([0xd6, 0xd0]), Buffer.from("x".repeat(70000))])
  for (const [bytes, mime, encoding] of [
    [Buffer.from("plain"), "text/csv; charset=x-owned-unsupported", "x-owned-unsupported"],
    [Buffer.concat([prefix, Buffer.from([0x81])]), "text/csv; charset=gb18030", "gb18030"],
  ] as const) {
    let failure: unknown
    try { readTextFilePageContent(bytes, { limit: 1 }, "declared.csv", mime) } catch (error) { failure = error }
    expect(failure).toMatchObject({ name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding })
  }
})

test("declared single-byte source pages continue at the actual decoded column", () => {
  const prefix = "x".repeat(1999), mime = "text/csv; charset=windows-1252"
  const bytes = Buffer.concat([Buffer.from(prefix), Buffer.from([0xe9, 0x80]), Buffer.from("tail")])
  const first = readTextFilePageContent(bytes, {}, "long.csv", mime)
  expect(first).toMatchObject({ raw: [prefix + "é"], nextOffset: 1, nextColumn: 2001, lineContinues: true })
  const next = readTextFilePageContent(bytes, { offset: first.nextOffset, column: first.nextColumn }, "long.csv", mime)
  expect(next).toMatchObject({ raw: ["€tail"], lastReadColumn: 2005, totalLines: 1, lineContinues: false })
})
