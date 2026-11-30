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
