import type { ToolExecutionOptions } from "ai"
import { Filesystem } from "../../src/util/filesystem"
import { afterAll, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { decodeReadOutput } from "@opencorvus-ai/transport-protocol"
import z from "zod"
import { Plugin } from "../../src/plugin"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionHarnessDriver } from "../../src/session/harness-driver"
import { Identifier } from "../../src/id/id"
import { ReadTool } from "../../src/tool/read"
import { WriteTool } from "../../src/tool/write"
import { EditTool } from "../../src/tool/edit"
import { Tool } from "../../src/tool/tool"
import { EngineTaskTable } from "../../src/engine/engine.sql"
import { Database } from "../../src/storage/db"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { prepareTaskProcessBinding, insertTaskProcessBinding } from "../../src/engine/task-execution-capsule-binding"
import { createCodebaseToolFactory } from "../../src/engine/codebase-tools"
import { ToolRegistry } from "../../src/tool/registry"
import { GlobTool } from "../../src/tool/glob"
import { SearchCodeTool } from "../../src/tool/grep"
import { createIntegrityAcceptanceToolFactory } from "../../src/integrity/acceptance-tools"
import { Bus } from "../../src/bus"
import { File } from "../../src/file"
import { SEARCH_CODE_MAX_OUTPUT_BYTES } from "../../src/file/ripgrep"
import { PhysicalOperationScope } from "../../src/util/physical-operation-scope"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"

type ExactInputs = {
  read: { filePath: string; offset?: number; column?: number; limit?: number }
  glob: { pattern: string; path?: string }
  search_code: { pattern: string; path?: string; max_results?: number }
}

type ExecutionOptions = ToolExecutionOptions<unknown> & { opencorvus: { sessionID: string } }

function exactTool<K extends keyof ExactInputs>(
  factory: ReturnType<typeof createCodebaseToolFactory> | ReturnType<typeof createIntegrityAcceptanceToolFactory>,
  name: K,
) {
  const tool = factory.materializeExact(name)
  if (!tool?.execute) throw new Error(`Expected executable tool ${name}`)
  // materializeExact erases the key when it combines all factory return types.
  return tool as unknown as { execute(input: ExactInputs[K], options: ExecutionOptions): Promise<string> }
}

function fullComparison(diff: unknown) {
  if (!diff || typeof diff !== "object" || !("before" in diff) || !("after" in diff)
    || typeof diff.before !== "string" || typeof diff.after !== "string") {
    throw new Error("Expected a complete file comparison")
  }
  return { before: diff.before, after: diff.after }
}

afterAll(resetMemoryDatabase)

for (const task of [false, true]) {
  test(`BOM UTF-16 reads publish complete original text and retain strict mutation source errors (${task ? "Task native/codebase" : "conversation"})`, async () => {
    await scope(async (directory, ctx) => {
      if (task) await nativeTask(ctx, directory)
      const text = "\ufeffA Ā�😀\r\n交接原文\r\n"
      const le = Buffer.from(text, "utf16le")
      for (const [name, bytes] of [["LE", le], ["BE", Buffer.from(le).swap16()]] as const) {
        const target = path.join(directory, name + ".txt")
        await fs.writeFile(target, bytes)
        if (task) {
          const reader = exactTool(createCodebaseToolFactory(directory), "read")
          expect(await reader.execute({ filePath: name + ".txt" }, { toolCallId: "unicode", messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID } })).toBe(
            "1: \ufeffA Ā�😀\n2: 交接原文\n\n(End of file - total 2 lines)",
          )
        }
        const result = await (await ReadTool.init()).execute({ filePath: target }, ctx)
        expect(result.output).toBe(`<path>${target}</path>\n<type>file</type>\n<content>\n1: \ufeffA Ā�😀\n2: 交接原文\n\n(End of file - total 2 lines)\n</content>`)
        expect(result.metadata).toMatchObject({ preview: "\ufeffA Ā�😀\n交接原文", readType: "text", lines: 2, totalLines: 2, truncated: false })
        expect(result.sources![0]).toMatchObject({ path: target, snippet: "\ufeffA Ā�😀\n交接原文" })
        const failure = { name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "utf-8" }
        expect(await (await WriteTool.init()).execute({ filePath: target, content: "新文字\n" }, ctx).catch(error => error)).toMatchObject(failure)
        expect(await (await EditTool.init()).execute({ filePath: target, oldString: "A", newString: "C" }, ctx).catch(error => error)).toMatchObject(failure)
        expect(await fs.readFile(target)).toEqual(bytes)
      }
    })
  })
}

async function context(directory: string): Promise<Tool.Context> {
  const session = await Session.create({ kind: "assistant", title: "Observed file revision contract" })
  return {
    sessionID: session.id,
    messageID: Identifier.ascending("message"),
    callID: "observed-file-revision",
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    metadata() {},
    executionSurface: Tool.executionSurface(["read", "write", "edit", "glob", "search_code"], []),
    executionAuthority: { kind: "conversation", sessionID: session.id, projectID: Instance.project.id, directory },
  }
}

async function nativeTask(ctx: Tool.Context, directory: string, prepareBinding = prepareTaskProcessBinding) {
  const taskID = Identifier.ascending("task"),
    now = Date.now()
  const binding = await prepareBinding({
    mode: "native",
    taskID,
    projectID: Instance.project.id,
    rootDirectory: directory,
    packageRevisionSHA256: "a".repeat(64),
    timeCreated: now,
  })
  Database.transaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: ctx.sessionID,
        source: "test",
        product_pillar: "work",
        title: "Observed Task file revision",
        request: "Retain the exact bytes read",
        priority: "normal",
        time_created: now,

      })
      .run()
    insertTaskProcessBinding({ db, payload: binding })
  })
  ctx.executionAuthority = { kind: "task", taskID, sessionID: ctx.sessionID, projectID: Instance.project.id, directory }
}

async function scope(fn: (directory: string, ctx: Tool.Context) => Promise<void>, fixture = memoryProject) {
  await using project = await fixture()
  await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
  await fs.writeFile(path.join(project.path, ".opencorvus/opencorvus.jsonc"), '{"formatter":false}')
  await Instance.provide({ directory: project.path, fn: async () => fn(project.path, await context(project.path)) })
}

test("Task discovery excludes dependency directories and reports a real extra result beyond eighty", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory, prepareDirectoryTaskBinding)
    const glob = await ToolRegistry.initialize(GlobTool, { agentID: ctx.agent })
    const review = exactTool(createIntegrityAcceptanceToolFactory(), "glob")
    const options = { messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID } }
    const files = ["node_modules/imported.page", "src/node_modules/nested.page", "my_node_modules/local.page", "refs.git/own.page"]
    for (const file of files) {
      await fs.mkdir(path.dirname(path.join(directory, file)), { recursive: true })
      await fs.writeFile(path.join(directory, file), "entry")
    }
    const listing = (await glob.execute({ patterns: ["*.page", "!node_modules"] }, ctx)).output.split("\n")
      .map(file => path.relative(directory, file).replaceAll("\\", "/")).sort()
    expect(await review.execute({ pattern: "*.page" }, { ...options, toolCallId: "review" }))
      .toBe("my_node_modules/local.page\nrefs.git/own.page")
    const names = Array.from({ length: 80 }, (_, i) => `item-${String(i).padStart(2, "0")}.item`)
    await Promise.all(names.map(name => fs.writeFile(path.join(directory, name), "entry")))
    const exact = await review.execute({ pattern: "*.item" }, { ...options, toolCallId: "exact" })
    await fs.writeFile(path.join(directory, "item-80.item"), "last")
    const extra = await review.execute({ pattern: "*.item" }, { ...options, toolCallId: "extra" })
    expect({ listing, rows: String(exact).split("\n").length, last: String(extra).split("\n").at(-1) }).toEqual({
      listing: ["my_node_modules/local.page", "refs.git/own.page"], rows: 80, last: "(limited to 80 results)",
    })
    expect(exact).toBe(names.join("\n"))
    expect(extra).toBe(names.join("\n") + "\n(limited to 80 results)")
  }, memoryDirectory)
}, 60_000)

test("Task codebase glob respects a withdrawn invocation and a fresh call enumerates the project", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory)
    await fs.writeFile(path.join(directory, "名录.txt"), "entry")
    const glob = exactTool(createCodebaseToolFactory(directory), "glob")
    const options = { messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID } }
    const input = { pattern: "名录.txt" }
    const reason = new Error("Task cancelled before enumeration")
    await expect(glob.execute(input, {
      ...options, toolCallId: "withdrawn", abortSignal: AbortSignal.abort(reason),
    })).rejects.toBe(reason)
    expect(await glob.execute(input, { ...options, toolCallId: "fresh" })).toBe(input.pattern)
  })
}, 60_000)

test("Task code search reads a single global page across many matching files", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory, prepareDirectoryTaskBinding)
    const search = exactTool(createIntegrityAcceptanceToolFactory(), "search_code")
    const folder = path.join(directory, "sources")
    await fs.mkdir(folder)
    const line = "page-entry " + "x".repeat(160) + "  "
    const limit = 48
    const content = (line + "\n").repeat(limit)
    const count = Math.ceil(SEARCH_CODE_MAX_OUTPUT_BYTES / Buffer.byteLength(content)) + 1
    for (let i = 0; i < count; i += 16) {
      await Promise.all(Array.from({ length: Math.min(count - i, 16) }, (_, j) =>
        fs.writeFile(path.join(folder, String(i + j).padStart(4, "0") + ".txt"), content)))
    }
    const page = await search.execute(
      { pattern: "page-entry", path: "sources", max_results: limit },
      { messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID }, toolCallId: "many" },
    )
    const first = path.join(folder, "0000.txt")
    expect(page).toBe(Array.from({ length: limit }, (_, i) => `${first}:${i + 1}:${line}\n`).join("") + "(limited to 48 results)")
  }, memoryDirectory)
}, 60_000)

test("Task code search retains the match in a long line, exact whitespace and the raw output ceiling", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory)
    const search = exactTool(createIntegrityAcceptanceToolFactory(), "search_code")
    const file = "记录.txt"
    const target = path.join(directory, file)
    const run = (toolCallId: string) => search.execute(
      { pattern: "needle", path: file, max_results: 2 },
      { messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID }, toolCallId },
    )
    await fs.writeFile(target, "z".repeat(300) + "needle\r\nneedle \t \n")
    expect(await run("exact")).toBe(`${target}:1:...${"z".repeat(40)}needle\n${target}:2:needle \t `)
    await fs.writeFile(target, "needle" + "a".repeat(SEARCH_CODE_MAX_OUTPUT_BYTES))
    expect(await run("overflow")).toContain(`Process output exceeded ${SEARCH_CODE_MAX_OUTPUT_BYTES} bytes`)
    await fs.writeFile(target, "retry needle")
    expect(await run("retry")).toBe(`${target}:1:retry needle`)
  })
}, 60_000)

test("Task search and read agree on mixed line endings across files and enforce the prefix budget", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory, prepareDirectoryTaskBinding)
    const search = exactTool(createIntegrityAcceptanceToolFactory(), "search_code")
    const reader = await ToolRegistry.initialize(ReadTool, { agentID: ctx.agent })
    const registrySearch = await ToolRegistry.initialize(SearchCodeTool, { agentID: ctx.agent })
    const options = { messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID } }
    const run = (toolCallId: string) => search.execute(
      { pattern: "hit-", max_results: 3 }, { ...options, toolCallId },
    )
    const first = path.join(directory, "a.txt")
    const second = path.join(directory, "b.txt")
    await fs.writeFile(first, "first\rprior\nleft\rhit-A\rright\nhit-B\r\n")
    await fs.writeFile(second, "intro\rhit-C\n")
    const result = await run("mixed")
    expect(result).toBe(`${first}:4:hit-A\n${first}:6:hit-B\n${second}:2:hit-C`)
    const offset = Number(String(result).split("\n")[0].slice(first.length + 1).split(":")[0])
    const matches = await registrySearch.execute({ pattern: "hit-A", path: first }, ctx)
    expect(matches.output).toContain("Line 4: hit-A")
    const read = await reader.execute({ filePath: first, offset, limit: 1 }, ctx)
    expect(read.output).toContain("4: hit-A")
    await fs.writeFile(first, "x\r".repeat(250_000) + "tail\nhit-D\n")
    expect(await run("overflow")).toContain(`Process output exceeded ${SEARCH_CODE_MAX_OUTPUT_BYTES} bytes`)
    await fs.writeFile(first, "first\rhit-E\nhit-F\r\n")
    expect(await run("retry")).toBe(`${first}:2:hit-E\n${first}:3:hit-F\n${second}:2:hit-C`)
  }, memoryDirectory)
}, 60_000)

test("Task code search reports real output to its enclosing operation and settles before retry", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory)
    const file = "read-progress.txt"
    const target = path.join(directory, file)
    await fs.writeFile(target, "first entry\n".repeat(10_000))
    const search = exactTool(createCodebaseToolFactory(directory), "search_code")
    const run = (toolCallId: string) => search.execute(
      { pattern: "entry", path: file, max_results: 1 },
      { messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID }, toolCallId },
    )
    const reason = new Error("Stop on observed process output")
    const operation = new PhysicalOperationScope(() => operation.revoke(reason))
    await expect(operation.run(() => run("stop"))).rejects.toBe(reason)
    await operation.join()
    expect(await run("restart")).toBe(`${target}:1:first entry\n(limited to 1 results)`)
  })
}, 60_000)

test("Task code search distinguishes no matches, regex errors and cancellation before a fresh bounded search", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory)
    const file = "记录.txt"
    const target = path.join(directory, file)
    // A full listing with these filenames would exceed the search output budget.
    await fs.writeFile(target, "first entry\nsecond entry\n" + "another entry\n".repeat(100_000))
    const search = exactTool(createCodebaseToolFactory(directory), "search_code")
    const run = async (pattern: string, call: string, abortSignal?: AbortSignal) => search.execute(
      { pattern, path: file, max_results: 2 },
      { messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID }, toolCallId: call, abortSignal },
    )
    const stop = new Error("Search owner stopped")
    const empty = await run("unrecorded", "empty")
    const invalid = await run("[", "invalid")
    const cancelled = await run("entry", "stopped", AbortSignal.abort(stop)).catch(error => error)
    const page = await run("entry", "page")
    expect({ empty, invalid, cancelled, page }).toEqual({
      empty: "No matches found.",
      invalid: expect.stringContaining("Error searching code: ripgrep search failed with code 2"),
      cancelled: stop,
      page: `${target}:1:first entry\n${target}:2:second entry\n(limited to 2 results)`,
    })
    expect(invalid).toContain("regex parse error")
    expect(cancelled).toBe(stop)
  })
}, 60_000)

async function readTurn(
  directory: string,
  sessionID: string,
  input: { filePath: string } | { files: string[] } | { code: string },
  prepare?: () => Promise<void>,
) {
  const model = { providerID: "local-read", modelID: "session-prompt-owner-model" }
  const name = "code" in input ? "run_script" : "read"
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [{ id: "read-source", name, arguments: input }],
  })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    await prepare?.()
    await SessionHarnessDriver.open(sessionID).submit({
      type: "user_turn", text: `Read ${JSON.stringify(input)}`, model, agent: "coding", wait: true,
    })
    const saved = (await Session.messages({ sessionID })).flatMap(message => message.parts)
      .find(part => part.type === "tool" && part.callID === "read-source")
    if (saved?.type !== "tool" || saved.tool !== name) throw new Error(`Expected a persisted ${name}`)
    const first = provider.promptRequests()[0].body as { tools: { function: { name: string; description: string } }[] }
    const next = provider.promptRequests()[1].body as { messages: { role: string; tool_call_id?: string; content: string }[] }
    const message = next.messages.find(message => message.role === "tool" && message.tool_call_id === saved.callID)
    return { state: saved.state, content: message?.content, tools: first.tools }
  } finally {
    await provider.server.stop(true)
  }
}

test("a binary batch returns a reusable attachment address in the receipt and the next model request", async () => {
  await scope(async (directory, ctx) => {
    const bytes = await fs.readFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"))
    const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", "menu.png")
    const name = AttachmentStore.nameFromUrl(ref.url)!.name
    const { state, content } = await readTurn(directory, ctx.sessionID, { files: [`attachment:${name}`] })
    const header = `<path>${ref.url}</path>\n<type>binary</type>\nRead item 1 -> Tool attachment 1`
    expect(content).toContain(header)
    expect(state).toMatchObject({
      status: "completed", output: expect.stringContaining(header),
      attachments: [{ url: ref.url, filename: "menu.png" }],
    })
  })
})

test("the streamed tool declaration and script schema apply the same project read definition", async () => {
  await scope(async (directory, ctx) => {
    await fs.writeFile(path.join(directory, "sample.txt"), "first\nsecond\n")
    const description = "Read the first row by default in this project."
    const code = `const page = await tools.read({filePath:"sample.txt"})
      const batch = await tools.read({files:["sample.txt"]})
      const single = tools.schema("read").anyOf.find(branch => branch.properties.filePath)
      return [tools.describe("read").description, single.properties.limit.maximum,
        page.metadata.lines, page.textPages[0], batch.textPages[0]]`
    const { state, content, tools } = await readTurn(directory, ctx.sessionID, { code }, async () => {
      const host = await Plugin.extensionHost()
      await host.register({
        id: "project-read-window",
        kind: "js-plugin",
        register(extension) {
          extension.registerHook("tool.definition", (_, input, output) => {
            if ((input as { toolID: string }).toolID !== "read") return
            const definition = output as { description: string; parameters: z.ZodUnion<[z.ZodObject, z.ZodObject]> }
            const [single, batch] = definition.parameters.options
            definition.description = description
            definition.parameters = z.union([single.extend({ limit: z.number().int().min(1).max(4).default(1) }), batch])
          })
        },
      })
    })
    // The compatible provider flattens the root union. Script introspection
    // above describes the canonical branches before provider projection.
    expect(tools.find(item => item.function.name === "read")?.function).toMatchObject({
      description: expect.stringContaining(description),
      parameters: { properties: { filePath: { type: "string" }, limit: { maximum: 4 }, files: { type: "array" } } },
    })
    if (state.status !== "completed") throw new Error(`Expected completed script, received ${state.status}`)
    expect(content).toBe(state.output)
    expect(JSON.parse(state.output.slice("Result:\n".length))).toEqual([description, 4, 1, "first", "first\nsecond"])
  })
})

test("directory pages use the available bytes for whole names and resume at the first unread entry", async () => {
  await scope(async (directory, ctx) => {
    const folder = path.join(directory, "entries")
    await fs.mkdir(folder)
    // Each name uses 236 UTF-8 bytes. The separator counts only between entries.
    const names = Array.from({ length: 218 }, (_, i) => `${String(i).padStart(3, "0")}-${"界".repeat(76)}.txt`)
    await Promise.all(names.map(name => fs.writeFile(path.join(folder, name), "")))
    const nested = path.join(folder, "folder")
    await fs.mkdir(nested)
    await fs.symlink(nested, path.join(folder, "link"), process.platform === "win32" ? "junction" : "dir")
    names.push("folder/", "link/")
    await fs.writeFile(path.join(directory, "note.txt"), "context")
    const { state, content } = await readTurn(directory, ctx.sessionID, { files: ["entries", "note.txt"] })
    if (state.status !== "completed") throw new Error(`Expected completed read, received ${state.status}`)
    expect(content).toBe(state.output)
    expect(state.metadata).toMatchObject({ batchCount: 2, lines: 217, totalLines: 221, truncated: true })
    const batch = decodeReadOutput(state.output, state.metadata)
    expect(batch?.sections[1]).toMatchObject({ kind: "file", body: "1: context" })
    const reader = await ReadTool.init()
    const single = await reader.execute({ filePath: folder }, ctx)
    expect(single.metadata).toMatchObject({ readType: "directory", lines: 216, totalLines: 220, truncated: true })
    const tail = await reader.execute({ filePath: folder, offset: 217 }, ctx)
    const rest = decodeReadOutput(tail.output, tail.metadata)?.sections[0]
    expect(tail.metadata).toMatchObject({ lines: 4, totalLines: 220, truncated: false })
    for (const section of [batch?.sections[0], decodeReadOutput(single.output, single.metadata)?.sections[0]]) {
      expect(section?.note).toBe("(Showing entries 1-216 of 220. Use offset=217 to continue.)")
      expect([section?.body, rest?.body].join("\n")).toBe(names.join("\n"))
    }
  })
})

test("a full batch delivers a resumable first line through the stored read and the next model request", async () => {
  await scope(async (directory, ctx) => {
    const files = Array.from({ length: 16 }, (_, index) => `source-${index}.txt`)
    const head = "中".repeat(1066)
    const tail = "🙂" + "后".repeat(800)
    // All first lines must compete for bytes. Short siblings donate their unused share.
    await Promise.all(files.map(file => fs.writeFile(path.join(directory, file), head + tail)))
    const { state, content } = await readTurn(directory, ctx.sessionID, { files })
    if (state.status !== "completed") throw new Error(`Expected completed read, received ${state.status}`)
    expect(content).toBe(state.output)
    expect(state.metadata).toMatchObject({ batchCount: 16, lines: 16, totalLines: 16, truncated: true })
    const first = decodeReadOutput(state.output, state.metadata)?.sections[0]
    expect(first).toMatchObject({
      body: "1: " + head,
      note: "(Showing text through line 1, column 1066 of 1 lines. Use offset=1, column=1067 to continue.)",
    })
    const next = await (await ReadTool.init()).execute({ filePath: files[0], offset: 1, column: 1067 }, ctx)
    expect(next.metadata).toMatchObject({ preview: tail, startColumn: 1067, endColumn: (head + tail).length })
  })
})

test.each(["single", "batch"] as const)("a %s read commits file revisions only after scoped instructions succeed", async kind => {
  await scope(async (directory, ctx) => {
    const nested = path.join(directory, "nested")
    const target = path.join(nested, "source.txt")
    const other = path.join(directory, "other.txt")
    const rule = path.join(nested, "AGENTS.md")
    const reference = path.join(nested, "guide.md")
    const reader = await ReadTool.init()
    const writer = await WriteTool.init()
    await fs.mkdir(nested)
    await fs.writeFile(target, "original")
    if (kind === "batch") {
      await nativeTask(ctx, directory)
      await fs.writeFile(other, "previous")
      await reader.execute({ filePath: other }, ctx)
      await fs.writeFile(other, "external change")
    }
    await fs.writeFile(rule, "Read the guide\n@./guide.md\n")
    await fs.writeFile(reference, "Keep the header")
    const input = kind === "batch" ? { files: [other, target] } : { filePath: target }
    const diagnostic = `Failed to read instruction file ${reference}`
    // Only regular files are instruction sources. Fail the selected read
    // after resolution, then retry against the same physical file.
    const readText = Filesystem.readText
    const failure = spyOn(Filesystem, "readText").mockImplementation(async file => {
      if (file === reference) throw new Error("instruction read interrupted")
      return readText(file)
    })
    try {
      if (kind === "single") {
        const { state, content } = await readTurn(directory, ctx.sessionID, { filePath: target })
        expect(state).toMatchObject({ status: "error", failure: { message: expect.stringContaining(diagnostic) } })
        expect(content).toContain(diagnostic)
      } else await expect(reader.execute(input, ctx)).rejects.toThrow(diagnostic)
    } finally {
      failure.mockRestore()
    }
    if (kind === "batch") {
      const conflict = await writer.execute({ filePath: other, content: "new" }, ctx).catch(error => error)
      expect(conflict).toMatchObject({ name: "FileWriteConflictError", data: { path: other } })
      expect(await fs.readFile(other, "utf8")).toBe("external change")
    }
    await expect(writer.execute({ filePath: target, content: "new" }, ctx)).rejects.toThrow(
      `You must read file ${target} before overwriting it. Use the Read tool first`,
    )
    expect(await fs.readFile(target, "utf8")).toBe("original")

    const retry = await reader.execute(input, ctx)
    expect(retry.output).toContain("Keep the header")
    expect(retry.metadata).toMatchObject({ loaded: [rule, reference] })
    const saved = await writer.execute({ filePath: target, content: "updated" }, ctx)
    expect(saved.metadata.filediff).toMatchObject({ before: "original", after: "updated" })
    expect(await fs.readFile(target, "utf8")).toBe("updated")
  })
})

for (const operation of ["write", "edit"] as const) {
  test(`${operation} reports a real content conflict when an external edit retains the original mtime`, async () => {
    await scope(async (directory, ctx) => {
      const target = path.join(directory, "shared.txt"),
        old = "alpha\n",
        external = "alpha\n外部修改\n"
      await fs.writeFile(target, old)
      const before = await fs.stat(target)
      const read = await (await ReadTool.init()).execute({ filePath: target }, ctx)
      expect(read.metadata.readType).toBe("text")
      await fs.writeFile(target, external)
      await fs.utimes(target, before.atime, before.mtime)
      const outcome = await (
        operation === "write"
          ? (await WriteTool.init()).execute({ filePath: target, content: "rewritten\n" }, ctx)
          : (await EditTool.init()).execute({ filePath: target, oldString: "alpha", newString: "rewritten" }, ctx)
      ).catch((error) => error)
      console.log(
        "OBSERVED_CONTENT_CONFLICT",
        JSON.stringify({ operation, outcome: outcome.name ?? "success", actual: await fs.readFile(target, "utf8") }),
      )
      expect(outcome).toMatchObject({ name: "FileWriteConflictError", data: { path: target } })
      expect(await fs.readFile(target, "utf8")).toBe(external)
      await (await ReadTool.init()).execute({ filePath: target }, ctx)
      const saved = await (await WriteTool.init()).execute({ filePath: target, content: external + "本次提交\n" }, ctx)
      expect({ after: fullComparison(saved.metadata.filediff).after, actual: await fs.readFile(target, "utf8") }).toEqual({
        after: external + "本次提交\n",
        actual: external + "本次提交\n",
      })
    })
  })
}

test("unchanged bytes with a future file timestamp remain writable after their actual read", async () => {
  await scope(async (directory, ctx) => {
    const target = path.join(directory, "future.txt")
    await fs.writeFile(target, "original\n")
    const future = new Date(Date.now() + 86_400_000)
    await fs.utimes(target, future, future)
    await (await ReadTool.init()).execute({ filePath: target }, ctx)
    const saved = await (await WriteTool.init()).execute({ filePath: target, content: "saved\n" }, ctx)
    expect({ after: fullComparison(saved.metadata.filediff).after, actual: await fs.readFile(target, "utf8") }).toEqual({
      after: "saved\n",
      actual: "saved\n",
    })
  })
})

test("native Task reads retain the exact file revision before a later edit", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory)
    const target = path.join(directory, "task.txt")
    await fs.writeFile(target, "initial\n")
    const before = await fs.stat(target)
    await (await ReadTool.init()).execute({ filePath: target }, ctx)
    await fs.writeFile(target, "task external\n")
    await fs.utimes(target, before.atime, before.mtime)
    const outcome = await (await WriteTool.init())
      .execute({ filePath: target, content: "task overwritten\n" }, ctx)
      .catch((error) => error)
    expect(outcome).toMatchObject({ name: "FileWriteConflictError", data: { path: target } })
    expect(await fs.readFile(target, "utf8")).toBe("task external\n")
  })
})

test("a Task codebase range error keeps the actual read-required write contract", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory)
    const target = path.join(directory, "range.txt")
    await fs.writeFile(target, "only line\n")
    const reader = exactTool(createCodebaseToolFactory(directory), "read")
    const options = { toolCallId: "range", messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID } }
    const result = await reader.execute({ filePath: "range.txt", offset: 99 }, options)
    expect(result).toBe("Error reading file: Offset 99 is out of range for this file (1 lines)")
    const outcome = await (await WriteTool.init())
      .execute({ filePath: target, content: "overwritten\n" }, ctx)
      .catch((error) => error)
    expect(outcome).toMatchObject({
      name: "Error",
      message: `You must read file ${target} before overwriting it. Use the Read tool first`,
    })
    expect(await fs.readFile(target, "utf8")).toBe("only line\n")
  })
})

test("a successful Task codebase read observes the same byte version used by the native writer", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory)
    const target = path.join(directory, "codebase.txt")
    await fs.writeFile(target, "observed\n")
    const reader = exactTool(createCodebaseToolFactory(directory), "read")
    const options = { toolCallId: "codebase", messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID } }
    expect(await reader.execute({ filePath: "codebase.txt" }, options)).toBe("1: observed\n\n(End of file - total 1 lines)")
    const saved = await (await WriteTool.init()).execute({ filePath: target, content: "updated\n" }, ctx)
    expect({ before: fullComparison(saved.metadata.filediff).before, actual: await fs.readFile(target, "utf8") }).toEqual({
      before: "observed\n",
      actual: "updated\n",
    })
  })
})

test.each(["conversation", "task"] as const)("a %s text read preserves valid original characters and returns the strict invalid-byte contract", async kind => {
  await scope(async (directory, ctx) => {
    if (kind === "task") await nativeTask(ctx, directory)
    const text = "\ufeff原字面�🙂\r\n末行\r\n"
    const valid = path.join(directory, "literal.txt")
    const invalid = path.join(directory, "invalid.txt")
    await fs.writeFile(valid, text)
    await fs.writeFile(invalid, Buffer.from([0xff]))
    if (kind === "task") {
      const reader = exactTool(createCodebaseToolFactory(directory), "read")
      const options = { toolCallId: "encoding", messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID } }
      expect(await reader.execute({ filePath: "literal.txt" }, options)).toBe("1: \ufeff原字面�🙂\n2: 末行\n\n(End of file - total 2 lines)")
      expect(await reader.execute({ filePath: "invalid.txt" }, options)).toBe("Error reading file: Invalid utf-8 text")
    } else {
      const reader = await ReadTool.init()
      const result = await reader.execute({ filePath: valid }, ctx)
      expect(result.output).toBe(`<path>${valid}</path>\n<type>file</type>\n<content>\n1: \ufeff原字面�🙂\n2: 末行\n\n(End of file - total 2 lines)\n</content>`)
      expect(result.metadata).toMatchObject({ readType: "text", lines: 2, totalLines: 2, truncated: false })
      expect(await reader.execute({ filePath: invalid }, ctx).catch(error => error)).toMatchObject({ name: "TextDecodingError", code: "INVALID_TEXT_ENCODING", encoding: "utf-8", message: "Invalid utf-8 text" })
    }
    const writer = await WriteTool.init()
    expect(await writer.execute({ filePath: invalid, content: "new text\n" }, ctx).catch(error => error)).toMatchObject({
      name: "Error", message: `You must read file ${invalid} before overwriting it. Use the Read tool first`,
    })
    const saved = await writer.execute({ filePath: valid, content: text + "saved\n" }, ctx)
    expect({ before: fullComparison(saved.metadata.filediff).before, actual: await fs.readFile(valid, "utf8") }).toEqual({ before: text, actual: text + "saved\n" })
  })
})

test("a native Task codebase read continues the original long line and observes its complete byte version", async () => {
  await scope(async (directory, ctx) => {
    await nativeTask(ctx, directory)
    const target = path.join(directory, "long-codebase.txt")
    const content = "a".repeat(1999) + "🙂tail\r\nnext\r\n"
    await fs.writeFile(target, content)
    const reader = exactTool(createCodebaseToolFactory(directory), "read")
    const options = { toolCallId: "long-codebase", messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID } }
    expect(await reader.execute({ filePath: "long-codebase.txt" }, options)).toBe(
      `1: ${"a".repeat(1999)}\n\n(Showing text through line 1, column 1999 of 2 lines. Use offset=1, column=2000 to continue.)`,
    )
    expect(await reader.execute({ filePath: "long-codebase.txt", offset: 1, column: 2000 }, options)).toBe(
      "1: 🙂tail\n\n(Showing line 1, columns 2000-2005. Use offset=2 to continue.)",
    )
    expect(await reader.execute({ filePath: "long-codebase.txt", offset: 2 }, options)).toBe("2: next\n\n(End of file - total 2 lines)")
    const saved = await (await WriteTool.init()).execute({ filePath: target, content: content + "saved\n" }, ctx)
    expect({ before: fullComparison(saved.metadata.filediff).before, actual: await fs.readFile(target, "utf8") }).toEqual({ before: content, actual: content + "saved\n" })
  })
})

test.each(["conversation", "task"] as const)("a %s read reports late NUL and retains the read-required write contract", async kind => {
  await scope(async (directory, ctx) => {
    if (kind === "task") await nativeTask(ctx, directory)
    const target = path.join(directory, "nul.txt")
    const bytes = Buffer.from("first\n" + "x".repeat(70_000) + "\0", "utf8")
    await fs.writeFile(target, bytes)
    const message = `Cannot read binary file: ${target} (NUL byte at offset 70006)`
    if (kind === "task") {
      const reader = exactTool(createCodebaseToolFactory(directory), "read")
      const options = { toolCallId: "nul", messages: [], context: {}, opencorvus: { sessionID: ctx.sessionID } }
      expect(await reader.execute({ filePath: "nul.txt", limit: 1 }, options)).toBe(`Error reading file: ${message}`)
    } else {
      expect(await (await ReadTool.init()).execute({ filePath: target, limit: 1 }, ctx).catch(error => error)).toMatchObject({
        name: "BinaryTextFileError", code: "BINARY_TEXT_FILE", reason: "nul", byteOffset: 70_006, message,
      })
    }
    expect(await (await WriteTool.init()).execute({ filePath: target, content: "rewritten\n" }, ctx).catch(error => error)).toMatchObject({
      name: "Error", message: `You must read file ${target} before overwriting it. Use the Read tool first`,
    })
    expect(await fs.readFile(target)).toEqual(bytes)
    const literal = "待处理\\0待复核\nNUL,0,null\n"
    await fs.writeFile(target, literal)
    const read = await (await ReadTool.init()).execute({ filePath: target }, ctx)
    expect(read.metadata).toMatchObject({ readType: "text", lines: 2, totalLines: 2, truncated: false })
    expect(read.sources![0]).toMatchObject({ path: target, snippet: "待处理\\0待复核\nNUL,0,null" })
    const saved = await (await WriteTool.init()).execute({ filePath: target, content: literal + "saved\n" }, ctx)
    expect({ before: fullComparison(saved.metadata.filediff).before, actual: await fs.readFile(target, "utf8") }).toEqual({ before: literal, actual: literal + "saved\n" })
  })
})

test("an observer's later file update is compared with the writer's actual captured commit", async () => {
  await scope(async (directory, ctx) => {
    const target = path.join(directory, "observer.txt")
    const unsubscribe = Bus.subscribe(File.Event.Edited, async (event) => {
      if (event.properties.file === target) await fs.writeFile(target, "observer update\n")
    })
    const writer = await WriteTool.init()
    let saved: Awaited<ReturnType<typeof writer.execute>>
    try {
      saved = await writer.execute({ filePath: target, content: "writer commit\n" }, ctx)
    } finally {
      unsubscribe()
    }
    expect(fullComparison(saved.metadata.filediff).after).toBe("writer commit\n")
    expect(await fs.readFile(target, "utf8")).toBe("observer update\n")
    const outcome = await writer
      .execute({ filePath: target, content: "next writer commit\n" }, ctx)
      .catch((error) => error)
    expect(outcome).toMatchObject({ name: "FileWriteConflictError", data: { path: target } })
  })
})

test("parallel Sessions retain their own read versions and a fresh read admits the successor edit", async () => {
  await scope(async (directory, first) => {
    const second = await context(directory),
      target = path.join(directory, "sessions.txt")
    await fs.writeFile(target, "shared\n")
    const reader = await ReadTool.init()
    await Promise.all([reader.execute({ filePath: target }, first), reader.execute({ filePath: target }, second)])
    await (await WriteTool.init()).execute({ filePath: target, content: "first session\n" }, first)
    const writer = await WriteTool.init()
    const outcome = await writer
      .execute({ filePath: target, content: "second stale\n" }, second)
      .catch((error) => error)
    expect(outcome).toMatchObject({ name: "FileWriteConflictError", data: { path: target } })
    await reader.execute({ filePath: target }, second)
    const saved = await writer.execute({ filePath: target, content: "second refreshed\n" }, second)
    expect({ before: fullComparison(saved.metadata.filediff).before, actual: await fs.readFile(target, "utf8") }).toEqual({
      before: "first session\n",
      actual: "second refreshed\n",
    })
  })
})
