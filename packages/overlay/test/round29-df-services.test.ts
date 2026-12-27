import { afterEach, beforeEach, expect, test } from "bun:test"
import { WorkLedgerMissionRow } from "@opencorvus-ai/transport-protocol"
import { useDraftRecord } from "./fixtures/draft-record"
import { browserHost, fixtureRequest, nativeReceipt } from "./fixtures/host"
import { testMessageOrderKey } from "./fixtures/timeline-order"
import { ApiAuthorityChangedError, ApiError, captureApiAuthority, configure, renewApiAuthority } from "../src/services/api"
import { promptSessionMessage, stopChatRequest } from "../src/services/chat"
import { composerDraftStore } from "../src/services/composer-draft"
import {
  clearComposerModelProjection, loadedConnectedModelIDs, projectComposerModelFromSession,
  selectComposerModel, selectComposerVariant,
} from "../src/services/composer-model"
import { loadProviderInfo } from "../src/services/config-load"
import { STREAM_RECONNECT_DELAY_MS, type StreamHandlers, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  activateDiscoveredProvider, currentActivationReceipts, currentDiscoveryReport, scanLocalProviders,
  selectBannerDiscoveryItems, useDiscoveredModel, type ProviderDiscoveryItem,
} from "../src/services/provider-discovery"
import { publishProviderMutation } from "../src/services/provider-mutation"
import { connectSideChat } from "../src/services/side-chat"
import { retireWorkLedgerProjection, setWorkLedgerRuntimeRows } from "../src/services/work-ledger"
import { ensureDefaultDirectory } from "../src/services/workspace"
import { appStore, setAppStore } from "../src/store/app"
import { boardStore, setBoardStore } from "../src/store/board"
import { messageStore, retireChatRequestProjection } from "../src/store/messages"
import { settingsStore, setSettingsStore } from "../src/store/settings"

const seed = useDraftRecord()
const directory = "D:/wave155"
const sessionID = "ses_wave155"
const target = { directory, sessionID }
const response = (body: unknown, status = 200): TransportResponse => ({ status, ok: status < 400, headers: {}, body })
let respond: (request: TransportRequest) => TransportResponse | Promise<TransportResponse>
let streams: StreamHandlers[]
let closures: string[]
let connected: string[]
let report: ProviderDiscoveryItem[]
const catalog = () => ({
  all: [{ id: "local", name: "Local", models: Object.fromEntries(["a", "b", "c"].map(id =>
    [id, { id, name: id, variants: id === "c" ? { low: {} } : { low: {}, high: {} } }])) }],
  connected, default: { local: "a" }, issues: [],
})
beforeEach(() => {
  renewApiAuthority()
  configure({ serverUrl: "http://wave155.invalid", directory })
  setSettingsStore({ directory, savedDirectory: "", workspaceDirectory: "", serverUrl: "http://wave155.invalid",
    lastSelectedModel: "local/a", lastSelectedVariant: "" })
  setBoardStore({ selectedSource: null, board: null, selectEpoch: boardStore.selectEpoch + 1 })
  setAppStore({ connected: true, config: {}, providerCatalog: null, providerLoadIssues: [] })
  clearComposerModelProjection()
  streams = []
  closures = []
  connected = ["local"]
  report = []
  respond = request => { throw new Error(request.path) }
  __setHostTransportForTest(browserHost({
    request: fixtureRequest(request => {
      if (request.path === "provider") return response(catalog())
      if (request.path === "provider/auth") return response({})
      if (request.path === "provider/discovery") return response({ scannedAt: 1, scope: "project", items: report, issues: [] })
      return respond(request)
    }),
    native: nativeReceipt(command => {
      if (command.kind === "settings.save") return command.payload
      throw new Error(command.kind)
    }),
    openStream(_input, handlers) {
      streams.push(handlers)
      return { close(reason) { closures.push(reason); handlers.onClose?.(reason) } }
    },
  }))
})
afterEach(() => {
  retireChatRequestProjection()
  retireWorkLedgerProjection()
  clearComposerModelProjection()
  setBoardStore("selectedSource", null)
  __setHostTransportForTest(undefined)
})

function mission() {
  seed({ authored: { text: "resume", updated: 100 } })
  setWorkLedgerRuntimeRows([WorkLedgerMissionRow.parse({
    kind: "mission", id: "mission-1", missionID: "mission-1", sessionID, title: "Run", directory,
    created: 1, started: 1, updated: 2, pinned: false, interruptible: true, outcome: null, productPillar: "code",
    taskStats: { total: 0, running: 0, inactive: 0 }, pendingInteractions: 0, tasks: [],
  })])
  return promptSessionMessage({ ...target, text: "resume", composerDraftKey: "authored",
    model: { providerID: "local", modelID: "a" } })
}

test("Mission Stop retires preparation synchronously and preserves the authored draft", async () => {
  const sending = mission()
  const signal = messageStore.chatRequest!.controller.signal
  const stopping = stopChatRequest()
  expect(signal.reason).toMatchObject({ name: "AbortError" })
  expect(messageStore.chatRequest).toBeNull()
  expect(await stopping).toBe(true)
  await sending
  expect(composerDraftStore.drafts.authored.text).toBe("resume")
})

test("dispatched Mission Stop waits for the matching remote abort receipt", async () => {
  const dispatched = Promise.withResolvers<void>()
  const receipt = Promise.withResolvers<TransportResponse>()
  const abort = Promise.withResolvers<string>()
  respond = request => {
    if (request.path === "mission/wake") {
      dispatched.resolve()
      return new Promise((_resolve, reject) => request.signal!.addEventListener("abort", () => reject(request.signal!.reason)))
    }
    abort.resolve(request.path)
    return receipt.promise
  }
  const sending = mission()
  await dispatched.promise
  const request = messageStore.chatRequest!
  expect(request.messageID).toBe(composerDraftStore.drafts.authored.submission!.messageID)
  const stopping = stopChatRequest()
  expect(await abort.promise).toBe("mission/mission-1/abort")
  expect(messageStore.chatRequest?.requestID).toBe(request.requestID)
  receipt.resolve(response(true))
  expect(await stopping).toBe(true)
  await sending
  expect(request.controller.signal.reason).toMatchObject({ name: "AbortError" })
})

const config = (model: string, variant = "low", origin = "project") =>
  response({ config: { model, variant }, origin: { variant: origin } })
async function selectSession() {
  setBoardStore("selectedSource", { kind: "session", id: sessionID, directory, sessionKind: "conversation", experience: "chat" })
  await loadProviderInfo(undefined, { directory })
  respond = () => config("local/a")
  await projectComposerModelFromSession(target, () => true)
}
function projection() {
  return [appStore.composerModel, appStore.composerVariant, appStore.composerInheritedVariant,
    settingsStore.lastSelectedModel, settingsStore.lastSelectedVariant]
}
const rejected = () => response({ name: "ProviderModelNotFoundError", data: { providerID: "local", modelID: "c" } }, 400)

test.each(["reject", "accept"])("overlapping model writes settle against the confirmed pair (%s first)", async outcome => {
  const success = outcome === "accept"
  await selectSession()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const events: string[] = []
  let saved = "local/a"
  respond = async request => {
    if (request.method === "GET") return config(saved)
    const value = request.body?.kind === "json" ? request.body.value : undefined
    if (events.length === 0) {
      events.push(JSON.stringify(value))
      entered.resolve()
      await release.promise
      events.push("settled")
      if (success) return config(saved = "local/b")
    } else events.push(JSON.stringify(value))
    return rejected()
  }
  const first = selectComposerModel("local/b")
  await entered.promise
  const both = Promise.allSettled([first, selectComposerModel("local/c")])
  await Bun.sleep(0)
  release.resolve()
  const results = await both
  expect(results.map(item => item.status)).toEqual([success ? "fulfilled" : "rejected", "rejected"])
  expect(events).toEqual(['{"model":"local/b"}', "settled", '{"model":"local/c"}'])
  const expected = success ? "local/b" : "local/a"
  expect(projection()).toEqual([expected, "", "low", expected, ""])
})

test("a queued model change clears a newly confirmed incompatible variant atomically", async () => {
  await selectSession()
  const patches: unknown[] = []
  respond = request => {
    if (request.body?.kind === "json") patches.push(request.body.value)
    return patches.length === 1 ? config("local/a", "high", "session") : config("local/c")
  }
  await Promise.all([selectComposerVariant("high"), selectComposerModel("local/c")])
  expect(patches).toEqual([{ variant: "high" }, { model: "local/c", variant: null }])
  expect(projection()).toEqual(["local/c", "", "low", "local/c", ""])
})

test("a passive read racing a write is reconciled under the current selection", async () => {
  await selectSession()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<TransportResponse>()
  respond = request => {
    if (request.method === "PATCH") { entered.resolve(); return release.promise }
    return config("local/a")
  }
  const pending = selectComposerModel("local/b")
  await entered.promise
  await projectComposerModelFromSession(target, () => true)
  respond = () => config("local/b", "high", "session")
  release.resolve(config("local/b"))
  await pending
  expect(projection()).toEqual(["local/b", "high", "", "local/b", ""])
})

test("a lost variant receipt reconciles the explicit server variant and preference", async () => {
  await selectSession()
  respond = request => request.method === "PATCH" ? response({}, 503) : config("local/a", "high", "session")
  await expect(selectComposerVariant("high")).rejects.toBeInstanceOf(ApiError)
  expect(projection()).toEqual(["local/a", "high", "", "local/a", "high"])
})

test("a conflicting patch receipt is resolved by the effective Session configuration", async () => {
  await selectSession()
  respond = request => request.method === "PATCH" ? config("local/c") : config("local/b", "high")
  await selectComposerModel("local/b")
  expect(projection()).toEqual(["local/b", "", "high", "local/b", ""])
})

test("a reconnected authority may finish its own selection ahead of the previous writer", async () => {
  await selectSession()
  const entered = Promise.withResolvers<void>()
  const old = Promise.withResolvers<TransportResponse>()
  respond = () => { entered.resolve(); return old.promise }
  const pending = selectComposerModel("local/b")
  await entered.promise
  renewApiAuthority()
  respond = () => config("local/c")
  await selectComposerModel("local/c")
  old.resolve(config("local/b"))
  await expect(pending).rejects.toBeInstanceOf(ApiAuthorityChangedError)
  expect(projection()).toEqual(["local/c", "", "low", "local/c", ""])
})

function snapshot(id: string) {
  const info = { id, sessionID, author: "user", role: "user", agentID: "chat", sessionAgentID: "chat",
    channel: "chat", originSource: "", time: { created: 100 }, orderKey: testMessageOrderKey(id, 100) }
  return JSON.stringify({
    type: "session.connected", payload: { sessionID, conversationSnapshot: {
      changes: [], transcript: [{ info, parts: [] }],
      view: { topLevelSessionIDs: [sessionID], messages: [], sessions: [{ sessionID, agentID: "chat", messageIDs: [id] }] },
      agentView: { topLevelExecutionIDs: [], messages: [], sessions: [] },
      history: { oldestTimestamp: null, oldestOrderKey: null, oldestMessageID: null, hasMore: false, limit: 80 },
      pendingQuestions: [{ id: "qst_" + id, sessionID, timeCreated: 1,
        orderKey: "v1:0000000000001:0:0:interaction:qst_" + id,
        questions: [{ header: "Choice", question: "Which?", options: [{ value: "a", label: "A", description: "First option" }] }] }],
      pendingPermissions: [], resolvedQuestions: [],
    } },
  })
}
function side() {
  const connections: boolean[] = []
  const errors: unknown[] = []
  const interactions: string[][] = []
  const transcripts: string[][] = []
  const activity: boolean[] = []
  const close = connectSideChat(target, {
    connection(value) { connections.push(value) },
    error(error) { errors.push(error) },
    transcript(value) { transcripts.push(value.messages.map(message => message.messageID)) },
    interactions(items) { interactions.push(items.map(item => item.id)) },
    activity(value) { activity.push(value) },
  })
  return { close, connections, errors, interactions, transcripts, activity }
}
test("snapshot overflow retires the pending status reader and permits a fresh subscription", async () => {
  let status!: AbortSignal
  respond = request => {
    status = request.signal!
    return response({})
  }
  const first = side()
  const overflow = { type: "session.snapshot.overflow", bytes: 8388610, maxBytes: 8388608 }
  streams[0].onEvent(snapshot("msg_A"))
  streams[0].onEvent(JSON.stringify(overflow))
  streams[0].onClose?.("eof")
  expect(first.errors[0]).toMatchObject(overflow)
  expect(first.connections).toEqual([true, false])
  expect(status.reason).toMatchObject({ name: "AbortError" })
  expect(closures).toEqual(["consumer-error"])
  await Bun.sleep(STREAM_RECONNECT_DELAY_MS + 50)
  const second = side()
  try {
    streams[1].onEvent(snapshot("msg_B"))
    expect(second.connections).toEqual([true])
    expect(second.transcripts).toEqual([["msg_B"]])
  } finally {
    first.close()
    second.close()
  }
}, 10000)

test("failed reader retires immediately and the reconnect installs only its own snapshot", async () => {
  respond = () => response({ [sessionID]: { type: "streaming" } })
  const state = side()
  try {
    streams[0].onEvent(snapshot("msg_A"))
    streams[0].onEvent(JSON.stringify({ type: "session.connected", payload: { sessionID: "other" } }))
    expect(closures).toEqual(["consumer-error"])
    streams[0].onEvent(snapshot("msg_retired"))
    await Bun.sleep(STREAM_RECONNECT_DELAY_MS + 50)
    const next = streams[1]
    next.onEvent(JSON.stringify({ type: "session.error", session_id: sessionID, payload: { error: "early" } }))
    next.onEvent(snapshot("msg_B"))
    await Bun.sleep(0)
    expect(state.connections).toEqual([true, false, true])
    expect(state.errors).toEqual([new Error("Side chat connection snapshot Session identity conflict")])
    expect(state.transcripts).toEqual([["msg_A"], ["msg_B"]])
    expect(state.interactions).toEqual([["qst_msg_A"], ["qst_msg_B"]])
    expect(state.activity).toEqual([true])
  } finally { state.close() }
}, 10000)

test.each(["json", "dispatch"])("side stream %s failure synchronously disconnects the generation", kind => {
  respond = () => response({})
  const state = side()
  try {
    streams[0].onEvent(snapshot("msg_A"))
    streams[0].onEvent(kind === "json" ? "{" : JSON.stringify({ type: "question.asked", session_id: sessionID, payload: {} }))
    streams[0].onEvent(snapshot("msg_stale"))
    expect(state.errors[0]).toBeInstanceOf(Error)
    expect(closures).toEqual(["consumer-error"])
    expect(state.connections).toEqual([true, false])
    expect(state.transcripts).toEqual([["msg_A"]])
  } finally { state.close() }
})

const ready: ProviderDiscoveryItem = {
  id: "item", providerID: "local", providerName: "Local", fingerprint: "ready-1", status: "ready",
  sourceKind: "process_env", sourceName: "local", dismissed: false,
  action: { kind: "use_model", defaultModelID: "a", defaultModelName: "A", modelCount: 3, sampleModels: [] },
}
const auth: ProviderDiscoveryItem = {
  ...ready, fingerprint: "auth-2", status: "auth_required",
  action: { kind: "provider_auth", methodType: "api", methodLabel: "api" },
}
function banner() {
  const result = selectBannerDiscoveryItems({ items: currentDiscoveryReport()!.items,
    receipts: currentActivationReceipts(), currentComposerModel: "" })
  const entry = result.visible[0]
  return [result.totalCount, entry.entryKind === "discovered" ? entry.item.providerID : entry.providerID,
    entry.entryKind === "discovered" ? entry.item.action.kind : entry.entryKind]
}
async function activate() {
  await loadProviderInfo(undefined, { directory })
  report = [ready]
  respond = () => response({ ok: true, providerID: "local", providerName: "Local", connected: true,
    defaultModelID: "a", defaultModelName: "A", modelCount: 3, sampleModels: [], issues: [] })
  await activateDiscoveredProvider({ ...ready, status: "activatable",
    action: { kind: "activate", targetID: "target", credentialKind: "local" } })
  expect(banner()).toEqual([1, "local", "just_activated"])
}

test("accepted provider mutation retires activation and exposes replacement authentication, then reconnection", async () => {
  await activate()
  report = [auth]
  connected = []
  publishProviderMutation({ authority: captureApiAuthority(), scope: { kind: "global" }, providerIDs: ["local"] })
  await loadProviderInfo(undefined, { directory })
  expect(banner()).toEqual([1, "local", "provider_auth"])
  expect([...loadedConnectedModelIDs()]).toEqual([])
  connected = ["local"]
  report = [ready]
  await loadProviderInfo(undefined, { directory })
  await scanLocalProviders({ refresh: true })
  expect(banner()).toEqual([1, "local", "use_model"])
  expect([...loadedConnectedModelIDs()]).toEqual(["local/a", "local/b", "local/c"])
})

test("replacement discovery invalidates receipts independently of mutation delivery", async () => {
  await activate()
  report = [auth]
  await scanLocalProviders({ refresh: true })
  expect(banner()).toEqual([1, "local", "provider_auth"])
})

test("catalog admission keeps the configured default intact for an unavailable model", async () => {
  await loadProviderInfo(undefined, { directory })
  respond = () => response({})
  const result = await useDiscoveredModel({ providerID: "local", modelID: "gone" })
  expect({ result, model: settingsStore.lastSelectedModel, config: appStore.config })
    .toEqual({ result: false, model: "local/a", config: {} })
})

test.each(["saved", "discovered"])("transient %s directory admission can be retried", async source => {
  const savedDirectory = source === "saved" ? directory : ""
  setSettingsStore({ directory: "", savedDirectory })
  let status = 503
  respond = request => {
    if (request.path === "global/projects/discover") return response({ defaultDirectory: directory, projects: [] })
    if (request.path !== "project/current" || request.query?.directory !== directory) throw new Error(request.path)
    return response({ directory }, status)
  }
  await expect(ensureDefaultDirectory()).rejects.toMatchObject({ status: 503 })
  expect([settingsStore.directory, settingsStore.savedDirectory]).toEqual(["", savedDirectory])
  status = 200
  expect(await ensureDefaultDirectory()).toBe(true)
  expect([settingsStore.directory, settingsStore.savedDirectory]).toEqual([directory, savedDirectory])
})

test("confirmed missing directory retires the matching saved workspace", async () => {
  setSettingsStore({ directory: "", savedDirectory: directory, workspaceDirectory: directory, workspaceTaskID: "task" })
  respond = () => response({ name: "ProjectDirectoryIntegrityError", data: { directory, reason: "missing" } }, 400)
  expect(await ensureDefaultDirectory()).toBe(false)
  expect([settingsStore.directory, settingsStore.savedDirectory, settingsStore.workspaceDirectory, settingsStore.workspaceTaskID])
    .toEqual(["", "", "", ""])
})

test("a new selection supersedes a pending admission before the directory epoch changes", async () => {
  setSettingsStore({ directory: "", savedDirectory: directory })
  const read = Promise.withResolvers<TransportResponse>()
  respond = () => read.promise
  const pending = ensureDefaultDirectory()
  setBoardStore("selectEpoch", boardStore.selectEpoch + 1)
  read.resolve(response({ directory }))
  expect(await pending).toBe(false)
  expect([settingsStore.directory, settingsStore.savedDirectory]).toEqual(["", directory])
})

test("a newer directory owns the workspace while startup admission settles", async () => {
  setSettingsStore({ directory: "", savedDirectory: directory })
  const read = Promise.withResolvers<TransportResponse>()
  respond = () => read.promise
  const pending = ensureDefaultDirectory()
  setSettingsStore({ directory: "D:/other", directoryEpoch: settingsStore.directoryEpoch + 1 })
  read.resolve(response({ directory }))
  expect(await pending).toBe(false)
  expect(settingsStore.directory).toBe("D:/other")
})
