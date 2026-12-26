import { setBoardStore } from "../src/store/board"
import { afterEach, expect, test } from "bun:test"
import { editSessionInboxItem, InboxReceiptError } from "../src/services/session-inbox"
import { configure, renewApiAuthority } from "../src/services/api-state"
import {
  addPendingInboxSubmission, removePendingInboxSubmission, sessionInboxStore,
  applySessionInboxView,
  clearSessionInboxState,
  discardInboxEdit,
  editInboxDraft,
  entryEditableText,
  inboxContent,
  sessionInboxEdits,
  sessionInboxView,
  type SessionInboxEntry,
  type SessionInboxView,
} from "../src/store/session-inbox"

afterEach(() => clearSessionInboxState())

function entry(sessionID: string, id: string): SessionInboxEntry {
  return {
    sessionID, id, lane: "next_turn", sourceKind: "user", author: "user", agent: "chat",
    parts: [{ type: "text", text: id }], textPreview: id, editable: true, attachmentCount: 0,
    timeCreated: 1, timeUpdated: 1,
  }
}

function view(sessionID: string, revision: number, nextTurn: SessionInboxEntry[]): SessionInboxView {
  return {
    sessionID, revision, nextTurn, nextStep: [], parked: false,
    capabilities: { enqueue: true, edit: true, remove: true, reorder: true, steer: true, resume: false, clear: true },
  }
}

test("mixed inbox participants retain their original receipts across lanes", () => {
  const notice = { kind: "process", processID: "bg_31", exitCode: 0 }
  const human = { ...entry("north", "A"), metadata: { backgroundWakeup: notice } }
  const result = {
    ...entry("north", "B"), sourceKind: "tool_context", author: "process", editable: false,
    metadata: { backgroundWakeup: notice }, parts: [{ type: "text", text: "Job 31\nOutput" }],
  } satisfies SessionInboxEntry
  applySessionInboxView(view("north", 1, [result, human]))
  expect(sessionInboxView("north")!.nextTurn.map(inboxContent)).toEqual([
    { kind: "process", id: "bg_31", exitCode: 0 }, { kind: "message" },
  ])
  applySessionInboxView({ ...view("north", 2, [human]), nextStep: [{ ...result, lane: "next_step" }] })
  const moved = sessionInboxView("north")!.nextStep[0]!
  expect([inboxContent(moved), entryEditableText(moved)]).toEqual([{ kind: "process", id: "bg_31", exitCode: 0 }, "Job 31\nOutput"])
})

test("shell and child results identify the completed participant and exact status", () => {
  const item = { ...entry("north", "A"), editable: false }
  for (const exitCode of [1, null]) {
    const wake = { kind: "persistent_shell", processID: "shell:1", exitCode }
    expect(inboxContent({ ...item, sourceKind: "tool_context", author: "process", metadata: { backgroundWakeup: wake } }))
      .toEqual({ kind: "persistent_shell", id: "shell:1", exitCode })
  }
  for (const status of ["completed", "error"] as const) {
    const wake = { kind: "subagent", childSessionID: "child", status }
    expect(inboxContent({ ...item, sourceKind: "subagent", author: "subagent", metadata: { backgroundWakeup: wake } }))
      .toEqual({ kind: "subagent", id: "child", status })
  }
})

test("each pending item retains its own edit across project changes, reordering and late receipts", () => {
  const first = entry("north", "A")
  const second = entry("north", "B")
  const south = entry("south", "C")
  applySessionInboxView(view("north", 2, [first, second]))
  const owned = sessionInboxView("north")!.nextTurn[1]
  editInboxDraft(first, "A1")
  editInboxDraft(second, "B1")
  applySessionInboxView(view("south", 1, [south]))
  editInboxDraft(south, "C1")
  applySessionInboxView(view("north", 3, [second, first]))
  expect(sessionInboxView("north")!.nextTurn[0]).toBe(owned)
  editInboxDraft(first, "A2")
  discardInboxEdit("north", { id: "A", text: "A1" })
  discardInboxEdit("north", { id: "B", text: "B1" })
  expect(sessionInboxEdits("north")).toEqual([{ id: "A", original: "A", text: "A2" }])
  expect(sessionInboxEdits("south")).toEqual([{ id: "C", original: "C", text: "C1" }])
})

test("peer updates advance untouched and matching drafts while preserving a competing draft's base", () => {
  const items = ["A", "B", "C"].map((id) => entry("north", id))
  applySessionInboxView(view("north", 3, items))
  editInboxDraft(items[0])
  editInboxDraft(items[1], "B local")
  editInboxDraft(items[2], "C agreed")
  const changed = [" A\npeer ", "B peer", "C agreed"].map((text, index) => ({
    ...items[index], parts: [{ type: "text" as const, text }], textPreview: text.trim(),
  }))
  applySessionInboxView(view("north", 6, changed))
  expect(sessionInboxEdits("north")).toEqual([
    { id: "A", original: " A\npeer ", text: " A\npeer " },
    { id: "B", original: "B", text: "B local" },
    { id: "C", original: "C agreed", text: "C agreed" },
  ])
})

test("a claim retains changed prose, and a late snapshot keeps the newer queue revision", () => {
  const original = entry("north", "A")
  const unchanged = entry("north", "B")
  const remaining = entry("north", "C")
  const initial = view("north", 3, [original, unchanged, remaining])
  applySessionInboxView(initial)
  editInboxDraft(original, "not yet sent")
  editInboxDraft(unchanged)
  applySessionInboxView(view("north", 4, [remaining]))
  applySessionInboxView(initial)
  applySessionInboxView({ ...view("north", 4, [remaining]), parked: true })
  const current = sessionInboxView("north")!
  expect([current.revision, current.parked, current.nextTurn.map((item) => item.id)]).toEqual([4, true, ["C"]])
  expect(sessionInboxEdits("north")).toEqual([{ id: "A", original: "A", text: "not yet sent" }])
  renewApiAuthority()
  const replacement = entry("north", "D")
  applySessionInboxView(view("north", 1, [replacement]))
  editInboxDraft(replacement, "new server")
  expect(sessionInboxView("north")!.nextTurn.map((item) => item.id)).toEqual(["D"])
  expect(sessionInboxEdits("north")).toEqual([{ id: "D", original: "D", text: "new server" }])
})

test("only accepted, current edits for the exact Session can settle the local draft", async () => {
  const sessionID = "ses_edit"
  const item = entry(sessionID, "item_one")
  const current = view(sessionID, 7, [item])
  let receipt: unknown
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(receipt) })
  configure({ serverUrl: server.url.origin })
  try {
    applySessionInboxView(current)
    editInboxDraft(item, "retained")
    const edit = () => editSessionInboxItem({
      sessionID, directory: "/repo", itemID: item.id, expectedText: item.id, text: "retained",
    })
    for (receipt of [
      { accepted: false, view: current },
      ...[view("other", 8, []), view(sessionID, 6, []), view(sessionID, 8.2, []),
        { ...current, capabilities: {} }, { ...current, nextTurn: [null] }].map(view => ({ accepted: true, view })),
    ]) {
      await expect(edit()).rejects.toBeInstanceOf(InboxReceiptError)
      expect(sessionInboxEdits(sessionID)[0]?.text).toBe("retained")
    }
    receipt = { accepted: true, view: view(sessionID, 8, []) }
    expect(await edit()).toMatchObject({ sessionID, revision: 8 })
  } finally {
    await server.stop(true)
    configure({ serverUrl: "http://127.0.0.1:7878" })
  }
})

test("inbox retention keeps recent revisions, the selected session, drafts and pending receipts", () => {
  setBoardStore("selectedSource", { kind: "session", id: "selected", sessionKind: "conversation", directory: "/a" })
  try {
    const editing = entry("editing", "msg")
    applySessionInboxView(view("selected", 2, []))
    applySessionInboxView(view("editing", 4, [editing]))
    editInboxDraft(editing, "in progress")
    addPendingInboxSubmission({
      sessionID: "sending", requestID: "request", lane: "next_turn", createdAt: 1, attachmentCount: 0, textPreview: "hi",
    })
    applySessionInboxView(view("sending", 5, []))
    for (let i = 0; i < 512; i++) applySessionInboxView(view("s" + i, 1, []))
    applySessionInboxView(view("s448", 8, []))
    applySessionInboxView(view("s512", 1, []))
    expect(Object.keys(sessionInboxStore.views)).toHaveLength(67)
    expect(["selected", "editing", "sending", "s448", "s512"].map(id => sessionInboxView(id)?.revision))
      .toEqual([2, 4, 5, 8, 1])
    removePendingInboxSubmission("sending", "request")
    discardInboxEdit("editing", { id: editing.id, text: "in progress" })
    expect(Object.keys(sessionInboxStore.views)).toHaveLength(65)
    expect(sessionInboxView("selected")?.revision).toBe(2)
  } finally {
    setBoardStore("selectedSource", null)
  }
})
