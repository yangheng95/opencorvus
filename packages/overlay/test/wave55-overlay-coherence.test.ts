import { taskBoard } from "./fixtures/board"
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test"
import { configure, renewApiAuthority } from "../src/services/api"
import { commitSelectedLiveCursor, selectedLiveReplayQuery } from "../src/services/selected-stream-cursor"
import { loadConversation, mergeLatestConversationTail } from "../src/services/conversation"
import { handleTaskListNotification, routeSSEEvent } from "../src/services/events"
import { HOST_CAPABILITIES, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { teardownApp } from "../src/services/init"
import { createMenuLifetime } from "../src/services/native-menu-surface-contract"
import { recoverSelectedTaskConversation } from "../src/services/selected-task-recovery"
import { eventProperties } from "../src/services/tree/event-identity"
import { resetWriter } from "../src/services/tree-writer"
import {
  listenCompletedConversationTools,
  publishSubagentConversationUpdate,
} from "../src/services/subagent-conversation"
import { selectedTaskSseActiveElapsedMs, taskRuntimeActivityKey } from "../src/services/task-runtime-activity"
import {
  boardStore,
  clearTasksForMissingDirectory,
  loadTasks,
  loadBoard,
  scheduleTaskList,
  setBoardStore,
} from "../src/store/board"
import { resetConversationAgentView } from "../src/store/conversation-agents"
import { isImeKeyboardEvent } from "../src/utils/keyboard"
import { displayToolDetail } from "../src/utils/tool"
import { testMessageOrderKey, testPartOrderKey, testSessionOrderKey, testTaskOrderKey } from "./fixtures/timeline-order"

const directory = "D:/wave55/project"
const taskID = "tsk_wave55"
const sessionID = "ses_wave55"
const source = { kind: "task", id: taskID, directory } as const
const task = {
  id: taskID,
  sessionID,
  directory,
  title: "Replay",
  status: "running" as const,
  orderKey: testTaskOrderKey(taskID, 100),
  time: { created: 100, started: 100, updated: 200 },
}
const board = { ...taskBoard(taskID, task), snapshotVersion: "current" }
const page = (cursor: number) => ({
  events: [{ type: "agent.updated", task_id: taskID, sequence: cursor, emittedAt: cursor * 10 }],
  eventReplay: { cursor, latestSequence: 504, complete: cursor === 504, limit: 500, sinceTimestamp: null },
})
const snapshot = () => ({
  ...page(500),
  activity: { active: true, runStartedAt: 100, observedAt: 5040, elapsedMs: 4940 },
  lastSequence: 504, lastLiveSequence: 0, liveEpoch: 1,
  board,
  transcript: [],
  turnArtifacts: [],
  view: { sessions: [], messages: [] },
  agentView: { sessions: [], messages: [], topLevelExecutionIDs: [] },
  history: {
    oldestTimestamp: 1000,
    oldestOrderKey: testMessageOrderKey("msg_first", 1000),
    oldestMessageID: "msg_first",
    hasMore: true,
    limit: 8,
  },
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function transport(read: (request: TransportRequest) => unknown) {
  __setHostTransportForTest({
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      return { ok: true, status: 200, headers: {}, body: (await read(request)) as T }
    },
    openStream() {
      throw new Error("unexpected stream")
    },
    async native() {
      throw new Error("unexpected native command")
    },
  })
}

// The store defers revision publication to a frame even without a renderer.
const originalFrame = globalThis.requestAnimationFrame
const originalCancel = globalThis.cancelAnimationFrame
beforeAll(() => {
  globalThis.requestAnimationFrame = (callback) => Number(setTimeout(() => callback(performance.now()), 0))
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
})
afterAll(() => {
  globalThis.requestAnimationFrame = originalFrame
  globalThis.cancelAnimationFrame = originalCancel
})

beforeEach(() => {
  renewApiAuthority()
  configure({ directory })
  setBoardStore({ selectedSource: source, taskSwitching: false, taskSequence: 0 })
})
afterEach(() => {
  teardownApp()
  resetWriter()
  resetConversationAgentView()
  clearTasksForMissingDirectory()
  setBoardStore({ selectedSource: null, board: null, taskSequence: 0, snapshotVersion: "" })
  __setHostTransportForTest(undefined)
  configure({ directory: "" })
})

test("each committed replay page publishes its consumed cursor before the next bounded read", async () => {
  const cursors: unknown[] = []
  const parent = new AbortController()
  const released: string[] = []
  const detach = parent.signal.removeEventListener.bind(parent.signal)
  parent.signal.removeEventListener = (type, listener, options) => {
    released.push(type)
    detach(type, listener, options)
  }
  transport(({ path, query }) => {
    if (path.endsWith("/conversation")) return snapshot()
    cursors.push([query.after, query.until, boardStore.taskSequence])
    return page(Number(query.after) + 2)
  })
  expect(await loadConversation(source, { directory, signal: parent.signal })).toBe(504)
  expect(selectedLiveReplayQuery()).toEqual({ after_live: "0", after_live_epoch: "1" })
  await mergeLatestConversationTail(taskID, { directory, signal: parent.signal })
  const reads = [
    ["500", "504", 500],
    ["502", "504", 502],
  ]
  expect(cursors).toEqual([...reads, ...reads])
  expect([boardStore.taskSequence, ...released]).toEqual([504, "abort", "abort"])
})

test("a failed continuation leaves the committed initial page available to stream recovery", async () => {
  transport(({ path }) => {
    if (path.endsWith("/conversation")) return snapshot()
    throw new Error("continuation interrupted")
  })
  commitSelectedLiveCursor({ sequence: 91, epoch: 4 })
  await expect(loadConversation(source, { directory })).rejects.toThrow("continuation interrupted")
  expect(selectedLiveReplayQuery()).toEqual({ after_live: "91", after_live_epoch: "4" })
  await expect(mergeLatestConversationTail(taskID, { directory })).rejects.toThrow("continuation interrupted")
  expect(selectedLiveReplayQuery()).toEqual({ after_live: "91", after_live_epoch: "4" })
  const restarts: number[] = []
  await recoverSelectedTaskConversation("selected task sequence gap", taskID, (_, after) => {
    restarts.push(after)
  })
  expect([boardStore.taskSequence, ...restarts]).toEqual([500, 500])
})

test("a superseding selection of the same task retires its older continuation", async () => {
  const started = deferred<void>()
  const pending = deferred<ReturnType<typeof page>>()
  transport(({ path }) => {
    if (path.endsWith("/conversation")) return snapshot()
    started.resolve()
    return pending.promise
  })
  const previous = loadConversation(source, { directory })
  await started.promise
  setBoardStore("selectEpoch", (value) => value + 1)
  setBoardStore("taskSequence", 800)
  pending.resolve(page(504))
  await expect(previous).rejects.toMatchObject({ name: "AbortError" })
  expect(boardStore.taskSequence).toBe(800)
})

test("a filtered empty page keeps the final consumed sequence below the snapshot ceiling", async () => {
  transport(({ path }) =>
    path.endsWith("/conversation")
      ? snapshot()
      : {
          events: [],
          eventReplay: { ...page(500).eventReplay, complete: true },
        },
  )
  expect(await loadConversation(source, { directory })).toBe(500)
  expect(boardStore.taskSequence).toBe(500)
})

test("workspace retirement settles the old reader and its fresh waiter with the cleared projection", async () => {
  const pending = deferred<unknown>()
  transport(() => pending.promise)
  const initial = loadTasks()
  const fresh = loadTasks({ requireFresh: true })
  clearTasksForMissingDirectory()
  pending.resolve({ tasks: [{ task }] })
  await Promise.all([initial, fresh])
  expect({ rows: boardStore.tasks, loaded: boardStore.tasksLoaded, error: boardStore.tasksError }).toEqual({
    rows: [],
    loaded: false,
    error: "",
  })
})

test("task-list notifications behind a read converge on one fresh page even under a continuous burst", async () => {
  const older = deferred<unknown>()
  const started = deferred<void>()
  const reads: string[] = []
  transport(({ path }) => {
    reads.push(path)
    if (reads.length === 1) return older.promise
    started.resolve()
    return { tasks: [{ task: { ...task, id: "fresh" } }] }
  })
  const first = loadTasks()
  const burst = () => handleTaskListNotification({ taskID: "other", sequence: 1, type: "task.updated" }, recovery)
  burst()
  const timer = setInterval(burst, 100)
  try {
    await Bun.sleep(2200)
    older.resolve({ tasks: [{ task }] })
    await first
    await started.promise
    await loadTasks()
    expect([reads, boardStore.tasks[0].task.id]).toEqual([["global/tasks", "global/tasks"], "fresh"])
  } finally {
    clearInterval(timer)
  }
})

test("malformed task lists and invalid single-row identities retain the last accepted page", async () => {
  let payload: unknown = { tasks: [{ task }] }
  transport(() => payload)
  await loadTasks()
  for (const [input, message] of [
    [{ tasks: null }, "tasks must be an array"],
    [{ tasks: [{ task: { ...task, id: " " } }] }, "missing task.id"],
  ] as const) {
    payload = input
    await expect(loadTasks()).rejects.toThrow(message)
    expect(boardStore.tasksError).toContain(message)
    expect(boardStore.tasks.map((row) => row.task.id)).toEqual([taskID])
  }
})

const recovery = {
  async recoverConversation() {
    return boardStore.taskSequence
  },
  async recoverAfterRewindClear() {
    return boardStore.taskSequence
  },
}

test("gaps and retired occurrences preserve elapsed time while retired rows consume their sequence", async () => {
  transport(() => ({ ...snapshot(), ...page(504) }))
  await loadConversation(source, { directory })
  const key = taskRuntimeActivityKey({ taskID, startedAt: 100 })
  const status = (id: string, start: number, emittedAt: number, sequence: number, type: string) =>
    routeSSEEvent(
      {
        type: "agent.execution.lifecycle",
        task_id: taskID,
        session_id: sessionID,
        sequence,
        emittedAt,
        orderKey: testSessionOrderKey(id, start),
        payload: {
          inputMessageID: id,
          status: { type, reason: "completed" },
          channel: "mission",
          agentID: "mission",
          resolvedRole: "mission",
        },
      },
      recovery,
    )
  status("msg_a", 6000, 6010, 505, "streaming")
  status("msg_b", 7000, 7010, 506, "streaming")
  status("msg_b", 7000, 9010, 508, "terminal")
  expect([boardStore.taskSequence, selectedTaskSseActiveElapsedMs(key)]).toEqual([506, 6910])
  status("msg_a", 6000, 8010, 507, "terminal")
  expect([boardStore.taskSequence, selectedTaskSseActiveElapsedMs(key)]).toEqual([507, 6910])
})

test("aggregate identities reach projections and conflicting identities have explicit errors", () => {
  expect(eventProperties({ task_id: taskID, session_id: sessionID, payload: { field: "text" } })).toEqual({
    taskID,
    sessionID,
    field: "text",
  })
  expect(() => eventProperties({ session_id: sessionID, properties: { sessionID: "other" } })).toThrow(
    "session identity conflict",
  )
})

test("live and snapshot tool completions share a receipt for each source, session, message and part", () => {
  const messageID = "msg_owner"
  const part = {
    id: "prt_browser",
    sessionID,
    messageID,
    type: "tool",
    tool: "browser_session",
    callID: "call",
    orderKey: testPartOrderKey("prt_browser", 100),
    state: { status: "completed", input: {}, output: "", title: "", metadata: {}, time: { start: 100, end: 110 } },
  } as const
  const event = { type: "message.part.updated", session_id: sessionID, task_id: taskID, payload: { part } }
  const publish = () => publishSubagentConversationUpdate({ kind: "live", event, source })
  const transcript = [{ info: { id: messageID, sessionID }, parts: [part] }]
  let count = 0
  const listen = () =>
    listenCompletedConversationTools(sessionID, [part.tool], () => {
      count++
    })
  const stop = listen()
  publish()
  publish()
  publishSubagentConversationUpdate({ kind: "snapshot", source: { ...source, id: "other" }, transcript: [] })
  publishSubagentConversationUpdate({ kind: "snapshot", source, transcript })
  stop()
  expect(count).toBe(1)
  const again = listen()
  publish()
  again()
  expect(count).toBe(2)
})

test("tool captions select only non-empty strings", () => {
  expect(
    [
      displayToolDetail("grep", { pattern: { value: 3 } }, {}),
      displayToolDetail("glob", { pattern: true }, {}),
      displayToolDetail("agent", { description: 26 }, {}),
      displayToolDetail("grep", null, null),
    ].map((detail) => typeof detail),
  ).toEqual(["string", "string", "string", "string"])
  expect(displayToolDetail("grep", { pattern: { value: 3 }, query: "needle" }, {})).toBe("needle")
  expect(displayToolDetail("glob", { pattern: true, glob: "*.txt" }, {})).toBe("*.txt")
  expect(displayToolDetail("spawn_agent", { description: 26, prompt: "inspect" }, {})).toBe("inspect")
})

test("keyboard intent respects composition and WebKit process keys", () => {
  expect(
    [
      [true, 13],
      [false, 229],
      [false, 27],
    ].map(([isComposing, keyCode]) =>
      isImeKeyboardEvent({ isComposing: Boolean(isComposing), keyCode: Number(keyCode) }),
    ),
  ).toEqual([true, true, false])
})

test("native registration retirement releases successful and late listeners and settles pending work", async () => {
  const owner = createMenuLifetime()
  const released: string[] = []
  const late = deferred<() => void>()
  await owner.register(Promise.resolve(() => released.push("installed")))
  const registration = owner.register(late.promise)
  const ready = owner.wait(new Promise<void>(() => {}))
  owner.dispose()
  late.resolve(() => released.push("late"))
  await expect(registration).rejects.toMatchObject({ name: "AbortError" })
  await expect(ready).rejects.toMatchObject({ name: "AbortError" })
  expect(released).toEqual(["installed", "late"])
})

test("final teardown aborts board and continuation readers and retires timer ownership", async () => {
  const active = deferred<void>()
  const signals: AbortSignal[] = []
  transport(({ path, signal }) => {
    if (path.endsWith("/conversation")) return snapshot()
    signals.push(signal)
    if (signals.length === 2) active.resolve()
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
  })
  const replay = loadConversation(source, { directory })
  const refresh = loadBoard()
  await active.promise
  scheduleTaskList(10)
  teardownApp()
  await expect(replay).rejects.toMatchObject({ name: "AbortError" })
  await refresh
  await Bun.sleep(30)
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true])
  expect(boardStore.loading).toBe(false)
})

test("initial and tail hydration reject a different project, Task or root Session before projection", async () => {
  setBoardStore("board", board)
  for (const [patch, reason] of [
    [{ directory: "D:/wave55/other" }, "directory mismatch"],
    [{ id: "tsk_other" }, "identity mismatch"],
    [{ sessionID: "ses_other" }, "root session mismatch"],
  ] as const) {
    transport(() => ({ ...snapshot(), board: { ...board, task: { ...task, ...patch } } }))
    await expect(loadConversation(source, { directory })).rejects.toThrow(reason)
    await expect(mergeLatestConversationTail(taskID, { directory })).rejects.toThrow(reason)
    expect(boardStore.board?.task).toMatchObject({ id: taskID, directory, sessionID })
  }
})

test("snapshot watermarks cover old completed tools beyond the live receipt window", () => {
  const part = {
    id: "prt_done", sessionID, messageID: "msg_done", type: "tool", tool: "browser_session",
    callID: "call", orderKey: testPartOrderKey("prt_done", 100),
    state: { status: "completed", input: {}, output: "", title: "", metadata: {}, time: { start: 100, end: 110 } },
  } as const
  let count = 0
  const stop = listenCompletedConversationTools(sessionID, [part.tool], () => { count++ })
  try {
    publishSubagentConversationUpdate({ kind: "snapshot", source, watermark: { epoch: 1, sequence: 100 },
      transcript: [{ info: { id: part.messageID, sessionID }, parts: [part] }] })
    for (let i = 101; i <= 200; i++) {
      publishSubagentConversationUpdate({ kind: "live", source, event: {
        type: "message.part.updated", session_id: sessionID, task_id: taskID, live_epoch: 1, live_sequence: i,
        payload: { part: { ...part, id: "prt_" + i } },
      } })
    }
    publishSubagentConversationUpdate({ kind: "live", source, event: {
      type: "message.part.updated", session_id: sessionID, task_id: taskID,
      live_epoch: 1, live_sequence: 100, payload: { part },
    } })
    expect(count).toBe(101)
  } finally { stop() }
})
