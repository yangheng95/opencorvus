import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { pathToFileURL } from "node:url"
import type { Event, Todo, ToolPart, VisibleMessageWithParts } from "@opencorvus-ai/sdk"
import { UserInputProvenance } from "../../src/memory/user-input-provenance"
import { validateInteractiveOutput } from "../../src/cli/cmd/interactive"
import { language, t } from "../../src/cli/interactive/i18n"
import { slash, type Workspace } from "../../src/cli/interactive/slash"
import { checklist, statusBar } from "../../src/cli/interactive/status"
import { Transcript } from "../../src/cli/interactive/transcript"
import { renderTool } from "../../src/cli/output/tools"
import { capabilities } from "../../src/cli/terminal/capabilities"
import { diffSections, parseDiff, renderDiff } from "../../src/cli/terminal/diff"
import { MarkdownStream, renderMarkdown } from "../../src/cli/terminal/markdown"
import { Screen } from "../../src/cli/terminal/screen"
import { paint, profiles, type Profile } from "../../src/cli/terminal/theme"
import { displayWidth, stripAnsi, wrapCursor } from "../../src/cli/terminal/width"
import { UI } from "../../src/cli/ui"

test("table cells align independently and a long column uses the available space on resize", () => {
  expect(renderMarkdown("| Left | Center | Right |\n| :--- | :---: | ---: |\n| a | b | c |")).toBe(
    "Left │ Center │ Right\n─────┼────────┼──────\na    │   b    │     c",
  )
  const md = new MarkdownStream({ width: 60 })
  md.push("id | body\n---|---:\n01 | " + "界".repeat(70))
  const narrow = md.preview().split("\n")
  expect(narrow[0]!.indexOf("│")).toBe(3)
  expect(displayWidth(narrow[0]!)).toBe(60)
  expect(narrow.length).toBe(5)
  expect(md.preview(120).split("\n").length).toBe(4)
  md.resize(180)
  expect(md.finish().split("\n").length).toBe(3)
})

test("semantic list nesting, ordered hanging indentation and quote frames survive wrapping", () => {
  expect(renderMarkdown("> 1. abcdefghij\n>    - nested", { width: 10 })).toBe(
    "▏ 1. abcde\n▏    fghij\n▏    • nes\n▏      ted",
  )
  const text = "**bold *italic \x60code\x60* rest** ~~old~~"
  for (const prefix of ["# ", "> ", "- ", ""]) {
    const output = renderMarkdown(prefix + text, { color: true })
    expect(stripAnsi(output)).toContain("bold italic code rest old")
    expect(output).toMatch(/\x1b\[[\d;]*1;3(?:;\d+)*mitalic /)
    expect(output).toMatch(/\x1b\[[\d;]*1;3;32mcode/)
    expect(output).toMatch(/\x1b\[[\d;]*1(?:;\d+)*m rest/)
    expect(output).toMatch(/\x1b\[[\d;]*9(?:;\d+)*mold/)
  }
  expect(stripAnsi(renderMarkdown("A | B\n---|---\n" + text + " | x\\|y", { color: true }))).toContain("x|y")
})

test.each([
  ["ts", "const x = 42 // label", "const", 35],
  ["js", "return 'it\\'s'", "'it\\'s'", 32],
  ["python", "def f(): # hello", "# hello", 90],
  ["rust", "fn f() -> i32 { 42 }", "i32", 34],
  ["go", "func main() {}", "func", 35],
  ["bash", "echo 24 # hi", "24", 33],
  ["json", '{"answer": true}', '"answer"', 34],
  ["sql", "SELECT n FROM t -- current", "-- current", 90],
  ["yaml", "name: true", "name", 34],
  ["css", "body { color: red }", "color", 34],
  ["html", '<div title="one">', "div", 35],
  ["markdown", "# Heading", "# Heading", 35],
] as const)("fenced %s uses its language token class", (info, source, token, code) => {
  const output = renderMarkdown("~~~" + info + "\n" + source + "\n~~~", { color: true })
  expect(output).toContain("\x1b[" + code + "m" + token + "\x1b[0m")
})

test("hyperlinks bind labels and bare destinations to validated web and local URLs", () => {
  const file = pathToFileURL(import.meta.path).href
  const result = renderMarkdown("[one](https://example.org/1) https://example.org/2\n" + file, {
    hyperlinks: true,
    width: 300,
  })
  expect([...result.matchAll(/\x1b\]8;;([^\x1b]+)\x1b\\/g)].map((m) => m[1])).toEqual([
    "https://example.org/1",
    "https://example.org/2",
    file,
  ])
  expect(renderMarkdown("[local](file:///does-not-exist-opencorvus)", { hyperlinks: true })).toBe(
    "local (file:///does-not-exist-opencorvus)",
  )
})

test("unified patch records distinguish hunk content from file headers and review every physical line", () => {
  const body = "--- a/a\n+++ b/a\n@@ -1 +1 @@\n--- value\n+++ value\n@@ -9,0 +10,1 @@\n+" + "x".repeat(90) + "end"
  const parsed = parseDiff(body)
  expect(parsed).toMatchObject({ additions: 2, deletions: 1, hunks: [2, 5] })
  expect(parsed.lines.map((row) => row.role)).toEqual([
    "diffHeader",
    "diffHeader",
    "diffHunk",
    "diffDel",
    "diffAdd",
    "diffHunk",
    "diffAdd",
  ])
  const rendered = renderDiff(body, { width: 24, color: true })
  expect(rendered).toContain("\x1b[31m--- value")
  expect(rendered).toContain("\x1b[32m+++ value")
  expect(stripAnsi(rendered).replaceAll("\n", "")).toContain("x".repeat(90) + "end")
  expect(renderDiff("untracked.txt +3 -2")).toBe("untracked.txt +3 -2")
  expect(diffSections("a", body).map((p) => p.label)).toEqual(["a +2 -1 · @@ -1 +1 @@", "a +2 -1 · @@ -9,0 +10,1 @@"])
  expect(diffSections("b", "", 8, 2)[0]?.label).toBe("b +8 -2")
})

test.each(["界", "👩‍💻"])("cursor joins the following wide cluster %s when one cell remains", (glyph) => {
  expect(wrapCursor("› 123", glyph, 6)).toEqual({ rows: ["› 123", glyph], row: 1, column: 0 })
  expect(wrapCursor("› 123" + glyph, "x", 6)).toEqual({ rows: ["› 123", glyph + "x"], row: 1, column: 2 })
  expect(wrapCursor("› 123", "\x1b[90m" + glyph + "\x1b[0m", 6)).toMatchObject({ row: 1, column: 0 })
})

test("screen budgets a complete decision page, updates one row and coalesces writes until drain", () => {
  const writes: string[] = []
  let ready = true
  const stream = Object.assign(new EventEmitter(), {
    columns: 60,
    rows: 20,
    isTTY: true,
    write(value: string) {
      writes.push(value)
      return ready
    },
  })
  const screen = new Screen("never", stream as unknown as NodeJS.WriteStream)
  const decision = ["Approval", ...Array.from({ length: 9 }, (_, i) => "detail " + i), "Once", "Deny"]
  const draft = { before: "line\n".repeat(20), after: "", footer: ["status", "hints"] }
  expect(screen.draw({ ...draft, live: ["1"], card: decision })).toBe(true)
  expect(writes[0]).toContain(decision.join("\r\n"))
  const frame = (value: string) => screen.draw({ ...draft, live: [value], card: decision })
  ready = false
  frame("2")
  frame("3")
  frame("4")
  expect(writes.length).toBe(2)
  expect(writes[1]!.match(/\x1b\[2K./g)).toEqual(["\x1b[2K2"])
  ready = true
  stream.emit("drain")
  expect(writes[2]!.match(/\x1b\[2K./g)).toEqual(["\x1b[2K4"])
  stream.columns = 80
  frame("4")
  expect(writes[3]).toContain("─".repeat(79))
  stream.rows = 24
  frame("4")
  expect(writes[4]).toContain(decision.join("\r\n"))
})

function session() {
  const w = {
    target: { remote: true },
    session: { id: "s" },
    config: { permission_mode: "ask" },
    agent: "coding",
    agents: [],
    origin: {},
    modelOverride: "provider/fast",
    variant: "high",
    branch: "main",
    inbox: { nextStep: [{}], nextTurn: [{}] },
    last: "",
    thinking: false,
    context: { composition: { totalTokens: 10, usableLimitTokens: 100 }, tokens: { cacheHitRatePct: 50 } },
  } as unknown as Workspace
  const lines: string[] = []
  const terminal = { ...capabilities({ columns: 120 }, "never"), theme: "auto" as Profile }
  const transcript = new Transcript({ terminal, commit: (value) => lines.push(value) }, w)
  const actions = {
    terminal,
    print: transcript.print,
    reveal: transcript.reveal,
    inspect: transcript.inspect,
    applyTheme: (theme: Profile) => {
      terminal.theme = theme
    },
    pick: async () => "light",
    hasTodos: false,
  } as unknown as Parameters<typeof slash>[3]
  return { transcript, terminal, lines, actions, w }
}

function tool(name: string, state: Record<string, unknown>) {
  return {
    type: "tool",
    id: name,
    tool: name,
    sessionID: "s",
    messageID: "a",
    state: { input: {}, time: { start: 0, end: 1000 }, ...state },
  } as ToolPart
}

test("session replay retains shell provenance, evidence on error, sources and hidden reasoning across receipts", async () => {
  const { transcript, lines, w, actions } = session()
  const input = UserInputProvenance.create({ surface: "session.shell", literalText: "echo ok" })
  const user = { info: { role: "user", id: "u", extra: input }, parts: [] }
  const row = {
    info: {
      role: "assistant",
      parentID: "u",
      id: "a",
      time: { completed: 2000 },
      error: { name: "UnknownError", data: { message: "assistant failed" } },
    },
    parts: [
      tool("bash", { status: "completed", output: '{"stdout":"ok\\n","stderr":""}', metadata: { exit: 0 } }),
      tool("run_script", {
        status: "error",
        failure: { message: "hook failed" },
        metadata: {
          files: [{ filePath: "example.ts", before: "old\n", after: "new\n", type: "update" }],
        },
      }),
      ...[
        { type: "reasoning", text: "hidden thought", time: { start: 0, end: 1400 } },
        { type: "part-error", title: "part", message: "invalid payload" },
        { type: "compaction", focus: "summary" },
        { type: "retry", attempt: 2, error: { data: { message: "slow" } } },
        { type: "source-url", url: "https://example.org" },
        { type: "source-document", title: "Doc", filename: "info.md" },
      ].map((part) => ({ ...part, id: part.type, messageID: "a" })),
    ],
  } as unknown as VisibleMessageWithParts
  transcript.reconcile([user as unknown as VisibleMessageWithParts, row], [])
  transcript.snapshot(row)
  expect(lines.filter((line) => line === "ok")).toEqual(["ok"])
  const body = lines.join("\n")
  for (const fact of [
    "!echo ok",
    "hook failed",
    "+new",
    "assistant failed",
    "invalid payload",
    t("compaction"),
    t("retry", { attempt: 2 }),
    "https://example.org",
    "info.md",
  ])
    expect(body).toContain(fact)
  await slash(w, "thinking", "on", actions)
  expect(lines.at(-2)).toBe("╭─ " + t("thinking") + " · 1.4s\n│ hidden thought\n╰──")
  expect(transcript.inspect().map((part) => part.tool)).toEqual(["run_script", "bash"])
  const previews: string[] = []
  const pick: typeof actions.pick = async (_title, _items, preview) => {
    if (typeof preview === "function") previews.push(preview(0, 60))
    return undefined
  }
  await slash(w, "inspect", "1", { ...actions, pick })
  await slash(w, "inspect", "2", { ...actions, pick })
  expect(previews[0]).toContain("-old\n+new")
  expect(previews[1]).toContain("stdout")
})

test("live todo states, child progress and real completed-step telemetry are scoped to the active input", async () => {
  const { transcript, terminal, actions, w } = session()
  const todos = (["completed", "in_progress", "pending", "cancelled"] as const).map(
    (status) => ({ content: status, status, priority: "medium" }) satisfies Todo,
  )
  transcript.observe({ type: "todo.updated", properties: { sessionID: "s", todos } })
  expect(checklist(transcript.todos, terminal).slice(1)).toEqual([
    "✓ completed",
    "▸ in_progress",
    "○ pending",
    "× cancelled",
  ])
  await slash(w, "todos", "", { ...actions, hasTodos: true })
  expect(w.showTodos).toBe(false)
  transcript.begin("u", 0)
  const child = tool("delegate_agent", {
    status: "running",
    metadata: {
      childSessionID: "child",
      agent: "reviewer",
      isolation: "worktree",
      childToolCalls: 3,
      latestChildTool: "read",
    },
  })
  const step = {
    id: "step",
    type: "step-finish",
    messageID: "a",
    tokens: { total: 1240 },
    billing: { status: "priced" },
  }
  transcript.snapshot({
    info: { role: "assistant", id: "a", parentID: "u", time: {} },
    parts: [child, step],
  } as unknown as VisibleMessageWithParts)
  transcript.observe({ type: "message.part.updated", properties: { part: step } } as Event)
  const progress = transcript.rows().join("\n")
  for (const fact of ["child", "reviewer", "read", t("toolCount", { count: 3 }), t("worktree")])
    expect(progress).toContain(fact)
  const status = transcript.telemetry!.line({ type: "retry", attempt: 2, next: 7000, message: "busy" }, terminal, 4200)
  for (const fact of [
    "4.2s",
    t("toolCount", { count: 1 }),
    (1240).toLocaleString(language()),
    t("priced", { count: 100 }),
    t("retry", { attempt: 2 }),
    t("countdown", { seconds: 3 }),
  ])
    expect(status).toContain(fact)
  const unpriced = { ...step, id: "more", tokens: { total: 310 }, billing: { status: "unpriced" } }
  transcript.observe({ type: "message.part.updated", properties: { part: unpriced } } as Event)
  expect(transcript.telemetry!.line({ type: "streaming" }, terminal, 4300)).toContain(t("priced", { count: 80 }))
})

test("live text reflows, accepts corrected snapshots and commits the final receipt once", () => {
  const { transcript, terminal, lines } = session()
  const info = { role: "assistant", id: "a", parentID: "u", time: { created: 10 } }
  const part = { type: "text", id: "text", messageID: "a", text: "> " + "界".repeat(55) }
  const row = { info, parts: [part] } as unknown as VisibleMessageWithParts
  transcript.snapshot(row)
  expect(transcript.rows()[0]?.split("\n")).toHaveLength(1)
  terminal.width = 60
  expect(transcript.rows()[0]?.split("\n")).toHaveLength(2)
  part.text = "corrected"
  transcript.snapshot(row)
  expect(transcript.rows()).toEqual(["corrected"])
  Object.assign(info.time, { completed: 20 })
  transcript.snapshot(row)
  transcript.snapshot(row)
  expect(lines).toEqual(["\n◆ " + t("assistant"), "corrected"])
})

test.each(["edit", "write"])("failed %s renders the observed comparison together with its failure", (toolName) => {
  const failed = tool(toolName, {
    status: "error",
    failure: { message: "post-write error" },
    metadata: { filediff: { file: "saved.txt", before: "old\n", after: "new\n" } },
  })
  const output = renderTool(failed)
  expect(output).toContain("post-write error")
  expect(output).toContain("--- a/saved.txt")
  expect(output).toContain("-old\n+new")
})

test.each(["bash", "process"])("live %s presents the latest five sanitized lines", (name) => {
  const part = tool(name, { status: "running", metadata: { tail: "0\n1\n2\n3\n4\n--token example\n" } })
  expect(renderTool(part, { now: 4200 }).split("\n").slice(1)).toEqual([
    "  1",
    "  2",
    "  3",
    "  4",
    "  --token <redacted>",
  ])
})

test.each([60, 80, 120, 180])("status at %i columns reserves mode, model, context, queue and connection", (width) => {
  const { w } = session()
  const row = statusBar(w, { width }, "reconnecting", "4.2s")
  expect(displayWidth(row)).toBeLessThanOrEqual(width)
  for (const value of [t("modeAsk"), "fast", "10%", t("queued") + " 2", t("reconnecting")]) expect(row).toContain(value)
  if (width > 80) for (const value of ["coding", "high", "50.0%", t("cost")]) expect(row).toContain(value)
  if (width >= 140) for (const value of ["main", "4.2s"]) expect(row).toContain(value)
})

test("theme command and picker select semantic palettes at the negotiated depth", async () => {
  const { w, actions, terminal } = session()
  for (const profile of profiles) {
    await slash(w, "theme", profile, actions)
    expect(terminal.theme).toBe(profile)
  }
  await slash(w, "theme", "", actions)
  expect(terminal.theme).toBe("light")
  expect(paint({ depth: 0 }, "accent", "a")).toBe("a")
  expect(paint({ depth: 4, theme: "high-contrast" }, "accent", "a")).toBe("\x1b[1;96ma\x1b[0m")
  expect(paint({ depth: 8, theme: "dark" }, "accent", "a")).toBe("\x1b[38;5;81ma\x1b[0m")
  expect(paint({ depth: 24, theme: "light" }, "accent", "a")).toBe("\x1b[38;2;0;101;121ma\x1b[0m")
})

test("NO_COLOR yields plain legacy output and dumb terminals get a localized diagnostic", () => {
  const previous = process.env.NO_COLOR
  process.env.NO_COLOR = "1"
  try {
    expect(UI.Style.TEXT_HIGHLIGHT + UI.markdown("**plain**", "always") + UI.Style.TEXT_NORMAL).toBe("plain")
    expect(() => validateInteractiveOutput({}, "dumb")).toThrow(t("dumbTerminal"))
  } finally {
    if (previous === undefined) delete process.env.NO_COLOR
    else process.env.NO_COLOR = previous
  }
})
