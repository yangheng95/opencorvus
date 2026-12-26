import { expect, test } from "bun:test"
import type { ToolPart } from "@opencorvus-ai/sdk"
import { localized, t } from "../../src/cli/interactive/i18n"
import { capabilities } from "../../src/cli/terminal/capabilities"
import { displayWidth, padCells, wrapCells, truncateCells, stripAnsi } from "../../src/cli/terminal/width"
import { MarkdownStream, renderMarkdown } from "../../src/cli/terminal/markdown"
import { unifiedDiff, renderDiff } from "../../src/cli/terminal/diff"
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

test("cell operations preserve complete graphemes and terminal spans", () => {
  const styled = "\x1b[31m核👨‍👩‍👧é\x1b[0m"
  expect(displayWidth(styled)).toBe(5)
  expect(wrapCells(styled, 2)).toEqual(["\x1b[31m核\x1b[0m", "\x1b[31m👨‍👩‍👧\x1b[0m", "\x1b[31mé\x1b[0m"])
  expect(stripAnsi(truncateCells(styled, 4))).toBe("核…")
  expect(padCells("核", 4)).toBe("核  ")
})

test("streaming Markdown measures tables, highlights fenced code and consumes untrusted escapes", () => {
  const md = new MarkdownStream({ color: true, width: 60 })
  md.push("# He")
  md.push("llo\n| name | ✓ |\n|---|---|\n| 中文 | ok |\n")
  md.push("\x60\x60\x60ts\nconst x = 1\n\x60\x60\x60\n**done**\x1b]52;c;paste\x07")
  const value = md.finish()
  expect(value).toContain("\x1b[1;36mHello")
  expect(value).toContain("\x1b[35mconst")
  expect(stripAnsi(value)).toBe("Hello\nname │ ✓ \n─────┼───\n中文 │ ok\n╭─ ts\n│ const x = 1\n╰──\ndone")
  expect(renderMarkdown("- *item* ~~done~~\n> [site](https://example.org)\n---", { width: 40 })).toBe(
    "• item done\n▏ site (https://example.org)\n" + "─".repeat(40),
  )
})

const patch = unifiedDiff("file", "a\n", "b\n")
test("unified diffs report complete counts with bounded colored output", () => {
  expect(renderDiff(patch, { color: true })).toContain("\x1b[32m+b")
  const rows = renderDiff(patch, { limit: 2 }).split("\n")
  expect([rows[0], rows.at(-1)]).toEqual(["+1 -1", "… " + t("more", { count: 4 })])
})

function tool(
  tool: string,
  input: unknown,
  metadata: Record<string, unknown> = {},
  status: ToolPart["state"]["status"] = "completed",
): ToolPart {
  const base = {
    type: "tool" as const,
    tool,
    id: "prt_test",
    messageID: "msg_test",
    sessionID: "ses_test",
    callID: "call_test",
  }
  const time = { start: 1000, end: 3000 }
  if (status === "pending") return { ...base, state: { status, input, time, raw: "" } }
  if (status === "running") return { ...base, state: { status, input, metadata, time } }
  if (status === "error") {
    return {
      ...base,
      state: {
        status, input, metadata, time,
        failure: {
          classification: "tool-execution",
          kind: "denied",
          name: "Error",
          originSite: "test",
          message: "denied",
        },
      },
    }
  }
  return { ...base, state: { status, input, metadata, time, title: "", output: "" } }
}

test("tools present pending, live tail, final patch and failure evidence", () => {
  expect(renderTool(tool("bash", { command: "build" }, {}, "pending"))).toBe("· $ build")
  expect(renderTool(tool("bash", { command: "build" }, { tail: "latest" }, "running"), { now: 2000 })).toContain(
    "1.0s $ build\n  latest",
  )
  expect(
    renderTool(
      tool("apply_patch", {}, { files: [{ relativePath: "file", additions: 1, deletions: 1 }], diff: patch }),
      { color: true },
    ),
  ).toContain("file +1 -1\n+1 -1")
  expect(renderTool(tool("edit", { filePath: "f" }, { diff: patch }))).toContain("@@")
  expect(renderTool(tool("write", { filePath: "x" }, {}, "error"))).toContain("denied")
})

test.each([
  ["process", { action: "output", process_id: 7 }, localized("Process") + " output 7"],
  ["read", { files: ["a", "b"] }, localized("Read") + " a, b"],
  ["write", { filePath: "x", content: "line" }, localized("Write") + " x · " + t("lines", { count: 1 })],
  ["list", { path: "src" }, localized("List") + " src"],
  ["glob", { patterns: ["*.ts"] }, localized("Glob") + " *.ts"],
  ["search_code", { pattern: "xyz" }, localized("Search") + " xyz"],
  ["delegate_agent", { instruction: "check" }, localized("Delegate") + " spawn check"],
  ["run_script", { description: "generate" }, localized("Script") + " generate"],
  ["code_intel", { action: "hover", filePath: "a" }, localized("Code") + " hover a"],
  ["memory", { action: "get", fileId: "note" }, localized("Memory") + " get note"],
  ["capability_search", { queries: ["files"] }, localized("Capabilities") + " files"],
  ["question", { questions: [{ question: "Which?" }] }, localized("Ask") + " Which?"],
  ["todo", { todos: [{ content: "check", status: "completed" }] }, "[x] check"],
  ["skill", { name: "math" }, localized("Skill") + " math"],
  ["webfetch", { url: "https://example.org" }, localized("Fetch") + " https://example.org"],
  ["websearch", { query: "web" }, localized("Web") + " web"],
  ["external_code_search", { query: "src" }, localized("External code") + " src"],
  ["mcp__repo__search", { query: "q" }, "MCP mcp__repo__search q"],
  ["browser_open", { url: "site" }, "browser open site"],
  ["computer_press", { key: "Enter" }, "computer press Enter"],
  ["artifact_read", { artifactID: "item" }, "artifact read item"],
] as const)("tool family %s", (name, input, expected) => expect(renderTool(tool(name, input))).toContain(expected))
