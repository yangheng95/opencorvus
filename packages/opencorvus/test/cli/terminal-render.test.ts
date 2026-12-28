import { expect, test } from "bun:test"
import type { ToolPart } from "@opencorvus-ai/sdk"
import { capabilities } from "../../src/cli/terminal/capabilities"
import { displayWidth } from "../../src/cli/terminal/width"
import { MarkdownStream } from "../../src/cli/terminal/markdown"
import { unifiedDiff, parseDiff } from "../../src/cli/terminal/diff"
import { renderTool } from "../../src/cli/output/tools"

test("terminal policies are independent for each stream", () => {
  const tty = { isTTY: true, columns: 96, rows: 28 }
  expect(capabilities(tty, "auto", { WT_SESSION: "1", COLORTERM: "truecolor" })).toMatchObject({
    depth: 24,
    width: 96,
    height: 28,
    progress: true,
    synchronized: true,
    hyperlinks: true,
  })
  expect(capabilities(tty, "auto", { NO_COLOR: "1" }).depth).toBe(0)
  expect(capabilities(tty, "always", { NO_COLOR: "1" }).depth).toBe(0)
  expect(capabilities(tty, "always", {}).depth).toBe(4)
  expect(capabilities({}, "auto", { FORCE_COLOR: "2" }).depth).toBe(8)
  expect(capabilities(tty, "never", { FORCE_COLOR: "2" }).depth).toBe(0)
  expect(capabilities(tty, "auto", { TERM: "dumb" }).depth).toBe(0)
})

test("display width counts whole graphemes and ignores terminal escapes", () => {
  const styled = "\x1b[31m核👨‍👩‍👧é\x1b[0m"
  expect(displayWidth(styled)).toBe(5)
})

test("streaming Markdown sanitizes untrusted clipboard escapes across chunks", () => {
  const md = new MarkdownStream()
  md.push("before\x1b]52;c;")
  md.push("paste\x07after")
  expect(md.finish()).toBe("beforeafter")
})

test("unified diffs report actual additions and deletions", () => {
  const patch = unifiedDiff("file", "a\n", "b\n")
  expect(parseDiff(patch)).toMatchObject({ additions: 1, deletions: 1 })
})

test("tool output propagates the execution failure", () => {
  const part: ToolPart = {
    type: "tool",
    tool: "write",
    id: "prt_test",
    messageID: "msg_test",
    sessionID: "ses_test",
    callID: "call_test",
    state: {
      status: "error",
      input: { filePath: "x" },
      time: { start: 1000, end: 3000 },
      failure: {
        classification: "tool-execution",
        kind: "denied",
        name: "Error",
        originSite: "test",
        message: "denied",
      },
    },
  }
  expect(renderTool(part)).toContain("denied")
})
