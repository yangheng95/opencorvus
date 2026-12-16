import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PassThrough } from "node:stream"
import { Ripgrep } from "../../src/file/ripgrep"
import { Instance } from "../../src/project/instance"
import { ProcessSupervisor } from "../../src/shell/process-supervisor"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

test("JSON file identities retain separators, line breaks and Unicode as one protocol field", () => {
  const expected = {
    path: { text: "search|目录\nquoted-\"name\".txt" }, lines: { text: "needle | value  \t  \n" }, line_number: 1, absolute_offset: 0,
    submatches: [{ match: { text: "needle" }, start: 0, end: 6 }],
  }
  expect(Ripgrep.parseSearchOutput(JSON.stringify({ type: "match", data: expected }))).toEqual([
    { data: expected, lineBytes: Buffer.from(expected.lines.text) },
  ])
})

test("decoded content retains the original byte coordinates of a match after invalid UTF-8", () => {
  const lineBytes = Buffer.concat([Buffer.from([255, 255]), Buffer.from("中😀 needle\n")])
  const data = {
    path: { text: "bytes.txt" }, lines: { bytes: lineBytes.toString("base64") }, line_number: 1, absolute_offset: 0,
    submatches: [{ match: { text: "needle" }, start: 10, end: 16 }],
  }
  expect(Ripgrep.parseSearchOutput(JSON.stringify({ type: "match", data }))).toEqual([{
    data: { ...data, lines: { text: "\uFFFD\uFFFD中😀 needle\n" } },
    lineBytes,
  }])
})

test("actual host search decodes byte-encoded line content while preserving its Unicode file identity", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const name = "  检索 [bytes].txt"
    await fs.writeFile(path.join(project.path, name), Buffer.concat([Buffer.from("needle "), Buffer.from([255]), Buffer.from("  \n")]))
    const matches = await Ripgrep.searchHost({ cwd: project.path, pattern: "needle" })
    expect(matches).toEqual([{
      path: { text: name }, lines: { text: "needle \uFFFD  \n" }, line_number: 1, absolute_offset: 0,
      submatches: [{ match: { text: "needle" }, start: 0, end: 6 }],
    }])
  } })
})

test("host search returns a global prefix, supports retries and reports native failures", async () => {
  await using project = await memoryProject()
  const input = { cwd: project.path, pattern: "needle", glob: ["*.log"] }
  for (const name of ["b.log", "a.log", "c.txt"]) {
    await fs.writeFile(path.join(project.path, name), "needle needle\nsecond needle\n")
  }
  const reason = new Error("Search request closed")
  await expect(Ripgrep.searchHost({ ...input, signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
  const first = await Ripgrep.searchHost({ ...input, limit: 1 })
  expect(first.map(match => [match.path.text, match.line_number, match.submatches.length])).toEqual([["a.log", 1, 2]])
  expect(await Ripgrep.searchHost(input)).toHaveLength(4)
  expect(await Ripgrep.searchHost({ ...input, pattern: "absent" })).toEqual([])
  await expect(Ripgrep.searchHost({ ...input, pattern: "(" })).rejects.toThrow("ripgrep search failed with code 2")
}, 30_000)

test("parallel project searches settle a bounded stream and a complete peer independently", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  await fs.writeFile(path.join(first.path, "first.txt"), "needle A\n".repeat(100_000))
  await fs.writeFile(path.join(second.path, "second.txt"), "needle B\nneedle C\n")
  const live = ProcessSupervisor.metricsSnapshot().live
  const pages = await Promise.all([
    Ripgrep.searchHost({ cwd: first.path, pattern: "needle", limit: 1 }),
    Ripgrep.searchHost({ cwd: second.path, pattern: "needle" }),
  ])
  expect(pages.map(page => page.map(hit => [hit.path.text, hit.lines.text]))).toEqual([
    [["first.txt", "needle A\n"]],
    [["second.txt", "needle B\n"], ["second.txt", "needle C\n"]],
  ])
  expect(ProcessSupervisor.metricsSnapshot().live).toBe(live)
}, 60_000)

test("actual NUL file enumeration retains Unicode and whitespace names under explicit glob rules", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const names = ["  source [a].txt", "中文&source.txt", "\uFEFFsource.txt"]
    await Promise.all(names.map((name) => fs.writeFile(path.join(project.path, name), "needle\n")))
    await fs.writeFile(path.join(project.path, "ignored.txt"), "decoy\n")
    const files = await Array.fromAsync(Ripgrep.filesForHost({ cwd: project.path, glob: ["*.txt", "!ignored.txt"] }))
    expect(files.sort()).toEqual(names.sort())
  } })
})

test("cancelling between buffered filenames settles the real iterator with the caller's reason", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const names = Array.from({ length: 96 }, (_, i) => `索引 ${i}.txt`)
    await Promise.all(names.map(name => fs.writeFile(path.join(project.path, name), "indexed")))
    const source = { cwd: project.path, glob: ["*.txt"] }
    const owner = new AbortController()
    const reason = new Error("Stop after the first filename")
    owner.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
    const files = Ripgrep.filesForHost({ ...source, signal: owner.signal })
    try {
      const first = await files.next()
      expect(names).toContain(first.value as string)
      owner.abort(reason)
      const stopped = await files.next().catch(error => error)
      expect(stopped).toBe(reason)
    } finally {
      await files.return()
    }
    expect((await Array.fromAsync(Ripgrep.filesForHost(source))).sort()).toEqual(names.sort())
  } })
}, 60_000)

test("the streaming file-list reader retains a Unicode filename split inside a UTF-8 character", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const expected = "  中|line\nbreak.txt"
    const bytes = Buffer.from(expected + "\0")
    const stdout = new PassThrough({ objectMode: true })
    const stderr = new PassThrough()
    const drained = Promise.all([new Promise<void>((resolve) => stdout.once("end", resolve)), new Promise<void>((resolve) => stderr.once("end", resolve))]).then(() => undefined)
    let nulMode = false
    const restore = ProcessSupervisor.setCommandFactoryForTest(async (options) => {
      nulMode = options.args.includes("--null")
      stdout.write(bytes.subarray(0, 3))
      stdout.end(bytes.subarray(3))
      stderr.end()
      return {
        pid: 992318, stdin: new PassThrough(), stdout, stderr,
        exited: Promise.resolve(0), terminalFact: Promise.resolve({ exitCode: 0, signal: null }),
        outputSettled: drained, settled: drained,
        async terminate() { stdout.resume(); stderr.resume() },
        async dispose() {}, unref() {},
      }
    })
    try {
      const files = await Array.fromAsync(Ripgrep.filesForHost({ cwd: project.path }))
      expect({ files, nulMode }).toEqual({ files: [expected], nulMode: true })
    } finally { restore() }
  } })
})

test("NUL file framing retains newline and separator characters as one filename", () => {
  const names = ["a|b.txt", "line\nbreak.txt", "\uFEFF中文.txt"]
  expect(Ripgrep.parseFileList(Buffer.from(names.join("\0") + "\0"))).toEqual(names)
})

test("an incomplete file frame produces a precise protocol error", () => {
  expect(() => Ripgrep.parseFileList(Buffer.from("incomplete.txt"))).toThrow("ripgrep file list ended without a NUL terminator")
})

test("an unrepresentable file identity produces a UTF-8 decode error", () => {
  const record = { type: "match", data: {
    path: { bytes: Buffer.from([255]).toString("base64") }, lines: { text: "needle\n" }, line_number: 1,
    absolute_offset: 0, submatches: [{ match: { text: "needle" }, start: 0, end: 6 }],
  } }
  expect(() => Ripgrep.parseSearchOutput(JSON.stringify(record))).toThrow(TypeError)
})

test("invalid numeric maxDepth and limit values fail closed with RangeError before spawning rg", async () => {
  for (const maxDepth of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    await expect(Array.fromAsync(Ripgrep.filesForHost({ cwd: process.cwd(), maxDepth }))).rejects.toThrow(RangeError)
  }
  for (const limit of [0, -5, 1.25, Number.NaN, Number.POSITIVE_INFINITY]) {
    await expect(Ripgrep.searchHost({ cwd: process.cwd(), pattern: "needle", limit })).rejects.toThrow(RangeError)
  }
})
