import { expect, test } from "bun:test"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api-state"
import { sessionCommandBody } from "../src/services/chat"
import { ComposerCommandError } from "../src/services/composer-command"
import type { InteractionData } from "../src/services/interaction-reply"
import { formatQuotation } from "../src/services/quotation"
import { sideChatDispatch } from "../src/services/side-chat"
import type { WorkLedgerChatRow } from "../src/services/work-ledger"
import {
  acknowledgeChatRequestMessage, beginCommandRequest, foregroundStop, messageStore, ownsForegroundInput, setChatRequest,
  type AcceptedSessionInput,
} from "../src/store/messages"
import { createPermissionDraftStore, permissionDraft, retireMissingPermissions } from "../src/store/permission-draft"
import { createQuestionDraftStore } from "../src/store/question-draft"
import { runningConversationInputs } from "../src/utils/agent-activity"
import { parseComposerCommand } from "../src/utils/composer-command"
import { permissionInteraction, reusePermissionInteraction } from "../src/utils/permission-interaction"
import { queueReorderFocusTarget } from "../src/components/QueueDock.state"
import { testInteractionOrderKey } from "./fixtures/timeline-order"

const directory = "D:/ae"
const sessionID = "ses_work"
const execution: WorkLedgerChatRow = {
  kind: "chat", id: sessionID, sessionID, directory, title: "Work", experience: "work",
  created: 10, started: 12, updated: 13, pinned: false, status: "active", inputMessageID: "msg_running",
}

test("AE-01 a waiting command receives its own admission while Stop belongs to the running input", () => {
  const target = { kind: "session" as const, sessionID, directory }
  const request = { authority: captureApiAuthority(), requestID: "initial", controller: new AbortController(), target }
  const receipts: AcceptedSessionInput[] = []
  const waiting = {
    ...request, requestID: "later", messageID: "msg_command", controller: new AbortController(),
    onAccepted: (input: AcceptedSessionInput) => receipts.push(input),
  }
  expect(foregroundStop(sessionID, directory, undefined, request)).toEqual({ stopKind: "preparing", requestID: "initial" })
  setChatRequest({ ...request, messageID: "msg_running" })
  try {
    const dispatch = beginCommandRequest({ ...request, requestID: waiting.requestID, controller: waiting.controller }, true)
    dispatch({ messageID: waiting.messageID, onAccepted: waiting.onAccepted })
    acknowledgeChatRequestMessage({ id: "msg_command", sessionID, role: "user" })
    expect(receipts).toEqual([{ sessionID, messageID: "msg_command" }])
    expect(messageStore.chatRequest?.requestID).toBe("initial")
    const active = foregroundStop(sessionID, directory, execution, waiting)
    expect(active).toEqual({ sessionID, directory, stopKind: "foreground", expectedInputMessageID: "msg_running" })
    if (active?.stopKind !== "foreground") throw new Error("Missing active execution")
    expect(ownsForegroundInput(messageStore.chatRequest, active)).toBe(true)
    expect(foregroundStop(sessionID, directory, undefined, request, "msg_running")).toEqual(active)
    expect(foregroundStop(sessionID, directory, { ...execution, experience: "chat", status: "idle" }, waiting, "msg_live"))
      .toMatchObject({ stopKind: "foreground", expectedInputMessageID: "msg_live" })
  } finally {
    setChatRequest(null)
  }
})

test("AE-03 permission snapshots preserve identity and both editors share the scoped rejection note", () => {
  const id = "per_write"
  const permission = permissionInteraction({
    id, sessionID, projectID: "prj_ae", orderKey: testInteractionOrderKey(id, 50), timeCreated: 50,
    toolName: "write", summary: "Write notes", mode: "ask", effectClass: "write", scope: { path: "notes.txt" },
    messageID: "msg_running", toolCallID: "call_1", choices: ["allow_once", "deny"],
  }, directory)
  const refreshed = reusePermissionInteraction(permission, structuredClone(permission))
  expect(refreshed).toBe(permission)
  const inline = permissionDraft(permission, "permission")
  const dialog = permissionDraft(refreshed, "permission")
  inline.write("  请先确认保存位置  ")
  retireMissingPermissions([permission], new Map([[id, refreshed]]))
  expect(dialog.read()).toBe("  请先确认保存位置  ")
  const other = permissionDraft({ id, directory: "D:/other" }, "permission")
  other.write("Other project")
  retireMissingPermissions([permission], new Map())
  expect(inline.read()).toBe("")
  expect(other.read()).toBe("Other project")
  renewApiAuthority()
  expect(other.read()).toBe("")
})

const quote = { text: "line one\r\n杭州", sessionID, messageID: "msg_source" }

test("AE-04 commands keep arguments and append the formatted quotation after the real attachment", () => {
  const file = { url: "attachment://notes", filename: "notes.md", mime: "text/markdown" }
  expect(sessionCommandBody({
    command: "astraprobe", arguments: "with-quote", quotationText: formatQuotation(quote), attachments: [file],
  }, "local/aurora", "high")).toEqual({
    command: "astraprobe", arguments: "with-quote", model: "local/aurora", variant: "high",
    parts: [{ type: "file", ...file, presentation: "attachment-index" }, { type: "text", text: "> line one\n> 杭州" }],
  })
})

test("AE-05 only live occurrences contribute to running activity across delivery and terminal updates", () => {
  const live = { sessionID, inputMessageID: "msg_running", status: "running" as const }
  const delivery = { sessionID, inputMessageID: "msg_later", status: "pending" as const }
  const child = { ...live, sessionID: "ses_child", inputMessageID: "msg_child" }
  expect([...runningConversationInputs([live, live, delivery, child], execution)]).toEqual([
    [sessionID, "msg_running"], ["ses_child", "msg_child"],
  ])
  expect(runningConversationInputs([delivery]).size).toBe(0)
  expect(runningConversationInputs([live, { ...live, status: "skipped" }, delivery]).size).toBe(0)
  expect([...runningConversationInputs([live, child, delivery], { sessionID, status: "terminal" })])
    .toEqual([["ses_child", "msg_child"]])
})

test("AE-06 Side Chat routes project commands with the side session, model, effort and quotation", () => {
  const target = { sessionID: "ses_side", directory }
  const catalog = [{ name: "astraprobe", hints: [] }]
  expect(sideChatDispatch(target, parseComposerCommand("/astraprobe  hello world"), catalog, "local/aurora", "high", quote))
    .toEqual({
      path: "session/ses_side/command?directory=D%3A%2Fae",
      body: {
        command: "astraprobe", arguments: "hello world", model: "local/aurora", variant: "high",
        parts: [{ type: "text", text: "> line one\n> 杭州" }],
      },
    })
  expect(sideChatDispatch(target, parseComposerCommand("hello"), catalog, "local/aurora", "high")).toEqual({
    path: "session/ses_side/message?directory=D%3A%2Fae",
    body: { agent: "chat", variant: "high", parts: [{ type: "text", text: "hello" }] },
  })
  const classify = () => {
    try {
      return sideChatDispatch(target, parseComposerCommand("/absent editable"), catalog, "local/aurora")
    } catch (cause) {
      if (!(cause instanceof ComposerCommandError)) throw cause
      return cause.code
    }
  }
  expect(classify()).toBe("not_found")
})

function tabDraftStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
}

function tabStorage() {
  const storage = tabDraftStorage()
  return () => createQuestionDraftStore(() => storage)
}

test("permission notes restore by original request and call while other replies retire independently", () => {
  const storage = tabDraftStorage()
  const reload = () => createPermissionDraftStore(() => storage)
  const target = { id: "per_print", directory }
  const owner: InteractionData = {
    ...target, type: "permission", sessionID, status: "pending",
    payload: { tool: { messageID: "msg_print", callID: "call_print" } },
  }
  const first = reload()
  first.open(target, "permission", owner).write("梅林 ML-724\n改成每箱 21 册")
  first.open(target, "interaction", owner).write("Task note")
  const restored = reload()
  expect(restored.open(target, "permission", structuredClone(owner)).read()).toBe("梅林 ML-724\n改成每箱 21 册")
  const otherCall = { ...owner, payload: { tool: { messageID: "msg_print", callID: "call_other" } } }
  expect(restored.open(target, "permission", otherCall).read()).toBe("")
  restored.open(target, "permission").clear()
  const next = reload()
  expect(next.open(target, "interaction", owner).read()).toBe("Task note")
  expect(next.open(target, "permission", owner).read()).toBe("")
})

const question: InteractionData = {
  type: "question", status: "pending", sessionID, id: "que_city", directory, replyEndpoint: "question",
  payload: { questions: [
    { question: "City?", multiple: true, options: [{ label: "杭州", value: "杭州" }] },
    { question: "When?", custom: true },
  ] },
}
const answers = { selected: [["杭州"]], customText: ["", "  周日早晨\n"] }
const empty = { selected: [], customText: [] }

test("AE-08 tab storage restores only the original pending session, request and question shape", () => {
  const reload = tabStorage()
  reload().open(question, directory).write(() => answers)
  const restored = reload()
  expect(restored.open({ ...question, sessionID: "ses_other" }, directory).read()).toEqual(empty)
  expect(restored.open(structuredClone(question), directory).read()).toEqual(answers)
  const changed = { ...question, payload: { questions: [{ question: "Another question?" }] } }
  expect(restored.open(changed, directory).read()).toEqual(empty)
  expect(reload().open(question, directory).read()).toEqual(empty)
})

test("AE-08 submitted, skipped, expired and authority-retired answers release the tab record", () => {
  const reload = tabStorage()
  for (const status of ["answered", "rejected", "expired"]) {
    reload().open(question, directory).write(() => answers)
    reload().retire([{ ...question, status }], directory)
    expect(reload().open(question, directory).read()).toEqual(empty)
  }
  const store = reload()
  const draft = store.open(question, directory)
  draft.write(() => answers)
  draft.clear()
  expect(reload().open(question, directory).read()).toEqual(empty)
  draft.write(() => answers)
  store.reset()
  expect(reload().open(question, directory).read()).toEqual(empty)
})

test("AE-08 a passed deadline retires the stored draft before another editor opens", () => {
  const reload = tabStorage()
  reload().open(question, directory).write(() => answers)
  const expired = { ...question, payload: { ...question.payload, expiry: { timeExpires: Date.now() - 1 } } }
  expect(reload().open(expired, directory).read()).toEqual(empty)
  expect(reload().open(question, directory).read()).toEqual(empty)
})

test("AE-08 bounded storage keeps recent questions and unavailable storage still supports editing", () => {
  const reload = tabStorage()
  const store = reload()
  for (let n = 0; n < 33; n++) store.open({ ...question, id: `que_${n}` }, directory).write(() => answers)
  const restored = reload()
  expect(restored.open({ ...question, id: "que_0" }, directory).read()).toEqual(empty)
  expect(restored.open({ ...question, id: "que_32" }, directory).read()).toEqual(answers)
  const blocked = createQuestionDraftStore(() => { throw new Error("Storage blocked") })
  blocked.open(question, directory).write(() => answers)
  expect(blocked.open(question, directory).read()).toEqual(answers)
})

test("AE-09 the moved row retains the initiating direction or selects the enabled inverse at a boundary", () => {
  expect(queueReorderFocusTarget("move_up", ["move_up", "move_down"])).toBe("move_up")
  expect(queueReorderFocusTarget("move_down", ["move_up", "move_down"])).toBe("move_down")
  expect(queueReorderFocusTarget("move_up", ["move_down"])).toBe("move_down")
  expect(queueReorderFocusTarget("move_down", ["move_up"])).toBe("move_up")
  expect(queueReorderFocusTarget("move_up", [])).toBe("row")
})
