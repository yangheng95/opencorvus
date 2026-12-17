import { afterAll, expect, test } from "bun:test"
import Ajv from "ajv"
import { asSchema } from "ai"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../src/project/instance"
import type { Provider } from "../src/provider/provider"
import { Skill } from "../src/skill/skill"
import { MissionSkillCatalog } from "../src/mission-skill/catalog"
import { prepareProviderTool } from "../src/tool/provider-tool"
import { SkillTool, MissionSkillTool } from "../src/tool/skill"
import { Tool } from "../src/tool/tool"
import { ReadTool } from "../src/tool/read"
import { Session } from "../src/session"
import { resolveSessionExecutionAuthority } from "../src/engine/task-session-lineage"
import { readTextFilePage, readTextFilePageContent, renderTextFilePage } from "../src/tool/text-file"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

const encodingError = {
  name: "TextDecodingError",
  code: "INVALID_TEXT_ENCODING",
  encoding: "utf-8",
  message: "Invalid utf-8 text",
  cause: { name: "TypeError" },
}

test.each([0, 4095, 4096, 4383, 7240, 65_535, 65_536, 100_007])(
  "an actual NUL at byte %s returns the binary contract from complete bytes and the actual file stream",
  async (byteOffset) => {
    await using project = await memoryProject()
    const file = path.join(project.path, "nul.txt")
    const bytes = Buffer.concat([Buffer.from("x".repeat(byteOffset)), Buffer.from([0]), Buffer.from("\nlast\n")])
    await fs.writeFile(file, bytes)
    const expected = { name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason: "nul", byteOffset,
      message: `Cannot read binary file: ${file} (NUL byte at offset ${byteOffset})` }
    let error: unknown
    try { readTextFilePageContent(bytes, { offset: 2, limit: 1 }, file) } catch (cause) { error = cause }
    expect(error).toMatchObject(expected)
    expect(await readTextFilePage(file, { offset: 2, limit: 1 }).catch(error => error)).toMatchObject(expected)
    expect(await fs.readFile(file)).toEqual(bytes)
  },
)

test("NUL after an earlier requested page returns its actual byte offset", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "later-nul.txt")
  const bytes = Buffer.from("first\n" + "x".repeat(100_000) + "\0", "utf8")
  await fs.writeFile(file, bytes)
  let error: unknown
  try { readTextFilePageContent(bytes, { limit: 1 }, file) } catch (cause) { error = cause }
  const expected = { name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason: "nul", byteOffset: 100_006 }
  expect(error).toMatchObject(expected)
  expect(await readTextFilePage(file, { limit: 1 }).catch(error => error)).toMatchObject(expected)
  expect(() => readTextFilePageContent("first\n\0", { limit: 1 })).toThrow("NUL byte at offset 6")
})

test("literal escapes, numeric zero, null and NUL words retain their original text", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "literal-zero.txt")
  const text = '\ufeff状态\\0待复核\\u0000\r\n{"value":0,"empty":null,"word":"NUL"}\r\n末行🙂\r\n'
  await fs.writeFile(file, text)
  for (const page of [readTextFilePageContent(text, {}, file), readTextFilePageContent(Buffer.from(text), {}, file), await readTextFilePage(file, {})]) {
    expect(page).toMatchObject({ raw: ['\ufeff状态\\0待复核\\u0000', '{"value":0,"empty":null,"word":"NUL"}', '末行🙂'], lines: 3, totalLines: 3, truncated: false })
  }
})

test.each([
  ["empty.bin", Buffer.alloc(0), "extension"],
  ["program.WASM", Buffer.from("readable-looking"), "extension"],
  ["controls.txt", Buffer.from([1, 2, 3, 65]), "control-bytes"],
  ["sample-controls.txt", Buffer.concat([Buffer.alloc(1230, 1), Buffer.alloc(4096 - 1230, 65)]), "control-bytes"],
] as const)("%s returns the shared byte-admission contract", async (name, bytes, reason) => {
  await using project = await memoryProject()
  const file = path.join(project.path, name)
  await fs.writeFile(file, bytes)
  let error: unknown
  try { readTextFilePageContent(bytes, {}, file) } catch (cause) { error = cause }
  const expected = { name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason }
  expect(error).toMatchObject(expected)
  expect(await readTextFilePage(file, {}).catch(error => error)).toMatchObject(expected)
})

test("the existing control ratio uses the complete bounded prefix, and NUL remains a complete-source rule", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "bounded-sample.txt")
  const text = "a".repeat(4096) + "\x01".repeat(70_000) + "\n尾行"
  await fs.writeFile(file, text)
  for (const page of [readTextFilePageContent(Buffer.from(text), { offset: 2 }, file), await readTextFilePage(file, { offset: 2 })]) {
    expect(page).toMatchObject({ raw: ["尾行"], offset: 2, lines: 1, totalLines: 2, truncated: false })
  }
  const threshold = "\x01".repeat(3) + "a".repeat(7)
  await fs.writeFile(file, threshold)
  expect(await readTextFilePage(file, {})).toMatchObject({ raw: [threshold], lines: 1, totalLines: 1 })
})

test.each([
  ["original-bom", "\ufeff编号,金额\r\nN�3,0.00\r\n", ["\ufeff编号,金额", "N�3,0.00"]],
  ["original-replacement", "原字面�🙂\n末行", ["原字面�🙂", "末行"]],
  ["empty-bytes", "", []],
] as const)("strict byte and file pages retain %s exactly", async (name, text, raw) => {
  await using project = await memoryProject()
  const file = path.join(project.path, name)
  const bytes = Buffer.from(text, "utf8")
  await fs.writeFile(file, bytes)
  for (const page of [readTextFilePageContent(bytes, {}), await readTextFilePage(file, {})]) {
    expect(page).toMatchObject({ raw, offset: 1, column: 1, lines: raw.length, totalLines: raw.length, truncated: false })
  }
})

test("a four-byte character across the file stream boundary retains its original column", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "stream-boundary.txt")
  const bytes = Buffer.from("x".repeat(65_535) + "🙂tail\r\n结束\r\n", "utf8")
  await fs.writeFile(file, bytes)
  for (const page of [readTextFilePageContent(bytes, { column: 65_536 }), await readTextFilePage(file, { column: 65_536 })]) {
    expect(page).toMatchObject({ raw: ["🙂tail"], column: 65_536, lastReadColumn: 65_541, nextOffset: 2, nextColumn: 1, totalLines: 2 })
  }
})

test.each([
  ["invalid-byte", [0xff]],
  ["continuation", [0x80]],
  ["incomplete-eof", [0xe2, 0x82]],
  ["overlong", [0xc0, 0xaf]],
  ["surrogate", [0xed, 0xa0, 0x80]],
  ["out-of-unicode", [0xf4, 0x90, 0x80, 0x80]],
] as const)("%s returns the actual strict encoding error from bytes and file stream", async (name, invalid) => {
  await using project = await memoryProject()
  const file = path.join(project.path, name)
  const bytes = Buffer.concat([Buffer.from("valid first line\n"), Buffer.from(invalid)])
  await fs.writeFile(file, bytes)
  let error: unknown
  try { readTextFilePageContent(bytes, { limit: 1 }) } catch (cause) { error = cause }
  expect(error).toMatchObject(encodingError)
  expect(await readTextFilePage(file, { limit: 1 }).catch(error => error)).toMatchObject(encodingError)
})

test("a later invalid byte returns the encoding contract even for an earlier one-line page", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "later-invalid.txt")
  const bytes = Buffer.concat([Buffer.from("first\n" + "x".repeat(100_000)), Buffer.from([0xff])])
  await fs.writeFile(file, bytes)
  let error: unknown
  try { readTextFilePageContent(bytes, { limit: 1 }) } catch (cause) { error = cause }
  expect(error).toMatchObject(encodingError)
  expect(await readTextFilePage(file, { limit: 1 }).catch(error => error)).toMatchObject(encodingError)
})

test("a file-stream filesystem failure retains its actual I/O error contract", async () => {
  await using project = await memoryProject()
  expect(await readTextFilePage(path.join(project.path, "missing.txt"), {}).catch(error => error)).toMatchObject({ code: "ENOENT" })
})
const longLines = Array.from({ length: 300 }, (_, index) => `${index + 1}:` + "x".repeat(1990))
const lines = [...longLines, "END-OF-SUPPORT"]

test("byte-capped file pages retain the full total and continue from the next contiguous line", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "support.txt")
  const content = lines.join("\n")
  await fs.writeFile(file, content)
  for (const page of [await readTextFilePage(file, {}), readTextFilePageContent(content, {})]) {
    expect(page).toMatchObject({
      raw: lines.slice(0, 25),
      offset: 1,
      lines: 25,
      totalLines: 301,
      lastReadLine: 25,
      nextOffset: 26,
      truncated: true,
      truncatedByBytes: true,
    })
    expect(renderTextFilePage(page)).toEndWith(
      "(Output capped at 50 KB. Showing lines 1-25. Use offset=26 to continue.)",
    )
  }
  const next = await readTextFilePage(file, { offset: 26, limit: 2 })
  expect(next).toMatchObject({ raw: lines.slice(25, 27), lines: 2, totalLines: 301, nextOffset: 28, truncated: true })
  expect(renderTextFilePage(next)).toEndWith("(Showing lines 26-27 of 301. Use offset=28 to continue.)")
  const last = await readTextFilePage(file, { offset: 301 })
  expect(last).toMatchObject({ raw: ["END-OF-SUPPORT"], lines: 1, totalLines: 301, nextOffset: 302, truncated: false })
  expect(renderTextFilePage(last)).toBe("301: END-OF-SUPPORT\n\n(End of file - total 301 lines)")
}, 30_000)

test.each([
  ["empty", "", []],
  ["blank", "\n", [""]],
  ["lf", "one\ntwo\n\n", ["one", "two", ""]],
  ["crlf", "one\r\ntwo\r\n", ["one", "two"]],
  ["cr", "one\rtwo\r", ["one", "two"]],
  ["mixed", "one\r\ntwo\rthree\nfour", ["one", "two", "three", "four"]],
] as const)(
  "file and content readers expose the same %s lines",
  async (name, content, raw) => {
    await using project = await memoryProject()
    const file = path.join(project.path, name)
    await fs.writeFile(file, content)
    const actual = await readTextFilePage(file, {})
    expect(actual).toMatchObject({ raw, lines: raw.length, totalLines: raw.length, truncated: false })
    expect(readTextFilePageContent(content, {})).toEqual(actual)
  },
  30_000,
)

test("UTF-8 byte bounds preserve complete lines in one contiguous page", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "unicode.txt")
  const content = Array.from({ length: 40 }, () => "中".repeat(2000)).join("\n")
  await fs.writeFile(file, content)
  const expected = "中".repeat(2000)
  for (const page of [await readTextFilePage(file, {}), readTextFilePageContent(content, {})]) {
    expect(page).toMatchObject({
      raw: Array(8).fill(expected),
      lines: 8,
      totalLines: 40,
      nextOffset: 9,
      truncatedByBytes: true,
    })
  }
}, 30_000)

test("out-of-range errors report the actual complete file length", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "range.txt")
  const content = lines.join("\n")
  await fs.writeFile(file, content)
  await expect(readTextFilePage(file, { offset: 302 })).rejects.toThrow(
    "Offset 302 is out of range for this file (301 lines)",
  )
  expect(() => readTextFilePageContent(content, { offset: 302 })).toThrow(
    "Offset 302 is out of range for this file (301 lines)",
  )
}, 30_000)

test.each([
  ["split-pair", "a".repeat(1999) + "🙂tail", "a".repeat(1999)],
  ["complete-pair", "a".repeat(1998) + "🙂tail", "a".repeat(1998) + "🙂"],
  ["later-pair", "a".repeat(2000) + "🙂tail", "a".repeat(2000)],
  ["exact-limit", "a".repeat(1998) + "🙂", "a".repeat(1998) + "🙂"],
  ["supplementary-cjk", "中".repeat(1999) + "𠮷野", "中".repeat(1999)],
] as const)("%s file pages retain complete characters at the line budget", async (name, content, prefix) => {
  await using project = await memoryProject()
  const file = path.join(project.path, name + ".txt")
  await fs.writeFile(file, content)
  const expected = prefix
  for (const page of [await readTextFilePage(file, {}), readTextFilePageContent(content, {})]) {
    expect(page.raw).toEqual([expected])
    expect(Buffer.from(page.raw[0], "utf8").toString("utf8")).toBe(expected)
    expect(page).toMatchObject({ column: 1, lastReadColumn: prefix.length, lineContinues: prefix.length < content.length, truncated: prefix.length < content.length })
    if (page.truncated) {
      expect(renderTextFilePage(page)).toBe(`1: ${expected}\n\n(Showing text through line 1, column ${prefix.length} of 1 lines. Use offset=1, column=${prefix.length + 1} to continue.)`)
      const tail = await readTextFilePage(file, { offset: page.nextOffset, column: page.nextColumn })
      expect(page.raw[0] + tail.raw[0]).toBe(content)
      expect(tail).toMatchObject({ truncated: false, nextOffset: 2, nextColumn: 1 })
    } else {
      expect(renderTextFilePage(page)).toBe(`1: ${expected}\n\n(End of file - total 1 lines)`)
    }
  }
}, 30_000)

test("supplementary characters preserve the contiguous byte-capped page", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "supplementary.txt")
  const line = "🙂".repeat(999) + "a"
  const content = Array(20).fill(line).join("\n")
  const expected = line
  await fs.writeFile(file, content)
  for (const page of [await readTextFilePage(file, {}), readTextFilePageContent(content, {})]) {
    expect(page).toMatchObject({ raw: Array(12).fill(expected), lines: 12, totalLines: 20, nextOffset: 13, truncatedByBytes: true })
  }
  expect((await readTextFilePage(file, { offset: 13 })).raw).toEqual(Array(8).fill(expected))
}, 30_000)

test("Read publishes the exact complete-character prefix in its output and preview", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "read-unicode.txt")
  await fs.writeFile(file, "a".repeat(1999) + "🙂tail")
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Unicode read contract" })
    const context: Tool.Context = {
      sessionID: session.id, messageID: "message_unicode_read", agent: "coding",
      abort: new AbortController().signal, messages: [],
      executionAuthority: await resolveSessionExecutionAuthority({
        sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
      }),
      executionSurface: Tool.executionSurface(["read"], []), metadata() {},
    }
    const result = await (await ReadTool.init()).execute({ filePath: file }, context)
    const expected = "a".repeat(1999)
    expect(result.metadata).toMatchObject({ preview: expected, lines: 1, totalLines: 1, readType: "text", truncated: true, startColumn: 1, endColumn: 1999 })
    expect(result.output).toBe(`<path>${file}</path>\n<type>file</type>\n<content>\n1: ${expected}\n\n(Showing text through line 1, column 1999 of 1 lines. Use offset=1, column=2000 to continue.)\n</content>`)
    expect(result.sources![0]).toMatchObject({ type: "source-file", path: file, provider: "opencorvus-read" })
    const tail = await (await ReadTool.init()).execute({ filePath: file, offset: 1, column: 2000 }, context)
    expect(tail.metadata).toMatchObject({ preview: "🙂tail", truncated: false, startColumn: 2000, endColumn: 2005, lines: 1, totalLines: 1 })
    expect(tail.sources![0]).toMatchObject({ type: "source-file", path: file, range: { startLine: 1, endLine: 1, startColumn: 2000 }, snippet: "🙂tail" })
    expect(tail.output).toBe(`<path>${file}</path>\n<type>file</type>\n<content>\n1: 🙂tail\n\n(Showing line 1, columns 2000-2005. End of file - total 1 lines)\n</content>`)
    const directoryColumn = await (await ReadTool.init()).execute({ filePath: project.path, column: 1 }, context).catch(error => error)
    expect(directoryColumn).toMatchObject({ name: "Error", message: "Column is only available for text files" })
  } })
}, 30_000)

test.each(["production", "mission"] as const)(
  "%s Skill tool discovers newly added files and publishes actual totals and tail content",
  async (family) => {
    await using project = await memoryProject()
    const directory = path.join(
      project.path,
      family === "mission" ? ".opencorvus/mission-skills/page-contract" : ".opencorvus/skills/page-contract",
    )
    await fs.mkdir(directory, { recursive: true })
    const location = path.join(directory, "SKILL.md")
    const body = "    Read support.txt.\n\tKeep the final column.  \n"
    await fs.writeFile(location, `---\nname: page-contract\ndescription: Text page contract\n---\n${body}`)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const catalog = family === "mission" ? MissionSkillCatalog : Skill
        const skill = await catalog.get("page-contract")
        if (!skill) throw new Error(`Missing ${family} skill at ${location}`)
        expect(skill).toMatchObject({ location, content: body })
        const id = family === "mission" ? "mission_skill" : "skill"
        const base = {
          agent: family === "mission" ? "mission" : "work",
          base_role: "general",
          scope: "project" as const,
          tool_available: true,
          unmounted_pool_count: 0,
          skills: [{ ...skill, enabled: true, skill }],
        }
        const tool = await (family === "mission"
          ? MissionSkillTool.init({ skillSurface: { ...base, family, tool_id: "mission_skill" } })
          : SkillTool.init({ skillSurface: { ...base, family, tool_id: "skill" } }))
        const context: Tool.Context = {
          sessionID: "page-contract",
          messageID: "page-contract",
          agent: base.agent,
          abort: new AbortController().signal,
          messages: [],
          executionSurface: Tool.executionSurface([id], []),
          metadata() {},
        }
        const rootPage = tool.parameters.safeParse({ name: skill.name, limit: 15 })
        expect(rootPage.error?.issues).toMatchObject([{
          code: "invalid_union",
          message: expect.stringContaining("Load the full SKILL.md with name alone"),
        }])
        const provider = prepareProviderTool({
          name: id,
          source: "registry",
          model: { id: "gpt-6.2-sol", providerID: "openai", api: { id: "gpt-6.2-sol", npm: "@ai-sdk/openai" } } as Provider.Model,
          tool: {
            description: tool.description,
            inputSchema: tool.parameters,
            execute: (args) => tool.execute(tool.parameters.parse(args), context),
          },
        })
        const validate = new Ajv({ allErrors: true, strict: false }).compile(asSchema(provider.inputSchema).jsonSchema)
        const rootInput = { operation: { name: skill.name } }
        expect(validate(rootInput), JSON.stringify(validate.errors)).toBe(true)
        validate({ operation: { name: skill.name, limit: 130 } })
        expect(validate.errors).toContainEqual(expect.objectContaining({
          keyword: "additionalProperties", instancePath: "/operation", params: { additionalProperty: "limit" },
        }))
        const call = { toolCallId: "load-root", messages: [], context: {}, abortSignal: context.abort }
        for (const query of [null, "page"]) {
          const search = { operation: { query } }
          expect(validate(search), JSON.stringify(validate.errors)).toBe(true)
          expect(await provider.execute!(search, { ...call, toolCallId: query ?? "list" })).toMatchObject({
            metadata: { query: query ?? "", count: 1, names: [skill.name] },
          })
        }
        const root = await provider.execute!(rootInput, call)
        expect(root).toMatchObject({
          metadata: { name: skill.name, count: 1 },
          output: expect.stringContaining(`# Skill: ${skill.name}\n\n${body}\n\nBase directory for this skill:`),
        })
        await fs.writeFile(path.join(directory, "support.txt"), lines.join("\n"))
        await fs.writeFile(path.join(directory, "unicode.txt"), "a".repeat(1999) + "🙂tail")
        await fs.writeFile(path.join(directory, "literal.txt"), "\ufeff原字面�🙂\r\n末行\r\n")
        await fs.writeFile(path.join(directory, "invalid.txt"), Buffer.from([0xff]))
        await fs.writeFile(path.join(directory, "nul.txt"), "first\n" + "x".repeat(70_000) + "\0")
        await fs.writeFile(path.join(directory, "escaped.txt"), "待处理\\0待复核\r\nNUL,0,null\r\n")
        const unicodeLE = Buffer.from("\ufeffA Ā�😀\r\n支持原文\r\n", "utf16le")
        await fs.writeFile(path.join(directory, "unicode-LE.txt"), unicodeLE)
        await fs.writeFile(path.join(directory, "unicode-BE.txt"), Buffer.from(unicodeLE).swap16())
        const updated = await tool.execute({ name: skill.name }, context)
        expect(updated.output).toContain("<file>support.txt</file>")
        const first = await tool.execute({ name: skill.name, file: "support.txt" }, context)
        expect(first.metadata).toMatchObject({ file: "support.txt", lines: 25, totalLines: 301, truncated: true })
        const page = { operation: { name: skill.name, file: "support.txt", offset: 301, column: null, limit: 1 } }
        expect(validate(page), JSON.stringify(validate.errors)).toBe(true)
        const tail = await provider.execute!(page, { ...call, toolCallId: "page-support" })
        expect(tail).toMatchObject({
          metadata: { file: "support.txt", offset: 301, lines: 1, totalLines: 301, truncated: false },
          output: expect.stringContaining("301: END-OF-SUPPORT\n\n(End of file - total 301 lines)"),
        })
        expect(provider.description).toContain("Set only name for the full SKILL.md")
        expect(provider.description).toContain("Only supporting text files accept offset, column or limit")
        const unicode = await tool.execute({ name: skill.name, file: "unicode.txt" }, context)
        const expected = "a".repeat(1999)
        expect(unicode.metadata).toMatchObject({ preview: expected, offset: 1, lines: 1, totalLines: 1, startColumn: 1, endColumn: 1999, truncated: true })
        expect(unicode.output).toBe(`<skill_file name="page-contract" path="unicode.txt">\n1: ${expected}\n\n(Showing text through line 1, column 1999 of 1 lines. Use offset=1, column=2000 to continue.)\n</skill_file>`)
        const continued = await tool.execute({ name: skill.name, file: "unicode.txt", offset: 1, column: 2000 }, context)
        expect(continued.metadata).toMatchObject({ preview: "🙂tail", offset: 1, lines: 1, totalLines: 1, startColumn: 2000, endColumn: 2005, truncated: false })
        expect(continued.output).toBe('<skill_file name="page-contract" path="unicode.txt">\n1: 🙂tail\n\n(Showing line 1, columns 2000-2005. End of file - total 1 lines)\n</skill_file>')
        const literal = await tool.execute({ name: skill.name, file: "literal.txt" }, context)
        expect(literal.metadata).toMatchObject({ offset: 1, lines: 2, totalLines: 2, truncated: false })
        expect(literal.output).toBe('<skill_file name="page-contract" path="literal.txt">\n1: \ufeff原字面�🙂\n2: 末行\n\n(End of file - total 2 lines)\n</skill_file>')
        expect(await tool.execute({ name: skill.name, file: "invalid.txt" }, context).catch(error => error)).toMatchObject(encodingError)
        expect(await tool.execute({ name: skill.name, file: "nul.txt", limit: 1 }, context).catch(error => error)).toMatchObject({
          name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason: "nul", byteOffset: 70_006,
        })
        const escaped = await tool.execute({ name: skill.name, file: "escaped.txt" }, context)
        expect(escaped.output).toBe('<skill_file name="page-contract" path="escaped.txt">\n1: 待处理\\0待复核\n2: NUL,0,null\n\n(End of file - total 2 lines)\n</skill_file>')
        expect(escaped.metadata).toMatchObject({ file: "escaped.txt", lines: 2, totalLines: 2, truncated: false })
        for (const endian of ["LE", "BE"]) {
          const unicodeSource = await tool.execute({ name: skill.name, file: `unicode-${endian}.txt` }, context)
          expect(unicodeSource.metadata).toMatchObject({ file: `unicode-${endian}.txt`, offset: 1, lines: 2, totalLines: 2, truncated: false })
          expect(unicodeSource.output).toBe(`<skill_file name="page-contract" path="unicode-${endian}.txt">\n1: \ufeffA Ā�😀\n2: 支持原文\n\n(End of file - total 2 lines)\n</skill_file>`)
        }
      },
    })
  },
  30_000,
)

test("small byte windows advance by complete characters across columns and preserve physical lines", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "columns.txt")
  const content = "中🙂文🙂尾\r\nend"
  await fs.writeFile(file, content)
  const pieces: string[] = []
  let cursor = { offset: 1, column: 1, maxBytes: 5 }
  for (const column of [2, 4, 5, 7, 1]) {
    const page = await readTextFilePage(file, cursor)
    expect(page).toEqual(readTextFilePageContent(content, cursor))
    expect(page).toMatchObject({ lines: 1, totalLines: 2, nextOffset: column === 1 ? 2 : 1, nextColumn: column })
    pieces.push(page.raw[0])
    cursor = { ...cursor, offset: page.nextOffset, column: page.nextColumn }
  }
  expect(pieces.join("")).toBe("中🙂文🙂尾")
  expect((await readTextFilePage(file, cursor)).raw).toEqual(["end"])
  expect(() => readTextFilePageContent("🙂", { maxBytes: 3 })).toThrow("Byte limit 3 cannot fit the character at line 1, column 1")
})

test("physical line and column cursors reconstruct every original character across mixed pages", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "mixed-long.txt")
  const original = ["head", "中".repeat(1999) + "🙂" + "x".repeat(2200), "", "end"]
  const content = original.join("\r\n")
  await fs.writeFile(file, content)
  const restored: string[] = []
  let cursor = { offset: 1, column: 1 }
  const windows: number[][] = []
  while (true) {
    const page = await readTextFilePage(file, cursor)
    expect(page).toEqual(readTextFilePageContent(content, cursor))
    expect(page.totalLines).toBe(4)
    for (const [index, text] of page.raw.entries()) {
      const line = page.offset + index - 1
      expect((restored[line] ?? "").length).toBe(index === 0 ? page.column - 1 : 0)
      restored[line] = (restored[line] ?? "") + text
    }
    windows.push([page.offset, page.column, page.lastReadLine, page.lastReadColumn])
    if (!page.truncated) break
    cursor = { offset: page.nextOffset, column: page.nextColumn }
  }
  expect(restored).toEqual(original)
  expect(windows).toEqual([[1, 1, 2, 1999], [2, 2000, 2, 3999], [2, 4000, 2, 4201], [3, 1, 4, 3]])
}, 30_000)

test.each([
  ["🙂tail", 2, "Column 2 splits a Unicode character on line 1"],
  ["🙂tail", 7, "Column 7 is out of range for line 1 (6 UTF-16 code units)"],
  ["", 2, "Column 2 is out of range for an empty file"],
  ["", 0, "Column must be a positive safe integer"],
] as const)("explicit column errors preserve the actual %s position %s contract", async (content, column, message) => {
  await using project = await memoryProject()
  const file = path.join(project.path, "column-error.txt")
  await fs.writeFile(file, content)
  expect(() => readTextFilePageContent(content, { column })).toThrow(message)
  const result = await readTextFilePage(file, { column }).catch(error => error)
  expect(result).toMatchObject({ name: "Error", message })
}, 30_000)
