import { manualRunStorage } from "./manual-run-storage"
import { uploadDroppedFiles } from "../src/services/file-workbench"
import { loadLocale } from "../src/utils/i18n"
import { afterEach, expect, test } from "bun:test"
import { configure, captureApiAuthority, getServerUrl, serverSettledRequest } from "../src/services/api"
import { sameConnectionIdentity } from "../src/services/api-state"
import { transportRequestSignal, type HostTransport, type TransportRequest } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { composerStopScope, createComposerStopOwner } from "../src/services/composer-stop"
import { conversationStopTarget, ownsConversationStop, workLedgerStopRevision, type WorkLedgerChatRow } from "../src/services/work-ledger"
import { createProviderEdits } from "../src/services/provider-save"
import { directoryOwnedPath, directoryScopedPath } from "../src/services/task-path"
import { promptSessionMessage, stopChatRequest } from "../src/services/chat"
import { messageStore, setChatRequest } from "../src/store/messages"
import { runAutomationNow } from "../src/services/automations"

const originalServer = getServerUrl()

afterEach(() => {
  __setHostTransportForTest(undefined)
  setChatRequest(null)
  configure({ serverUrl: originalServer })
})

test("caller cancellation and the transport deadline independently settle a read", async () => {
  const caller = new AbortController()
  const read = transportRequestSignal({ signal: caller.signal, timeoutMilliseconds: 8 })!
  await Bun.sleep(30)
  expect(read.reason.name).toBe("TimeoutError")
  const next = transportRequestSignal({ signal: caller.signal })!
  const server = transportRequestSignal(serverSettledRequest({ signal: caller.signal }))
  caller.abort("project retired")
  expect(next.reason).toBe("project retired")
  expect(server).toBe(caller.signal)
})

test("an unconfirmed remote stop retains the active request and owns its error until navigation", async () => {
  await loadLocale("en-US")
  const source = { kind: "session", id: "ses_chat" }
  const scope = () => composerStopScope(captureApiAuthority().revision, "/project", source)
  const owner = createComposerStopOwner(scope)
  const operation = owner.begin(scope())!
  let receipt: TransportRequest | undefined
  __setHostTransportForTest({
    kind: "browser",
    async request(request: TransportRequest) {
      receipt = request
      return { ok: true, status: 200, body: false, headers: {} }
    },
  } as HostTransport)
  setChatRequest({
    authority: captureApiAuthority(), controller: new AbortController(), requestID: "chat",
    target: { kind: "session", sessionID: source.id, directory: "/project" }, messageID: "msg_confirmed",
  })
  const error = await stopChatRequest().catch(error => error)
  expect(error).toBeInstanceOf(Error)
  expect(receipt?.body).toEqual({ kind: "json", value: { expectedInputMessageID: "msg_confirmed" } })
  expect(messageStore.chatRequest?.requestID).toBe("chat")
  expect(operation.owns()).toBe(true)
  source.id = "ses_changed"
  expect(operation.owns()).toBe(false)
  operation.finish()
  setChatRequest(null)
})

test("ledger confirmation freezes the stop kind and the observed occurrence", () => {
  const row: WorkLedgerChatRow = {
    kind: "chat", experience: "chat", id: "ses_a", sessionID: "ses_a", directory: "/a", title: "a",
    status: "idle", updated: 5, created: 1, started: 1, pinned: false,
  }
  const background = conversationStopTarget(row)!
  expect(background).toMatchObject({ stopKind: "background", expectedUpdatedAt: 5 })
  row.status = "active"
  row.inputMessageID = "msg_a"
  const foreground = conversationStopTarget(row)!
  expect(foreground).toMatchObject({ stopKind: "foreground", expectedInputMessageID: "msg_a" })
  expect([ownsConversationStop(background, row), ownsConversationStop(foreground, row)]).toEqual([false, true])
  row.inputMessageID = "msg_b"
  expect([ownsConversationStop(foreground, row), ownsConversationStop(conversationStopTarget(row)!, row)]).toEqual([false, true])
})

test("sidebar stop carries the reviewed revision for a running Task and its Mission", () => {
  const owner = {
    title: "Saturday", directory: "/pier", created: 1, started: 2, updated: 3, pinned: false,
    productPillar: "work" as const, pendingInteractions: 0,
  }
  const task = {
    ...owner, id: "tsk_a", kind: "task", source: "mission", description: "Boats",
    activityStatus: "running", cancellationStatus: "none", priority: "normal", stopRevision: "boats-first",
  } as const
  const mission = {
    ...owner, id: "m1", missionID: "m1", sessionID: "ses_a", kind: "mission" as const,
    interruptible: false, taskStats: { total: 1, running: 1, inactive: 0 }, tasks: [task],
    outcome: null, stopRevision: "pier-first",
  }
  expect(workLedgerStopRevision(task)).toBe("boats-first")
  expect(workLedgerStopRevision(mission)).toBe("pier-first")
  expect(workLedgerStopRevision({ ...mission, updated: 6, title: "Saturday afternoon" })).toBe("pier-first")
  expect(workLedgerStopRevision({ ...mission, stopRevision: "pier-next" })).toBe("pier-next")
})

test("provider revisions track independent edits and same-value re-entry", () => {
  const edits = createProviderEdits()
  edits.edit("a")
  const submitted = edits.capture("a")
  edits.edit("b")
  expect(submitted()).toBe(true)
  edits.edit("a")
  expect([submitted(), edits.capture("a")()]).toEqual([false, true])
})

test("project URL parsing replaces every directory and preserves other parameters", () => {
  const path = "/provider?name=A%26B&directory=old&directory=other"
  expect(directoryScopedPath(path, " /a b ")).toBe("provider?name=A%26B&directory=%2Fa+b")
  expect(directoryOwnedPath(path, {})).toBe("provider?name=A%26B")
  expect(() => directoryScopedPath(path, " ")).toThrow(Error)
})

test("managed rotation preserves reader identity until a new endpoint takes ownership", () => {
  const read = captureApiAuthority()
  configure({ serverUrl: "http://127.0.0.1:48241", managedRotation: true })
  expect(sameConnectionIdentity(read)).toBe(true)
  configure({ serverUrl: "http://127.0.0.1:48242" })
  expect([sameConnectionIdentity(read), sameConnectionIdentity(captureApiAuthority())]).toEqual([false, true])
})

test("canceling the wait preserves the exact manual run for recovery", async () => {
  const { storage, receipts } = manualRunStorage()
  const requests: string[] = []
  let release!: () => void
  const response = new Promise<void>(resolve => { release = resolve })
  const controller = new AbortController()
  __setHostTransportForTest({
    kind: "browser",
    async request(input: TransportRequest) {
      if (input.body?.kind !== "json") throw new Error("Expected a run request")
      requests.push((input.body.value as { requestID: string }).requestID)
      if (requests.length === 1) await response
      return { ok: true, status: 200, headers: {}, body: [{ automationId: "atm_a", fireId: "fire_a", id: "run_a" }] }
    },
  } as HostTransport)
  const first = runAutomationNow({ id: "atm_a", revisionId: "reviewed" }, controller.signal, receipts)
  controller.abort()
  await expect(first).rejects.toMatchObject({ name: "AbortError" })
  release()
  await Bun.sleep(0)
  const pending = receipts.pendingRequestID("atm_a")
  expect(typeof pending).toBe("string")
  expect(await runAutomationNow({ id: "atm_a", revisionId: "updated" }, undefined, receipts)).toMatchObject([{ fireId: "fire_a" }])
  expect(requests).toEqual([pending, pending])
  expect(storage.size).toBe(0)
})

test("delayed upload preparation rechecks the captured project before dispatch", async () => {
  const controller = new AbortController()
  let directory = "/a"
  let resume!: (bytes: ArrayBuffer) => void
  const data = new Promise<ArrayBuffer>(resolve => { resume = resolve })
  const file = new File([], "note.txt")
  file.arrayBuffer = () => data
  const scope = { directory, authority: captureApiAuthority() }
  const operation = uploadDroppedFiles("", [file], scope, controller.signal, () => {
    if (directory !== scope.directory) throw new DOMException("Project changed", "AbortError")
  })
  directory = "/b"
  resume(new ArrayBuffer(1))
  await expect(operation).rejects.toMatchObject({ name: "AbortError" })
})


test("a session prompt awaits server completion and remains interruptible by its exact input", async () => {
  const requests: TransportRequest[] = []
  let dispatched!: () => void
  const ready = new Promise<void>(resolve => { dispatched = resolve })
  __setHostTransportForTest({
    kind: "browser",
    async request(input: TransportRequest) {
      requests.push(input)
      if (input.path.endsWith("/message")) {
        dispatched()
        return new Promise((_, reject) => {
          input.signal!.addEventListener("abort", () => reject(input.signal!.reason), { once: true })
        })
      }
      return { ok: true, status: 200, headers: {}, body: true }
    },
  } as HostTransport)
  const sending = promptSessionMessage({
    sessionID: "ses_scope", directory: "/a", text: "request", model: { providerID: "test", modelID: "test" },
  })
  await ready
  const messageID = messageStore.chatRequest!.messageID
  expect(typeof messageID).toBe("string")
  expect(requests[0].timeoutMilliseconds).toBeNull()
  expect(await stopChatRequest()).toBe(true)
  await sending
  expect(requests[1].body).toEqual({ kind: "json", value: { expectedInputMessageID: messageID } })
})
