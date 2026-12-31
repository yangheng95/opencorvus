import type { SessionPromptResponse, TaskMessageUserInfo, TaskTurnArtifactsResponse } from "@opencorvus-ai/sdk"
import type { TaskBoard } from "../src/store/board"
import { acquireOperatorSteer } from "../src/store/operator-steer"
import { openInteractiveArtifactInRightDock, rightDockArtifacts } from "../src/services/right-dock-artifact"
import {
  openRightDockTab,
  resetRightDockStoreForTest,
  rightDockTabs,
  rightDockActiveTabID,
} from "../src/store/right-dock"
import { renameConversationSession } from "../src/services/conversation-session"
import { conversationSessionStore } from "../src/store/conversation-session"
import {
  openFileEditor,
  activeFileTabID,
  registerFileEditorBeforeNavigate,
  saveAllDirtyFileTabs,
  closeFileEditor,
} from "../src/services/file-workbench"
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test"
import { configure, renewApiAuthority } from "../src/services/api"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  HOST_CAPABILITIES,
  type HostTransport,
  type StreamHandlers,
  type StreamOpenRequest,
  type TransportRequest,
  type TransportResponse,
} from "../src/services/host-transport"
import { retireConnectionProjections } from "../src/services/connection-projection"
import { createComposerStopOwner } from "../src/services/composer-stop"
import {
  canLoadOlderConversationHistory,
  loadOlderConversationHistory,
  mergeLatestConversationTail,
  refreshConversationTurnArtifacts,
  retireConversationSource,
} from "../src/services/conversation"
import { recoverSelectedTaskConversation } from "../src/services/selected-task-recovery"
import { startSSE, stopSSE, retrySelectedStream } from "../src/services/sse"
import { resetSelectedLiveCursor } from "../src/services/selected-stream-cursor"
import { routeSSEEvent } from "../src/services/events"
import {
  applyEvent,
  ingestPersistedConversationMessage,
  projectedConversationMessageFacts,
  projectedConversationPartSnapshot,
  resetWriter,
  sessionThroughputState,
} from "../src/services/tree-writer"
import { setConnectionStatus, filteredLogEntries } from "../src/store/app"
import { setBoardStore, boardStore, loadBoard, retireBoardRequests } from "../src/store/board"
import { cardTreeStore } from "../src/store/card-tree"
import {
  applyLiveConversationAgentSessionStatus,
  conversationAgentRecordsForSource,
  resetConversationAgentView,
} from "../src/store/conversation-agents"
import { setLocale } from "../src/utils/i18n"
import { AppLog, waitForLogDrain } from "../src/utils/log"
import { testBoardTask, testSessionOrderKey, testMessageOrderKey, testPartOrderKey } from "./fixtures/timeline-order"

const directory = "D:/wave20/owned"
const sessionID = "ses_wave20"
const taskID = "tsk_wave20"
const source = { kind: "task" as const, id: taskID, directory }
const key = "task:" + taskID
const task = { ...testBoardTask(taskID, directory, 100), sessionID }
const board: TaskBoard = {
  task,
  snapshotVersion: "one",
  executionProjection: { taskID, occurrences: [], total: 0, stopBoundaries: [] },
  sessionInvocationTopology: { taskID, nodes: [], edges: [], topLevelSessionIDs: [] },
  overview: { headline: "Owner", summary: "", controls: { canCancel: false }, nextStep: { kind: "message", title: "Follow up" } },
  brief: { content: "", updated_at: 100 },
  processIncidents: [], artifacts: [], buildObservations: [], channels: [],
  interactions: [],
  goals: [],
  rewindCursor: null,
}
const history = {
  oldestTimestamp: 1000,
  oldestOrderKey: testMessageOrderKey("msg_oldest", 1000),
  oldestMessageID: "msg_oldest",
  hasMore: true,
  limit: 8,
}
const snapshot = () => ({
  board: { ...board },
  activity: { active: true, runStartedAt: 100, observedAt: 1000, elapsedMs: 900 },
  events: [],
  transcript: [],
  view: { sessions: [], messages: [] },
  agentView: { sessions: [], messages: [], topLevelExecutionIDs: [] },
  turnArtifacts: [],
  history,
  lastSequence: 4, lastLiveSequence: 11, liveEpoch: 9,
  eventReplay: { cursor: 4, latestSequence: 4, limit: 8, complete: true },
})
const ok = (body: unknown, headers: Record<string, string> = {}) => ({ ok: true, status: 200, body, headers })
function transport(request: (request: TransportRequest) => TransportResponse | Promise<TransportResponse>, openStream?: HostTransport["openStream"]) {
  __setHostTransportForTest({
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request<T>(requestInfo: TransportRequest) {
      return await request(requestInfo) as TransportResponse<T>
    },
    openStream:
      openStream ??
      (() => {
        throw new Error("Unexpected stream")
      }),
    async native() {
      throw new Error("Unexpected native command")
    },
  })
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function message(id: string, time: number) {
  return {
    info: {
      id,
      sessionID,
      role: "user",
      author: "user",
      agent: "mission",
      model: { providerID: "fixture", modelID: "mission" },
      channel: "mission",
      resolvedRole: "user",
      agentID: "mission",
      sessionAgentID: "mission",
      originSource: "mission.operator",
      time: { created: time },
      orderKey: testMessageOrderKey(id, time),
    } satisfies TaskMessageUserInfo,
    parts: [
      {
        id: "prt_" + id,
        sessionID,
        messageID: id,
        orderKey: testPartOrderKey("prt_" + id, time + 1),
        type: "text" as const,
        text: id,
      },
    ],
  }
}
const originalFrame = globalThis.requestAnimationFrame
const originalCancel = globalThis.cancelAnimationFrame
beforeAll(async () => {
  await setLocale("en-US")
  globalThis.requestAnimationFrame = (cb) => Number(setTimeout(() => cb(performance.now()), 0))
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
})
afterAll(() => {
  globalThis.requestAnimationFrame = originalFrame
  globalThis.cancelAnimationFrame = originalCancel
})
beforeEach(() => {
  configure({ directory })
  setBoardStore({ selectedSource: { ...source }, board: { ...board }, taskSequence: 4, boardEtag: "", taskSwitching: false })
})
afterEach(() => {
  stopSSE()
  resetSelectedLiveCursor()
  retireBoardRequests()
  retireConversationSource()
  resetConversationAgentView()
  resetWriter()
  setBoardStore({ selectedSource: null, board: null, boardEtag: "", taskSequence: 0 })
  setConnectionStatus("offline")
  __setHostTransportForTest(undefined)
  configure({ directory: "" })
})

test("connection retirement isolates queued and failed log batches and viewer records", async () => {
  const accepted = deferred<void>()
  const old = deferred<TransportResponse>()
  const sent: [number, string[]][] = []
  transport((request) => {
    const body = request.body?.kind === "json" ? (request.body.value as { entries: { message: string }[] }) : undefined
    sent.push([request.authority!.revision, body!.entries.map((entry) => entry.message)])
    if (sent.length === 1) {
      accepted.resolve()
      return old.promise
    }
    return ok({})
  })
  setConnectionStatus("online")
  const first = AppLog.info("wave20", "first")
  await accepted.promise
  AppLog.info("wave20", "queued")
  retireConnectionProjections(false)
  renewApiAuthority()
  const second = AppLog.info("wave20", "second")
  old.resolve({ ok: false, status: 500, headers: {}, body: "old failure" })
  await waitForLogDrain()
  expect(sent).toEqual([
    [first.authority.revision, ["first"]],
    [second.authority.revision, ["second"]],
  ])
  expect(filteredLogEntries().map((entry) => entry.message)).toEqual(["second"])
})

test("same-task recovery preserves the committed page cursor and tail merge consumes every replay page", async () => {
  const pages: Array<string | number | boolean> = []
  transport((request) => {
    if (request.path.endsWith("/events")) {
      pages.push(request.query!.after!)
      return ok({ events: [], eventReplay: { ...snapshot().eventReplay, cursor: 4 } })
    }
    if (request.path.endsWith("/history")) {
      pages.push(request.query!.before!)
      return ok({ ...snapshot(), history: { ...history, hasMore: false } })
    }
    return ok({ ...snapshot(), eventReplay: { ...snapshot().eventReplay, complete: false, cursor: 2 } })
  })
  await mergeLatestConversationTail(taskID, { directory })
  const resumed: number[] = []
  await recoverSelectedTaskConversation("selected task sequence gap", taskID, (_, sequence) => resumed.push(sequence))
  expect(canLoadOlderConversationHistory(source)).toBe(true)
  await loadOlderConversationHistory(source)
  expect({ pages, resumed }).toEqual({ pages: ["2", "1000"], resumed: [4] })
})

test("an expired handshake resumes at the hydrated watermark then advances to the consumed cursor", async () => {
  const streams: { input: StreamOpenRequest; handlers: StreamHandlers }[] = []
  const reopened = deferred<void>()
  const resumed = deferred<void>()
  transport(
    () =>
      ok({ ...snapshot(), lastSequence: 7, eventReplay: { cursor: 7, latestSequence: 7, limit: 8, complete: true } }),
    (input, handlers) => {
      streams.push({ input, handlers })
      if (streams.length === 2) reopened.resolve()
      if (streams.length === 3) resumed.resolve()
      return { close: () => {} }
    },
  )
  startSSE(source, 4, { directory })
  const first = streams[0]!.handlers
  first.onOpen!()
  first.onEvent(JSON.stringify({ type: "task.live_replay_expired", task_id: taskID, emittedAt: 1000 }))
  first.onClose!("expired")
  retrySelectedStream()
  await reopened.promise
  expect(streams[1]!.input.query).toEqual({ directory, after: "7", after_live: "11", after_live_epoch: "9" })
  const next = streams[1]!.handlers
  next.onOpen!()
  next.onEvent(JSON.stringify({ type: "agent.updated", task_id: taskID, emittedAt: 1100, live_sequence: 12, live_epoch: 9 }))
  next.onClose!("offline")
  retrySelectedStream()
  await resumed.promise
  expect(streams[2]!.input.query).toEqual({ directory, after: "7", after_live: "12", after_live_epoch: "9" })
})

test("rewind consumes protocol payload, retires indexes and admits fresh message and part identities", () => {
  const cleared: string[] = []
  const recovery = {
    recoverConversation: async () => 0,
    recoverAfterRewindClear: async (_: string, id: string) => {
      cleared.push(id)
      return 6
    },
  }
  ingestPersistedConversationMessage(message("msg_first", 1000))
  ingestPersistedConversationMessage(message("msg_next", 2000))
  routeSSEEvent({ type: "task.rewound", task_id: taskID, payload: { cursorTime: 1000 }, emittedAt: 2100, sequence: 5 }, recovery)
  expect({
    cursor: cardTreeStore.rewindCursor,
    sequence: boardStore.taskSequence,
    messages: projectedConversationMessageFacts([sessionID]).map((m) => m.id),
    visible: cardTreeStore.order.map((id) => cardTreeStore.cards[id]!.messageID),
  }).toEqual({ cursor: 1000, sequence: 5, messages: ["msg_first"], visible: ["msg_first"] })
  expect(projectedConversationPartSnapshot(sessionID, "prt_msg_first")).toMatchObject({ text: "msg_first" })
  routeSSEEvent({ type: "task.rewound", payload: { taskID, cursorTime: 0 }, emittedAt: 2200, sequence: 6 }, recovery)
  expect([cardTreeStore.rewindCursor, boardStore.taskSequence, cleared]).toEqual([null, 6, [taskID]])
  const replacement = message("msg_next", 3000)
  ingestPersistedConversationMessage(replacement)
  expect(projectedConversationPartSnapshot(sessionID, "prt_msg_next")).toMatchObject({
    orderKey: replacement.parts[0]!.orderKey,
  })
})

test("late terminal events leave the newest occurrence running and its timestamps intact", () => {
  const status = (id: string, start: number, emittedAt: number, type: string) => {
    const event = {
      type: "agent.execution.lifecycle",
      orderKey: testSessionOrderKey(id, start),
      emittedAt,
      properties: {
        sessionID,
        inputMessageID: id,
        status: { type, reason: "completed" },
        channel: "mission",
        agentID: "mission",
        resolvedRole: "mission",
      },
    }
    applyEvent(event)
    applyLiveConversationAgentSessionStatus(key, event)
  }
  status("msg_a", 1000, 1010, "streaming")
  status("msg_b", 2000, 2010, "streaming")
  status("msg_a", 1000, 3010, "terminal")
  status("msg_b", 2000, 2005, "idle")
  expect(conversationAgentRecordsForSource(source).map((r) => [r.id, r.status, r.lastObservedAt])).toEqual([
    ["msg_a", "completed", 3010],
    ["msg_b", "running", 2010],
  ])
  expect(cardTreeStore.order.map((id) => cardTreeStore.cards[id]!.status)).toEqual(["completed", "running"])
  status("msg_b", 2000, 4010, "terminal")
  expect(conversationAgentRecordsForSource(source).at(-1)).toMatchObject({ status: "completed", completedAt: 4010 })
})

function terminalReceipt(): TaskTurnArtifactsResponse[number] {
  return {
    task: { id: taskID, status: "settled", title: "Summary", catalogAvailable: true },
    scope: "task",
    settlementEventID: "evt_latest",
    messageID: "msg_summary",
    userMessageID: "msg_summary",
  }
}

test.each(["idle", "terminal"])("Mission %s refreshes the delivery receipt for the selected occurrence", async (type) => {
  setBoardStore({ selectedSource: { kind: "session", sessionKind: "mission", id: sessionID, directory }, board: null })
  ingestPersistedConversationMessage(message("msg_summary", 1000))
  const receipt = { ...terminalReceipt(), scope: "mission" as const }
  const paths: string[] = []
  transport(({ path }) => {
    paths.push(path)
    return ok([receipt])
  })
  routeSSEEvent({
    type: "agent.execution.lifecycle",
    session_id: sessionID,
    orderKey: testSessionOrderKey("msg_summary", 1000),
    emittedAt: 2000,
    payload: {
      inputMessageID: "msg_summary",
      channel: "mission",
      agentID: "mission",
      resolvedRole: "mission",
      status: type === "terminal" ? { type, reason: "completed" } : { type },
    },
  }, { recoverConversation: async () => 0, recoverAfterRewindClear: async () => 0 })
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(paths).toEqual([`session/${sessionID}/turn-artifacts`])
  expect(cardTreeStore.cards[cardTreeStore.order[0]!]!.turnArtifacts).toEqual([receipt])
})

test("the last accepted delivery refresh owns the summary after an older empty response", async () => {
  ingestPersistedConversationMessage(message("msg_summary", 1000))
  const slow = deferred<TransportResponse>()
  const receipt = terminalReceipt()
  let reads = 0
  transport(() => (++reads === 1 ? slow.promise : ok([receipt])))
  const first = refreshConversationTurnArtifacts()
  const second = refreshConversationTurnArtifacts()
  const third = refreshConversationTurnArtifacts()
  slow.resolve(ok([]))
  await Promise.all([first, second, third])
  expect(reads).toBe(2)
  expect(cardTreeStore.cards[cardTreeStore.order[0]!]!.turnArtifacts).toEqual([receipt])
})

test.each(["history", "artifacts"])("terminal delivery survives when %s settles first during prepend", async first => {
  const artifacts = deferred<TransportResponse>()
  const older = deferred<TransportResponse>()
  transport(({ path }) => path.endsWith("/turn-artifacts") ? artifacts.promise
    : path.endsWith("/history") ? older.promise : ok(snapshot()))
  await mergeLatestConversationTail(taskID, { directory })
  ingestPersistedConversationMessage(message("msg_summary", 1000))
  const receipt = terminalReceipt()
  const refresh = refreshConversationTurnArtifacts()
  const prepend = loadOlderConversationHistory()
  const page = { ...snapshot(), events: [{ type: "agent.updated", event_id: "evt_older", task_id: taskID, sequence: 1 }] }
  if (first === "history") {
    older.resolve(ok(page))
    expect(await prepend).toBe(true)
    artifacts.resolve(ok([receipt]))
    await refresh
  } else {
    artifacts.resolve(ok([receipt]))
    await refresh
    older.resolve(ok(page))
    expect(await prepend).toBe(true)
  }
  expect(cardTreeStore.cards[cardTreeStore.order[0]!]!.turnArtifacts).toEqual([receipt])
})

test("retirement aborts the selected Mission artifact read", async () => {
  setBoardStore("selectedSource", { kind: "session", id: sessionID, sessionKind: "mission", directory })
  const pending = deferred<TransportResponse>()
  let signal: AbortSignal | undefined
  transport(request => {
    signal = request.signal
    return pending.promise
  })
  const refresh = refreshConversationTurnArtifacts()
  retireConversationSource()
  pending.resolve(ok([]))
  await refresh
  expect(signal?.aborted).toBe(true)
})

test("stop completion only retires its exact target and generation", () => {
  let target = "A"
  const owner = createComposerStopOwner(() => target)
  const a = owner.begin(target)!
  target = "B"
  owner.begin(target)!
  target = "A"
  const newest = owner.begin(target)!
  a.finish()
  expect([newest.owns(), owner.pending()]).toEqual([true, true])
  newest.finish()
  expect(owner.begin(target)!.owns()).toBe(true)
})

test("conditional Board reads retain the validated content and ETag until a fresh valid response", async () => {
  const seen: string[] = []
  const replies = [
    ok(board, { etag: "good" }),
    ok({ ...board, lastSequence: 2 }, { etag: "stale" }),
    ok({ task }, { etag: "invalid" }),
    ok({ ...board, snapshotVersion: "two" }, { etag: "next" }),
  ]
  transport((request) => {
    seen.push(request.headers?.["If-None-Match"] ?? "")
    return replies.shift()
  })
  await loadBoard({ requireFresh: true })
  await loadBoard({ requireFresh: true })
  await expect(loadBoard({ requireFresh: true })).rejects.toThrow("board.snapshotVersion must be a non-empty string")
  expect([boardStore.snapshotVersion, boardStore.boardEtag]).toEqual(["one", "good"])
  await loadBoard({ requireFresh: true })
  expect(seen).toEqual(["", "good", "good", "good"])
  expect([boardStore.snapshotVersion, boardStore.boardEtag]).toEqual(["two", "next"])
})

test("a replacement tail cancels the outstanding page and accepts its own fresh cursor", async () => {
  const pending = deferred<TransportResponse>()
  const started = deferred<void>()
  let pageSignal: AbortSignal | undefined
  let tails = 0
  transport((request) => {
    if (request.path.endsWith("/history")) {
      pageSignal = request.signal
      started.resolve()
      return pending.promise
    }
    tails++
    return ok({ ...snapshot(), history: { ...history, hasMore: tails === 1 } })
  })
  await mergeLatestConversationTail(taskID, { directory })
  const old = loadOlderConversationHistory().catch((error) => error.name)
  await started.promise
  await mergeLatestConversationTail(taskID, { directory })
  pending.resolve(ok(snapshot()))
  expect(pageSignal?.aborted).toBe(true)
  expect(await old).toBe("AbortError")
  expect([boardStore.snapshotVersion, canLoadOlderConversationHistory()]).toEqual(["one", false])
})

test("completed steps belong to their retained Message and Part", () => {
  const id = "msg_answer"
  const input = message(id, 1100)
  const tokens = { input: 0, output: 128, total: 128, reasoning: 0, cache: { read: 0, write: 0 } }
  const info: SessionPromptResponse["info"] = {
    ...input.info,
    ...input.info.model,
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens,
    role: "assistant",
    author: "mission",
    resolvedRole: "mission",
    originSource: "",
    parentID: "msg_input",
    acceptedInputMessageIDs: ["msg_input"],
    time: { created: 1100, completed: 1250 },
    finish: "stop",
  }
  const finish = {
    type: "step-finish" as const,
    reason: "stop",
    cost: 0,
    id: "prt_finish",
    messageID: id,
    sessionID,
    orderKey: testPartOrderKey("prt_finish", 1200),
    tokens,
    timing: { durationMs: 1000 },
  }
  const answer = { info, parts: [...input.parts, finish] }
  ingestPersistedConversationMessage(answer)
  expect(sessionThroughputState(sessionID).latestSettled).toMatchObject({
    messageID: id,
    partID: finish.id,
    outputTokens: 128,
  })
  applyEvent({
    type: "message.part.removed",
    payload: { sessionID, messageID: id, partID: finish.id, partType: finish.type },
  })
  expect(sessionThroughputState(sessionID)).toEqual({ live: null, latestSettled: null })
  ingestPersistedConversationMessage(answer)
  applyEvent({ type: "message.removed", properties: { sessionID, messageID: id } })
  expect(sessionThroughputState(sessionID)).toEqual({ live: null, latestSettled: null })
})

test("steer retries and receipts survive target reuse independently and retire with the connection", () => {
  const draft = acquireOperatorSteer(sessionID)
  const request = { message: "continue", requestID: "req_one" }
  draft.setText(request.message)
  draft.begin(request)
  draft.finish()
  draft.release()
  const retry = acquireOperatorSteer(sessionID)
  expect([retry.text(), retry.request()]).toEqual([request.message, request])
  retry.accept(request, request.requestID)
  retry.release()
  for (let i = 0; i < 72; i++) {
    const failed = acquireOperatorSteer("ses_" + i)
    failed.setText("draft")
    failed.begin({ message: "draft", requestID: "req_" + i })
    failed.finish()
    failed.release()
  }
  const previous = acquireOperatorSteer(sessionID)
  expect(previous.receipt()).toBe(request.requestID)
  previous.release()
  renewApiAuthority()
  const next = acquireOperatorSteer(sessionID)
  expect([next.receipt(), next.text(), next.sending()]).toEqual(["", "", false])
  next.release()
})

test("retiring a connection reconciles the active artifact tab with the surviving dock", () => {
  resetRightDockStoreForTest()
  openRightDockTab({ id: "explorer", panel: "explorer" })
  const id = openInteractiveArtifactInRightDock({
    directory,
    sessionID,
    artifactID: "art_test",
    title: "Sheet",
    part: {},
  })
  openRightDockTab({ id, panel: "artifact" })
  expect([rightDockActiveTabID(), rightDockArtifacts()[0]?.tabID]).toEqual([id, id])
  retireConnectionProjections(false)
  expect([rightDockActiveTabID(), rightDockTabs().map((tab) => tab.id), rightDockArtifacts()]).toEqual([
    "explorer",
    ["explorer"],
    [],
  ])
  resetRightDockStoreForTest()
})

test("independent Session mutations both reconcile when responses finish in reverse order", async () => {
  const slow = deferred<TransportResponse>()
  const target = { sessionID, directory, experience: "chat" as const }
  const session = (id: string) => ({ id, title: "title " + id, kind: "conversation", directory })
  transport((request) => (request.path.endsWith(sessionID) ? slow.promise : ok({ session: session("ses_other") })))
  const first = renameConversationSession(target, session(sessionID).title)
  await renameConversationSession({ ...target, sessionID: "ses_other" }, session("ses_other").title)
  slow.resolve(ok({ session: session(sessionID) }))
  await first
  expect(conversationSessionStore.sessions.map((row) => row.title)).toEqual(["title ses_other", "title " + sessionID])
  retireConnectionProjections(true)
})

test("save-all reports every settled owner and the final outcome", async () => {
  const dispose: Array<() => void> = []
  try {
    for (const path of ["first.ts", "second.ts"]) {
      await openFileEditor(path, { directory })
      dispose.push(
        registerFileEditorBeforeNavigate(
          {
            confirmLeave: async () => 0,
            getRevision: () => 0,
            isDirty: () => true,
            isBusy: () => false,
            save: async () => path === "first.ts",
          },
          activeFileTabID()!,
        ),
      )
    }
    const progress: number[][] = []
    const summary = await saveAllDirtyFileTabs(({ total, saved, failed }) => progress.push([total, saved, failed]))
    expect(progress).toEqual([
      [2, 0, 0],
      [2, 1, 0],
      [2, 1, 1],
    ])
    expect(summary).toEqual({ saved: 1, failed: 1 })
  } finally {
    dispose.forEach((release) => release())
    await closeFileEditor()
  }
})
