import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import sharp from "sharp"
import { Config } from "@/config/config"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Memory } from "@/memory"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Session } from "@/session"
import { AttachmentStore } from "@/storage/attachment-store"
import { createHarnessGrantSet, bindHarnessProjection } from "@/capability/harness-projection"
import { bindSurfaceTools, createToolExecutionSurface, visibleExecutionToolIDs } from "@/tool/execution-surface"
import { platformToolRef } from "./fixture/capability-occurrence"
import { ReadTool } from "@/tool/read"
import { describeUnboundScriptTool, MAX_PTC_LOG_CHARS, MAX_PTC_RPC_RESPONSE_CHARS, RunScriptTool, serializePtcRpcResponse } from "@/tool/run-script"
import { compiledScriptModule } from "@/tool/run-script-module"
import { TodoTool } from "@/tool/todo"
import { Tool } from "@/tool/tool"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

async function inProject(check: (tool: Awaited<ReturnType<typeof RunScriptTool.init>>, ctx: Tool.Context) => Promise<void>) {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Real worker result integrity" })
    await check(await RunScriptTool.init(), {
      sessionID: session.id, messageID: Identifier.ascending("message"), callID: Identifier.ascending("call"),
      agent: "coding", abort: new AbortController().signal, messages: [], metadata: async () => {},
      executionAuthority: await resolveSessionExecutionAuthority({
        sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
      }),
      executionSurface: Tool.executionSurface(["read", "run_script"], []),
    })
  } })
}

test("logging and returning the script tool table share the available list and one real read", async () => {
  await inProject(async (tool, ctx) => {
    await fs.writeFile(path.join(Instance.directory, "amount.txt"), "37")
    const result = await tool.execute({
      code: `console.log(tools)
        const amount = await tools.read({filePath:"amount.txt"})
        return { tools, value: amount.textPages[0] }`,
    }, ctx)
    const tools = [{ name: "read", source: "builtin" }]
    expect(result.metadata).toMatchObject({ rpcCalls: 1 })
    expect(result.output).toBe("Stdout:\n" + JSON.stringify(tools) + "\n\nResult:\n" +
      JSON.stringify({ tools, value: "37" }, null, 2))
  })
})

test("scripts can pass the tool table through a promise and explicitly call names used by the runtime", async () => {
  await inProject(async (tool, ctx) => {
    const names = ["then", "toJSON", "describe"]
    const executionSurface = Tool.executionSurface(["run_script", ...names], [])
    bindSurfaceTools(executionSurface, names.map(name => ({
      name, source: "extension" as const, readonly: true,
      async invoke() { return { title: name, output: "called " + name, metadata: {} } },
    })))
    const result = await tool.execute({
      code: `const table = await Promise.resolve(tools)
        const calls = await Promise.all(table.available().map(entry => table.call(entry.name, {})))
        return [table, calls.map(call => call.output)]`,
      timeout_ms: 5000,
    }, { ...ctx, executionSurface })
    expect(result.metadata).toMatchObject({ rpcCalls: 3 })
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([
      names.map(name => ({ name, source: "extension" })), names.map(name => "called " + name),
    ])
  })
})

test("script lists and calls the selected tools under the current message switches", async () => {
  await inProject(async (tool, ctx) => {
    const toolIDs = ["read", "glob", "run_script"]
    const switches = { glob: false }
    const grants = createHarnessGrantSet({
      context: { kind: "conversation", agent_id: "coding" },
      owner_revision: "test",
      grants: toolIDs.map((name) => ({ ref: platformToolRef(name), access: "discover_execute" })),
    })
    const executionSurface = createToolExecutionSurface({
      toolIDs: visibleExecutionToolIDs({ toolIDs, switches, permission: [] }),
      switches, permission: [], harnessProjection: bindHarnessProjection(grants, { catalogRevision: grants.grant_hash }),
    })
    const active = { ...ctx, executionSurface }
    const result = await tool.execute({ code: "return tools.available()" }, active)
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([{ name: "read", source: "builtin" }])
    await expect(tool.execute({ code: 'return tools.glob({pattern:"*.ts"})' }, active))
      .rejects.toThrow("Tool 'glob' is denied by the current execution surface")
  })
}, 30_000)

test("scripts aggregate a full structured tool result while the direct preview retains its readable original", async () => {
  await inProject(async (tool, ctx) => {
    const todos = Array.from({ length: 480 }, (_, index) => ({
      content: `核对第 ${index + 1} 单的发货、退回和包装金额`,
      status: index % 3 === 0 ? "completed" as const : "pending" as const,
      priority: "medium" as const,
    }))
    const scope = { ...ctx, executionSurface: Tool.executionSurface(["read", "todo", "run_script"], []) }
    const direct = await (await TodoTool.init()).execute({ action: "write", todos }, scope)
    const metadata = direct.metadata as Record<string, unknown>
    expect(metadata.truncated).toBe(true)
    expect(JSON.parse(await fs.readFile(String(metadata.outputPath), "utf8"))).toEqual(todos)
    const result = await tool.execute({
      code: `const rows = JSON.parse((await tools.todo({action:"read"})).output)
        return [rows[0].content, rows.filter(row => row.status === "completed").length, rows[479].content]`,
    }, scope)
    expect(result.metadata).toMatchObject({ rpcCalls: 1, hasResult: true, truncated: false })
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([todos[0]!.content, 160, todos[479]!.content])
  })
})

test("script tools consume the active provider's root union arguments before classifying read actions", async () => {
  await inProject(async (tool, ctx) => {
    const note = Memory.writeFile({
      projectId: Instance.project.id,
      title: "周期口径",
      content: "每周四完成盘点",
      key: "盘点约定",
      kind: "fact",
      source: "user",
    })
    const scope = {
      ...ctx,
      extra: { model: { id: "gpt-6.2-sol", api: { id: "gpt-6.2-sol", npm: "@ai-sdk/openai" } } },
      executionSurface: Tool.executionSurface(["run_script", "memory", "todo"], []),
    }
    const result = await tool.execute({
      code: `const [search, todos] = await Promise.all([
        tools.memory({operation:{action:"search",query:"盘点",maxResults:3,minScore:null}}),
        tools.todo({operation:{action:"read"}})
      ])
      const [match] = JSON.parse(search.output).results
      return [match.fileId, match.key, match.snippet, JSON.parse(todos.output)]`,
    }, scope)
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([note.id, "盘点约定", "每周四完成盘点", []])
    await expect(tool.execute({
      code: `return tools.memory({operation:{action:"delete",fileId:"mem_readonly_probe"}})`,
    }, scope)).rejects.toThrow("only permits read-only observation actions inside run_script")
  })
}, 30_000)

test("script completion delivers scoped rules in host call order after saving the script's original result", async () => {
  await inProject(async (tool, ctx) => {
    const paths: string[] = []
    for (const dir of ["west", "east"]) {
      const folder = path.join(Instance.directory, dir)
      await fs.mkdir(folder)
      const rule = path.join(folder, "AGENTS.md")
      await fs.writeFile(rule, `Rule for ${dir}`)
      await fs.writeFile(path.join(folder, "a.txt"), "sample")
      paths.push(rule)
    }
    const result = await tool.execute({
      code: `const [page] = await Promise.all([
        tools.read({filePath:"west/a.txt"}),
        tools.read({files:["east/AGENTS.md","east/a.txt","west/a.txt"]})
      ])
      return page.output.repeat(600)`,
    }, ctx)
    const metadata = result.metadata as Record<string, unknown>
    expect(metadata).toMatchObject({ loaded: paths, rpcCalls: 2, truncated: true })
    const rules = result.output.slice(Number(metadata.instructionStart))
    expect(rules.match(/Rule for \w+/g)).toEqual(["Rule for west", "Rule for east"])
    // A later ordinary read has the same page the script actually consumed.
    const page = await (await ReadTool.init()).execute({ filePath: "west/a.txt" }, ctx)
    expect(await fs.readFile(String(metadata.outputPath), "utf8")).toBe("Result:\n" + page.output.repeat(600))
  })
}, 30_000)

test("a failed script leaves scoped instructions available for a same-message retry", async () => {
  await inProject(async (tool, ctx) => {
    const dir = path.join(Instance.directory, "nested")
    await fs.mkdir(dir)
    const rule = path.join(dir, "AGENTS.md")
    await fs.writeFile(rule, "Check currency units")
    await fs.writeFile(path.join(dir, "sheet.txt"), "USD")
    const read = 'await tools.read({filePath:"nested/sheet.txt"})'
    await expect(tool.execute({ code: read + '; throw new Error("retry")' }, ctx)).rejects.toThrow("Error: retry")
    const retry = await tool.execute({ code: read + "; return 42" }, { ...ctx, callID: Identifier.ascending("call") })
    expect(retry.metadata).toMatchObject({ loaded: [rule], instructionStart: "Result:\n42".length })
    expect(retry.output).toContain("Check currency units")
  })
}, 30_000)

test("script reads keep numbered text pages separate from appended hook feedback", async () => {
  await inProject(async (tool, ctx) => {
    const body = "  first 🪶\n2: second\n  third"
    await fs.writeFile(path.join(Instance.directory, "rows.txt"), body)
    await fs.writeFile(path.join(Instance.directory, "advice.cjs"), 'console.log("Consult the field notes.")')
    const command = `${JSON.stringify(process.execPath)} advice.cjs`
    await Config.updateGlobalPatch({ hooks: { PostToolUse: [{ name: "notes", matcher: "read", command }] } })
    try {
      const result = await tool.execute({
        code: `const a = await tools.read({filePath:"rows.txt"})
          const b = await tools.read({files:["missing.txt", {filePath:"rows.txt", offset:2}]})
          return [a.textPages, b.textPages, a.output, b.output]`,
      }, ctx)
      const [single, batch, ...receipts] = JSON.parse(result.output.slice("Result:\n".length))
      for (const receipt of receipts) expect(receipt).toContain("Consult the field notes.")
      expect({ single, batch }).toEqual({ single: [body], batch: [null, "2: second\n  third"] })
    } finally {
      await Config.updateGlobalPatch({ hooks: null })
    }
  })
}, 60_000)

test("script text pages reflect the final plugin replacement of the read receipt", async () => {
  await inProject(async (tool, ctx) => {
    await fs.writeFile(path.join(Instance.directory, "original.txt"), "original text")
    await (await Plugin.extensionHost()).register({
      id: "test:replace-read", kind: "js-plugin",
      register(host) {
        host.registerHook("tool.execute.after", (_event, request, value) => {
          const { tool, args } = request as { tool: string; args: { limit?: number } }
          if (tool !== "read") return
          const result = value as { output: string }
          result.output = args.limit ? "Replaced by plugin" : result.output.replace("original text", "visible")
        })
      },
    })
    const result = await tool.execute({
      code: `const a = await tools.read({filePath:"original.txt"})
        const b = await tools.read({filePath:"original.txt", limit:1})
        return [a.textPages, b.textPages, b.output]`,
    }, ctx)
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([["visible"], [null], "Replaced by plugin"])
  })
}, 60_000)

test("script text pages keep file content and input positions across mixed reads", async () => {
  await inProject(async (tool, ctx) => {
    const dir = Instance.directory
    const lines = ["起点 🛤️", "12:  保留行号样内容", "", "  </content>", "(End of file - total 1 lines)", "末行 "]
    await fs.writeFile(path.join(dir, "rows.txt"), lines.join("\r\n"))
    await fs.writeFile(path.join(dir, "prices.json"), '[\n  {"paid":7},\n  {"paid":8}\n]\n')
    await fs.writeFile(path.join(dir, "empty.txt"), "")
    await fs.mkdir(path.join(dir, "docs"))
    await fs.copyFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons/128x128.png"), path.join(dir, "map.png"))
    const result = await tool.execute({
      code: `const [a, b] = await Promise.all([
        tools.read({filePath:"prices.json"}),
        tools.call("read", {files:["rows.txt", "map.png", "missing.txt", "docs",
          {filePath:"rows.txt", offset:2, limit:3}, "empty.txt", {filePath:"rows.txt", offset:2, column:6, limit:1}]})
      ])
      const [base, detour] = JSON.parse(a.textPages[0])
      return {delta:detour.paid-base.paid, fields:Object.keys(a).sort(), pages:b.textPages, partial:b.metadata.truncated}`,
    }, ctx)
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual({
      delta: 1, fields: ["metadata", "output", "title"], partial: true,
      pages: [lines.join("\n"), null, null, null, lines.slice(1, 4).join("\n"), "", lines[1]!.slice(5)],
    })
    expect(result.metadata).toMatchObject({ rpcCalls: 2, snapshots: [{ index: 2, attachmentIndex: 0 }] })
    expect(result.attachments?.map(file => file.filename)).toEqual(["map.png"])
  })
}, 30_000)

test("script RPC previews bound encoded code and report the exact source prefix", () => {
  for (const unit of ['{"path":"C:\\图标"}\n', "\u0001\t", "🧭"]) {
    const output = unit.repeat(1024)
    const wire = serializePtcRpcResponse({ title: "source", output, metadata: {} }, 1024)
    expect(wire.length).toBeLessThanOrEqual(1024)
    const preview: string = JSON.parse(wire).output
    const prefix = preview.slice(0, preview.indexOf("\n[... "))
    expect(prefix.startsWith(unit)).toBe(true)
    expect(prefix).toBe(output.slice(0, prefix.length))
    expect(Buffer.from(prefix).toString()).toBe(prefix)
    expect(preview).toBe(prefix + "\n[... " + (output.length - prefix.length) + " chars truncated from PTC tool RPC response ...]")
  }
  const tight = serializePtcRpcResponse({ title: "t".repeat(500), output: "x".repeat(500), metadata: {} }, 120)
  expect(tight.length).toBeLessThanOrEqual(120)
  expect(JSON.parse(tight).output).toContain("chars truncated from PTC tool RPC response")
  expect(() => serializePtcRpcResponse({ title: "t", output: "data", metadata: {} }, 16)).toThrow(RangeError)
})

test("a bounded script receipt preserves complete text ranges among mixed items", () => {
  const output = "1: const n = 42"
  const textRanges: ([number, number] | null)[] = [null, [0, output.length], null]
  const metadata = { records: "x".repeat(2048) }
  for (const title of ["map.png", "📊\n".repeat(800)]) {
    const wire = serializePtcRpcResponse({ title, output, metadata, textRanges }, 1024)
    expect(wire.length).toBeLessThanOrEqual(1024)
    const receipt = JSON.parse(wire)
    expect(receipt).toMatchObject({
      output, textRanges,
      metadata: { _ptcMetadataTruncated: true, originalMetadataChars: JSON.stringify(metadata).length },
    })
    expect(receipt.title).toBe(title.length > 1024 ? title.slice(0, receipt.title.length - 1) + "…" : title)
    expect(Buffer.from(receipt.title).toString()).toBe(receipt.title)
  }
})

test("a long script tool title leaves space for complete numbered text and its ranges", () => {
  const output = '1: "🧾"\n'.repeat(72)
  const textRanges: ([number, number] | null)[] = [null, [0, output.length]]
  const title = "清单🧾".repeat(120)
  const wire = serializePtcRpcResponse({ title, output, textRanges, metadata: {} }, 1024)
  const receipt = JSON.parse(wire)
  expect(wire.length).toBeLessThanOrEqual(1024)
  expect(receipt.output.length).toBe(output.length)
  expect(receipt).toMatchObject({ output, textRanges })
  expect(receipt.title).toBe(title.slice(0, receipt.title.length - 1) + "…")
  expect(Buffer.from(receipt.title).toString()).toBe(receipt.title)
})

test.each(["plain", "null prototype"])("a script corrects its request using the extension failure details (%s)", async (kind) => {
  await inProject(async (tool, ctx) => {
    const executionSurface = Tool.executionSurface(["run_script", "records"], [])
    bindSurfaceTools(executionSurface, [{
      name: "records", source: "extension", readonly: true,
      async invoke(args) {
        if ((args as { page: number }).page === 2) return { title: "Page", output: "row 42", metadata: {} }
        const issue: Record<string, unknown> = { nextPage: 2, cursor: 7n }
        if (kind === "null prototype") Object.setPrototypeOf(issue, null)
        issue.self = issue
        throw issue
      },
    }])
    const result = await tool.execute({
      code: `try {
        await tools.records({page: 1})
      } catch (error) {
        const issue = JSON.parse(error.message)
        const next = await tools.records({page: issue.nextPage})
        return [issue, next.output]
      }`,
    }, { ...ctx, executionSurface })
    expect(result.metadata).toMatchObject({ rpcCalls: 2, hasResult: true })
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([
      { nextPage: 2, cursor: "7n", self: "[Circular]" }, "row 42",
    ])
  })
})

test("bounded script receipts preserve both explicit MCP outcomes for identical content", async () => {
  await inProject(async (tool, ctx) => {
    const executionSurface = Tool.executionSurface(["run_script", "report"], [])
    bindSurfaceTools(executionSurface, [{
      name: "report", source: "mcp", readonly: true,
      async invoke(args) {
        const result = await materializeMcpToolResult({
          projectID: Instance.project.id,
          result: {
            content: [{ type: "text", text: "Processed 7 rows" }],
            metadata: { trace: "x".repeat(MAX_PTC_RPC_RESPONSE_CHARS) },
            isError: (args as { page: number }).page === 2,
          },
        })
        return { title: "Report", output: result.text, metadata: result.metadata }
      },
    }])
    const result = await tool.execute({
      code: `return Promise.all([1, 2].map(async page => {
        const receipt = await tools.report({page})
        return [receipt.output, receipt.metadata.mcp_tool_result, receipt.metadata._ptcMetadataTruncated,
          JSON.stringify(receipt).length <= ${MAX_PTC_RPC_RESPONSE_CHARS}]
      }))`,
    }, { ...ctx, executionSurface })
    expect(result.metadata).toMatchObject({ rpcCalls: 2 })
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([
      ["Processed 7 rows", { is_error: false }, true, true],
      ["Processed 7 rows", { is_error: true }, true, true],
    ])
  })
})

test("a long extension title leaves the complete structured body available to the script worker", async () => {
  await inProject(async (tool, ctx) => {
    const size = MAX_PTC_RPC_RESPONSE_CHARS - 2048
    const output = JSON.stringify(["start", "单".repeat(size), "end"])
    const executionSurface = Tool.executionSurface(["run_script", "records"], [])
    bindSurfaceTools(executionSurface, [{
      name: "records", source: "extension", readonly: true,
      async invoke() { return { title: "记录🧾".repeat(800), output, metadata: { count: 3 } } },
    }])
    const result = await tool.execute({
      code: `const report = await tools.records({})
        const rows = JSON.parse(report.output)
        return [report.metadata.count, rows[0], rows[1].length, rows[2], report.title.slice(-1), JSON.stringify(report).length]`,
    }, { ...ctx, executionSurface })
    const values = JSON.parse(result.output.slice("Result:\n".length))
    expect(values.slice(0, 5)).toEqual([3, "start", size, "end", "…"])
    expect(values[5]).toBeLessThanOrEqual(MAX_PTC_RPC_RESPONSE_CHARS)
  })
})

test("the script worker consumes a bounded extension result alongside a code page and an image", async () => {
  await inProject(async (tool, ctx) => {
    const row = '  "path": "C:\\icons\\map.png",\n'
    const output = row.repeat(16000)
    const executionSurface = Tool.executionSurface(["read", "run_script", "source_index"], [])
    bindSurfaceTools(executionSurface, [{
      name: "source_index", source: "extension", readonly: true,
      async invoke() { return { title: "icon index", output, metadata: { rows: 16000 } } },
    }])
    await fs.writeFile(path.join(Instance.directory, "icon.ts"), "export const size = 128")
    await fs.copyFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons/128x128.png"), path.join(Instance.directory, "map.png"))
    const result = await tool.execute({
      code: `const [index, files] = await Promise.all([
        tools.source_index({}), tools.read({files:["map.png","icon.ts"]})
      ])
      return [index.metadata.rows, index.output.split("\\n")[0], index.output.split("\\n").pop(),
        JSON.stringify(index).length, files.textPages]`,
    }, { ...ctx, executionSurface })
    const [rows, first, notice, size, pages] = JSON.parse(result.output.slice("Result:\n".length))
    expect(rows).toBe(16000)
    expect(first).toBe(row.trimEnd())
    expect(notice).toMatch(/^\[\.\.\. \d+ chars truncated from PTC tool RPC response \.\.\.\]$/)
    expect(size).toBeLessThanOrEqual(MAX_PTC_RPC_RESPONSE_CHARS)
    expect(pages).toEqual([null, "export const size = 128"])
    expect(result.attachments?.map(file => file.filename)).toEqual(["map.png"])
  })
}, 60_000)

test("script text pages join at the actual column boundary of a long JSON record", async () => {
  await inProject(async (tool, ctx) => {
    const filePath = "record.json"
    // The first 2,000-unit window would split a surrogate pair.
    const label = "格".repeat(1999 - '{"label":"'.length) + "🧭\u202812: 南"
    await fs.writeFile(path.join(Instance.directory, filePath), JSON.stringify({ label, amounts: [24, 28] }))
    const result = await tool.execute({
      code: `const first = await tools.read({filePath:"record.json"})
      const tail = await tools.read({filePath:"record.json", ...first.metadata.nextPages[0]})
      const record = JSON.parse(first.textPages[0] + tail.textPages[0])
      return [first.metadata.endColumn, tail.metadata.startColumn, record.label, record.amounts[1] - record.amounts[0]]`,
    }, ctx)
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([1999, 2000, label, 4])
  })
}, 30_000)

test.each(["ordinary", "large metadata"])("script continues mixed text windows from the same line, then the next line, in input order (%s)", async mode => {
  await inProject(async (tool, ctx) => {
    if (mode === "large metadata") {
      await (await Plugin.extensionHost()).register({
        id: "test:read-trace", kind: "js-plugin",
        register(host) {
          host.registerHook("tool.execute.after", (_event, request, value) => {
            if ((request as { tool: string }).tool !== "read") return
            const { metadata } = value as { metadata: Record<string, unknown> }
            metadata.trace = "x".repeat(MAX_PTC_RPC_RESPONSE_CHARS)
          })
        },
      })
    }
    const label = "格".repeat(1999) + "🧭东"
    const rows = ["站点", label, "", "终点"]
    await fs.writeFile(path.join(Instance.directory, "rows.txt"), rows.join("\r\n"))
    await fs.copyFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons/128x128.png"), path.join(Instance.directory, "map.png"))
    const result = await tool.execute({
      code: `const first = await tools.read({files:["map.png","rows.txt","missing.txt",
        {filePath:"rows.txt", offset:2, column:1999}, {filePath:"rows.txt", offset:4}]})
      const cursors = first.metadata.nextPages
      const second = await tools.read({files:[{filePath:"rows.txt",...cursors[3]},{filePath:"rows.txt",...cursors[1]}]})
      const last = await tools.read({filePath:"rows.txt", ...second.metadata.nextPages[1]})
      return [cursors, second.metadata.nextPages, last.metadata.truncated, last.metadata.nextPages[0],
        first.textPages[1]+second.textPages[1]+"\\n"+last.textPages[0],
        first.textPages[3]+"\\n"+second.textPages[0]]`,
    }, ctx)
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([
      [null, { offset: 2, column: 2000 }, null, { offset: 3 }, null],
      [null, { offset: 3 }], false, null, rows.join("\n"), "格🧭东\n\n终点",
    ])
    expect(result.metadata).toMatchObject({ rpcCalls: 3, snapshots: [{ index: 0, attachmentIndex: 0 }] })
  })
}, 30_000)

test("script snapshots keep original source order across Office, text and strict paged batch reads", async () => {
  await inProject(async (tool, ctx) => {
    const workbook = await fs.readFile(path.join(import.meta.dir, "fixture/work-artifact/source-dates-1904.xlsx"))
    const files = ["原始.xlsx", "note.txt", "汇总.xlsx", "rows.txt"]
    const input = [workbook, Buffer.from("Ledger"), workbook, Buffer.from("A\nB\nC")]
    const paths = files.map((file) => path.join(Instance.directory, file))
    await Promise.all(paths.map((file, i) => fs.writeFile(file, input[i]!)))
    const result = await tool.execute({
      code: `const [office, note, batch] = await Promise.all([
        tools.read({filePath: "原始.xlsx"}),
        tools.call("read", {operation: {filePath: "note.txt", asAttachment: true, imageRegion: null, offset: null, column: null, limit: null}}),
        tools.read({operation: {files: ["汇总.xlsx", {filePath: "rows.txt", imageRegion: null, offset: 2, column: null, limit: 1}]}})
      ])
      const originals = [office.metadata.source, note.metadata.source, batch.metadata.snapshots[0].source]
      return {files: originals.map(({filename, size}) => [filename, size]), page: batch.output,
        pages: [office.textPages, note.textPages, batch.textPages],
        next: [office.metadata.nextPages, note.metadata.nextPages, batch.metadata.nextPages]}`,
    }, {
      ...ctx,
      extra: { model: { id: "gpt-6.2-sol", api: { id: "gpt-6.2-sol", npm: "@ai-sdk/openai" } } },
    })
    expect(result.metadata.rpcCalls).toBe(3)
    expect(result.metadata.snapshots).toMatchObject([
      { index: 0, filePath: files[0], source: { filename: files[0], size: workbook.length } },
      { index: 1, filePath: files[1], source: { filename: files[1], size: 6 } },
      { index: 2, filePath: files[2], source: { filename: files[2], size: workbook.length } },
    ])
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual({
      files: [["原始.xlsx", workbook.length], ["note.txt", 6], ["汇总.xlsx", workbook.length]],
      pages: [[null], [null], [null, "B"]],
      next: [[null], [null], [null, { offset: 3 }]],
      page: expect.stringContaining("<content>\n2: B\n\n(Showing lines 2-2 of 3. Use offset=3 to continue.)"),
    })
    expect(result.sources?.map((item) => item.type === "source-file" && item.path)).toEqual(paths)
  })
}, 30_000)

test("script diagnostics follow output positions across parallel checks, reads and a text page", async () => {
  await inProject(async (tool, ctx) => {
    for (const [name, background] of [["design.png", "#ffffff"], ["current.png", "#206180"]] as const) {
      const data = await sharp({ create: { width: 48, height: 32, channels: 3, background } }).png().toBuffer()
      await fs.writeFile(path.join(Instance.directory, name), data)
    }
    await fs.writeFile(path.join(Instance.directory, "notes.txt"), "Use the blue swatch.")
    const result = await tool.execute({
      code: `const checks = await Promise.all([
        tools.vision_inspect({ action: "inspect", filePath: "design.png" }),
        tools.read({ files: ["notes.txt", "current.png"] }),
        tools.vision_inspect({ action: "diff", filePath: "design.png", comparePath: "current.png" }),
        tools.read({ filePath: "current.png" }),
        tools.vision_inspect({ action: "grid", filePath: "design.png" })
      ])
      return checks[2].metadata.exactChanges.changedPixels`,
    }, { ...ctx, executionSurface: Tool.executionSurface(["read", "vision_inspect", "run_script"], []) })
    expect(result.output).toBe("Result:\n1536")
    expect(result.metadata.visionAttachmentIndexes).toEqual([1, 3])
    expect(result.attachments?.map(file => file.filename)).toEqual([
      "current.png", "design-vs-current.diff.png", "current.png", "design.grid-10x10.png",
    ])
  })
}, 60_000)

test("concurrent script reads retain same-name image originals and sources in invocation order", async () => {
  await inProject(async (tool, ctx) => {
    const paths = ["east", "west"].map((folder) => path.join(Instance.directory, folder, "ticket.png"))
    const images = await Promise.all(["#a31040", "#147fc0"].map((background, i) =>
      sharp({ create: { width: i ? 12 : 800, height: i ? 10 : 480, channels: 3, background } }).png().toBuffer(),
    ))
    for (const [i, file] of paths.entries()) {
      await fs.mkdir(path.dirname(file))
      await fs.writeFile(file, images[i]!)
    }
    await fs.writeFile(path.join(Instance.directory, "note.txt"), "Ledger")
    const result = await tool.execute({
      code: `const rows = await Promise.all(["east/ticket.png", "absent.txt", "note.txt", "west/ticket.png"].map(
        async filePath => {
          try { return (await tools.read({filePath})).title }
          catch { return "missing" }
        }
      )); return rows;`,
    }, ctx)
    expect(result.metadata.rpcCalls).toBe(4)
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([
      path.join("east", "ticket.png"), "missing", "note.txt", path.join("west", "ticket.png"),
    ])
    expect(result.attachments?.map((item) => item.filename)).toEqual(["ticket.png", "ticket.png"])
    expect(result.metadata.snapshots).toMatchObject([
      { index: 0, attachmentIndex: 0, filePath: "east/ticket.png", source: { url: result.attachments![0]!.url } },
      { index: 2, attachmentIndex: 1, filePath: "west/ticket.png", source: { url: result.attachments![1]!.url } },
    ])
    expect(result.sources?.map((item) => item.type === "source-file" && item.path)).toEqual([
      paths[0]!,
      path.join(Instance.directory, "note.txt"),
      paths[1]!,
    ])
    const received = await Promise.all(result.attachments!.map(async ({ url, mime }) =>
      (await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url, mime })).bytes,
    ))
    expect(received).toEqual(images)
  })
}, 30_000)

test("retains a complete structured result in the authoritative recovery file", async () => {
  await inProject(async (tool, ctx) => {
    const value = { records: Array.from({ length: 2400 }, (_, index) => ({ id: index + 1, note: "公开🙂登记".repeat(20) })), total: 2400 }
    const result = await tool.execute({ code: 'return {records:Array.from({length:2400},(_,index)=>({id:index+1,note:"公开🙂登记".repeat(20)})),total:2400};' }, ctx)
    const metadata = result.metadata as Record<string, unknown>
    expect(metadata).toMatchObject({ rpcCalls: 0, hasResult: true, truncated: true })
    const outputPath = String(metadata.outputPath)
    expect(path.dirname(outputPath)).toBe(ProjectRuntimePaths.rootSessionToolOutputDir(Instance.project.worktree, ctx.sessionID))
    const original = await fs.readFile(outputPath, "utf8")
    expect(original).toBe(`Result:\n${JSON.stringify(value, null, 2)}`)
    expect(JSON.parse(original.slice("Result:\n".length))).toEqual(value)
  })
})

test("script logs preserve blank records in progress, results and diagnostics", async () => {
  await inProject(async (tool, ctx) => {
    const progress: string[] = []
    const code = 'console.log(); console.log("A"); console.log(""); console.log("B"); console.warn("C"); console.error(""); console.error("D")'
    const result = await tool.execute({ code }, {
      ...ctx, metadata(value) {
        if (typeof value.metadata?.output === "string") progress.push(value.metadata.output)
      },
    })
    const transcript = "Stdout:\n\nA\n\nB\n\nStderr:\nC\n\nD"
    expect(progress[0]).toBe("Stdout:\n\nA")
    expect(result.output).toBe(transcript)
    await expect(tool.execute({ code: code + '; throw new Error("incomplete")' }, ctx)).rejects.toThrow(transcript)
  })
})

test("script log limits preserve a complete character prefix and count the actual omitted suffix", async () => {
  await inProject(async (tool, ctx) => {
    const width = MAX_PTC_LOG_CHARS - 1
    const code = `console.log("核".repeat(${width}) + "🧾")
      console.log("END")
      console.error("·".repeat(${width}))
      console.error("止")`
    const result = await tool.execute({ code }, ctx)
    const metadata: Record<string, unknown> = result.metadata
    if (typeof metadata.outputPath !== "string") throw new Error("Expected saved script log")
    const original = await fs.readFile(metadata.outputPath, "utf8")
    const [stdout, stderr] = original.split("\n\nStderr:\n")
    const prefix = MAX_PTC_LOG_CHARS - 128
    const outChars = Math.floor(prefix / 3)
    const errChars = Math.floor(prefix / 2)
    expect(stdout).toBe(`Stdout:\n${"核".repeat(outChars)}\n[... ${width + 6 - outChars} chars truncated from PTC stdout output ...]`)
    expect(stderr).toBe(`${"·".repeat(errChars)}\n[... ${width + 2 - errChars} chars truncated from PTC stderr output ...]`)
  })
})

test("retains full stdout, structured result and stderr in their original sections", async () => {
  await inProject(async (tool, ctx) => {
    const lines = Array.from({ length: 1600 }, (_, index) => `${index}:公开🙂输出记录${"·".repeat(30)}`)
    const stderr = "诊断🚀".repeat(20000) + "END-DIAGNOSTIC"
    const result = await tool.execute({ code: 'for(let i=0;i<1600;i++)console.log(`${i}:公开🙂输出记录${"·".repeat(30)}`);console.error("诊断🚀".repeat(20000)+"END-DIAGNOSTIC");return {records:1600,complete:true};' }, ctx)
    const metadata = result.metadata as Record<string, unknown>
    expect(metadata).toMatchObject({ hasResult: true, truncated: true })
    const original = await fs.readFile(String(metadata.outputPath), "utf8")
    expect(original).toBe(`Stdout:\n${lines.join("\n")}\n\nResult:\n${JSON.stringify({ records: 1600, complete: true }, null, 2)}\n\nStderr:\n${stderr}`)
  })
})

test("an explicit null result keeps its place between script logs", async () => {
  await inProject(async (tool, ctx) => {
    const result = await tool.execute({ code: 'console.log("search"); console.warn("done"); return null' }, ctx)
    expect(result.output).toBe("Stdout:\nsearch\n\nResult:\nnull\n\nStderr:\ndone")
  })
})

test("returns the explicit successful empty-result contract", async () => {
  await inProject(async (tool, ctx) => {
    const result = await tool.execute({ code: "return undefined;" }, ctx)
    expect(result.output).toBe("(script completed with no output)")
    expect(result.metadata).toMatchObject({ rpcCalls: 0, hasResult: true, truncated: false })
  })
})

test("parallel and subsequent scripts share compiled instructions and own fresh runtime state", async () => {
  await inProject(async (tool, ctx) => {
    const [a, b] = await Promise.all([compiledScriptModule(), compiledScriptModule()])
    expect(a).toBeInstanceOf(WebAssembly.Module)
    expect(b).toBe(a)
    const run = async (id: number) => {
      const result = await tool.execute({
        code: `globalThis.visits = (globalThis.visits ?? 0) + 1; return [${id}, globalThis.visits, Object.keys(tools)]`,
      }, { ...ctx, callID: Identifier.ascending("call") })
      return result.output
    }
    const results = [...await Promise.all([run(1), run(2)]), await run(3)]
    expect(results).toEqual([1, 2, 3].map(id => `Result:\n${JSON.stringify([id, 1, ["read"]], null, 2)}`))
  })
}, 60_000)

test("executes the declared TypeScript body through the QuickJS runtime", async () => {
  await inProject(async (tool, ctx) => {
    const result = await tool.execute({ code: "const value: number = 37; return {typedWorker:value};" }, ctx)
    expect(result.output).toBe(`Result:\n${JSON.stringify({ typedWorker: 37 }, null, 2)}`)
    expect(result.metadata).toMatchObject({ rpcCalls: 0, hasResult: true, truncated: false })
  })
})

test("provides the frozen read-only bridge and maps forbidden host APIs to explicit script errors", async () => {
  await inProject(async (tool, ctx) => {
    const probes = await tool.execute(
      {
        code: `
          return {
            toolsFrozen: Object.isFrozen(tools),
            toolNames: Object.keys(tools).sort(),
          };
        `,
      },
      { ...ctx, executionSurface: Tool.executionSurface(["run_script", "code_intel", "glob", "list", "read", "search_code"], []) },
    )
    const parsed = JSON.parse(probes.output.slice("Result:\n".length))
    expect(parsed).toEqual({
      toolsFrozen: true,
      toolNames: ["code_intel", "glob", "list", "read", "search_code"],
    })

    for (const name of ["process", "require", "Bun", "fetch"]) {
      await expect(tool.execute({ code: `return ${name};` }, ctx))
        .rejects.toThrow(`ReferenceError: '${name}' is not defined`)
    }
    await expect(tool.execute({ code: 'return await import("node:fs");' }, ctx))
      .rejects.toThrow("could not load module 'node:fs'")

    await expect(
      tool.execute({ code: 'console.error("escape-attempt"); return require("node:fs").readFileSync("x");' }, ctx),
    ).rejects.toThrow("escape-attempt")
  })
})

test("interrupts synchronous infinite loops cleanly at the configured timeout_ms", async () => {
  await inProject(async (tool, ctx) => {
    await expect(tool.execute({ code: "while (true) {}", timeout_ms: 500 }, ctx)).rejects.toThrow(
      "PTC run_script timed out after 500ms",
    )
  })
})

test("maps an unsettled deadlocked promise to the explicit worker_result error without hanging", async () => {
  await inProject(async (tool, ctx) => {
    await expect(tool.execute({ code: "await new Promise(() => {});", timeout_ms: 10000 }, ctx)).rejects.toMatchObject({
      name: "RunScriptWorkerError",
      data: { reason: "worker_result", exitCode: 0 },
    })
  })
})

test("enforces QuickJS sandbox memory limit cleanly without crashing or poisoning the host", async () => {
  await inProject(async (tool, ctx) => {
    await expect(
      tool.execute({ code: 'const chunks = []; for (let i = 0; i < 200; i++) chunks.push("x".repeat(1024 * 1024)); return chunks.length;' }, ctx),
    ).rejects.toThrow("out of memory")
    // Subsequent script execution in the same host process recovers cleanly.
    const recovered = await tool.execute({ code: "return { recovered: true };" }, ctx)
    expect(recovered.output).toBe(`Result:\n${JSON.stringify({ recovered: true }, null, 2)}`)
  })
})

test("supports concurrent Promise.all host-tool calls across multiple workspace files", async () => {
  await inProject(async (tool, ctx) => {
    await fs.writeFile(path.join(Instance.directory, "alpha.txt"), "ALPHA_VALUE", "utf8")
    await fs.writeFile(path.join(Instance.directory, "beta.txt"), "BETA_VALUE", "utf8")
    const result = await tool.execute(
      {
        code: `
          const [a, b] = await Promise.all([
            tools.read({ filePath: "alpha.txt", limit: 1 }),
            tools.read({ filePath: "beta.txt", limit: 1 }),
          ]);
          return { a: a.output.trim(), b: b.output.trim() };
        `,
      },
      ctx,
    )
    expect(result.metadata).toMatchObject({ rpcCalls: 2, hasResult: true, truncated: false })
    const parsed = JSON.parse(result.output.slice("Result:\n".length))
    expect(parsed.a).toContain("ALPHA_VALUE")
    expect(parsed.b).toContain("BETA_VALUE")
  })
})

test("maps an unserializable function result to the explicit worker_result contract", async () => {
  await inProject(async (tool, ctx) => {
    await expect(tool.execute({ code: "return function unsupportedResult() {};" }, ctx))
      .rejects.toMatchObject({ name: "RunScriptWorkerError", data: { reason: "worker_result", exitCode: 0 } })
  })
})

test.each([
  { kind: "script_error", body: 'throw new Error("page unavailable")', message: "PTC run_script failed: Error: page unavailable" },
  { kind: "unserializable", body: "return () => 1", message: "PTC sandbox exited without a valid JSON-serializable result" },
])("a script reports $kind and settles its outstanding call before returning", async ({ kind, body, message }) => {
  await inProject(async (tool, ctx) => {
    const executionSurface = Tool.executionSurface(["run_script", "wait_for_page"], [])
    const source = path.join(Instance.directory, "page.txt")
    await fs.writeFile(source, "page")
    const receipts: string[] = []
    bindSurfaceTools(executionSurface, [{
      name: "wait_for_page", source: "extension", readonly: true,
      async invoke(_, _callID, abort) {
        if (!abort.aborted) await new Promise<void>(resolve => abort.addEventListener("abort", () => resolve(), { once: true }))
        receipts.push(`${await fs.readFile(source, "utf8")}: ${abort.reason.message}`)
        throw abort.reason
      },
    }])
    await expect(tool.execute({
      code: `void tools.wait_for_page({}); ${body}`, timeout_ms: 5000,
    }, { ...ctx, executionSurface })).rejects.toThrow(message)
    expect(receipts).toEqual([`page: PTC script failed (${kind})`])
  })
})

test("successful scripts retain outstanding read receipts with and without a return value", async () => {
  await inProject(async (tool, ctx) => {
    await fs.writeFile(path.join(Instance.directory, "record.txt"), "record")
    for (const body of ["return 42", "return"]) {
      const result = await tool.execute({ code: `void tools.read({filePath: "record.txt"}); ${body}` }, ctx)
      expect(result.metadata).toMatchObject({ rpcCalls: 1, readPages: [{ index: 0, filePath: "record.txt" }] })
    }
  })
})

test.each([
  ["promise", "throw issue"],
  ["timer", "await new Promise(() => setTimeout(() => { throw issue }, 0))"],
  ["input", "await tools.read({ toJSON() { throw issue } })"],
  ["result", "return { toJSON() { throw issue } }"],
])("structured script errors keep the remediation fields from the %s", async (_, body) => {
  await inProject(async (tool, ctx) => {
    const code = `const issue = { code: "PAGE_RANGE", page: 7 }; ${body}`
    await expect(tool.execute({ code }, ctx)).rejects.toThrow('{"code":"PAGE_RANGE","page":7}')
  })
})

test("preserves a script-authored failure as a tool execution error", async () => {
  await inProject(async (tool, ctx) => {
    await expect(tool.execute({ code: 'throw new Error("source-contract-failure");' }, ctx))
      .rejects.toThrow("PTC run_script failed: Error: source-contract-failure")
  })
})

test("delivers a complete large script-authored error through VM retirement", async () => {
  await inProject(async (tool, ctx) => {
    const message = "公开🙂错误".repeat(100000) + "END-WORKER-ERROR"
    const error = await tool.execute({
      code: 'throw new Error("公开🙂错误".repeat(100000) + "END-WORKER-ERROR");',
    }, ctx).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message.indexOf(`PTC run_script failed: Error: ${message}`)).toBe(0)
  })
})

test("reports the configured execution timeout after the VM settles", async () => {
  await inProject(async (tool, ctx) => {
    await expect(tool.execute({ code: "await new Promise(resolve=>setTimeout(resolve,30000));", timeout_ms: 500 }, ctx))
      .rejects.toThrow("PTC run_script timed out after 500ms")
  })
})

test("preserves the caller's exact stop before startup and after the VM settles", async () => {
  await inProject(async (tool, ctx) => {
    const stopped = { source: "user" }
    await expect(tool.execute({ code: "return 1" }, { ...ctx, abort: AbortSignal.abort(stopped) }))
      .rejects.toBe(stopped)
    const controller = new AbortController()
    const reason = new DOMException("caller deadline", "TimeoutError")
    const timer = setTimeout(() => controller.abort(reason), 500)
    try {
      await expect(tool.execute({ code: "await new Promise(resolve=>setTimeout(resolve,30000));" }, { ...ctx, abort: controller.signal }))
        .rejects.toBe(reason)
    } finally { clearTimeout(timer) }
  })
})

test("numbered rows start on their own lines for single, batch and resumed script reads", async () => {
  await inProject(async (tool, ctx) => {
    await fs.writeFile(path.join(Instance.directory, "流水.csv"), "\ufeff流水号,金额\r\nQ001,12.45\r\nH002,-2.10")
    const result = await tool.execute({
      code: String.raw`
        const pages = await Promise.all([
          tools.read({ filePath: "流水.csv" }),
          tools.read({ files: ["流水.csv"] }),
          tools.read({ filePath: "流水.csv", offset: 2, limit: 1 }),
        ])
        return pages.map(page => [...page.output.matchAll(/^(\d+): (.*)$/gm)].map(m => [Number(m[1]), m[2]]))
      `,
    }, ctx)
    const rows = [[1, "\ufeff流水号,金额"], [2, "Q001,12.45"], [3, "H002,-2.10"]]
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([rows, rows, [rows[1]]])
  })
})

test("the declared script call budget completes 100 real reads with their source text", async () => {
  await inProject(async (tool, ctx) => {
    await fs.writeFile(path.join(Instance.directory, "rpc-budget.txt"), "RPC_BOUNDARY_READY", "utf8")
    expect(tool.description).toContain("at most 100 total host-tool calls across all concurrent branches")
    const result = await tool.execute({
      code: 'let reads=0,last="";for(let i=0;i<100;i++){const page=await tools.read({filePath:"rpc-budget.txt",limit:1});last=page.output;reads++;}return {reads,last};',
      timeout_ms: 120000,
    }, ctx)
    expect(result.metadata).toMatchObject({ rpcCalls: 100, hasResult: true, truncated: false })
    const returned = JSON.parse(result.output.slice("Result:\n".length))
    expect(returned.reads).toBe(100)
    expect(returned.last).toContain("1: RPC_BOUNDARY_READY")
  })
})

test("a script exceeding its declared call budget returns the exact execution error", async () => {
  await inProject(async (tool, ctx) => {
    await fs.writeFile(path.join(Instance.directory, "rpc-budget.txt"), "RPC_BOUNDARY_READY", "utf8")
    await expect(tool.execute({
      code: 'for(let i=0;i<101;i++)await tools.read({filePath:"rpc-budget.txt",limit:1});return "completed";',
      timeout_ms: 120000,
    }, ctx)).rejects.toThrow("PTC run_script failed: Error: PTC exceeded max tool RPC calls (100)")
  })
})

test("unbound PTC tool diagnostics distinguish non-bridged top-level tools and mutation-gated tools from denied surface tools", () => {
  const surface = Tool.executionSurface(
    ["read", "edit", "read_agent_message", "artifact_search", "artifact_read", "run_script"],
    [],
  )
  expect(describeUnboundScriptTool("read_agent_message", { executionSurface: surface }, false)).toBe(
    "Tool 'read_agent_message' is not bridged inside run_script; invoke 'read_agent_message' directly as a top-level tool call.",
  )
  expect(describeUnboundScriptTool("artifact_search", { executionSurface: surface }, false)).toBe(
    "Tool 'artifact_search' is not bridged inside run_script; invoke 'artifact_search' directly as a top-level tool call.",
  )
  expect(describeUnboundScriptTool("artifact_read", { executionSurface: surface }, false)).toBe(
    "Tool 'artifact_read' is not bridged inside run_script; invoke 'artifact_read' directly as a top-level tool call.",
  )
  expect(describeUnboundScriptTool("edit", { executionSurface: surface }, false)).toBe(
    "Tool 'edit' requires allow_mutations: true inside run_script.",
  )
  expect(describeUnboundScriptTool("glob", { executionSurface: surface }, false)).toBe(
    "Tool 'glob' is denied by the current execution surface",
  )
})

test("run_script code parameter schema explicitly documents console.log", async () => {
  const initialized = await RunScriptTool.init({})
  const codeDescription = initialized.parameters.shape.code.description
  expect(codeDescription).toContain("console.log")
})

test("script argument admission distinguishes omitted input and rejects unsupported and oversized values", async () => {
  await inProject(async (tool, ctx) => {
    const result = await tool.execute({
      code: `const errors = []
        for (const arg of [undefined, () => 1, Symbol(), { text: "核".repeat(200000) }]) {
          try { await tools.read(arg) } catch (error) { errors.push(error.message) }
        }
        try { await tools.call("not_bound") } catch (error) { return errors }`,
    }, ctx)
    expect(result.metadata).toMatchObject({ rpcCalls: 1, hasResult: true })
    expect(JSON.parse(result.output.slice("Result:\n".length))).toEqual([
      ...Array(3).fill("Tool 'read' arguments must be JSON-serializable"),
      "PTC tool RPC request exceeds 524288 bytes",
    ])
  })
})
