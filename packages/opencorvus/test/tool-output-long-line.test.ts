import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import z from "zod"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncation"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("a structured tool keeps the receipt and both content boundaries before the recovery hint", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Structured receipt" })
    const executionAuthority = await resolveSessionExecutionAuthority({
      sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
    })
    const start = '{"completed_actions":[{"index":0}],"snapshot_id":"snapshot-2"}\n\n<external>'
    const end = "最后一行\n</external>"
    const output = [start, ...Array.from({ length: 3100 }, (_, i) => `item ${i} 🍀`), end].join("\n")
    const tool = Tool.define("structured_report", {
      description: "Report a completed operation and its observation",
      parameters: z.object({}),
      previewDirection: "both",
      async execute() {
        return { title: "Report", output, metadata: {} as { outputPath?: string; truncated?: boolean } }
      },
    })
    const ctx: Tool.Context = {
      sessionID: session.id, messageID: "message", agent: "work", messages: [], metadata() {},
      abort: new AbortController().signal, executionAuthority, executionSurface: Tool.executionSurface(["read"], []),
    }
    const result = await (await tool.init()).execute({}, ctx)
    const filepath = result.metadata.outputPath
    if (!filepath) throw new Error("Expected the full report to be saved")
    expect(result.metadata.truncated).toBe(true)
    expect(result.output.split("\n").slice(0, 4)).toEqual([...start.split("\n"), "item 0 🍀"])
    expect(result.output.split("\n").slice(-6)).toEqual([
      "item 3099 🍀", "最后一行", "</external>", "",
      `The tool output was truncated. Full output saved to: ${filepath}`,
      "Use Read with offset/limit to view the required sections.",
    ])
    expect(await fs.readFile(filepath, "utf8")).toBe(output)
    expect((await (await tool.init({ resultConsumer: "script" })).execute({}, ctx)).output).toBe(output)
  } })
})

for (const example of [
  { direction: "head", input: "BEGIN🙂甲_END", budget: 10, preview: "BEGIN🙂", removed: 7 },
  { direction: "tail", input: "BEGIN🙂甲_END", budget: 10, preview: "甲_END", removed: 9 },
  { direction: "head", input: "OK\nBEGIN🙂甲_END", budget: 12, preview: "OK\nBEGIN🙂", removed: 7 },
  { direction: "tail", input: "BEGIN🙂甲_END\nOK", budget: 12, preview: "甲_END\nOK", removed: 9 },
] as const) {
  test(`${example.direction} preview retains a complete Unicode fragment within ${example.budget} bytes`, async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Long-line preview" })
      const executionAuthority = await resolveSessionExecutionAuthority({
        sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
      })
      const result = await Truncate.output(example.input, {
        sessionID: session.id, executionAuthority, maxBytes: example.budget, direction: example.direction,
      }, Tool.executionSurface(["read"], []))
      if (!result.truncated || !result.outputPath) throw new Error("Expected a saved complete result and bounded preview")
      const hint = `The tool output was truncated. Full output saved to: ${result.outputPath}\nUse Read with offset/limit to view the required sections.`
      expect(result).toEqual({
        truncated: true,
        outputPath: result.outputPath,
        content: example.direction === "head"
          ? `${example.preview}\n\n...${example.removed} bytes truncated...\n\n${hint}`
          : `...${example.removed} bytes truncated...\n\n${hint}\n\n${example.preview}`,
      })
      expect(Buffer.byteLength(example.preview, "utf8")).toBeLessThanOrEqual(example.budget)
      expect(await fs.readFile(result.outputPath, "utf8")).toBe(example.input)
    } })
  })
}

test("a complete short Unicode result retains its original output contract", async () => {
  expect(await Truncate.output("完整🙂结果")).toEqual({ content: "完整🙂结果", truncated: false })
})

test("line-limited output retains its complete selected line and recoverable source", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Line-limited preview" })
    const executionAuthority = await resolveSessionExecutionAuthority({
      sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
    })
    const result = await Truncate.output("甲\n乙\n丙", {
      sessionID: session.id, executionAuthority, maxLines: 1,
    }, Tool.executionSurface(["read"], []))
    if (!result.truncated || !result.outputPath) throw new Error("Expected a line-limited result")
    expect(result.content).toBe(`...2 lines truncated...\n\nThe tool output was truncated. Full output saved to: ${result.outputPath}\nUse Read with offset/limit to view the required sections.\n\n丙`)
    expect(await fs.readFile(result.outputPath, "utf8")).toBe("甲\n乙\n丙")
  } })
})

test("returns a deterministic 40/60 head+tail preview when the execution surface lacks read", async () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line-${String(i + 1).padStart(2, "0")}`)
  const text = lines.join("\n")
  const totalBytes = Buffer.byteLength(text, "utf8")

  const result = await Truncate.output(
    text,
    { maxLines: 10, maxBytes: 10_000 },
    Tool.executionSurface(["webfetch"], []),
  )
  // 40% head = 4 lines (line-01..04), 60% tail = 6 lines (line-15..20), 10 omitted lines.
  const expectedHead = lines.slice(0, 4).join("\n")
  const expectedTail = lines.slice(14).join("\n")
  const keptBytes = Buffer.byteLength(expectedHead, "utf8") + Buffer.byteLength(expectedTail, "utf8")
  const omittedBytes = totalBytes - keptBytes
  expect(result).toEqual({
    truncated: true,
    content:
      `${expectedHead}\n\n` +
      `...truncated (${omittedBytes} bytes / 10 lines omitted from ${totalBytes} bytes / 20 lines; ` +
      `active execution surface cannot read a saved copy — narrow your query, filter, or range if you need the omitted middle)...\n\n` +
      `${expectedTail}`,
  })
})

test("returns a UTF-8 safe single-line head+tail preview without surface and handles maxLines=1 cleanly", async () => {
  const text = "HEAD🙂甲_MIDDLE_PAYLOAD_乙🚀TAIL"
  const totalBytes = Buffer.byteLength(text, "utf8")
  const result = await Truncate.output(text, { maxBytes: 20 })
  // 40% of 20 bytes = 8 bytes ("HEAD🙂" = 8 bytes); 60% = 12 bytes ("_乙🚀TAIL" = 1 + 3 + 4 + 4 = 12 bytes).
  const expectedHead = "HEAD🙂"
  const expectedTail = "_乙🚀TAIL"
  const omittedBytes = totalBytes - Buffer.byteLength(expectedHead, "utf8") - Buffer.byteLength(expectedTail, "utf8")
  expect(result).toEqual({
    truncated: true,
    content:
      `${expectedHead}\n\n` +
      `...truncated (${omittedBytes} bytes / 0 lines omitted from ${totalBytes} bytes / 1 lines; ` +
      `active execution surface cannot read a saved copy — narrow your query, filter, or range if you need the omitted middle)...\n\n` +
      `${expectedTail}`,
  })

  const singleLine = await Truncate.output("甲\n乙\n丙", { maxLines: 1, maxBytes: 100 })
  expect(singleLine).toEqual({
    truncated: true,
    content:
      `...truncated (${Buffer.byteLength("甲\n乙\n丙", "utf8") - Buffer.byteLength("丙", "utf8")} bytes / 2 lines omitted from ${Buffer.byteLength("甲\n乙\n丙", "utf8")} bytes / 3 lines; ` +
      `active execution surface cannot read a saved copy — narrow your query, filter, or range if you need the omitted middle)...\n\n丙`,
  })
})

test("degrades cleanly to head+tail preview when read permission denies the saved output path", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Denied read recovery preview" })
    const executionAuthority = await resolveSessionExecutionAuthority({
      sessionID: session.id, projectID: Instance.project.id, expected: { kind: "conversation" },
    })
    const deniedReadSurface = Tool.executionSurface(
      ["read", "webfetch"],
      [{ permission: "read", pattern: "*", action: "deny" }],
    )
    const input = Array.from({ length: 12 }, (_, i) => `row-${i + 1}`).join("\n")
    const totalBytes = Buffer.byteLength(input, "utf8")
    const expectedHead = "row-1\nrow-2"
    const expectedTail = "row-10\nrow-11\nrow-12"
    const omittedBytes = totalBytes - Buffer.byteLength(expectedHead, "utf8") - Buffer.byteLength(expectedTail, "utf8")
    const result = await Truncate.output(
      input,
      { sessionID: session.id, executionAuthority, maxLines: 5, maxBytes: 10_000 },
      deniedReadSurface,
    )
    expect(result).toEqual({
      truncated: true,
      content:
        `${expectedHead}\n\n` +
        `...truncated (${omittedBytes} bytes / 7 lines omitted from ${totalBytes} bytes / 12 lines; ` +
        `active execution surface cannot read a saved copy — narrow your query, filter, or range if you need the omitted middle)...\n\n` +
        `${expectedTail}`,
    })
  } })
})
