import type { Message } from "../../src/session/message"
import { afterAll, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PassThrough } from "node:stream"
import { finished } from "node:stream/promises"
import { ProcessOutputLimitError } from "@opencorvus-ai/util/process"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { prepareTaskProcessBinding } from "../../src/engine/task-execution-capsule-binding"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionHarnessDriver } from "../../src/session/harness-driver"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { ProcessSupervisor } from "../../src/shell/process-supervisor"
import { SearchCodeExecutionError, SearchCodeTool } from "../../src/tool/grep"
import { Tool } from "../../src/tool/tool"
import { GlobTool, GLOB_MAX_SCAN_FILES } from "../../src/tool/glob"
import { ListTool } from "../../src/tool/ls"
import * as SearchLines from "../../src/tool/search-code-lines"
import { Ripgrep, SEARCH_CODE_MAX_OUTPUT_BYTES } from "../../src/file/ripgrep"
import { persistEstablishedTask as persistTask } from "../fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(async () => {
  await resetMemoryDatabase()
})

async function streamedSearch(directory: string, text: string, calls: {
  id: string; name: string; arguments: Record<string, unknown>
}[]) {
  const model = { providerID: "context-search", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: calls })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    return await Instance.provide({ directory, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: text })
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text, model, agent: "coding", wait: true })
      const parts = (await Session.messages({ sessionID: session.id })).flatMap(row => row.parts)
      return calls.map(({ id }, index) => {
        const saved = parts.find(part => part.type === "tool" && part.callID === id)
        if (saved?.type !== "tool" || saved.state.status !== "completed") throw Error(`Expected completed search ${id}`)
        const next = provider.promptRequests()[index + 1]!.body as { messages: { tool_call_id?: string; content: string }[] }
        expect(next.messages.find(message => message.tool_call_id === id)?.content).toBe(saved.state.output)
        return saved.state
      })
    } })
  } finally {
    await provider.server.stop(true)
  }
}

async function conversationContext(session: Session.Info): Promise<Tool.Context> {
  const executionAuthority = await resolveSessionExecutionAuthority({
    sessionID: session.id,
    projectID: Instance.project.id,
    expected: { kind: "conversation" },
  })
  return {
    sessionID: session.id,
    messageID: "message_search_code_bounded_execution",
    callID: "tool_search_code_bounded_execution",
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    executionAuthority,
    executionSurface: Tool.executionSurface(["search_code"], []),
    metadata() {},
  }
}

async function taskContext(projectPath: string): Promise<Tool.Context> {
  const taskSession = Session.prepareRootNext({
    kind: "root",
    title: "Bounded search Task root",
    directory: projectPath,
  })
  const taskID = Identifier.ascending("task")
  const packageRevision = {
    scope: "built_in" as const,
    projectID: null,
    namespace: "builtin",
    id: "base",
    version: "2026.08.26.1",
    packageDigest: "b".repeat(64),
  }
  const now = Date.now()
  persistTask({
    taskID,
    rootSession: taskSession,
    now,
    title: "Bounded search Task",
    request: "Verify bounded search execution",
    productPillar: "code",
    metadata: {},
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: projectPath,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  const workerSession = await Session.create({
    kind: "assistant",
    title: "Bounded search Task worker",
    parentID: taskSession.id,
  })
  const executionAuthority = await resolveSessionExecutionAuthority({
    sessionID: workerSession.id,
    projectID: Instance.project.id,
    expected: { kind: "task", taskID },
  })
  return {
    sessionID: workerSession.id,
    messageID: "message_search_code_task_bounded_execution",
    callID: "tool_search_code_task_bounded_execution",
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    executionAuthority,
    executionSurface: Tool.executionSurface(["search_code"], []),
    metadata() {},
  }
}

function completedHandle(input: {
  pid: number
  code: number
  stdoutText: string
  stderrText: string
  onSettled?: () => void
}): ProcessSupervisor.Handle {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  let resolveExit!: (code: number) => void
  const exited = new Promise<number>((resolve) => (resolveExit = resolve))
  const outputSettled = Promise.allSettled([finished(stdout, { cleanup: true }), finished(stderr, { cleanup: true })]).then((outcomes) => {
    const failures = outcomes.flatMap((outcome) => outcome.status === "rejected" ? [outcome.reason] : [])
    if (failures.length) throw ProcessSupervisor.combineFailures("Fixture output delivery failed", failures)
  })
  const settled = Promise.allSettled([exited, outputSettled]).then((outcomes) => {
    input.onSettled?.()
    const failures = outcomes.flatMap((outcome) => outcome.status === "rejected" ? [outcome.reason] : [])
    if (failures.length) throw ProcessSupervisor.combineFailures("Fixture process settlement failed", failures)
  })
  void outputSettled.catch(() => undefined)
  void settled.catch(() => undefined)
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    stdout.end(input.stdoutText)
    stderr.end(input.stderrText)
    resolveExit(input.code)
  }
  setTimeout(close, 0)
  return {
    pid: input.pid,
    stdin: new PassThrough(),
    stdout,
    stderr,
    exited,
    terminalFact: exited.then((exitCode) => ({ exitCode, signal: null })),
    outputSettled,
    settled,
    async terminate() {
      close()
    },
    async dispose() {
      close()
    },
    unref() {},
  }
}

function matchOutput(filename: string, text: string): string {
  const match = JSON.stringify({ type: "match", data: {
    path: { text: filename }, lines: { text: `${text}\n` }, line_number: 1, absolute_offset: 0,
    submatches: [],
  } })
  const summary = JSON.stringify({ type: "summary", data: {
    elapsed_total: { secs: 0, nanos: 0, human: "0s" },
    stats: {
      elapsed: { secs: 0, nanos: 0, human: "0s" },
      searches: 1, searches_with_match: 1, bytes_searched: text.length + 1,
      bytes_printed: match.length + 1, matched_lines: 1, matches: 1,
    },
  } })
  return `${match}\n${summary}\n`
}

function sourcePath(source: Message.SourcePayload) {
  if (source.type !== "source-file") throw new Error(`Expected a file source, received ${source.type}`)
  return source.path
}

function searchMetadata(matches: number, page?: { offset: number; limit: number }) {
  const offset = page?.offset ?? 0
  const limit = page?.limit ?? 100
  const returnedSpans = Math.max(0, Math.min(limit, matches - offset))
  return { matches, spans: matches, returnedSpans, hasMore: offset + returnedSpans < matches, truncated: false, ...page }
}

function expectedSearchSource(filename: string, line: number, snippet: string, startColumn?: number) {
  return {
    type: "source-file" as const, sourceId: expect.any(String), path: filename, title: path.basename(filename),
    range: { startLine: line, endLine: line, ...(startColumn === undefined ? {} : { startColumn }) }, provider: "opencorvus-search-code", snippet,
  }
}

describe("search_code bounded execution", () => {
  test.each([
    { name: "unicode", bytes: Buffer.from("before中😀NEEDLE"), pattern: "NEEDLE", line: 1, column: 10 },
    { name: "invalid-prefix", bytes: Buffer.concat([Buffer.from([255, 255]), Buffer.from("中😀NEEDLE")]), pattern: "NEEDLE", line: 1, column: 6 },
    { name: "inside-codepoint", bytes: Buffer.from("beforeé suffix"), pattern: "(?-u:\\xA9)", line: 1, column: 7 },
    { name: "inside-replacement", bytes: Buffer.concat([Buffer.from("before"), Buffer.from([0xe1, 0x80]), Buffer.from(" suffix")]), pattern: "(?-u:\\x80)", line: 1, column: 7 },
    { name: "crlf", bytes: Buffer.from("header\r\nbefore中😀NEEDLE\r\n"), pattern: "NEEDLE", line: 2, column: 10 },
    { name: "cr", bytes: Buffer.from("header\rprefix\rbefore中😀NEEDLE\rtail"), pattern: "NEEDLE", line: 3, column: 10 },
    { name: "mixed-prefix", bytes: Buffer.from("a\rb\nc\rd\r\nbefore中😀NEEDLE\n"), pattern: "NEEDLE", line: 5, column: 10 },
    { name: "utf8-bom", bytes: Buffer.from("\uFEFFbefore中😀NEEDLE\n"), pattern: "NEEDLE", line: 1, column: 11 },
  ])("publishes the displayed character column of a real $name match", async ({ name, bytes, pattern, line, column }) => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, `${name}.md`)
      await fs.writeFile(filename, bytes)
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Exact source column" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern, path: filename }, context))
      expect(result.sources).toEqual([{
        type: "source-file", sourceId: expect.any(String), path: filename, title: path.basename(filename),
        range: { startLine: line, endLine: line, startColumn: column }, provider: "opencorvus-search-code",
        snippet: expect.any(String),
      }])
    } })
  })

  test("counts dense Task results per occurrence and pages matching files within the output budget", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const dense = path.join(project.path, "收益 明细.csv")
      const other = path.join(project.path, "other.csv")
      await fs.writeFile(dense, "item,ITEM\n".repeat(12_000))
      await fs.writeFile(other, "item\n")
      await fs.utimes(other, 1_700_000_000, 1_700_000_000)
      const context = await taskContext(project.path)
      const tool = await SearchCodeTool.init()
      const options = { pattern: "item", fixed_strings: true, case_insensitive: true, include: "*.csv" }
      const counted = await tool.execute({ ...options, output_mode: "count" }, context)
      expect(counted.metadata).toMatchObject({ files: 2, matches: 24_001, truncated: false })
      expect(counted.output.split("\n").slice(1)).toEqual([`${dense}: 24000`, `${other}: 1`])
      const page = await tool.execute({ ...options, output_mode: "files_with_matches", offset: 1, limit: 1 }, context)
      expect(page.metadata).toMatchObject({ files: 2, matches: 24_001, offset: 1, truncated: false })
      expect(page.sources).toMatchObject([{ path: other }])
      const boundaries = await tool.execute({ pattern: "^", output_mode: "count", path: dense }, context)
      expect(boundaries.metadata).toMatchObject({ files: 1, matches: 12_000 })
    } })
  }, 120_000)

  test("decodes complete count frames with embedded path separators and reports broken frames", () => {
    const decode = (text: string) => [...Ripgrep.parseMatchCounts(Buffer.from(text))]
    expect(decode("a:\n文件 \0" + "23\r\nb\0" + "9\n")).toEqual([
      { path: "a:\n文件 ", count: 23 },
      { path: "b", count: 9 },
    ])
    expect(() => decode("path\0" + "15")).toThrow("ripgrep match count ended without a line terminator")
    expect(() => decode("path\0invalid\n")).toThrow("ripgrep returned an invalid match count")
  })

  test.each(["glob", "count"] as const)("a cancelled last file stat settles %s with its owner reason", async mode => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const file = path.join(project.path, "latest.txt")
      await fs.writeFile(file, "last observation")
      const ctx = await conversationContext(await Session.create({ kind: "assistant", title: "Last file metadata" }))
      const owner = new AbortController()
      const reason = new Error("Stop after the final stat")
      const stat = fs.stat
      using observation = spyOn(fs, "stat").mockImplementation((async (target, options) => {
        const result = await stat(target, options)
        if (target === file) owner.abort(reason)
        return result
      }) as typeof fs.stat)
      const current = { ...ctx, abort: owner.signal }
      const result = mode === "glob"
        ? (await GlobTool.init()).execute({ pattern: "latest.txt" }, current)
        : (await SearchCodeTool.init()).execute({ pattern: "observation", output_mode: "count" }, current)
      expect(await result.catch(error => error)).toBe(reason)
    } })
  }, 60_000)

  test("pages across tied file times agree with file and glob order", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const paths = Array.from({ length: 12 }, (_, i) => path.join(project.path, `row-${String(i).padStart(2, "0")}.txt`))
      for (const file of paths.toReversed()) {
        await fs.writeFile(file, "tied evidence")
        await fs.utimes(file, 1_700_000_000, 1_700_000_000)
      }
      const ctx = await conversationContext(await Session.create({ kind: "assistant", title: "Stable result order" }))
      const search = await SearchCodeTool.init()
      const input = { pattern: "tied evidence", include: "row-*.txt" }
      const files = await search.execute({ ...input, output_mode: "files_with_matches" }, ctx)
      const glob = await (await GlobTool.init()).execute({ pattern: input.include }, ctx)
      const pages: string[] = []
      for (const offset of [0, 4, 8]) {
        const page = await search.execute({ ...input, offset, limit: 4 }, ctx)
        pages.push(...page.sources!.map(sourcePath))
      }
      expect({ files: files.sources!.map(sourcePath), glob: glob.output.split("\n"), pages })
        .toEqual({ files: paths, glob: paths, pages: paths })
    } })
  }, 90_000)

  test("a complete matching prefix gives exact source lines before a large unrelated CR tail", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const file = path.join(project.path, "complete-prefix.txt")
      await fs.writeFile(file, "hit-a\rintro\nhit-b\n" + "x\r".repeat(250_000) + "tail")
      const ctx = await conversationContext(await Session.create({ kind: "assistant", title: "Complete record prefix" }))
      const result = await (await SearchCodeTool.init()).execute({ path: file, pattern: "hit-" }, ctx)
      expect(result.sources).toEqual([expectedSearchSource(file, 1, "hit-a", 1), expectedSearchSource(file, 3, "hit-b", 1)])
      const next = await (await SearchCodeTool.init()).execute({ path: file, pattern: "hit-", offset: 1, limit: 1 }, ctx)
      expect(next.sources).toEqual([expectedSearchSource(file, 3, "hit-b", 1)])
    } })
  }, 60_000)

  test("one dense CR record supplies the whole displayed page with calibrated locations", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const file = path.join(project.path, "indexed.txt")
      const lines = Array.from({ length: 240 }, (_, index) => `前😀NEEDLE_${index}`)
      await fs.writeFile(file, "intro\rsecond\n" + lines.join("\r"))
      const ctx = await conversationContext(await Session.create({ kind: "assistant", title: "Dense CR page" }))
      using projection = spyOn(SearchLines, "searchCodeLines")
      const result = await (await SearchCodeTool.init()).execute({ path: file, pattern: "NEEDLE_", offset: 80, limit: 100 }, ctx)
      expect(result.sources).toEqual(lines.slice(80, 180).map((text, i) => expectedSearchSource(file, i + 83, text, 4)))
      expect(projection).toHaveBeenCalledTimes(1)
    } })
  }, 60_000)

  test.each(["conversation", "task"] as const)("mixed newline context keeps adjacent source lines in a real %s", async kind => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const file = path.join(project.path, "mixed.txt")
      await fs.writeFile(file, "file-start\rprior\nleft\rHIT\rright\nnext\rend\r\n")
      const ctx = kind === "task" ? await taskContext(project.path)
        : await conversationContext(await Session.create({ kind: "assistant", title: "Search context" }))
      const result = await (await SearchCodeTool.init()).execute({ path: file, pattern: "HIT", context_lines: 2 }, ctx)
      expect(result.output.split("\n")).toEqual([
        "Found 1 matches", file + ":", "    Line 2: prior", "    Line 3: left",
        "  Line 4: HIT", "    Line 5: right", "    Line 6: next",
      ])
      expect(result.sources).toEqual([expectedSearchSource(file, 4, "HIT", 1)])
    } })
  }, 60_000)

  test("first-record context reaches the next streamed turn with overlapping windows and an empty line", async () => {
    await using project = await memoryProject()
    const file = path.join(project.path, "first.txt")
    await fs.writeFile(file, "before\rHIT 1\r\rHIT 2\r\nafter\nend")
    const [page] = await streamedSearch(project.path, "Show both hits and their two adjacent lines.", [
      { id: "search-page", name: "search_code", arguments: { path: file, pattern: "HIT", context_lines: 2 } },
    ])
    expect(page!.output.split("\n")).toEqual([
      "Found 2 matches", file + ":", "    Line 1: before", "  Line 2: HIT 1",
      "    Line 3: ", "  Line 4: HIT 2", "    Line 5: after", "    Line 6: end",
    ])
  }, 60_000)

  test("past the final page the next streamed request identifies the offset and actual totals", async () => {
    await using project = await memoryProject()
    await fs.writeFile(path.join(project.path, "one.page"), "hit\nhit")
    await fs.writeFile(path.join(project.path, "two.page"), "hit")
    const search = { pattern: "hit", include: "*.page" }
    const pages = await streamedSearch(project.path, "Check the page after both files in each search mode.", [
      { id: "paths", name: "glob", arguments: { pattern: search.include, offset: 2 } },
      { id: "files", name: "search_code", arguments: { ...search, offset: 2, output_mode: "files_with_matches" } },
      { id: "counts", name: "search_code", arguments: { ...search, offset: 7, output_mode: "count" } },
      { id: "lines", name: "search_code", arguments: { ...search, offset: 3 } },
    ])
    expect(pages.map(page => page.output)).toEqual([
      "No files at offset=2 (total files: 2)",
      "No files at offset=2 (total files: 2)\nTotal matches: 3",
      "No files at offset=7 (total files: 2)\nTotal matches: 3",
      "No matches at offset=3 (total matches: 3)",
    ])
    expect(pages.map(page => page.metadata)).toMatchObject([
      { count: 0, totalMatches: 2, offset: 2, truncated: false },
      { matches: 3, files: 2, offset: 2, truncated: false },
      { matches: 3, files: 2, offset: 7, truncated: false },
      { matches: 3, offset: 3, truncated: false },
    ])
  }, 90_000)

  test("a final Task page names the actual range and a genuinely empty glob reports zero", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const file = path.join(project.path, "older.page")
      await fs.writeFile(file, "hit")
      await fs.utimes(file, 1_700_000_000, 1_700_000_000)
      await fs.writeFile(path.join(project.path, "newer.page"), "hit")
      const ctx = await taskContext(project.path)
      const search = await SearchCodeTool.init()
      const glob = await GlobTool.init()
      const input = { pattern: "hit", include: "*.page", offset: 1, limit: 1 }
      const last = await glob.execute({ pattern: input.include, offset: 1 }, ctx)
      const empty = await glob.execute({ pattern: "*.absent", offset: 2 }, ctx)
      const count = await search.execute({ ...input, output_mode: "count" }, ctx)
      const text = await search.execute(input, ctx)
      expect([last.output, count.output, text.output]).toEqual([
        file + "\n\nShowing files 2..2 of 2.",
        "Showing files 2..2 of 2.\nTotal matches: 2\n" + file + ": 1",
        "Showing matches 2..2 of 2.\n" + file + ":\n  Line 1: hit",
      ])
      expect(empty).toMatchObject({ output: "No files found", metadata: { count: 0, totalMatches: 0, truncated: false } })
    } })
  }, 60_000)

  test("bounded file pages keep a stable sample across streamed and Task calls at the actual glob scan limit", async () => {
    await using project = await memoryProject()
    const cap = GLOB_MAX_SCAN_FILES
    const directory = path.join(project.path, "tree")
    const early = path.join(directory, "a")
    const late = path.join(directory, "z")
    await fs.mkdir(early, { recursive: true })
    await fs.mkdir(late)
    const names = [path.join(early, "1.page"), path.join(early, "2.page")]
    const outside = path.join(directory, "middle.page")
    await fs.writeFile(outside, "")
    for (let start = 0; start < 9_999; start += 64) {
      await Promise.all(Array.from({ length: Math.min(64, 9_999 - start) }, (_, i) => {
        const n = start + i
        return fs.writeFile(path.join(n < cap ? early : late, `${n}.page`), "")
      }))
    }
    for (const [index, name] of [outside, ...names].entries()) {
      const time = 2_000_000_000 - index
      await fs.utimes(name, time, time)
    }
    const input = { path: directory, pattern: "*.page" }
    const beforeStream = performance.now()
    const pages = await streamedSearch(project.path, "Page through the file sample and check its limit.", [
      { id: "first", name: "glob", arguments: { ...input, limit: 1 } },
      { id: "second", name: "glob", arguments: { ...input, offset: 1, limit: 1 } },
      { id: "bound", name: "glob", arguments: { ...input, offset: cap } },
    ])
    expect(pages[2]).toMatchObject({
      metadata: { count: 0, offset: cap, totalMatches: cap, hasMore: false, truncated: true },
      output: `No files at offset=${cap} within the scan limit of ${cap} files. Narrow the path or pattern.`,
    })
    await Instance.provide({ directory: project.path, fn: async () => {
      const beforeTask = performance.now()
      const ctx = await taskContext(project.path)
      const start = performance.now()
      console.log("Stream and Task preparation ms", Math.round(beforeTask - beforeStream), Math.round(start - beforeTask))
      const sample = await (await GlobTool.init()).execute({ ...input, limit: 2 }, ctx)
      const middle = performance.now()
      const tree = await (await ListTool.init()).execute({ path: directory, depth: 1, limit: 1 }, ctx)
      console.log("Task file enumeration ms", Math.round(middle - start), Math.round(performance.now() - middle))
      expect({
        streamed: pages.slice(0, 2).map(page => page.output.split("\n")[0]),
        task: sample.output.split("\n").slice(0, 2),
        tree: tree.output,
      }).toEqual({
        streamed: names, task: names,
        tree: directory + "/\n  a/ (1 file)\n\n(Showing 1 of 10000 files. Narrow the path or increase limit up to 1000.)",
      })
      expect(sample.output.split("\n").at(-1)).toBe(
        `Showing files 1..2 within the first ${cap} files scanned. Pass offset=2 for the next page.`,
      )
    } })
  }, 180_000)

  test("publishes each real matching CR line from one ripgrep record", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "cr-matches.txt")
      await fs.writeFile(filename, "header\r前😀NEEDLE_A\rbetween\r次NEEDLE_B\rtail")
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "CR source lines" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "NEEDLE_", path: filename }, context))
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 2 matches\n${filename}:\n  Line 2: 前😀NEEDLE_A\n  Line 4: 次NEEDLE_B`,
        sources: [expectedSearchSource(filename, 2, "前😀NEEDLE_A", 4), expectedSearchSource(filename, 4, "次NEEDLE_B", 2)],
      })
    } })
  })

  test("publishes a real regex spanning CR as its complete logical line range", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "cr-range.txt")
      await fs.writeFile(filename, "header\rBEGIN372\rEND372\rtail")
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "CR source range" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "BEGIN372\\rEND372", path: filename }, context))
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 1 matches\n${filename}:\n  Lines 2-3: BEGIN372\nEND372`,
        sources: [{ ...expectedSearchSource(filename, 2, "BEGIN372\nEND372"), range: { startLine: 2, endLine: 3 } }],
      })
    } })
  })

  test.each(["conversation", "task"] as const)("projects unmatched CR prefix lines under real %s authority", async (kind) => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "prefix-lines.txt")
      await fs.writeFile(filename, "a\r\rb\nc\rd\r\n前😀NEEDLE\n")
      const context = kind === "task" ? await taskContext(project.path)
        : await conversationContext(await Session.create({ kind: "assistant", title: "Source line authority" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "NEEDLE", path: filename }, context))
      expect(result.sources).toEqual([expectedSearchSource(filename, 6, "前😀NEEDLE", 4)])
    } })
  })

  test("retains the complete CR record range for a real zero-width match without a span", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "cr-empty-span.txt")
      await fs.writeFile(filename, "header\ra\rb\rtail")
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Source record range" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "$", path: filename }, context))
      expect(result.sources).toEqual([{ ...expectedSearchSource(filename, 1, "header\na\nb\ntail"), range: { startLine: 1, endLine: 4 } }])
    } })
  })

  test.each(["conversation", "task"] as const)("settles a real %s line-boundary scan within the shared output budget", async (kind) => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "large-prefix.txt")
      await fs.writeFile(filename, "x\r".repeat(250_000) + "tail\nNEEDLE\n")
      const context = kind === "task" ? await taskContext(project.path)
        : await conversationContext(await Session.create({ kind: "assistant", title: "Bounded line facts" }))
      const liveBefore = ProcessSupervisor.metricsSnapshot().live
      let observed: unknown
      try { await SearchCodeTool.init().then(tool => tool.execute({ pattern: "NEEDLE", path: filename }, context)) }
      catch (error) { observed = error }
      const limitError = observed instanceof SearchCodeExecutionError && observed.cause instanceof Error ? observed.cause.cause : undefined
      if (!(limitError instanceof ProcessOutputLimitError)) throw observed ?? new Error("Expected line-boundary output-limit receipt")
      const bytes = limitError.result.stdout.byteLength + limitError.result.stderr.byteLength
      console.info("real line-boundary budget receipt", JSON.stringify({ kind, receipt: limitError.result.receipt, bytes }))
      expect({ code: (observed as SearchCodeExecutionError).code, reason: limitError.result.receipt.reason, live: ProcessSupervisor.metricsSnapshot().live }).toEqual({
        code: "SEARCH_CODE_EXECUTION_FAILED", reason: "output_limit", live: liveBefore,
      })
      expect(bytes).toBeGreaterThan(0)
      expect(bytes).toBeLessThan(SEARCH_CODE_MAX_OUTPUT_BYTES)
    } })
  }, 30_000)

  test("previews a late real regex match with complete Unicode window boundaries", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "late-unicode-match.md")
      const contextText = "😀" + "文".repeat(39)
      await fs.writeFile(filename, "p".repeat(2400) + contextText + "MATCH366" + "后".repeat(1950) + "😀 tail\n")
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Late regex match" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "MATCH[0-9]+", path: filename }, context))
      const preview = "..." + contextText + "MATCH366" + "后".repeat(1950) + "..."
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 1 matches\n${filename}:\n  Line 1: ${preview}`,
        sources: [expectedSearchSource(filename, 1, preview, 2442)],
      })
    } })
  })

  test("locates a late match from original invalid UTF-8 bytes before displaying its text", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "late-byte-match.md")
      const tail = "界".repeat(40) + "MATCH366  after"
      await fs.writeFile(filename, Buffer.concat([Buffer.alloc(2400, 255), Buffer.from(tail)]))
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Late byte match" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "MATCH366", path: filename }, context))
      const preview = "..." + tail
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 1 matches\n${filename}:\n  Line 1: ${preview}`,
        sources: [expectedSearchSource(filename, 1, preview, 2441)],
      })
    } })
  })

  test("preserves bounded line context when a real zero-width search reports no submatch span", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "line-end-match.md")
      await fs.writeFile(filename, "begin" + "文".repeat(2500))
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Line end match" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "$", path: filename }, context))
      const preview = "begin" + "文".repeat(1995) + "..."
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 1 matches\n${filename}:\n  Line 1: ${preview}`,
        sources: [expectedSearchSource(filename, 1, preview)],
      })
    } })
  })

  test("represents a late match inside a complete inline payload with its omission marker", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "payload-window.md")
      await fs.writeFile(filename, "data:text/plain;base64," + "A".repeat(3000) + "TUFUQ0gzNjY=")
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Payload match window" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "TUFUQ0gzNjY", path: filename }, context))
      const preview = "inline_binary_omitted(kind=data_url offset=0 media=text/plain payload_chars=3012)"
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 1 matches\n${filename}:\n  Line 1: ${preview}`,
        sources: [expectedSearchSource(filename, 1, preview, 3024)],
      })
    } })
  })

  test("keeps a real late match aligned after an earlier payload is redacted", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "match-after-payload.md")
      const tail = "文".repeat(40) + "MATCH366末尾"
      await fs.writeFile(filename, "d".repeat(2300) + " data:text/plain;base64,YQ== " + tail)
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Match after payload" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "MATCH366", path: filename }, context))
      const preview = "..." + tail
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 1 matches\n${filename}:\n  Line 1: ${preview}`,
        sources: [expectedSearchSource(filename, 1, preview, 2370)],
      })
    } })
  })

  test("publishes one safe preview when cropping exposes a binary signature in a base64 token", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "cropped-binary-token.md")
      const header = Buffer.from("%PDF-1.7\n" + "x".repeat(21)).toString("base64")
      await fs.writeFile(filename, "YWJj".repeat(600) + header + "MATCH366" + "YWFh".repeat(600))
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Safe cropped token" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: "MATCH366", path: filename }, context))
      const preview = "...inline_binary_omitted(kind=raw_base64 offset=3 reason=binary_magic payload_chars=2000)..."
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 1 matches\n${filename}:\n  Line 1: ${preview}`,
        sources: [expectedSearchSource(filename, 1, preview, 2441)],
      })
    } })
  })

  test("publishes the same complete-character bounded line in tool output and source preview", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "unicode-preview.md")
      const marker = "preview-364"
      const prefix = marker + "文".repeat(1999 - marker.length)
      await fs.writeFile(filename, `${prefix}😀 tail\n`)
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Unicode source preview" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: marker, path: filename }, context))
      const preview = `${prefix}...`
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 1 matches\n${filename}:\n  Line 1: ${preview}`,
        sources: [expectedSearchSource(filename, 1, preview, 1)],
      })
    } })
  })

  test("publishes the sanitized matching line as the durable source preview", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "payload-preview.md")
      const marker = "preview-364"
      await fs.writeFile(filename, `${marker} data:text/plain;base64,YQ== tail\n`)
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Safe source preview" }))
      const result = await SearchCodeTool.init().then(tool => tool.execute({ pattern: marker, path: filename }, context))
      const preview = `${marker} inline_binary_omitted(kind=data_url offset=12 media=text/plain payload_chars=4) tail`
      expect({ output: result.output, sources: result.sources }).toEqual({
        output: `Found 1 matches\n${filename}:\n  Line 1: ${preview}`,
        sources: [expectedSearchSource(filename, 1, preview, 1)],
      })
    } })
  })

  test("preserves Unicode paths and the exact trailing whitespace of a real final matching line", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "  检索 [sample].txt")
      const marker = "search-code-exact-line-318"
      const line = `${marker} | value  \t  `
      await fs.writeFile(filename, `header\r\n${line}\r\n`)
      const session = await Session.create({ kind: "assistant", title: "Exact search result text" })
      const context = await conversationContext(session)
      const result = await SearchCodeTool.init().then((tool) => tool.execute({ pattern: marker, path: filename }, context))
      expect(result).toEqual({
        title: marker, metadata: searchMetadata(1),
        output: `Found 1 matches\n${filename}:\n  Line 2: ${line}`,
        sources: [expectedSearchSource(filename, 2, line, 1)],
      })
    } })
  })

  test.each([3, 125])("publishes precise sources for the displayed lines of a real %s-match search", async (count) => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const filename = path.join(project.path, "  来源 [lines].txt")
      await fs.writeFile(filename, "heading\n" + Array.from({ length: count }, (_, index) => `source-lines-319 ${index}\nspacer\n`).join(""))
      const context = await conversationContext(await Session.create({ kind: "assistant", title: "Search source line bounds" }))
      const result = await SearchCodeTool.init().then((tool) => tool.execute({ pattern: "source-lines-319", path: filename }, context))
      const shown = Math.min(count, 100)
      expect({ metadata: result.metadata, sources: result.sources }).toEqual({
        metadata: searchMetadata(count),
        sources: Array.from({ length: shown }, (_, index) => expectedSearchSource(filename, 2 + index * 2, `source-lines-319 ${index}`, 1)),
      })
    } })
  })

  test("streamed glob and Task searches agree on ignored files and explicit re-inclusions", async () => {
    await using project = await memoryProject()
    const directory = project.path
    await fs.mkdir(path.join(directory, "src"))
    await fs.writeFile(path.join(directory, ".gitignore"), "root-skip.page\nsrc/*.page\n!src/keep.page\n!src/generated.page\n")
    await fs.writeFile(path.join(directory, "src", ".ignore"), "generated.page\n")
    const root = path.join(directory, "visible.page")
    const keep = path.join(directory, "src", "keep.page")
    for (const file of [root, keep, "root-skip.page", "src/skip.page", "src/generated.page"]) {
      await fs.writeFile(path.resolve(directory, file), "searchable")
    }
    await fs.utimes(root, 1_700_000_000, 1_700_000_000)
    const pattern = "*.page"
    const patterns = ["src/**/*.page", "visible.page", "!visible.page"]
    const pages = await streamedSearch(directory, "Find the available project files, then narrow to src.", [
      { id: "all", name: "glob", arguments: { pattern } },
      { id: "src", name: "glob", arguments: { patterns } },
    ])
    await Instance.provide({ directory, fn: async () => {
      const ctx = await taskContext(directory)
      const search = await (await SearchCodeTool.init()).execute({
        pattern: "searchable", include: pattern, output_mode: "files_with_matches",
      }, ctx)
      const glob = await GlobTool.init()
      const all = await glob.execute({ pattern: "**/*.page" }, ctx)
      const src = await glob.execute({ patterns }, ctx)
      const included = await glob.execute({ patterns: ["*.page", "!src/**/*.page", "src/keep.page"] }, ctx)
      const outside = await glob.execute({ patterns: [pattern, "!src"] }, ctx)
      expect(outside.output).toBe(root)
      const available = [keep, root]
      expect({
        search: search.sources!.map(sourcePath), all: all.output.split("\n"),
        included: included.output.split("\n"), src: src.output, turns: pages.map(page => page.output),
      }).toEqual({
        search: available, all: available, included: available, src: keep, turns: [available.join("\n"), keep],
      })
      expect(pages.map(page => page.metadata)).toMatchObject([
        { count: 2, totalMatches: 2, truncated: false }, { count: 1, totalMatches: 1, truncated: false },
      ])
    } })
  }, 120_000)

  test("batched glob preserves literal spaces, final inclusion order and the scope of exclusions", async () => {
    await using project = await memoryProject()
    const directory = project.path
    const name = "  brief.page"
    const expected = path.join(directory, name)
    const plain = path.join(directory, "brief.page")
    const other = path.join(directory, ".opencorvus-worktrees", "mirror.page")
    await fs.mkdir(path.dirname(other), { recursive: true })
    await fs.writeFile(other, "copy")
    await fs.writeFile(expected, "original")
    await fs.writeFile(plain, "same basename")
    await fs.utimes(plain, 1_700_000_000, 1_700_000_000)
    const pages = await streamedSearch(directory, "Find the exact file and the current project pages.", [
      { id: "one", name: "glob", arguments: { pattern: name } },
      { id: "batch", name: "glob", arguments: { patterns: [name] } },
      { id: "again", name: "glob", arguments: { patterns: ["*.page", "!*.page", "*.page"] } },
      { id: "exclude", name: "glob", arguments: { patterns: ["**/*.page", "!.opencorvus/.r/**"] } },
      { id: "prefix", name: "glob", arguments: { patterns: ["*.page", ".opencorvus/.rules/*.page"] } },
      { id: "specific", name: "glob", arguments: { pattern: ".opencorvus-worktrees/*.page" } },
    ])
    const current = [expected, plain].join("\n")
    expect(pages.map(page => page.output)).toEqual([expected, expected, current, current, current, other])
    expect(pages.map(page => page.metadata?.count)).toEqual([1, 1, 2, 2, 2, 1])
  }, 120_000)

  test("keeps repository ignore boundaries when include is broad", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const marker = "search-code-visible-contract-20260826"
        const visible = path.join(project.path, "visible.ts")
        const ignored = path.join(project.path, "ignored", "decoy.ts")
        const gitMetadata = path.join(project.path, ".git", "objects", "search-code-decoy.ts")
        await fs.mkdir(path.dirname(ignored), { recursive: true })
        await fs.mkdir(path.dirname(gitMetadata), { recursive: true })
        await Promise.all([
          fs.writeFile(path.join(project.path, ".ignore"), "ignored/\n"),
          fs.writeFile(visible, `${marker}\n`),
          fs.writeFile(ignored, `${marker}\n`),
          fs.writeFile(gitMetadata, `${marker}\n`),
        ])
        const context = await taskContext(project.path)

        const result = await SearchCodeTool.init().then((tool) =>
          tool.execute({ pattern: marker, path: project.path, include: "*" }, context),
        )

        expect(result).toEqual({
          title: marker,
          metadata: searchMetadata(1),
          output: [`Found 1 matches`, `${visible}:`, `  Line 1: ${marker}`].join("\n"),
          sources: [expectedSearchSource(visible, 1, marker, 1)],
        })
      },
    })
  })

  test("filters ignored-aware candidates before narrow content searches consume the shared output budget", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const marker = "search-code-narrow-contract-20260826"
        const rootTypeScript = path.join(project.path, "root.ts")
        const nestedTypeScript = path.join(project.path, "src", "nested.ts")
        const largeJavaScript = path.join(project.path, "large.js")
        await fs.mkdir(path.dirname(nestedTypeScript), { recursive: true })
        await Promise.all([
          fs.writeFile(rootTypeScript, `${marker}\n`),
          fs.writeFile(nestedTypeScript, `${marker}\n`),
          fs.writeFile(
            largeJavaScript,
            `${marker}\n`.repeat(Math.ceil((SEARCH_CODE_MAX_OUTPUT_BYTES + 1) / (marker.length + 1))),
          ),
        ])
        await fs.utimes(rootTypeScript, new Date("2026-08-26T00:00:00Z"), new Date("2026-08-26T00:00:00Z"))
        await fs.utimes(nestedTypeScript, new Date("2026-08-26T00:01:00Z"), new Date("2026-08-26T00:01:00Z"))
        const session = await Session.create({ kind: "assistant", title: "Narrow search candidate contract" })
        const context = await conversationContext(session)
        const tool = await SearchCodeTool.init()

        const allTypeScript = await tool.execute({ pattern: marker, path: project.path, include: "*.ts" }, context)
        const nestedTypeScriptOnly = await tool.execute(
          { pattern: marker, path: project.path, include: "src/*.ts" },
          context,
        )

        expect({ allTypeScript, nestedTypeScriptOnly }).toEqual({
          allTypeScript: {
            title: marker,
            metadata: searchMetadata(2),
            output: [
              `Found 2 matches`,
              `${nestedTypeScript}:`,
              `  Line 1: ${marker}`,
              "",
              `${rootTypeScript}:`,
              `  Line 1: ${marker}`,
            ].join("\n"),
            sources: [expectedSearchSource(nestedTypeScript, 1, marker, 1), expectedSearchSource(rootTypeScript, 1, marker, 1)],
          },
          nestedTypeScriptOnly: {
            title: marker,
            metadata: searchMetadata(1),
            output: [`Found 1 matches`, `${nestedTypeScript}:`, `  Line 1: ${marker}`].join("\n"),
            sources: [expectedSearchSource(nestedTypeScript, 1, marker, 1)],
          },
        })
      },
    })
  })

  test.each([0, 1])("preserves partial enumeration across batches at offset %i within one budget", async offset => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Ripgrep.filepath()
        const marker = "search-code-batch-contract-20260826"
        const visible = path.join(project.path, "visible.ts")
        await fs.writeFile(visible, `${marker}\n`)
        const candidates = [visible]
        let candidateCharacters = visible.length + 3
        for (let index = 0; candidateCharacters < 30_000; index++) {
          const candidate = path.join(
            project.path,
            "generated",
            `${String(index).padStart(4, "0")}-${"x".repeat(120)}.ts`,
          )
          candidates.push(candidate)
          candidateCharacters += candidate.length + 3
        }
        const enumerationOutput = `${candidates.join("\0")}\0`
        const enumerationError = "one path was inaccessible\n"
        const contentOutput = matchOutput(visible, marker)
        const spawned: ProcessSupervisor.CommandSpawnOptions[] = []
        let settledCount = 0
        const restore = ProcessSupervisor.setCommandFactoryForTest(async (options) => {
          const callIndex = spawned.push(options) - 1
          return completedHandle({
            pid: 992000 + callIndex,
            code: callIndex === 0 ? 2 : callIndex === 1 ? 0 : 1,
            stdoutText: callIndex === 0 ? enumerationOutput : callIndex === 1 ? contentOutput : "",
            stderrText: callIndex === 0 ? enumerationError : "",
            onSettled: () => settledCount++,
          })
        })
        const session = await Session.create({ kind: "assistant", title: "Search batch budget contract" })
        const context = await conversationContext(session)
        try {
          const result = await SearchCodeTool.init().then((tool) =>
            tool.execute({ pattern: marker, path: project.path, include: "**/*.ts", offset }, context),
          )
          const contentCalls = spawned.slice(1)

          expect({
            result,
            multipleContentBatches: contentCalls.length > 1,
            argumentBounds: contentCalls.map(
              (call) =>
                call.executable.length + call.args.reduce((total, value) => total + value.length + 3, 0) <= 12_000,
            ),
            owners: spawned.map((call) => call.owner),
            settledCount,
          }).toEqual({
            result: {
              title: marker,
              ...(offset === 0 ? {
                metadata: searchMetadata(1),
                output: `Found 1 matches\n${visible}:\n  Line 1: ${marker}\n\n(Some paths were inaccessible and skipped)`,
                sources: [expectedSearchSource(visible, 1, marker)],
              } : {
                metadata: searchMetadata(1, { offset: 1, limit: 100 }),
                output: "No matches at offset=1 (total matches: 1)\n\n(Some paths were inaccessible and skipped)",
              }),
            },
            multipleContentBatches: true,
            argumentBounds: contentCalls.map(() => true),
            owners: spawned.map(() => "search-code"),
            settledCount: spawned.length,
          })
        } finally {
          restore()
        }
      },
    })
  })

  test("shares one retained-output budget across enumeration and successive content batches", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Ripgrep.filepath()
        const visible = path.join(project.path, "visible.ts")
        await fs.writeFile(visible, "batch-budget\n")
        const candidates: string[] = [visible]
        let candidateCharacters = visible.length + 3
        for (let index = 0; candidateCharacters < 30_000; index++) {
          const candidate = path.join(
            project.path,
            "generated",
            `${String(index).padStart(4, "0")}-${"x".repeat(120)}.ts`,
          )
          candidates.push(candidate)
          candidateCharacters += candidate.length + 3
        }
        const enumerationOutput = `${candidates.join("\0")}\0`
        const remainingAfterEnumeration = SEARCH_CODE_MAX_OUTPUT_BYTES - Buffer.byteLength(enumerationOutput)
        const overhead = Buffer.byteLength(matchOutput(visible, "batch-budget "))
        const firstContentOutput = matchOutput(visible, `batch-budget ${"x".repeat(Math.floor(remainingAfterEnumeration / 2) - overhead)}`)
        const secondContentOutput = matchOutput(visible, `batch-budget ${"y".repeat(remainingAfterEnumeration - Buffer.byteLength(firstContentOutput) + 1 - overhead)}`)
        const spawned: ProcessSupervisor.CommandSpawnOptions[] = []
        const restore = ProcessSupervisor.setCommandFactoryForTest(async (options) => {
          const callIndex = spawned.push(options) - 1
          return completedHandle({
            pid: 993000 + callIndex,
            code: 0,
            stdoutText:
              callIndex === 0 ? enumerationOutput : callIndex === 1 ? firstContentOutput : secondContentOutput,
            stderrText: "",
          })
        })
        const session = await Session.create({ kind: "assistant", title: "Search shared output budget contract" })
        const context = await conversationContext(session)
        let observed: unknown
        try {
          await SearchCodeTool.init().then((tool) =>
            tool.execute({ pattern: "batch-budget", path: project.path, include: "**/*.ts" }, context),
          )
        } catch (error) {
          observed = error
        } finally {
          restore()
        }

        expect({
          error:
            observed instanceof SearchCodeExecutionError
              ? { name: observed.name, code: observed.code, cause: observed.cause instanceof Error }
              : observed,
          calls: spawned.length,
          owners: spawned.map((call) => call.owner),
        }).toEqual({
          error: { name: "SearchCodeExecutionError", code: "SEARCH_CODE_EXECUTION_FAILED", cause: true },
          calls: 3,
          owners: spawned.map(() => "search-code"),
        })
      },
    })
  })

  test("returns a typed regex failure even when include selects no candidates", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Search regex validation contract" })
        const context = await conversationContext(session)
        let observed: unknown
        try {
          await SearchCodeTool.init().then((tool) =>
            tool.execute({ pattern: "[", path: project.path, include: "*.missing" }, context),
          )
        } catch (error) {
          observed = error
        }

        expect(
          observed instanceof SearchCodeExecutionError
            ? { name: observed.name, code: observed.code, cause: observed.cause instanceof Error }
            : observed,
        ).toEqual({ name: "SearchCodeExecutionError", code: "SEARCH_CODE_EXECUTION_FAILED", cause: true })
      },
    })
  })

  test("rejects include complexity that cannot be matched completely", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Search include complexity contract" })
        const context = await conversationContext(session)
        const tool = await SearchCodeTool.init()
        const patterns = [
          `{${Array.from({ length: 257 }, (_, index) => `f${index}`).join(",")}}.ts`,
          `${Array.from({ length: 33 }, () => "**").join("/")}/*.ts`,
          "x".repeat(4097),
        ]
        const errors: Array<{ name: string; code: string; cause: boolean }> = []
        for (const include of patterns) {
          try {
            await tool.execute({ pattern: "include-complexity", path: project.path, include }, context)
          } catch (error) {
            if (error instanceof SearchCodeExecutionError) {
              errors.push({ name: error.name, code: error.code, cause: error.cause instanceof Error })
            }
          }
        }

        expect(errors).toEqual(
          patterns.map(() => ({
            name: "SearchCodeExecutionError",
            code: "SEARCH_CODE_EXECUTION_FAILED",
            cause: true,
          })),
        )
      },
    })
  })

  test("returns typed incomplete errors when partial enumeration cannot establish a match", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Ripgrep.filepath()
        const session = await Session.create({ kind: "assistant", title: "Search partial zero-result contract" })
        const context = await conversationContext(session)
        const scenarios = [
          { candidate: path.join(project.path, "visible.js"), include: "**/*.ts" },
          { candidate: path.join(project.path, "visible.ts"), include: "**/*.ts" },
        ]
        const results: Array<{
          error: { name: string; code: string; cause: boolean } | unknown
          partialEnumerationFact: boolean
          calls: number
          owners: Array<string | undefined>
        }> = []
        for (let scenarioIndex = 0; scenarioIndex < scenarios.length; scenarioIndex++) {
          const scenario = scenarios[scenarioIndex]!
          const spawned: ProcessSupervisor.CommandSpawnOptions[] = []
          const restore = ProcessSupervisor.setCommandFactoryForTest(async (options) => {
            const callIndex = spawned.push(options) - 1
            return completedHandle({
              pid: 994000 + scenarioIndex * 10 + callIndex,
              code: callIndex === 0 ? 2 : 1,
              stdoutText: callIndex === 0 ? `${scenario.candidate}\0` : "",
              stderrText: callIndex === 0 ? "enumeration incomplete\n" : "",
            })
          })
          let observed: unknown
          try {
            await SearchCodeTool.init().then((tool) =>
              tool.execute({ pattern: "partial-zero", path: project.path, include: scenario.include }, context),
            )
          } catch (error) {
            observed = error
          } finally {
            restore()
          }
          results.push({
            error:
              observed instanceof SearchCodeExecutionError
                ? { name: observed.name, code: observed.code, cause: observed.cause instanceof Error }
                : observed,
            partialEnumerationFact:
              observed instanceof SearchCodeExecutionError &&
              observed.message.includes("enumeration incomplete") &&
              observed.cause instanceof Error &&
              observed.cause.message.includes("enumeration incomplete"),
            calls: spawned.length,
            owners: spawned.map((call) => call.owner),
          })
        }

        expect(results).toEqual(
          scenarios.map(() => ({
            error: { name: "SearchCodeExecutionError", code: "SEARCH_CODE_EXECUTION_FAILED", cause: true },
            partialEnumerationFact: true,
            calls: 2,
            owners: ["search-code", "search-code"],
          })),
        )
      },
    })
  })

  test.each(["conversation", "task"] as const)("settles a real over-budget %s search with its output-limit receipt", async (kind) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const filename = path.join(project.path, "large-search.txt")
        const marker = "real-bounded-search-318"
        await fs.writeFile(filename, `${marker} ${"x".repeat(1000)}\n`.repeat(6000))
        const context = kind === "task"
          ? await taskContext(project.path)
          : await conversationContext(await Session.create({ kind: "assistant", title: "Real bounded search" }))
        const liveBefore = ProcessSupervisor.metricsSnapshot().live
        let observed: unknown
        try {
          await SearchCodeTool.init().then((tool) =>
            tool.execute({ pattern: marker, path: filename }, context),
          )
        } catch (error) {
          observed = error
        }
        const limitError = observed instanceof SearchCodeExecutionError && observed.cause instanceof Error
          ? observed.cause.cause : undefined
        if (!(limitError instanceof ProcessOutputLimitError)) throw observed ?? new Error("Expected actual output-limit receipt")
        console.info("real search budget receipt", JSON.stringify({ kind, receipt: limitError.result.receipt, bytes: limitError.result.stdout.byteLength + limitError.result.stderr.byteLength }))
        expect({
          error: { name: (observed as SearchCodeExecutionError).name, code: (observed as SearchCodeExecutionError).code },
          reason: limitError.result.receipt.reason,
          retainedBytes: limitError.result.stdout.byteLength + limitError.result.stderr.byteLength,
          authority: context.executionAuthority?.kind,
          liveProcesses: ProcessSupervisor.metricsSnapshot().live,
        }).toEqual({
          error: { name: "SearchCodeExecutionError", code: "SEARCH_CODE_EXECUTION_FAILED" },
          reason: "output_limit",
          retainedBytes: SEARCH_CODE_MAX_OUTPUT_BYTES,
          authority: kind,
          liveProcesses: liveBefore,
        })
      },
    })
  }, 30_000)
})
