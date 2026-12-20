import { retireChatRequestProjection } from "../src/store/messages"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { reconcile } from "solid-js/store"
import { WorkLedgerMissionRow } from "@opencorvus-ai/transport-protocol"
import { ApiError, captureApiAuthority, configure } from "../src/services/api"
import { panelMessage, promptSessionMessage, stopChatRequest } from "../src/services/chat"
import { captureComposerDraftRevision, clearComposerDraftRevision, composerDraftStore, composerSubmission, setComposerDraftStore } from "../src/services/composer-draft"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { wakeMission } from "../src/services/mission"
import { retireWorkLedgerProjection, setWorkLedgerRuntimeRows } from "../src/services/work-ledger"
import { setBoardStore } from "../src/store/board"
import { acknowledgeChatRequestMessage, messageStore, setChatRequest } from "../src/store/messages"

const directory = "D:/owned/acceptance"
const model = { providerID: "openai", modelID: "gpt-6.1-sol" }
const response = (body: unknown, status = 200): TransportResponse => ({ status, ok: status < 400, headers: {}, body })
function transport(respond: (request: TransportRequest) => TransportResponse | Promise<TransportResponse>) {
  __setHostTransportForTest({
    kind: "browser", capabilities: HOST_CAPABILITIES.browser,
    async request<T>(request: TransportRequest) { return await respond(request) as TransportResponse<T> },
    openStream() { throw new Error("Unexpected stream in transport unit") },
    async native() { throw new Error("Unexpected native call in transport unit") },
  } satisfies HostTransport)
}
function body(request: TransportRequest): Record<string, any> {
  if (request.body?.kind === "json") return request.body.value as Record<string, any>
  if (request.body?.kind === "text") return JSON.parse(request.body.value)
  throw new Error("Expected serialized request body")
}
beforeEach(() => {
  configure({ serverUrl: "http://acceptance.invalid", directory, password: "" })
  setBoardStore({ selectedSource: null, board: null, taskSwitching: false })
  retireWorkLedgerProjection()
  retireChatRequestProjection()
  setComposerDraftStore("drafts", reconcile({ current: { text: "author input", updated: 100 } }))
})
afterEach(() => {
  retireChatRequestProjection()
  retireWorkLedgerProjection()
  setComposerDraftStore("drafts", reconcile({}))
  __setHostTransportForTest(undefined)
  configure({ serverUrl: "http://127.0.0.1:7878", directory: "" })
})

test.each(["direct", "next_turn", "next_step"] as const)("file-only request keeps its ordered parts and exact retry identity (%s)", async (mode) => {
  const queueLane = mode === "direct" ? undefined : mode
  const sent: Record<string, any>[] = []
  transport(request => {
    sent.push(body(request))
    return response({ message: "receipt lost" }, 502)
  })
  const attachments = ["first", "second"].map(name => ({
    filename: "receipt.png", mime: "image/png", url: `/attachment/prj_owned/${name}.png`,
  }))
  const input = { sessionID: "ses_owned", directory, text: "", attachments, model, composerDraftKey: "files" }
  for (const lane of [queueLane, undefined]) {
    const error = await promptSessionMessage({ ...input, queueLane: lane }).catch(error => error)
    expect(error.status).toBe(502)
  }
  const source = captureComposerDraftRevision("files")!
  const messageID = source.entry.submission!.messageID
  const identity = queueLane ? { requestID: messageID, lane: queueLane, wakeup: true } : { messageID }
  const parts = attachments.map(file => ({ type: "file", ...file, presentation: "attachment-index" }))
  const expected = { ...identity, model, parts }
  expect(sent).toEqual([expected, expected])
  expect(source.entry.text).toBe("")
  expect(await clearComposerDraftRevision(source)).toBe(true)
})

test("rejected Session sends retain the exact request identity across a manual retry", async () => {
  const sent: Record<string, any>[] = []
  const events: string[] = []
  transport((request) => { sent.push(body(request)); return response({ name: "StorageReadError", message: "owned original unavailable" }, 500) })
  const input = { sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current", onDispatch: () => events.push("dispatch"), onAccepted: () => events.push("accepted") }
  for (let i = 0; i < 2; i++) {
    const error = await promptSessionMessage(input).catch(error => error)
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(500)
  }
  expect(sent).toEqual([sent[0], sent[0]])
  expect(sent[0]).toMatchObject({ messageID: composerDraftStore.drafts.current.submission!.messageID, parts: [{ type: "text", text: "author input" }], model })
  expect(events).toEqual(["dispatch", "dispatch"])
  expect(composerDraftStore.drafts.current.text).toBe("author input")
})

test("an attachment change acquires the identity of the new actual request", async () => {
  const sent: Record<string, any>[] = []
  transport((request) => { sent.push(body(request)); return response({ message: "owned failure" }, 500) })
  for (const filename of ["first.txt", "second.txt"]) {
    await promptSessionMessage({ sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current", attachments: [{ url: `attachment://${filename}`, mime: "text/plain", filename }] }).catch(error => expect(error.status).toBe(500))
  }
  expect(sent.map(value => value.parts[1].filename)).toEqual(["first.txt", "second.txt"])
  expect(new Set(sent.map(value => value.messageID)).size).toBe(2)
  expect(composerDraftStore.drafts.current.submission!.messageID).toBe(sent[1].messageID)
})

test("first-send canonical configuration and the ready-view retry share the same exact identity", async () => {
  const sent: Record<string, any>[] = []
  const paths: string[] = []
  transport(request => {
    paths.push(request.path)
    if (request.path.endsWith("/config")) return response({ config: { model: "openai/gpt-6.1-sol" } })
    sent.push(body(request))
    return response({ message: "owned storage failure" }, 500)
  })
  for (const selection of [undefined, model]) {
    const error = await promptSessionMessage({ sessionID: "ses_owned", directory, text: "author input", model: selection, composerDraftKey: "current" }).catch(error => error)
    expect(error.status).toBe(500)
  }
  expect(paths).toEqual(["session/ses_owned/config", "session/ses_owned/message", "session/ses_owned/message"])
  expect(sent).toEqual([sent[0], sent[0]])
  expect(sent[0].model).toEqual(model)
})

test("an unresolved canonical model returns its preparation error with the authored draft retained", async () => {
  transport(() => response({ config: { model: "" } }))
  const error = await promptSessionMessage({ sessionID: "ses_owned", directory, text: "author input", composerDraftKey: "current" }).catch(error => error)
  expect(error.message).toBe("Session model is unresolved: ses_owned")
  expect(composerDraftStore.drafts.current).toEqual({ text: "author input", updated: 100 })
})

test("a real matching user receipt acknowledges the request before its HTTP error settles", async () => {
  const pending = Promise.withResolvers<TransportResponse>()
  const dispatched = Promise.withResolvers<void>()
  const events: string[] = []
  let sent: Record<string, any> = {}
  transport(request => {
    sent = body(request)
    dispatched.resolve()
    return pending.promise
  })
  const sending = promptSessionMessage({ sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current", onDispatch: () => events.push("dispatch"), onAccepted: () => events.push("accepted") }).catch(error => error)
  await dispatched.promise
  acknowledgeChatRequestMessage({ id: sent.messageID, sessionID: "ses_owned", role: "user" })
  expect(events).toEqual(["dispatch", "accepted"])
  pending.resolve(response({ message: "response interrupted" }, 502))
  const error = await sending
  expect(error).toBeInstanceOf(ApiError)
  expect(error.status).toBe(502)
})

test.each(["next_turn", "next_step"] as const)("unconfirmed %s retains its queue identity even after the queue drains", async (queueLane) => {
  const sent: Array<{ path: string; payload: Record<string, any> }> = []
  const input = { sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current" }
  transport(request => {
    sent.push({ path: request.path, payload: body(request) })
    if (sent.length <= 2) return response({ message: "receipt lost" }, 502)
    return response({ accepted: true, deduplicated: sent.length === 3, position: -1 })
  })
  for (let attempt = 0; attempt < 2; attempt++) {
    const failure = await promptSessionMessage({ ...input, queueLane }).catch(error => error)
    expect(failure.status).toBe(502)
  }
  expect(sent[1]).toEqual(sent[0])
  const source = captureComposerDraftRevision("current")!
  expect(sent[0]).toEqual({
    path: "session/ses_owned/inbox",
    payload: { requestID: source.entry.submission!.messageID, lane: queueLane, wakeup: true, model, parts: [{ type: "text", text: input.text }] },
  })
  const receipt = await promptSessionMessage(input)
  expect(receipt).toMatchObject({ accepted: true, deduplicated: true, position: -1 })
  expect(sent[2]).toEqual(sent[0])
  expect(await clearComposerDraftRevision(source)).toBe(true)
  setComposerDraftStore("drafts", "current", { text: input.text, updated: 200 })
  await promptSessionMessage({ ...input, queueLane })
  expect(new Set(sent.map((entry) => entry.payload.requestID)).size).toBe(2)
})

test("an idle retry of an inherited model matches the resolved queued request", async () => {
  const sent: Record<string, any>[] = []
  transport(request => {
    if (request.path.endsWith("/config")) return response({ config: { model: "openai/gpt-6.1-sol" } })
    sent.push(body(request))
    return response({ message: "receipt lost" }, 502)
  })
  const input = { sessionID: "ses_owned", directory, text: "author input", composerDraftKey: "current" }
  for (const queueLane of ["next_turn", undefined] as const) {
    const error = await promptSessionMessage({ ...input, queueLane }).catch(error => error)
    expect(error.status).toBe(502)
  }
  expect(sent[0]).toMatchObject({ lane: "next_turn", model })
  expect(sent[1]).toEqual(sent[0])
})

test("a changed lane, attachment or model owns a distinct queue submission", async () => {
  const sent: Record<string, any>[] = []
  transport(request => {
    sent.push(body(request))
    return response({ message: "receipt lost" }, 502)
  })
  const base = { sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current" }
  const attachment = { mime: "text/plain", url: "attachment://report", filename: "report.txt" }
  const steer = { ...base, queueLane: "next_step" as const }
  const attached = { ...steer, attachments: [attachment] }
  for (const request of [{ ...base, queueLane: "next_turn" as const }, steer, attached, { ...attached, model: { ...model, modelID: "changed" } }]) {
    const failure = await promptSessionMessage(request).catch(error => error)
    expect(failure.status).toBe(502)
  }
  expect(new Set(sent.map((value) => value.requestID)).size).toBe(4)
  expect(sent[3].parts[1]).toEqual({ type: "file", presentation: "attachment-index", ...attachment })
  expect(composerDraftStore.drafts.current.submission!.messageID).toBe(sent[3].requestID)
})

test("a successful Session response confirms acceptance before a malformed projection is reported", async () => {
  const events: string[] = []
  transport(() => response(null))
  const error = await promptSessionMessage({ sessionID: "ses_owned", directory, text: "author input", model, onDispatch: () => events.push("dispatch"), onAccepted: () => events.push("accepted") }).catch(error => error)
  expect(error.message).toBe("ingestPersistedConversationMessage: persisted message missing info.id")
  expect(events).toEqual(["dispatch", "accepted"])
})

test("confirmed Session Stop preserves prose and makes the next send a new intent", async () => {
  const first = await composerSubmission("current", "request content")
  const requests: string[] = []
  transport(request => { requests.push(request.path); return response(true) })
  setChatRequest({ authority: captureApiAuthority(), requestID: "local_owned", controller: new AbortController(), target: { kind: "session", sessionID: "ses_owned", directory }, composerDraftKey: "current", messageID: first.messageID })
  expect(await stopChatRequest()).toBe(true)
  expect(requests).toEqual(["session/ses_owned/abort"])
  expect(composerDraftStore.drafts.current).toEqual({ text: "author input", updated: expect.any(Number) })
  const next = await composerSubmission("current", "request content")
  expect(new Set([first.messageID, next.messageID]).size).toBe(2)
})

test("Mission wake retries use its existing request identity and acknowledge the returned receipt", async () => {
  const sent: Record<string, any>[] = []
  const events: string[] = []
  const receipt = { missionID: "msn_owned", sessionID: "ses_owned", created: false, productPillar: "code" }
  transport(request => { sent.push(body(request)); return sent.length === 1 ? response({ message: "connection failed" }, 502) : response(receipt) })
  const input = { missionID: "msn_owned", directory, text: "author input", productPillar: "code" as const, model: "openai/gpt-6.1-sol", composerDraftKey: "current", onDispatch: () => events.push("dispatch"), onAccepted: () => events.push("accepted") }
  const error = await wakeMission(input).catch(error => error)
  expect(error.status).toBe(502)
  expect(await wakeMission(input)).toEqual(receipt)
  expect(sent).toEqual([sent[0], sent[0]])
  expect(events).toEqual(["dispatch", "dispatch", "accepted"])
})

test("Task follow-up retries reuse the authored request and acknowledge the returned ingress", async () => {
  const sent: Record<string, unknown>[] = []
  const events: string[] = []
  const receipt = {
    wake_status: "accepted",
    ingress_id: "art_owned_task_ingress",
    user_message: { info: { id: "msg_owned_task_note" }, parts: [] },
  }
  transport((request) => {
    expect(request.path).toBe("task/tsk_owned/message")
    sent.push(body(request))
    if (sent.length === 1) throw new TypeError("reply interrupted")
    setBoardStore("selectEpoch", (epoch) => epoch + 1)
    return response(receipt, 202)
  })
  const send = () => panelMessage("author input", [], { target: { taskID: "tsk_owned", directory } },
    () => events.push("dispatch"), { composerDraftKey: "current", onAccepted: () => events.push("accepted") })
  await expect(send()).rejects.toThrow("reply interrupted")
  expect(await send()).toEqual(receipt)
  expect(sent).toEqual(Array(2).fill({
    text: "author input", source: "panel", requestID: composerDraftStore.drafts.current.submission!.messageID,
  }))
  expect(events).toEqual(["dispatch", "dispatch", "accepted"])
})

function selectMissionExecution() {
  setWorkLedgerRuntimeRows([WorkLedgerMissionRow.parse({ kind: "mission", id: "owned-mission", missionID: "owned-mission", sessionID: "ses_owned", title: "Owned Mission", directory, created: 1, started: 1, updated: 2, pinned: false, interruptible: true, outcome: null, productPillar: "code", taskStats: { total: 0, running: 0, inactive: 0 }, pendingInteractions: 0, tasks: [] })])
}

test("retiring a Mission during request preparation cancels the pending transport owner", async () => {
  selectMissionExecution()
  transport(() => response({ missionID: "owned-mission", sessionID: "ses_owned" }))
  const sending = promptSessionMessage({
    sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current",
  })
  const signal = messageStore.chatRequest!.controller.signal
  retireChatRequestProjection()
  await sending
  expect(signal.reason).toMatchObject({ name: "AbortError" })
  expect(composerDraftStore.drafts.current.text).toBe("author input")
})

test("retiring a dispatched Mission preserves its receipt and the next request owner", async () => {
  selectMissionExecution()
  const pending = Promise.withResolvers<TransportResponse>()
  const dispatched = Promise.withResolvers<void>()
  transport(request => {
    request.signal?.addEventListener("abort", () => pending.reject(request.signal?.reason), { once: true })
    dispatched.resolve()
    return pending.promise
  })
  let source: ReturnType<typeof captureComposerDraftRevision>
  let consumed: Promise<boolean> | undefined
  const sending = promptSessionMessage({
    sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current",
    onDispatch: () => { source = captureComposerDraftRevision("current") },
    onAccepted: () => { consumed = clearComposerDraftRevision(source!) },
  })
  await dispatched.promise
  retireChatRequestProjection()
  setChatRequest({
    authority: captureApiAuthority(), requestID: "new-owner", controller: new AbortController(),
    target: { kind: "session", sessionID: "ses_other", directory: "D:/other" },
  })
  const receipt = { missionID: "owned-mission", sessionID: "ses_owned", created: false, productPillar: "code" }
  pending.resolve(response(receipt))
  expect(await sending).toEqual(receipt)
  expect(await consumed).toBe(true)
  expect(messageStore.chatRequest?.requestID).toBe("new-owner")
})

test("confirmed Mission Stop retires the exact dispatched wake identity and retains authored input", async () => {
  selectMissionExecution()
  const pending = Promise.withResolvers<TransportResponse>()
  const dispatched = Promise.withResolvers<void>()
  const paths: string[] = []
  let sent: Record<string, any> = {}
  transport(request => {
    paths.push(request.path)
    if (request.path === "mission/wake") {
      sent = body(request)
      dispatched.resolve()
      return pending.promise
    }
    return response(true)
  })
  const sending = promptSessionMessage({ sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current" })
  await dispatched.promise
  expect(messageStore.chatRequest).toMatchObject({ messageID: sent.requestID, composerDraftKey: "current", target: { kind: "mission", missionID: "owned-mission", directory } })
  expect(await stopChatRequest()).toBe(true)
  expect(paths).toEqual(["mission/wake", "mission/owned-mission/abort"])
  expect(composerDraftStore.drafts.current).toEqual({ text: "author input", updated: expect.any(Number) })
  const next = await composerSubmission("current", "next request")
  expect(new Set([sent.requestID, next.messageID]).size).toBe(2)
  pending.resolve(response({ message: "request cancelled" }, 409))
  expect(await sending).toBe(undefined)
})
