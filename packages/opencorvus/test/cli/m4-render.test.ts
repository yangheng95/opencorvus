import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { pathToFileURL } from "node:url"
import type { Event, Todo, ToolPart, VisibleMessageWithParts } from "@opencorvus-ai/sdk"
import { UserInputProvenance } from "../../src/memory/user-input-provenance"
import { validateInteractiveOutput } from "../../src/cli/cmd/interactive"
import { language } from "../../src/cli/interactive/i18n"
import { slash, type Workspace } from "../../src/cli/interactive/slash"
import { Transcript } from "../../src/cli/interactive/transcript"
import { renderTool } from "../../src/cli/output/tools"
import { capabilities } from "../../src/cli/terminal/capabilities"
import { parseDiff } from "../../src/cli/terminal/diff"
import { renderMarkdown } from "../../src/cli/terminal/markdown"
import { Screen } from "../../src/cli/terminal/screen"
import type { Profile } from "../../src/cli/terminal/theme"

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
})

test("stream backpressure coalesces pending writes until drain", () => {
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
  const frame = (value: string) => screen.draw({ ...draft, live: [value], card: decision })
  ready = false
  frame("2")
  frame("3")
  frame("4")
  expect(writes.length).toBe(2)
  ready = true
  stream.emit("drain")
  expect(writes).toHaveLength(3)
  expect(writes[2]).toContain("4")
  frame("4")
  expect(writes).toHaveLength(3)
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
    pick: async () => undefined,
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
    "https://example.org",
    "info.md",
  ])
    expect(body).toContain(fact)
  await slash(w, "thinking", "on", actions)
  expect(lines.join("\n")).toContain("hidden thought")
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
  const { transcript, terminal } = session()
  const todos = (["completed", "in_progress", "pending", "cancelled"] as const).map(
    (status) => ({ content: status, status, priority: "medium" }) satisfies Todo,
  )
  transcript.observe({ type: "todo.updated", properties: { sessionID: "s", todos, updatedAt: 1 } })
  expect(transcript.todos).toEqual(todos)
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
  for (const fact of ["child", "reviewer", "read"]) expect(progress).toContain(fact)
  expect(transcript.telemetry?.input).toBe("u")
  const status = transcript.telemetry!.line({ type: "retry", attempt: 2, next: 7000, message: "busy" }, terminal, 4200)
  expect(status).toContain((1240).toLocaleString(language()))
  expect(status).toContain("100%")
  const unpriced = { ...step, id: "more", tokens: { total: 310 }, billing: { status: "unpriced" } }
  transcript.observe({ type: "message.part.updated", properties: { part: unpriced } } as Event)
  const updated = transcript.telemetry!.line({ type: "streaming" }, terminal, 4300)
  expect(updated).toContain((1550).toLocaleString(language()))
  expect(updated).toContain("80%")
})

test("live text accepts corrected snapshots and commits the final receipt once", () => {
  const { transcript, lines } = session()
  const info = { role: "assistant", id: "a", parentID: "u", time: { created: 10 } }
  const part = { type: "text", id: "text", messageID: "a", text: "> " + "界".repeat(55) }
  const row = { info, parts: [part] } as unknown as VisibleMessageWithParts
  transcript.snapshot(row)
  part.text = "corrected"
  transcript.snapshot(row)
  expect(transcript.rows()).toEqual(["corrected"])
  Object.assign(info.time, { completed: 20 })
  transcript.snapshot(row)
  transcript.snapshot(row)
  expect(lines.filter((line) => line === "corrected")).toHaveLength(1)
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

test.each(["bash", "process"])("live %s redacts credentials in tool output", (name) => {
  const part = tool(name, { status: "running", metadata: { tail: "0\n1\n2\n3\n4\n--token example\n" } })
  expect(renderTool(part, { now: 4200 })).toContain("--token <redacted>")
})

test("unsupported interactive terminals raise a type error", () => {
  expect(() => validateInteractiveOutput({}, "dumb")).toThrow(TypeError)
})
