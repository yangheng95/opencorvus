import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { ApiError, captureApiAuthority, configure, getServerUrl } from "../src/services/api"
import { appStore, setAppStore } from "../src/store/app"
import { boardStore, setBoardStore } from "../src/store/board"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import {
  HOST_CAPABILITIES, STREAM_RECONNECT_DELAY_MS, type HostTransport, type StreamHandlers,
  type TransportRequest, type TransportResponse,
} from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { deleteTask, setTaskArchived } from "../src/services/task"
import {
  captureArchiveSelection, deleteConversationSession, selectConversationSession, setConversationSessionArchived,
} from "../src/services/conversation-session"
import { requestWorkspaceSelection } from "../src/services/workspace/selection"
import { createMissionDraft } from "../src/services/mission"
import {
  captureStartupComposerModel, clearComposerModelProjection, resolveMissionDraftDispatchModel,
  resolveMissionModel, restoreDraftComposerModel, selectComposerVariant, settleMissionDraftModel,
} from "../src/services/composer-model"
import {
  acceptComposerPrediction, composerDraftModel, composerDraftStore, retryDraftPersistence, setComposerDraft,
  setComposerDraftAttachments, setComposerDraftModel, setComposerQuotation, workspaceComposerDraftKey,
} from "../src/services/composer-draft"
import {
  startWorkLedgerSSE, stopWorkLedgerSSE, subscribeWorkLedgerChanges, subscribeMailboxChanges,
} from "../src/services/sse"
import { useDraftRecord } from "./fixtures/draft-record"
import { setLocaleData } from "../src/utils/i18n"
import enUS from "../src/i18n/en-US.json"
import { nativeReceipt } from "./fixtures/host"

const directory = "D:/round28/project"
const other = "D:/round28/second"
const sessionID = "ses_db"
const session = { kind: "session", id: sessionID, sessionKind: "conversation", experience: "chat", directory } as const
const target = { sessionID, experience: session.experience, directory }
const task = { taskID: "tsk_db", directory }
const deletionReceipt = {
  taskID: task.taskID, committed: true, outcome: "deleted",
  disposition: "tombstoned", auditGraphRetained: true, browserPreviewEvidenceRetained: false,
}
const provenance = { surface: "overlay.work_ledger", reason: "Remove task" } as const
const key = workspaceComposerDraftKey("", "", directory)
const selection = { model: "local/a", variant: "high" }
const catalog = {
  connected: ["local"], all: [{ id: "local", name: "Local", models: {
    a: { id: "a", variants: { high: {} } }, b: { id: "b", variants: { low: {} } },
  } }],
}
const response = (body: unknown, status = 200): TransportResponse => ({
  status, ok: status < 400, body, headers: {},
})
const failure = response({ name: "Unavailable" }, 503)
const saved = response({ config: selection, origin: { model: "session", variant: "session" } })
const created: Awaited<ReturnType<typeof createMissionDraft>> = {
  missionID: "mis_db",
  sessionID,
  directory,
  boardLane: "backlog",
  created: 1,
  updated: 1,
  interruptible: false,
  pendingInteractions: 0,
  productPillar: "work",
  taskStats: { inactive: 0, running: 0, total: 0 },
  tasks: [],
  title: "DB",
}
function modelResponse(request: TransportRequest) {
  const path = request.path.split("?")[0]
  if (path === "provider") return response(catalog)
  if (path === "config") return response({})
  if (path === "mission/draft") return response(created)
  if (path === `session/${sessionID}/config`) return saved
  throw new Error(path)
}

let respond: (request: TransportRequest) => TransportResponse | Promise<TransportResponse>
let streams: { handlers: StreamHandlers; closes: string[] }[]
const seed = useDraftRecord()
const original = {
  directory: settingsStore.directory, workspaceTaskID: settingsStore.workspaceTaskID,
  workspaceDirectory: settingsStore.workspaceDirectory, lastSelectedModel: settingsStore.lastSelectedModel,
  lastSelectedVariant: settingsStore.lastSelectedVariant,
}
const initial = { selectedSource: boardStore.selectedSource, selectEpoch: boardStore.selectEpoch }
// Board state publication batches its version increment on the next tick.
const originalClock = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame")
const originalServer = getServerUrl()
const connected = appStore.connected
beforeEach(() => {
  if (!originalClock) Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    value: (publish: (time: number) => void) => {
      queueMicrotask(() => publish(performance.now()))
      return 1
    },
  })
  setLocaleData("en-US", enUS)
  configure({ serverUrl: "http://db.invalid", directory })
  setSettingsStore({ directory, workspaceTaskID: "", workspaceDirectory: "", lastSelectedModel: "local/b", lastSelectedVariant: "low" })
  setBoardStore({ selectedSource: null, taskSwitching: false, selectEpoch: 15 })
  clearComposerModelProjection()
  setAppStore("connected", true)
  restoreDraftComposerModel()
  streams = []
  respond = modelResponse
  const transport: HostTransport = {
    kind: "tauri", capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest) { return await respond(request) as TransportResponse<T> },
    openStream(_request, handlers) {
      const closes: string[] = []
      streams.push({ handlers, closes })
      return { close(reason) { closes.push(reason); handlers.onClose?.(reason) } }
    },
    native: nativeReceipt(async command => {
      if (command.kind === "settings.save") return command.payload
      throw new Error(command.kind)
    }),
  }
  __setHostTransportForTest(transport)
})
afterEach(() => {
  if (!originalClock) Reflect.deleteProperty(globalThis, "requestAnimationFrame")
  stopWorkLedgerSSE()
  __setHostTransportForTest(undefined)
  configure({ serverUrl: originalServer, directory: original.directory })
  setSettingsStore(original)
  setBoardStore(initial)
  clearComposerModelProjection()
  setAppStore("connected", connected)
})

function selectTaskSource() {
  setBoardStore("selectedSource", { kind: "task", id: task.taskID, directory })
  setSettingsStore({ workspaceTaskID: task.taskID, workspaceDirectory: directory })
}

test("Task cleanup owns only the normalized project and captured saved workspace", () => {
  selectTaskSource()
  const owner = captureArchiveSelection({ kind: "task", ...task, directory: "d:\\ROUND28\\Project", authority: captureApiAuthority() })
  expect([owner.cleanupEpoch(), owner.ownsSavedTask()]).toEqual([16, true])
  setSettingsStore("workspaceDirectory", other)
  expect([owner.occurrenceCurrent(), owner.ownsSavedTask()]).toEqual([true, false])
  setBoardStore("selectedSource", { kind: "task", id: task.taskID, directory: other })
  expect(boardStore.selectedSource?.directory).toBe(other)
  expect(owner.cleanupEpoch()).toBeUndefined()
})

for (const action of ["archive", "delete", "residue"] as const) {
  test(`Task ${action} preserves a newer selection and saved tuple for the same identifier`, async () => {
    selectTaskSource()
    const pending = Promise.withResolvers<TransportResponse>()
    respond = () => pending.promise
    const result = action === "archive" ? setTaskArchived(task, true, provenance) : deleteTask(task, provenance)
    setBoardStore("selectEpoch", 17)
    pending.resolve(action === "residue"
      ? response({
          ...deletionReceipt, outcome: "deleted_with_residue", browserPreviewEvidenceRetained: true,
          message: "Cleanup failed", residuePaths: ["decision.log"],
        })
      : response(action === "archive" ? true : deletionReceipt))
    await result
    expect([boardStore.selectEpoch, boardStore.selectedSource?.id, settingsStore.workspaceTaskID, settingsStore.workspaceDirectory])
      .toEqual([17, task.taskID, task.taskID, directory])
  })
}

test("a committed tombstone retires the current Task and its stored selection", async () => {
  selectTaskSource()
  respond = () => response(deletionReceipt)
  expect(await deleteTask(task, provenance)).toBe(true)
  expect([boardStore.selectedSource, boardStore.selectEpoch, settingsStore.workspaceTaskID, settingsStore.workspaceDirectory])
    .toEqual([null, 16, "", ""])
})

test.each([
  { disposition: "erased" },
  { auditGraphRetained: false },
  { browserPreviewEvidenceRetained: "false" },
])("invalid retention disclosure %j returns the Task receipt validation error", async disclosure => {
  selectTaskSource()
  respond = () => response({ ...deletionReceipt, ...disclosure })
  await expect(deleteTask(task, provenance)).rejects.toThrow("The Task deletion receipt is invalid.")
  expect([boardStore.selectedSource?.id, settingsStore.workspaceTaskID]).toEqual([task.taskID, task.taskID])
})

test("Task retirement preserves a saved workspace replaced during deletion", async () => {
  selectTaskSource()
  const pending = Promise.withResolvers<TransportResponse>()
  respond = () => pending.promise
  const deletion = deleteTask(task, provenance)
  setSettingsStore({ workspaceTaskID: "replacement", workspaceDirectory: other })
  pending.resolve(response(deletionReceipt))
  expect(await deletion).toBe(true)
  expect([boardStore.selectedSource, settingsStore.workspaceTaskID, settingsStore.workspaceDirectory])
    .toEqual([null, "replacement", other])
})

test("Mission retirement observes navigation in preflight before its selection epoch changes", async () => {
  setBoardStore("selectedSource", { kind: "session", sessionKind: "mission", directory, id: sessionID })
  const owner = captureArchiveSelection({ kind: "mission", sessionID, directory, authority: captureApiAuthority() })
  expect(owner.cleanupEpoch()).toBe(16)
  const pending = Promise.withResolvers<void>()
  const admission = requestWorkspaceSelection(undefined, () => pending.promise)
  expect([owner.occurrenceCurrent(), boardStore.selectEpoch]).toEqual([false, 15])
  pending.reject(new RangeError())
  await expect(admission).rejects.toBeInstanceOf(RangeError)
})

test("conversation deletion preserves another experience and its projected model", async () => {
  setBoardStore("selectedSource", { ...session })
  const pending = Promise.withResolvers<TransportResponse>()
  respond = () => pending.promise
  const receipt = deleteConversationSession(target)
  const replacement = { ...session, experience: "work" } as const
  setBoardStore("selectedSource", replacement)
  setAppStore("composerModel", "local/replacement")
  const deletedReceipt = {
    ok: true,
    sessionID,
    status: "physically_deleted",
    sessionHistoryRetained: false,
    authorizationAuditRetained: true,
    cleanupOperationID: "cleanup_db",
    residue: [],
  } as const
  pending.resolve(response(deletedReceipt))
  expect(await receipt).toEqual(deletedReceipt)
  expect([boardStore.selectedSource, appStore.composerModel]).toEqual([replacement, "local/replacement"])
})

for (const action of ["archive", "delete", "activation"] as const) {
  test(`conversation ${action} restores the populated launcher's model, variant and readiness`, async () => {
    seed({ [key]: { text: "draft", updated: 1, ...selection } })
    setBoardStore("selectedSource", { ...session })
    setAppStore({ composerModel: "local/b", composerVariant: "low", composerModelLoading: true,
      composerInheritedVariant: "low", composerModelIssue: { error: new Error(), retrying: false } })
    if (action === "activation") {
      // Exercise recovery after the workspace switches. A failed claim preserves the original selection.
      respond = req => req.path.split("?")[0] === `session/${sessionID}` ? response({
        id: sessionID, kind: "assistant", directory, time: { updated: 10 },
        metadata: { conversation: { experience: session.experience, surface: "right-sidebar" } },
      }) : failure
      await expect(selectConversationSession({ ...target, selectionEpoch: 15 })).rejects.toBeInstanceOf(ApiError)
    } else if (action === "delete") {
      const deletedReceipt = {
        ok: true,
        sessionID,
        status: "physically_deleted",
        sessionHistoryRetained: false,
        authorizationAuditRetained: true,
        cleanupOperationID: "cleanup_db",
        residue: [],
      } as const
      respond = () => response(deletedReceipt)
      expect(await deleteConversationSession(target)).toEqual(deletedReceipt)
    } else {
      respond = () => response({ session: {
        id: sessionID, kind: "assistant", directory, time: { updated: 10, archived: 10 },
        metadata: { conversation: { experience: session.experience, surface: "right-sidebar" } },
      } })
      expect((await setConversationSessionArchived(target, true)).cleanupEpoch).toBe(16)
    }
    expect([boardStore.selectedSource, appStore.composerModel, appStore.composerVariant,
      appStore.composerInheritedVariant, appStore.composerModelLoading, appStore.composerModelIssue])
      .toEqual([null, selection.model, selection.variant, "", false, null])
  })
}

const dispatchModel = () => resolveMissionDraftDispatchModel({ sessionID, directory, authority: captureApiAuthority() })

test("dispatch honors the saved Session model and distinguishes project-inherited reasoning", async () => {
  expect(await dispatchModel()).toEqual(selection)
  respond = req => req.path.startsWith("session/")
    ? response({ config: selection, origin: { variant: "project" } }) : modelResponse(req)
  expect(await dispatchModel()).toEqual({ model: selection.model, variant: undefined })
})

test("a failed Session configuration read retains the transport failure", async () => {
  respond = req => req.path.startsWith("session/") ? failure : modelResponse(req)
  await expect(dispatchModel()).rejects.toMatchObject({ name: "ApiError", status: 503 })
})

test("an empty canonical configuration resolves the active composer, an unavailable model fails", async () => {
  respond = req => req.path.startsWith("session/") ? response({ config: {} }) : modelResponse(req)
  expect(await dispatchModel()).toEqual({ model: "local/b", variant: "low" })
  respond = req => req.path.startsWith("session/") ? response({ config: { model: "local/missing" } }) : modelResponse(req)
  await expect(dispatchModel()).rejects.toBeInstanceOf(Error)
})

for (const source of ["creation", "dispatch"] as const) {
  test(`Mission ${source} model preflight yields to a newer pending navigation`, async () => {
    const pending = Promise.withResolvers<TransportResponse>()
    respond = req => req.path.startsWith(source === "creation" ? "provider" : "session/")
      ? pending.promise : modelResponse(req)
    const admission = requestWorkspaceSelection(undefined, async () => {
      if (source === "creation") await resolveMissionModel(directory, captureApiAuthority())
      else await dispatchModel()
    })
    const next = Promise.withResolvers<void>()
    const replacement = requestWorkspaceSelection(undefined, () => next.promise)
    pending.resolve(source === "creation" ? response(catalog) : saved)
    await expect(admission).rejects.toMatchObject({ name: "AbortError" })
    next.reject(new RangeError())
    await expect(replacement).rejects.toBeInstanceOf(RangeError)
    expect(boardStore.selectEpoch).toBe(15)
  })
}

for (const outcome of ["accepted", "verified", "rejected", "retired"] as const) {
  test(`committed Mission receipt survives ${outcome} model persistence`, async () => {
    const authority = captureApiAuthority()
    const receipt = await createMissionDraft({ directory, authority, title: "DB", request: "Draft", productPillar: "work" })
    const writes: string[] = []
    respond = request => {
      writes.push(request.method ?? "GET")
      if (request.method === "PATCH") return outcome === "accepted" ? saved : failure
      return outcome === "verified" ? saved : response({ config: { model: "local/b" } })
    }
    if (outcome === "retired") configure({ serverUrl: "http://retired.invalid" })
    const result = await settleMissionDraftModel(receipt, directory, authority, selection)
    expect(result.created).toEqual(created)
    expect(writes).toEqual(outcome === "retired" ? [] : outcome === "accepted" ? ["PATCH"] : ["PATCH", "GET"])
    if (outcome === "rejected") expect(result.modelError).toBeInstanceOf(ApiError)
    else expect(result.modelError).toBeUndefined()
  })
}

for (const first of ["storage", "directory"] as const) {
  test(`startup restores the directory's saved draft when ${first} becomes ready first`, () => {
    const authority = captureApiAuthority()
    setSettingsStore("directory", "")
    const reconcile = captureStartupComposerModel()
    const hydrate = () => seed({ [key]: { text: "ready", updated: 1, ...selection } })
    if (first === "storage") hydrate()
    setSettingsStore("directory", directory)
    if (first === "directory") hydrate()
    reconcile(authority, directory)
    expect([appStore.composerModel, appStore.composerVariant]).toEqual(["local/a", "high"])
  })
}

for (const replacement of ["directory", "authority", "session"] as const) {
  test(`startup preserves the current model after a ${replacement} change`, () => {
    const reconcile = captureStartupComposerModel()
    const authority = captureApiAuthority()
    seed({ [key]: { text: "ready", updated: 1, ...selection } })
    if (replacement === "directory") setSettingsStore("directory", other)
    if (replacement === "authority") configure({ serverUrl: "http://rotated.invalid" })
    if (replacement === "session") setBoardStore("selectedSource", { ...session })
    reconcile(authority, directory)
    expect([appStore.composerModel, appStore.composerVariant]).toEqual(["local/b", "low"])
  })
}

test("an explicit launcher choice made during startup retains its generation", async () => {
  const reconcile = captureStartupComposerModel()
  await selectComposerVariant("custom")
  seed({ [key]: { text: "ready", updated: 1, ...selection } })
  reconcile(captureApiAuthority(), directory)
  expect([appStore.composerModel, appStore.composerVariant]).toEqual(["local/b", "custom"])
})

test("attachment-first drafts preserve model metadata through quotation edits and text changes", async () => {
  setComposerDraftModel(key, selection)
  const file = { url: "file:///sample", filename: "sample", mime: "text/plain", kind: "file" } as const
  setComposerDraftAttachments(key, [file])
  await retryDraftPersistence()
  expect(composerDraftStore.drafts[key]).toMatchObject({ text: "", ...selection, attachments: [file] })
  const quotation = { text: "quoted", sessionID, messageID: "msg_db" }
  setComposerQuotation(key, quotation)
  await retryDraftPersistence()
  expect(composerDraftStore.drafts[key]).toMatchObject({ quotation, ...selection })
  setComposerDraft(key, "edited")
  setComposerQuotation(key, undefined)
  setComposerDraftAttachments(key, [])
  await retryDraftPersistence()
  const { draftEpoch, updated, ...authored } = composerDraftStore.drafts[key]
  expect(authored).toEqual({ text: "edited", ...selection })
  expect(updated).toBeGreaterThan(0)
  expect(draftEpoch?.length).toBeGreaterThan(0)
})

test("quotation-first and accepted prediction drafts consume the current staged selection", async () => {
  setComposerDraftModel(key, selection)
  setComposerQuotation(key, { text: "source", sessionID, messageID: "msg_q" })
  await retryDraftPersistence()
  expect(composerDraftModel(key)).toEqual(selection)
  setComposerQuotation(key, undefined)
  await retryDraftPersistence()
  const replacement = { model: "local/b", variant: "low" }
  setComposerDraftModel(key, replacement)
  expect(await acceptComposerPrediction(key, "predicted", () => true)).toBe(true)
  expect(composerDraftStore.drafts[key]).toMatchObject({ text: "predicted", ...replacement })
})

test("a replacement launcher authors its own content after reentering the same directory", async () => {
  setComposerDraftModel(key, selection)
  restoreDraftComposerModel(other)
  restoreDraftComposerModel(directory)
  setComposerDraft(key, "next")
  await retryDraftPersistence()
  restoreDraftComposerModel(directory)
  expect([composerDraftStore.drafts[key].text, appStore.composerModel, appStore.composerVariant])
    .toEqual(["next", "local/b", "low"])
})

function ledgerTimers(run: (timers: { delay: number; fire: () => void; cleared: boolean }[]) => void) {
  const timers: { delay: number; fire: () => void; cleared: boolean }[] = []
  const schedule = spyOn(globalThis, "setTimeout").mockImplementation(((fire: () => void, delay: number) => {
    const timer = { fire, delay, cleared: false }
    timers.push(timer)
    return timer
  }) as unknown as typeof setTimeout)
  const cancel = spyOn(globalThis, "clearTimeout").mockImplementation((timer) => {
    const found = timers.find(entry => Object.is(entry, timer))
    if (found) found.cleared = true
  })
  try {
    run(timers)
  } finally {
    stopWorkLedgerSSE()
    schedule.mockRestore()
    cancel.mockRestore()
  }
}

test("Work Ledger heartbeats renew inactivity, expiry closes and schedules one reconnect", () => {
  ledgerTimers(timers => {
    const release = subscribeWorkLedgerChanges(() => {})
    try {
      startWorkLedgerSSE()
      const stream = streams[0]!
      stream.handlers.onOpen?.()
      stream.handlers.onEvent(JSON.stringify({
        type: "work-ledger.heartbeat", sourceType: "work-ledger.heartbeat", sequence: 0,
      }))
      expect(timers.map(t => [t.delay, t.cleared])).toEqual([[35_000, true], [35_000, false]])
      timers[0]!.fire()
      timers[1]!.fire()
      expect(stream.closes).toEqual(["watchdog"])
      expect(timers.map(t => t.delay)).toEqual([35_000, 35_000, STREAM_RECONNECT_DELAY_MS])
      timers[2]!.fire()
      expect(streams.length).toBe(2)
      streams[1]!.handlers.onOpen?.()
      stream.handlers.onClose?.("late")
      expect(timers.at(-1)?.delay).toBe(35_000)
    } finally {
      release()
    }
    expect(timers.at(-1)?.cleared).toBe(true)
    expect(streams.at(-1)?.closes).toEqual(["consumer-dispose"])
  })
})

test("shared stream rotates authority and cancels pending retry on subscriber exhaustion", () => {
  ledgerTimers(timers => {
    const release = subscribeMailboxChanges(() => {})
    const second = subscribeWorkLedgerChanges(() => {})
    try {
      startWorkLedgerSSE()
      streams[0]!.handlers.onOpen?.()
      configure({ serverUrl: "http://replacement.invalid" })
      startWorkLedgerSSE()
      streams[1]!.handlers.onOpen?.()
      timers[0]!.fire()
      release()
      expect([streams[0]!.closes, timers.map(t => t.cleared)]).toEqual([["consumer-dispose"], [true, false]])
      streams[1]!.handlers.onClose?.("lost")
      expect(timers.map(t => [t.delay, t.cleared])).toEqual([
        [35_000, true], [35_000, true], [STREAM_RECONNECT_DELAY_MS, false],
      ])
    } finally {
      release()
      second()
    }
    expect(timers.at(-1)?.cleared).toBe(true)
  })
})
