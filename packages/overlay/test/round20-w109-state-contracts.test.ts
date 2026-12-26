import { expect, test } from "bun:test"
import { activeTaskSelectionError, type BoardSource } from "../src/store/board"
import { sideChatConfigFor, sideChatConfigReceipt, type SideChatConfig } from "../src/services/side-chat"
import { resolveTargetModel } from "../src/services/composer-model"
import { describePermissionGrantScope, reusableGrantChoices } from "../src/utils/permission-grant-scope"
import { mergeQuickOpenWorkspacePaths, rankQuickOpenCandidates } from "../src/utils/quick-open-query"
import { normalizeFileEditorTarget } from "../src/services/file-workbench/documents"
import { diffLineTarget } from "../src/utils/inline-diff"
import { classifyResource, decodeResourceText } from "../src/utils/resource-classification"
import { parseJsonSource } from "../src/services/json-artifact"
import { reconcileWorktreeWarnings, type WorktreeRemoval } from "../src/services/worktree"
import { mailboxPresentation } from "../src/utils/mailbox-presentation"

test("BS-04/05 task failures belong to one selection epoch, directory and task", () => {
  const taskSelectionError = { selectionEpoch: 7, taskID: "x", directory: "/a", title: "x", details: "503" }
  const task = { kind: "task", id: "x", directory: "/a" } as const
  const failure = (selectedSource: BoardSource | null, selectEpoch = 7) =>
    activeTaskSelectionError({ selectedSource, selectEpoch, taskSelectionError })
  expect([
    failure(task), failure({ ...task, directory: "/b" }), failure(task, 8), failure({ ...task, id: "y" }),
    failure({ ...task, kind: "session", sessionKind: "mission" }),
    failure({ ...task, kind: "session", sessionKind: "conversation" }), failure(null),
  ]).toEqual([taskSelectionError, null, null, null, null, null, null])
})

test("BS-06 replacing a side chat retires the previous read, failure and pending write", () => {
  const a = { authority: { revision: 2 }, directory: "/a", sessionID: "s1" }
  const ready = sideChatConfigReceipt(a, { config: { model: "p/m", variant: "high" } })
  if (ready.status !== "ready") throw new Error("Expected ready configuration")
  const writing: SideChatConfig = { ...ready, writing: true }
  expect(sideChatConfigFor(a, writing)).toEqual(writing)
  for (const owner of [{ ...a, sessionID: "s2" }, { ...a, directory: "/b" }, { ...a, authority: { revision: 3 } }, { ...a }]) {
    expect(sideChatConfigFor(owner, writing)).toEqual({ status: "loading", owner })
    const failed: SideChatConfig = { owner, status: "error", error: new Error("503") }
    expect(sideChatConfigFor(owner, failed)).toBe(failed)
    expect(sideChatConfigFor(a, failed)).toEqual({ status: "loading", owner: a })
  }
  expect(sideChatConfigReceipt(a, { config: { model: "p/m", variant: "low" }, origin: { variant: "project" } }))
    .toEqual({ status: "ready", owner: a, model: "p/m", variant: "", inheritedVariant: "low", writing: false })
})

test("BS-07 model and reasoning choices use only the destination catalog and connected defaults", () => {
  const catalog = { directory: "/a", models: new Map([["p/m", ["low", "high"]]]), config: { model: "p/m", variant: "low" } }
  const select = (directory: string, model?: string, variant?: string) =>
    resolveTargetModel({ directory, catalog, model, variant })
  expect(select("/a")).toMatchObject({ model: "p/m", explicit: false, effectiveVariant: "low" })
  expect(select("/a", "p/m", "high")).toMatchObject({ model: "p/m", explicit: true, effectiveVariant: "high" })
  expect(select("/a", "p/m", "max")).toMatchObject({ explicit: false, effectiveVariant: "low" })
  for (const result of [select("/b", "p/m", "high"), select("/a", "offline/m"), select("/b")]) {
    expect(result).toMatchObject({ model: undefined, supported: false, availableVariants: [], effectiveVariant: "" })
  }
})

test("BS-09 shell match dimensions and offered reusable grants are independent", () => {
  const descriptor = describePermissionGrantScope({ grant_pattern: {
    kind: "shell_prefix", working_directory: "/repo", prefixes: ["git status", "git diff"],
    has_redirects: true, sandbox_escalated: true,
  } })
  expect(descriptor.vars).toEqual({
    workingDirectory: "/repo", prefixes: ["git status", "git diff"], redirects: true, sandboxEscalated: true,
  })
  const browser = describePermissionGrantScope({ grant_pattern: { kind: "browser_session_interact", session_id: "b1" } })
  expect(browser.vars).toMatchObject({ sessionId: "b1" })
  const provider = describePermissionGrantScope({ grant_pattern: {
    kind: "provider_tool", provider_kind: "external", provider_id: "catalog", tool_name: "read",
  } })
  expect(provider.vars).toMatchObject({ provider: "catalog", tool: "read" })
  expect(reusableGrantChoices([])).toEqual([])
  expect(reusableGrantChoices(["deny", "allow_once", "allow_task"])).toEqual(["allow_task"])
  expect(reusableGrantChoices(["allow_project"])).toEqual(["allow_project"])
})

test("BS-12 search preserves Unix backslashes and admits absolute paths as source documents", () => {
  const paths = mergeQuickOpenWorkspacePaths(["a\\b.txt"], ["a/b.txt", "a\\b.txt"], "/repo")
  const candidates = rankQuickOpenCandidates({
    projectDirectory: "/repo", query: "b.txt", workspacePaths: paths,
    openTabs: [{ tabID: "literal", path: "a\\b.txt", dirty: true }],
  })
  expect(candidates.map(item => item.path).sort()).toEqual(["a/b.txt", "a\\b.txt"])
  expect(candidates.find(item => item.tabID === "literal")?.fileName).toBe("a\\b.txt")
  for (const [directory, path] of [["/repo", "/external/a\\b.txt"], ["C:\\repo", "D:\\src\\a.txt"]]) {
    const range = { startLine: 5, endLine: 5, startColumn: 2 }
    expect(normalizeFileEditorTarget(path, { directory }, range)).toEqual({ directory, path, sourceAbsolutePath: path, range })
  }
})

test("BS-13 line targets identify the side even at equal line numbers", () => {
  expect(diffLineTarget("before", 8, true)).toEqual({ side: "before", line: 8, split: true })
  expect(diffLineTarget("after", 8, false)).toEqual({ side: "after", line: 8 })
})

test("BS-15 archive, Office and image readers share classification with strict text decoding", () => {
  expect(classifyResource("a.ZIP", "application/octet-stream").kind).toBe("zip")
  expect(classifyResource("a", "application/zip").kind).toBe("zip")
  expect(classifyResource("sheet.xlsx", "application/zip")).toMatchObject({ kind: "office", office: "xlsx" })
  expect(classifyResource("a.png", "image/png").kind).toBe("image")
  expect(classifyResource("source.txt", "text/plain")).toMatchObject({ kind: "text", canReadText: true })
  expect(classifyResource("a.bin", "application/octet-stream").kind).toBe("binary")
  expect(decodeResourceText(new Uint8Array([0xc3, 0x28]), "text/plain"))
    .toMatchObject({ status: "decoding-error", encoding: "utf-8" })
  expect(decodeResourceText(new Uint8Array([0x61]), "text/plain")).toEqual({ status: "decoded", text: "a" })
})

test("BS-16 numeric spans and duplicate keys preserve the input occurrence order", () => {
  const value = parseJsonSource('{"x":9007199254740993,"x":1e400,"y":-0,"z":1.00}')
  if (value.type !== "object") throw new Error("Expected object")
  expect(value.entries.map(([name, item]) => [name, item.type, item.source])).toEqual([
    ["x", "number", "9007199254740993"], ["x", "number", "1e400"], ["y", "number", "-0"], ["z", "number", "1.00"],
  ])
  expect(() => parseJsonSource('{"x":1,}')).toThrow(SyntaxError)
})

test("BS-17 partial cleanup and preservation warnings resolve by occurrence, including path reuse", () => {
  const a = { occurrenceID: "1", directory: "/repo/a" }
  const b = { occurrenceID: "2", directory: "/repo/b" }
  const preserved: WorktreeRemoval = { ...a, receipt: { ok: true, status: "removed_with_preservation", preservations: [
    { operation: "cleanup", scope: "worktree-cleanup", message: "busy", code: "BUSY" },
  ] } }
  const previous = reconcileWorktreeWarnings(new Map(), { targets: [a, b], accepted: [preserved] })
  expect(Array.from(previous, ([id, warning]) => [id, warning.kind])).toEqual([["1", "preserved"], ["2", "partial"]])
  const remaining = reconcileWorktreeWarnings(previous, {
    targets: [b], accepted: [{ ...b, receipt: { ok: true, status: "removed" } }],
  })
  expect([...remaining.keys()]).toEqual(["1"])
  expect([...reconcileWorktreeWarnings(remaining, { inventory: [{ ...a, occurrenceID: "3" }] })]).toEqual([])
  expect([...reconcileWorktreeWarnings(remaining, { inventory: [], snapshot: new Map() }).keys()]).toEqual(["1"])
})

test("BS-21D mailbox events classify authored and system messages independently of their body", () => {
  const item = { sourceAgentID: "task-control", taskTitle: "T", body: "Task settled: T" }
  expect(mailboxPresentation({ ...item, eventType: "mailbox.message" }).kind).toBe("authored")
  expect(mailboxPresentation(item).kind).toBe("authored")
  expect(mailboxPresentation({ ...item, body: "42", eventType: "task.settled" }))
    .toMatchObject({ kind: "system", eventType: "task.settled" })
})
