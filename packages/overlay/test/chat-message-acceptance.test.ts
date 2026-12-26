import { testMessageOrderKey, testPartOrderKey, testSessionOrderKey } from "./fixtures/timeline-order"
import type { MissionWakeData, SessionInboxEnqueueData, SessionInboxEnqueueResponse, SessionPromptData, TaskMessageData } from "@opencorvus-ai/sdk"
import { isRecord } from "../src/services/tree/event-identity"
import { useDraftRecord } from "./fixtures/draft-record"
import { retireChatRequestProjection } from "../src/store/messages"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { WorkLedgerMissionRow } from "@opencorvus-ai/transport-protocol"
import { ApiError, captureApiAuthority, configure } from "../src/services/api"
import { panelMessage, promptSessionMessage, stopChatRequest } from "../src/services/chat"
import { captureComposerDraftRevision, clearComposerDraftRevision, composerDraftStore, composerSubmission } from "../src/services/composer-draft"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { wakeMission } from "../src/services/mission"
import { retireWorkLedgerProjection, setWorkLedgerRuntimeRows } from "../src/services/work-ledger"
import { setBoardStore } from "../src/store/board"
import { acknowledgeChatRequestMessage, messageStore, setChatRequest } from "../src/store/messages"
import { hydrateConversationView, resetWriter } from "../src/services/tree-writer"

const seedDrafts = useDraftRecord()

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
function body(request: TransportRequest): Record<string, unknown> {
  const value: unknown = request.body?.kind === "json" ? request.body.value
    : request.body?.kind === "text" ? JSON.parse(request.body.value) : undefined
  if (!isRecord(value)) throw new Error("Expected serialized request body")
  return value
}

type Prompt = SessionPromptData["body"]
type Inbox = SessionInboxEnqueueData["body"]
type CapturedPrompt = Pick<Prompt, "parts" | "model"> & Partial<Pick<Prompt, "messageID">> & Pick<Inbox, "requestID" | "lane" | "wakeup">
type CapturedText = Pick<MissionWakeData["body"] | TaskMessageData["body"], "text" | "requestID">

function promptBody(request: TransportRequest): CapturedPrompt {
  const value = body(request)
  const { parts, model, messageID, requestID, lane, wakeup } = value
  if (!Array.isArray(parts) || !parts.every(part => isRecord(part) && (
    part.type === "text" ? typeof part.text === "string" :
      part.type === "file" && typeof part.mime === "string" && typeof part.url === "string" &&
      (part.filename === undefined || typeof part.filename === "string")
  ))) throw new Error("Expected prompt parts")
  if (model !== undefined && (!isRecord(model) || typeof model.providerID !== "string" || typeof model.modelID !== "string"))
    throw new Error("Expected prompt model identity")
  if (messageID !== undefined && typeof messageID !== "string") throw new Error("Expected Message identity")
  if (requestID !== undefined && typeof requestID !== "string") throw new Error("Expected inbox request identity")
  if (lane !== undefined && lane !== "next_turn" && lane !== "next_step") throw new Error("Expected inbox lane")
  if (wakeup !== undefined && typeof wakeup !== "boolean") throw new Error("Expected inbox wakeup flag")
  return { ...value, parts }
}

function textBody(request: TransportRequest): CapturedText {
  const value = body(request)
  if (typeof value.text !== "string" || typeof value.requestID !== "string")
    throw new Error("Expected an authored request with a retry identity")
  return { ...value, text: value.text, requestID: value.requestID }
}
beforeEach(() => {
  configure({ serverUrl: "http://acceptance.invalid", directory, password: "" })
  setBoardStore({ selectedSource: null, board: null, taskSwitching: false })
  retireWorkLedgerProjection()
  retireChatRequestProjection()
  seedDrafts({ current: { text: "author input", updated: 100 } })
})
afterEach(() => {
  retireChatRequestProjection()
  retireWorkLedgerProjection()
  __setHostTransportForTest(undefined)
  configure({ serverUrl: "http://127.0.0.1:7878", directory: "" })
})

test.each(["direct", "next_turn", "next_step"] as const)("file-only request keeps its ordered parts and exact retry identity (%s)", async (mode) => {
  const queueLane = mode === "direct" ? undefined : mode
  const sent: CapturedPrompt[] = []
  transport(request => {
    sent.push(promptBody(request))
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
  const parts: Prompt["parts"] = attachments.map(file => ({ type: "file", ...file, presentation: "attachment-index" }))
  const expected = { ...identity, model, parts }
  expect(sent).toEqual([expected, expected])
  expect(source.entry.text).toBe("")
  expect(await clearComposerDraftRevision(source)).toBe(true)
})

test("rejected Session sends retain the exact request identity across a manual retry", async () => {
  const sent: CapturedPrompt[] = []
  const events: string[] = []
  transport((request) => { sent.push(promptBody(request)); return response({ name: "StorageReadError", message: "owned original unavailable" }, 500) })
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
  const sent: CapturedPrompt[] = []
  transport((request) => { sent.push(promptBody(request)); return response({ message: "owned failure" }, 500) })
  for (const filename of ["first.txt", "second.txt"]) {
    await promptSessionMessage({ sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current", attachments: [{ url: `attachment://${filename}`, mime: "text/plain", filename }] }).catch(error => expect(error.status).toBe(500))
  }
  expect(sent.map(value => value.parts[1].type === "file" ? value.parts[1].filename : undefined)).toEqual(["first.txt", "second.txt"])
  expect(new Set(sent.map(value => value.messageID)).size).toBe(2)
  expect(composerDraftStore.drafts.current.submission!.messageID).toBe(sent[1].messageID)
})

test("first-send canonical configuration and the ready-view retry share the same exact identity", async () => {
  const sent: CapturedPrompt[] = []
  const paths: string[] = []
  transport(request => {
    paths.push(request.path)
    if (request.path.endsWith("/config")) return response({ config: { model: "openai/gpt-6.1-sol" } })
    sent.push(promptBody(request))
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
  let sent: CapturedPrompt
  transport(request => {
    sent = promptBody(request)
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
  const sent: Array<{ path: string; payload: CapturedPrompt }> = []
  const input = { sessionID: "ses_owned", directory, text: "author input", model, composerDraftKey: "current" }
  transport(request => {
    sent.push({ path: request.path, payload: promptBody(request) })
    if (sent.length <= 2) return response({ message: "receipt lost" }, 502)
    // A replay acknowledges the persisted item even when it has already been claimed.
    const deduplicated = sent.length === 3
    const { requestID, parts } = sent.at(-1)!.payload
    const item = {
      id: `item_${requestID}`, requestID, sessionID: input.sessionID, lane: queueLane,
      agent: "chat", author: "user", sourceKind: "user" as const, editable: true,
      parts, model, textPreview: input.text, attachmentCount: 0, timeCreated: 1, timeUpdated: 1,
    }
    return response({
      accepted: true, deduplicated, item, position: deduplicated ? -1 : 0,
      view: {
        sessionID: input.sessionID, revision: sent.length, parked: false,
        nextTurn: !deduplicated && queueLane === "next_turn" ? [item] : [],
        nextStep: !deduplicated && queueLane === "next_step" ? [item] : [],
        capabilities: { enqueue: true, edit: true, remove: true, reorder: true, steer: true, resume: false, clear: true },
      },
    } satisfies SessionInboxEnqueueResponse)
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
  seedDrafts({ current: { text: input.text, updated: 200 } })
  const appended = await promptSessionMessage({ ...input, queueLane })
  expect(appended).toMatchObject({ deduplicated: false, position: 0, item: { lane: queueLane, requestID: sent[3].payload.requestID } })
  expect(new Set(sent.map((entry) => entry.payload.requestID)).size).toBe(2)
})

test("an idle retry of an inherited model matches the resolved queued request", async () => {
  const sent: CapturedPrompt[] = []
  transport(request => {
    if (request.path.endsWith("/config")) return response({ config: { model: "openai/gpt-6.1-sol" } })
    sent.push(promptBody(request))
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
  const sent: CapturedPrompt[] = []
  transport(request => {
    sent.push(promptBody(request))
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
  const sent: CapturedText[] = []
  const events: string[] = []
  const receipt = { missionID: "msn_owned", sessionID: "ses_owned", created: false, productPillar: "code" as const }
  transport(request => { sent.push(textBody(request)); return sent.length === 1 ? response({ message: "connection failed" }, 502) : response(receipt) })
  const input = { missionID: "msn_owned", directory, text: "author input", productPillar: "code" as const, model: "openai/gpt-6.1-sol", composerDraftKey: "current", onDispatch: () => events.push("dispatch"), onAccepted: () => events.push("accepted") }
  const error = await wakeMission(input).catch(error => error)
  expect(error.status).toBe(502)
  expect(await wakeMission(input)).toEqual(receipt)
  expect(sent).toEqual([sent[0], sent[0]])
  expect(events).toEqual(["dispatch", "dispatch", "accepted"])
})

test("Task follow-up retries reuse the authored request and acknowledge the returned ingress", async () => {
  const sent: CapturedText[] = []
  const events: string[] = []
  const receipt = {
    message: "Accepted",
    wake_status: "accepted" as const,
    ingress_id: "art_owned_task_ingress",
    user_message: {
      info: {
        id: "msg_owned_task_note", sessionID: "ses_owned", author: "user", role: "user" as const,
        agent: "mission", agentID: "mission", sessionAgentID: "mission", channel: "mission",
        resolvedRole: "user", originSource: "mission.operator", model, time: { created: 100 },
        orderKey: testMessageOrderKey("msg_owned_task_note", 100),
      },
      parts: [],
    },
  }
  transport((request) => {
    expect(request.path).toBe("task/tsk_owned/message")
    sent.push(textBody(request))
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
  const receipt = { missionID: "owned-mission", sessionID: "ses_owned", created: false, productPillar: "code" as const }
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
  let sent: CapturedText
  transport(request => {
    paths.push(request.path)
    if (request.path === "mission/wake") {
      sent = textBody(request)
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

test("dispatched Session receipt survives navigation and clears draft when snapshot hydrates before stream finishes", async () => {
  const prevRaf = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => { cb(0); return 0 }) as typeof requestAnimationFrame
  try {
  const pending = Promise.withResolvers<TransportResponse>()
  const dispatched = Promise.withResolvers<void>()
  let sent: CapturedPrompt
  let source: ReturnType<typeof captureComposerDraftRevision>
  let consumed: Promise<boolean> | undefined
  transport((request) => {
    sent = promptBody(request)
    dispatched.resolve()
    return pending.promise
  })
  const sending = promptSessionMessage({
    sessionID: "ses_a",
    directory,
    text: "author input",
    model,
    composerDraftKey: "current",
    onDispatch: () => { source = captureComposerDraftRevision("current") },
    onAccepted: () => { consumed = clearComposerDraftRevision(source!) },
  })
  await dispatched.promise
  // User switches to another session / New chat while ses_a is still streaming
  retireChatRequestProjection()
  expect(messageStore.chatRequest).toBe(null)
  // User switches back to ses_a and conversation snapshot hydrates the persisted user message
  resetWriter({ scrollIntent: "preserve", cause: "test-return-to-ses-a" })
  const orderKey = testMessageOrderKey(sent!.messageID!, 200)
  const userMsg = {
    info: {
      id: sent!.messageID!,
      sessionID: "ses_a",
      author: "user",
      role: "user" as const,
      agent: "work",
      agentID: "user",
      sessionAgentID: "work",
      channel: "main",
      resolvedRole: "user",
      originSource: "work.user",
      model,
      time: { created: 200 },
      orderKey,
    },
    parts: [{ id: "prt_u1", sessionID: "ses_a", messageID: sent!.messageID!, type: "text" as const, text: "author input", orderKey: testPartOrderKey("prt_u1", 200) }],
  }
  hydrateConversationView(
    {
      topLevelSessionIDs: ["ses_a"],
      sessions: [{
        sessionID: "ses_a", agentID: "work", messageIDs: [sent!.messageID!], stage: "user", placement: "top_level",
        orderKey: testSessionOrderKey("ses_a", 200), firstMessageTime: 200, lastMessageTime: 200,
        activity: [], todos: [], todoUpdatedAt: 200,
      }],
      messages: [
        {
          messageID: sent!.messageID!,
          inputMessageID: sent!.messageID!,
          sessionID: "ses_a",
          sessionAgentID: "work",
          agentID: "user",
          stage: "user",
          placement: "top_level",
          time: 200,
          orderKey,
        },
      ],
    },
    [userMsg],
  )
  expect(await consumed).toBe(true)
  expect(composerDraftStore.drafts.current).toBeUndefined()
  pending.resolve(response(userMsg))
  await sending
  } finally {
    globalThis.requestAnimationFrame = prevRaf
  }
})

test("two concurrent dispatched sessions retain independent receipts and acknowledge independently", async () => {
  seedDrafts({
    draftA: { text: "prompt A", updated: 100 },
    draftB: { text: "prompt B", updated: 101 },
  })
  const pendingA = Promise.withResolvers<TransportResponse>()
  const pendingB = Promise.withResolvers<TransportResponse>()
  const dispatchedA = Promise.withResolvers<void>()
  const dispatchedB = Promise.withResolvers<void>()
  const accepted: string[] = []
  let msgA = ""
  let msgB = ""
  transport((request) => {
    const payload = promptBody(request)
    if (request.path.includes("ses_a")) {
      msgA = payload.messageID!
      dispatchedA.resolve()
      return pendingA.promise
    }
    msgB = payload.messageID!
    dispatchedB.resolve()
    return pendingB.promise
  })
  const runA = promptSessionMessage({
    sessionID: "ses_a",
    directory,
    text: "prompt A",
    model,
    composerDraftKey: "draftA",
    onAccepted: (input) => accepted.push(`A:${input?.messageID}`),
  })
  await dispatchedA.promise
  retireChatRequestProjection()
  const runB = promptSessionMessage({
    sessionID: "ses_b",
    directory,
    text: "prompt B",
    model,
    composerDraftKey: "draftB",
    onAccepted: (input) => accepted.push(`B:${input?.messageID}`),
  })
  await dispatchedB.promise
  acknowledgeChatRequestMessage({ id: msgA, sessionID: "ses_a", role: "user" })
  acknowledgeChatRequestMessage({ id: msgB, sessionID: "ses_b", role: "user" })
  expect(accepted).toEqual([`A:${msgA}`, `B:${msgB}`])
  pendingA.resolve(response({ message: "done" }, 502))
  pendingB.resolve(response({ message: "done" }, 502))
  await Promise.allSettled([runA, runB])
})
