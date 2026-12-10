import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncation"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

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
      if (!result.truncated) throw new Error("Expected a saved complete result and bounded preview")
      const hint = `The tool call succeeded but the output was truncated. Full output saved to: ${result.outputPath}\nUse Read with offset/limit to view the required sections.`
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
    if (!result.truncated) throw new Error("Expected a line-limited result")
    expect(result.content).toBe(`...2 lines truncated...\n\nThe tool call succeeded but the output was truncated. Full output saved to: ${result.outputPath}\nUse Read with offset/limit to view the required sections.\n\n丙`)
    expect(await fs.readFile(result.outputPath, "utf8")).toBe("甲\n乙\n丙")
  } })
})
