import { sessionBoard } from "./fixtures/board"
import { afterEach, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { handleMessageUpdated, resetWriter } from "../src/services/tree/commit"
import { messages } from "../src/services/tree/indexes"
import { transcriptMessageHasDisplay } from "../src/services/tree/identity"
import { captureApiAuthority } from "../src/services/api"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest, type StreamHandlers } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { readGlobalConfig, saveGlobalGuard } from "../src/services/config"
import { habitGuardReadiness } from "../src/utils/habit-guard"
import { refreshProjectMemory } from "../src/services/project-memory"
import { appStore, setAppStore } from "../src/store/app"
import { boardStore, setBoardStore } from "../src/store/board"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import { startWorkLedgerSSE, subscribeWorkLedgerChanges } from "../src/services/sse"
import { browserPreviewRevision, clearBrowserPreviewRevisionCursors } from "../src/services/browser-preview"
import { teardownBrowserPreview } from "../src/services/browser-preview-native"
import { currentBrowserHistoryUrl, mountBrowserHistory, pushBrowserHistory } from "../src/utils/browser-history"
import { browserDevToolsHeight, rsiDockGeometry } from "../src/utils/layout-tokens"
import { draftRecord } from "./fixtures/draft-record"
import {
  captureComposerDraftRevision, clearComposerDraftRevision, composerDraftText, composerSubmission, DraftPersistenceError,
  retryDraftPersistence, setComposerDraft, startComposerDraftStorage,
} from "../src/services/composer-draft"
import { resolveTerminalIntent, terminalOutputRange, parsePtyOutputEvent } from "../src/services/pty"
import { committedFileWarning, replacedDirectories } from "../src/services/file-workbench"
import { rsiProjectDirectory, RsiProjectUnavailable } from "../src/services/rsi-dock-control"
import { overviewOwner, refreshOverviewState, rsiDockLiveStatus } from "../src/services/rsi-proactive-bubbles"
import { rsiOverviewState, setRsiOverviewState, type RsiDockProjection } from "../src/store/rsi-dock"
import { createRsiControl } from "../src/components/settings/rsi-control"
import { fetchRsiAssetContent, fetchRsiGenerationDiff, type RsiConversationSnapshot } from "../src/services/rsi-genome"
import { applyRsiConversationStreamEvent, connectRsiConversationStream } from "../src/services/rsi-gateway-conversation"
import { mcpConnectionAction } from "../src/components/settings/skill-market/presentation"
import { assertTranslationDomain } from "../script/check-i18n"
import { feedbackText, fillTemplate, formatNumber, getLocale, setLocale, setLocaleData, tc } from "../src/utils/i18n"
import { installRealOverlayI18n } from "./fixtures/i18n"

const original = { connected: appStore.connected, directory: settingsStore.directory, selectedSource: boardStore.selectedSource,
  board: boardStore.board, switching: boardStore.taskSwitching }
afterEach(() => {
  __setHostTransportForTest(undefined)
  setAppStore("connected", original.connected)
  setSettingsStore("directory", original.directory)
  setBoardStore({ selectedSource: original.selectedSource, board: original.board, taskSwitching: original.switching })
  setRsiOverviewState({ status: "retired" })
})

function host(reply?: (input: TransportRequest) => { body: unknown; status?: number }) {
  let stream: StreamHandlers
  const closures: string[] = []
  __setHostTransportForTest({
    kind: "browser", capabilities: HOST_CAPABILITIES.browser,
    async request<T>(input: TransportRequest) {
      if (!reply) throw new Error("Unexpected request")
      const { body, status = 200 } = reply(input)
      return { status, headers: {}, ok: status < 400, body: body as T }
    },
    openStream(_, handlers) {
      stream = handlers
      return { close(reason) { closures.push(reason); handlers.onClose?.(reason) } }
    },
    async native() { throw new Error("Unexpected native command") },
  } satisfies HostTransport)
  return { send: (frame: object) => stream.onEvent(JSON.stringify(frame)), closures }
}

test("global guard edits retain the global reviewer and distinguish committed, rejected and unconfirmed writes", async () => {
  const authority = captureApiAuthority()
  setSettingsStore("directory", "/project")
  setAppStore("connected", true)
  const saved = { habit_guard: { mode: "off" as const, max_interceptions: 1, model: "global/reviewer" } }
  const patches: unknown[] = []
  host(request => {
    expect(request.path).toBe("global/config")
    if (request.method !== "PATCH") return { body: saved }
    patches.push(request.body?.kind === "json" && request.body.value)
    if (patches.length === 1) return { status: 409, body: { name: "GlobalConfigCommittedReconcileError",
      data: { committed: true, config: saved, message: "reconcile", failures: ["reload"] } } }
    return { status: patches.length === 2 ? 400 : 503, body: {} }
  })
  expect(await readGlobalConfig(authority, new AbortController().signal)).toEqual(saved)
  expect(await saveGlobalGuard({ mode: "off" }, authority)).toMatchObject({ kind: "committed", config: saved })
  expect((await saveGlobalGuard({ max_interceptions: 3 }, authority)).kind).toBe("rejected")
  expect((await saveGlobalGuard({ mode: "intercept" }, authority)).kind).toBe("unconfirmed")
  expect(patches).toEqual([{ habit_guard: { mode: "off" } }, { habit_guard: { max_interceptions: 3 } },
    { habit_guard: { mode: "intercept" } }])
})

test("guard eligibility uses project, workspace, global and injection facts", async () => {
  const base = { mode: "advisory" as const, global: false, project: false, workspace: false }
  const document = {
    filename: "MEMORY.MD" as const, scope: "project" as const, content: "", status: "idle", tokenCount: 0,
    revision: 0, pendingCount: 0, droppedPendingCount: 0, rolloutCount: 0, hasWorkspaceMemory: true,
    timeCreated: 1, timeUpdated: 1,
  }
  host((request) => ({
    body: { ...document, hasWorkspaceMemory: request.query?.directory === "/work" },
  }))
  const withWorkspace = await refreshProjectMemory({ directory: "/work", authority: captureApiAuthority(), signal: new AbortController().signal })
  const withoutWorkspace = await refreshProjectMemory({ directory: "/empty", authority: captureApiAuthority(), signal: new AbortController().signal })
  expect([withWorkspace.hasWorkspaceMemory, withoutWorkspace.hasWorkspaceMemory]).toEqual([true, false])
  expect([base, { ...base, project: true }, { ...base, workspace: withWorkspace.hasWorkspaceMemory }, { ...base, global: true },
    { ...base, global: true, memory: { global_enabled: false } },
    { ...base, workspace: withWorkspace.hasWorkspaceMemory, memory: { enabled: false } }, { ...base, project: true, memory: { auto_inject: false } },
    { ...base, project: true, mode: "off" as const }].map(habitGuardReadiness))
    .toEqual(["empty", "active", "active", "active", "disabled", "disabled", "disabled", "off"])
})

test("gateway event project resolves independently of the active directory", () => {
  setSettingsStore("directory", "/b")
  const projects = ["a", "b"].map(id => ({ kind: "project" as const, id, directory: "/" + id,
    title: id, pinned: false, created: 10, updated: 10 }))
  expect(rsiProjectDirectory("a", projects)).toBe("/a")
  expect(() => rsiProjectDirectory("deleted", projects)).toThrow(RsiProjectUnavailable)
})

test("ledger target and evidence advance the linked conversation preview once per sequence", () => {
  clearBrowserPreviewRevisionCursors()
  setBoardStore({ selectedSource: { kind: "session", id: "ses_a", directory: "/a", sessionKind: "conversation" },
    board: { ...sessionBoard("ses_a"), selectedTaskID: "t" }, taskSwitching: false })
  const stream = host()
  const unsubscribe = subscribeWorkLedgerChanges(() => {})
  try {
    startWorkLedgerSSE()
    const before = browserPreviewRevision()
    const event = { type: "work-ledger.changed", taskID: "t", sourceType: "task.updated" }
    stream.send({ ...event, source: "browser-preview.target", sequence: 1 })
    stream.send({ ...event, source: "browser-preview.target", sequence: 1 })
    stream.send({ ...event, source: "browser-preview.evidence", sequence: 2 })
    expect(browserPreviewRevision()).toBe(before + 2)
  } finally { unsubscribe(); clearBrowserPreviewRevisionCursors() }
})

test("a new preview target starts a new navigation history on the same Task", () => {
  const first = mountBrowserHistory("task", "/a", "1", "https://a.test/")
  const manual = pushBrowserHistory(first.history, "https://b.test/")
  const next = mountBrowserHistory("task", "/a", "2", "https://c.test/")
  expect([currentBrowserHistoryUrl(manual), currentBrowserHistoryUrl(next.history), next.history.entries])
    .toEqual(["https://b.test/", "https://c.test/", ["https://c.test/"]])
})

test("teardown preserves both failures and the retired native generation", async () => {
  const release = new Error("release")
  const destroy = new Error("destroy")
  const order: string[] = []
  const receipt = await teardownBrowserPreview("surface", "generation", Promise.reject(release),
    () => order.push("unregister"), async (surface, generation) => { order.push(surface, generation); throw destroy })
  expect(receipt).toEqual({ surfaceID: "surface", mountGeneration: "generation",
    failures: [{ phase: "release", cause: release }, { phase: "destroy", cause: destroy }] })
  expect(order).toEqual(["surface", "generation", "unregister"])
})

test("a rejected draft transaction keeps an identified edit until a committed reopen and acknowledgement", async () => {
  const db = draftRecord()
  let dispose = startComposerDraftStorage(db.open)
  try {
    db.abort(new DOMException("aborted", "AbortError"))
    setComposerDraft("task:44", "authored")
    const failure = await composerSubmission("task:44", "payload").catch(error => error)
    expect(failure).toBeInstanceOf(DraftPersistenceError)
    expect(failure).toMatchObject({ key: "task:44", editID: expect.any(Number) })
    expect(composerDraftText("task:44")).toBe("authored")
    db.recover()
    await retryDraftPersistence()
    const receipt = await composerSubmission("task:44", "payload")
    expect(db.committed["task:44"]).toMatchObject({ text: "authored", submission: receipt })
    dispose()
    dispose = startComposerDraftStorage(db.open)
    expect(await composerSubmission("task:44", "payload")).toEqual(receipt)
    expect(await clearComposerDraftRevision(captureComposerDraftRevision("task:44")!)).toBe(true)
  } finally { dispose() }
})

test("missing shell identity is explicit on attach and reconnect, retained output has a cursor range", async () => {
  host(() => ({ body: [] }))
  const authority = captureApiAuthority()
  const launch = { ptyID: "old", directory: "/a", authority, launchEpoch: 1, exited: false }
  for (const intent of [{ kind: "attach", ptyID: "old" }, { kind: "reconnect", launch }] as const) {
    expect(await resolveTerminalIntent(intent, "/a", authority)).toEqual({ kind: "confirmed_missing", ptyID: "old" })
  }
  expect(await resolveTerminalIntent({ kind: "create" }, "/a", authority)).toEqual({ kind: "create" })
  const event = parsePtyOutputEvent(JSON.stringify({ type: "cursor", from: 123, cursor: 500, truncated: true }))
  if (event?.type !== "cursor") throw new Error("Expected cursor receipt")
  expect(terminalOutputRange("old", event)).toEqual({ ptyID: "old", from: 123, cursor: 500, truncated: true })
})

test("directory replacement and committed formatter diagnostics have distinct ownership", () => {
  const before = { path: "d", entryKind: "directory" as const, entryIdentity: "a", directoryTarget: true }
  const after = { ...before, entryIdentity: "b", directoryTarget: true }
  expect([...replacedDirectories([before], new Map([["d", after]]))]).toEqual(["d"])
  for (const receipt of [{ revision: "v2", content: "saved" }, after]) {
    expect(committedFileWarning({ ...receipt, formatWarning: "formatter:3" }))
      .toEqual({ key: "file_editor.format_warning", diagnostic: "formatter:3" })
  }
})

test("an exact operation outside recent history settles against the active owner", async () => {
  const authority = captureApiAuthority()
  const owner = overviewOwner("global", "", authority.revision)
  const project = {
    data: { global: { scopeKey: "global" }, operations: Array.from({ length: 12 }, (_, i) => ({ operationID: String(i) })) },
    authorityRevision: authority.revision, directoryKey: "", scopeKey: "global", gatewayInstanceID: "gateway",
    status: { hasRunningOperation: true, hasStagedApproval: false, updatedAt: 1 }, opportunities: [],
  } as RsiDockProjection
  setRsiOverviewState({ status: "ready", owner, projection: project })
  const paths: string[] = []
  host(request => {
    paths.push(request.path)
    return { body: { operationID: "asset-x", scopeKey: "global", state: "activated" } }
  })
  const settlement = Promise.withResolvers<string>()
  const dispose = createRoot(dispose => {
    const control = createRsiControl(() => "")
    control.watchOperation(() => "asset-x", op => settlement.resolve(op.state))
    return dispose
  })
  try {
    expect(await settlement.promise).toBe("activated")
    expect(paths).toEqual(["global/rsi/operations/asset-x"])
  } finally { dispose() }
})

test("overview refresh failures retain prior scope evidence until recovery or retirement", () => {
  const owner = overviewOwner("global", "", captureApiAuthority().revision)
  const projection = { status: { updatedAt: 44 }, scopeKey: "global" } as RsiDockProjection
  const ready = { status: "ready" as const, owner, projection }
  setRsiOverviewState(refreshOverviewState(ready, owner))
  expect(rsiDockLiveStatus()).toMatchObject({ freshness: "refreshing", stale: true })
  const error = new Error("offline")
  setRsiOverviewState(refreshOverviewState(rsiOverviewState(), owner, { error }))
  expect(rsiOverviewState()).toMatchObject({ status: "failed", owner, error, stale: projection })
  expect(rsiDockLiveStatus()).toMatchObject({ freshness: "failed", stale: true, error })
  setRsiOverviewState(ready)
  expect(rsiOverviewState()).toMatchObject({ status: "ready", projection })
  setRsiOverviewState({ status: "retired" })
  expect(rsiDockLiveStatus().freshness).toBe("retired")
})

test("asset conflict and generation diff transports preserve the caller cancellation signal", async () => {
  const signals: AbortSignal[] = []
  host(request => { signals.push(request.signal!); return { body: {} } })
  const controller = new AbortController()
  const input = { scope: "project" as const, projectID: "A", signal: controller.signal }
  await fetchRsiGenerationDiff({ ...input, commitSha: "generation" })
  await fetchRsiAssetContent({ ...input, path: "skill.md" })
  controller.abort("project-retired")
  expect(signals.map(signal => signal.reason)).toEqual(["project-retired", "project-retired"])
})

test.each(["activated", "cancelled"] as const)("accepted %s snapshot disposes a running stream", status => {
  const stream = host()
  let accepted: RsiConversationSnapshot | null = null
  const statuses: string[] = []
  const dispose = connectRsiConversationStream("run", captureApiAuthority(), {
    onEvent(event) {
      accepted = applyRsiConversationStreamEvent(accepted, event)
      statuses.push(accepted!.status)
      return accepted
    },
    onConnection(connected) { statuses.push(String(connected)) },
    onError(cause) { throw cause },
  })
  try {
    for (const state of ["running", "staged", status]) {
      stream.send({ type: "state.updated", snapshot: { status: state, correlationID: "run", messages: [] } })
    }
    expect([statuses, stream.closures]).toEqual([["running", "staged", status], ["consumer-dispose"]])
  } finally { dispose() }
})

test("MCP connection states map to complete parameterized action domains", () => {
  const actions = ["connected", "disabled", "disconnected", "failed", "needs_auth"].map(status =>
    mcpConnectionAction({ status } as Parameters<typeof mcpConnectionAction>[0])!)
  expect(actions).toEqual(["mcp.disconnect", "mcp.connect", "mcp.connect", "mcp.connect", "mcp.authorize"])
})

test("translation domains require every parameterized entry", () => {
  const domain = ["sample.action"]
  const catalog = Object.fromEntries(domain.map(key => [key, "{{name}}"]))
  assertTranslationDomain("synthetic", catalog, domain, ["name"])
  expect(() => assertTranslationDomain("synthetic", {}, domain, ["name"])).toThrow("sample.action")
})

test("feedback facts survive locale changes and count owns plural selection and formatting", async () => {
  const previous = getLocale()
  const feedback = { key: "sample", vars: { n: 12345.6, id: "0012345" }, diagnostic: "E44" }
  try {
    for (const locale of ["en-US", "zh-CN"]) {
      setLocaleData(locale, { sample: locale + " {{n}} {{id}}", items: { one: "1x {{count}}", other: "nx {{count}}" } })
      await setLocale(locale)
      expect(feedbackText(feedback)).toBe(locale + " " + formatNumber(12345.6) + " 0012345 · E44")
      expect(tc("items", 12345, { count: 1 })).toBe("nx " + formatNumber(12345))
      expect(tc("items", 1, { count: 42 })).toBe("1x 1")
      expect(fillTemplate("{{nested.id}}", { nested: { id: "0012345" } })).toBe("0012345")
    }
  } finally { installRealOverlayI18n(); await setLocale(previous) }
})

test("rendered dock geometry and shared drawer token bounds produce consistent numerical limits", () => {
  expect(rsiDockGeometry(696, 1, true)).toEqual({ min: 380, max: 960, now: 696, offset: 712 })
  expect(rsiDockGeometry(380, 1.25, false)).toMatchObject({ min: 380, now: 380, offset: 0 })
  const sizes = browserDevToolsHeight(key => key === "--devtools-min" ? 160 : 440)
  expect([sizes.clamp(42), sizes.clamp(272), sizes.clamp(999)]).toEqual([sizes.min, 272, sizes.max])
})

test("review-only live metadata is committed to its actual transcript identity", () => {
  const review = {
    verdict: "advisory", category: "unverified_completion", violatedHabit: "Run checks", summary: "Check results",
    evidence: "Build log", actionableFix: "Run tests", habitSources: ["project_memory"],
    attempt: 1, maxAttempts: 2, reviewedAt: 150,
  }
  const info = {
    id: "msg_44", sessionID: "ses_44", parentID: "msg_input", sessionAgentID: "assistant", agentID: "assistant",
    role: "assistant", author: "assistant", resolvedRole: "assistant", channel: "assistant", originSource: "",
    orderKey: "v1:0000000000000100:0000000000000030:0000000000000000:message:msg_44",
    time: { created: 100, completed: 150 }, habitGuard: review,
  }
  expect(transcriptMessageHasDisplay({ info, parts: [] })).toBe(true)
  const frame = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = callback => {
    queueMicrotask(() => callback(performance.now()))
    return 1
  }
  try {
    handleMessageUpdated({ type: "message.updated", orderKey: info.orderKey, properties: { info } }, { metadataOnly: true })
    expect(messages.get(info.id)).toMatchObject({ id: info.id, sessionID: info.sessionID, metadataOnly: false, habitGuard: review })
  } finally {
    resetWriter()
    globalThis.requestAnimationFrame = frame
  }
})
