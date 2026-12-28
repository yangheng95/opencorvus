import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import { useDraftRecord } from "./fixtures/draft-record"
import { browserHost, fixtureRequest } from "./fixtures/host"
import { captureApiAuthority, configure, renewApiAuthority } from "../src/services/api"
import {
  STREAM_RECONNECT_DELAY_MS, type StreamHandlers, type TransportRequest, type TransportResponse,
} from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { createLaunchInput } from "../src/components/terminal/pane-state"
import { openMcpAppHostEventStream, retireMcpAppEventStreams } from "../src/services/interactive-artifact"
import { messageStore, setChatRequest } from "../src/store/messages"
import { stopConversationSession } from "../src/services/conversation-session"
import { stopChatRequest } from "../src/services/chat"
import { composerDraftText, composerSubmission } from "../src/services/composer-draft"
import { enqueueSessionInbox } from "../src/services/session-inbox"
import { clearSessionInboxState, sessionPendingInboxSubmissions } from "../src/store/session-inbox"
import { extractTurnForkDraftAttachments } from "../src/services/session-fork"
import { withWorkspaceHistoryNavigation } from "../src/services/workspace-location"
import { reviewRefreshState } from "../src/components/changes-read"
import { createLanguageRequest } from "../src/components/ui/editor-support"
import { loadInstalledSkills } from "../src/services/extensions"
import { appStore } from "../src/store/app"

// The service models also import client-only modules. Leave those modules
// unloaded on the server. These contracts exercise only request and receipt state.
mock.module("../src/components/ui/SearchField", () => ({ createSearchResultNavigation: undefined }))
mock.module("../src/components/BrowserDevToolsDrawer", () => ({ createBrowserDevTools: undefined }))
mock.module("../src/components/settings/skill-market/skill-install-form", () => ({ createSkillInstallForm: undefined }))
const { admitBrowserOpen } = await import("../src/components/BrowserDockLive.session")
const { missionCreationAttempt } = await import("../src/components/mission-create-squads")
const { retireSkillInventory, skillInventoryWritable } = await import("../src/components/settings/skill-market/skill-controller")

const directory = "D:/wave160"
const sessionID = "ses_wave160"
const target = { sessionID, directory }
const seed = useDraftRecord()
const response = (body: unknown, status = 200): TransportResponse => ({ body, headers: {}, status, ok: status < 400 })
let respond: (input: TransportRequest) => TransportResponse | Promise<TransportResponse>
let streams: StreamHandlers[]
let closures: string[]

beforeEach(() => {
  renewApiAuthority()
  configure({ serverUrl: "http://wave160.invalid", directory })
  streams = []
  closures = []
  respond = input => { throw new Error(input.path) }
  __setHostTransportForTest(browserHost({
    request: fixtureRequest(input => respond(input)),
    openStream(_input, handlers) {
      streams.push(handlers)
      return { close(reason) { closures.push(reason); handlers.onClose?.(reason) } }
    },
  }))
})

afterEach(() => {
  retireMcpAppEventStreams()
  setChatRequest(null)
  __setHostTransportForTest(undefined)
})

test("DJ-01 each new shell prepends its directory before releasing accepted keystrokes", async () => {
  const launch = { directory, authority: captureApiAuthority(), ptyID: "pty_one", launchEpoch: 1, exited: false }
  let running = false
  const writes: unknown[] = []
  respond = input => {
    if (input.body?.kind === "json") writes.push(input.body.value)
    return response(true)
  }
  const queue = createLaunchInput({
    activeSession: () => launch, disposed: () => false, running: () => running,
    accepting: () => true, onError(error) { throw error },
  })
  queue.beginLaunch("project files")
  queue.enqueueInput("pw")
  running = true
  queue.flushPendingInput()
  queue.enqueueInput("d\r")
  await Bun.sleep(0)
  queue.prepareDirectory()
  await Bun.sleep(0)
  queue.prepareDirectory()
  queue.enqueueInput("ls\r")
  await Bun.sleep(0)
  queue.resetInput()
  queue.beginLaunch("next")
  queue.enqueueInput("pwd\r")
  queue.prepareDirectory()
  await Bun.sleep(0)
  expect(writes).toEqual([{ data: "cd 'project files'\rpwd\r" }, { data: "ls\r" }, { data: "cd 'next'\rpwd\r" }])
})

test("DJ-02 retry keeps the admitted tab, transport and viewport across canonical chat creation", () => {
  const origin = { directory, sessionID: "", authority: captureApiAuthority() }
  const viewport = { width: 960, height: 540 }
  const request = { mode: "extension" as const, browserTabId: 42, url: "https://example.org/path", viewport }
  const intent = admitBrowserOpen(request, origin, 3)
  intent.bindSession(sessionID)
  viewport.width = 800
  const scope = { ...origin, sessionID }
  const retry = intent.retry(scope, 3)!
  expect(admitBrowserOpen(retry, scope, 4).input()).toEqual({
    sessionID, mode: "extension", browserTabId: 42, url: request.url, viewport: { width: 960, height: 540 },
  })
})

test("DJ-04 malformed shared event retires one reader and both subscribers resume on the next handshake", async () => {
  const first: string[] = []
  const second: string[] = []
  const subscribe = (artifactID: string, log: string[]) => openMcpAppHostEventStream({
    ...target, artifactID, onEvent: event => log.push(event.type), onError: () => log.push("failed"),
  })
  subscribe("one", first)
  subscribe("two", second)
  const connected = JSON.stringify({ type: "mcp-app.connected" })
  const changed = JSON.stringify({ type: "mcp-app.lifecycle_changed", artifactID: "one" })
  streams[0].onEvent(connected)
  streams[0].onEvent('{"type":42}')
  streams[0].onEvent(changed)
  await Bun.sleep(STREAM_RECONNECT_DELAY_MS + 100)
  expect(closures).toEqual(["transport-error"])
  expect(streams).toHaveLength(2)
  streams[1].onEvent(connected)
  streams[1].onEvent(changed)
  expect(first).toEqual(["mcp-app.connected", "failed", "mcp-app.connected", "mcp-app.lifecycle_changed"])
  expect(second).toEqual(first)
}, 10000)

for (const origin of ["ledger", "composer"] as const) {
  test(`DJ-05 ${origin} confirmed foreground stop retires the input identity and preserves authored text`, async () => {
    const key = "session:" + sessionID
    seed({ [key]: { text: "draft prose", updated: Date.now() } })
    const { messageID } = await composerSubmission(key, "same request")
    const controller = new AbortController()
    setChatRequest({
      requestID: "dispatch", controller, messageID, composerDraftKey: key, authority: captureApiAuthority(),
      target: { kind: "session", ...target },
    })
    respond = () => response(true)
    const stop = { ...target, stopKind: "foreground" as const, expectedInputMessageID: messageID }
    const confirmed = origin === "ledger"
      ? await stopConversationSession({ ...stop, experience: "chat" })
      : await stopChatRequest(stop)
    expect(confirmed).toBe(true)
    expect(controller.signal.aborted).toBe(true)
    const next = await composerSubmission(key, "same request")
    expect(new Set([messageID, next.messageID]).size).toBe(2)
    expect(composerDraftText(key)).toBe("draft prose")
  })
}

test("DJ-05 late confirmation keeps the replacement dispatch and its retry identity current", async () => {
  const key = "session:" + sessionID
  const { messageID } = await composerSubmission(key, "retry body")
  const dispatch = {
    requestID: "original", controller: new AbortController(), messageID, composerDraftKey: key,
    authority: captureApiAuthority(), target: { kind: "session" as const, ...target },
  }
  setChatRequest(dispatch)
  const receipt = Promise.withResolvers<TransportResponse>()
  respond = () => receipt.promise
  const stopping = stopConversationSession({
    ...target, experience: "chat", stopKind: "foreground", expectedInputMessageID: messageID,
  })
  const replacement = { ...dispatch, requestID: "replacement", controller: new AbortController() }
  setChatRequest(replacement)
  receipt.resolve(response(true))
  expect(await stopping).toBe(true)
  expect(dispatch.controller.signal.aborted).toBe(true)
  expect(messageStore.chatRequest?.controller).toBe(replacement.controller)
  expect((await composerSubmission(key, "retry body")).messageID).toBe(messageID)
})

for (const retirement of ["authority", "session"] as const) {
  test(`DJ-06 late settlement after ${retirement} retirement preserves the replacement pending occurrence`, async () => {
    const pending = Promise.withResolvers<TransportResponse>()
    const replacement = Promise.withResolvers<TransportResponse>()
    const dispatched = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    const input = {
      ...target, lane: "next_turn" as const, requestID: "retry", text: "first",
      model: { providerID: "local", modelID: "a" },
    }
    respond = () => { dispatched.resolve(); return pending.promise }
    const old = enqueueSessionInbox(input).catch(error => error)
    await dispatched.promise
    if (retirement === "authority") renewApiAuthority()
    else clearSessionInboxState(sessionID)
    respond = () => { second.resolve(); return replacement.promise }
    const fresh = enqueueSessionInbox({ ...input, text: "replacement" })
    await second.promise
    pending.resolve(response({}))
    await old
    expect(sessionPendingInboxSubmissions(sessionID).map(entry => entry.textPreview)).toEqual(["replacement"])
    replacement.resolve(response({
      accepted: true, position: 1, deduplicated: false,
      view: {
        sessionID, revision: 1, nextStep: [], nextTurn: [], parked: false,
        capabilities: { enqueue: true, edit: true, remove: true, reorder: true, steer: true, resume: true, clear: true },
      },
    }))
    expect((await fresh).view.revision).toBe(1)
  })
}

test("DJ-07 fork reconstruction retains ordered file occurrences, malformed path segments and folders", () => {
  const file = { type: "file", url: "file:///project/report.csv", mime: "text/csv" }
  const result = extractTurnForkDraftAttachments([
    file, { ...file, filename: "copy.csv" }, { ...file, url: "file:///project/bad%2" },
    { ...file, url: "file:///project/src", mime: DIRECTORY_REFERENCE_MIME }, file,
  ], directory)
  expect(result.map(item => [item.filename, item.kind, item.mime])).toEqual([
    ["report.csv", "file", "text/csv"], ["copy.csv", "file", "text/csv"], ["bad%2", "file", "text/csv"],
    ["src", "folder", DIRECTORY_REFERENCE_MIME], ["report.csv", "file", "text/csv"],
  ])
})

test("DJ-08 a late mission resolution yields to the latest workspace replay", async () => {
  const mission = Promise.withResolvers<string>()
  let destination = ""
  const previous = withWorkspaceHistoryNavigation(async owns => {
    const result = await mission.promise
    if (owns()) destination = result
  })
  await withWorkspaceHistoryNavigation(owns => {
    if (owns()) destination = "space"
  })
  mission.resolve("mission")
  await previous
  expect(destination).toBe("space")
})

test("DJ-09 write refresh settlement belongs to the exact request in the captured scope", () => {
  const key = "project:selection:write"
  expect(reviewRefreshState(key, key, "prior", true, false)).toBe("pending")
  expect(reviewRefreshState(key, key, key, false, false)).toBe("accepted")
  expect(reviewRefreshState(key, "other:selection:write", key, false, false)).toBe("retired")
  expect(reviewRefreshState(key, key, key, false, true)).toBe("retired")
})

test("DJ-10 document changes and replacement language requests retire stale settlements", () => {
  const slot = createLanguageRequest()
  let owner = { view: {}, document: {}, directory, path: "a.ts" }
  const first = slot.begin(owner, () => owner)
  owner = { ...owner, document: {} }
  const state = (request: typeof first) => request.owns() ? "current" : "retired"
  expect(state(first)).toBe("retired")
  const next = slot.begin(owner, () => owner)
  expect(first.signal.aborted).toBe(true)
  expect(state(next)).toBe("current")
  owner = { ...owner, path: "b.ts", directory: "D:/other" }
  expect(state(next)).toBe("retired")
})

test("DJ-11 mission retry follows the serialized ordered payload for both creation modes", () => {
  const common = { directory, productPillar: "work" as const, request: "deliver", expertSquadIDs: ["a", "b"] }
  for (const payload of [common, { ...common, title: "Manual" }]) {
    const initial = missionCreationAttempt(payload)
    const retry = missionCreationAttempt({ ...payload }, initial)
    const reordered = missionCreationAttempt({ ...payload, expertSquadIDs: ["b", "a"] }, retry)
    expect(retry.requestID).toBe(initial.requestID)
    expect(new Set([retry.requestID, reordered.requestID]).size).toBe(2)
    expect(JSON.parse(reordered.input).expertSquadIDs).toEqual(["b", "a"])
  }
})

test("DJ-12 a failed post-mutation refresh retains a read-only inventory until a successful receipt", async () => {
  const owner = { directory, authority: captureApiAuthority(), isCurrentDirectory: () => true }
  respond = () => response([{ name: "installed" }])
  await loadInstalledSkills(owner)
  expect(skillInventoryWritable()).toBe(true)
  retireSkillInventory(owner)
  respond = () => response({})
  await expect(loadInstalledSkills(owner)).rejects.toThrow("non-array payload")
  const inventory = () => ({
    access: skillInventoryWritable() ? "writable" : "read-only",
    names: appStore.skills.map(skill => skill.name),
  })
  expect(inventory()).toEqual({ access: "read-only", names: ["installed"] })
  respond = () => response([{ name: "updated" }])
  await loadInstalledSkills(owner)
  expect(inventory()).toEqual({ access: "writable", names: ["updated"] })
})
