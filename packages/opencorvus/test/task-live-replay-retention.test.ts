import { recordPeerChange } from "@/bus/peer-change"
import { Database } from "@/storage/db"
import { taskEventReplay } from "@/server/routes/task-event-stream"
import { afterEach, expect, test } from "bun:test"
import { HttpTaskEventQuery } from "@/server/query-schema"
import { ProtocolStore } from "@/protocol/store"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { requireTask } from "@/engine/store"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => { await Instance.disposeAll(); await resetMemoryDatabase() })

const RETENTION_WINDOW_MS = 30_000

for (const settledType of ["task.settled", "task.stop.settled"]) {
  test(`${settledType} retires payloads while rotating the live cursor through follow-up turns`, async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: settledType })
      const otherID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Independent live Task" })
      const sessionID = requireTask(taskID).session_id!
      for (let index = 1; index <= 3; index++) dispatchDelta(taskID, index)
      dispatchDelta(otherID, 1)
      const cursor = ProtocolStore.currentTaskLiveSequence(taskID)
      const liveEpoch = ProtocolStore.currentTaskLiveEpoch(taskID)
      if (settledType === "task.stop.settled") {
        const req = await EngineProtocol.emit(
          Event.TaskStopRequested,
          {
            taskID,
            stopped_through_epoch: 1,
            stopped_through_sequence: 0,
            actor: "user",
            surface: "api",
            reason: "settled",
            summary: "Stop requested: settled",
          },
          { source: "task.cancel", sessionID, correlationID: `live-replay:${taskID}` },
        )
        await EngineProtocol.emit(
          Event.TaskStopSettled,
          { taskID, stopped_through_epoch: 1, stopped_through_sequence: 0, reason: "settled", summary: "Task stopped" },
          { source: "task.cancel", sessionID, causationID: req.id, correlationID: `live-replay:${taskID}` },
        )
      } else {
        await EngineProtocol.emit(
          Event.TaskSettled,
          {
            taskID,
            ingressID: Identifier.ascending("artifact"),
            dispositionID: Identifier.ascending("artifact"),
            summary: "Task settled",
          },
          { source: "test.settled-live-replay", sessionID },
        )
      }
      expect(ProtocolStore.currentTaskLiveSequence(taskID)).toBe(cursor)
      expect(ProtocolStore.listTaskLiveEventsAfter(taskID, cursor - 1, { liveEpoch })).toMatchObject({ expired: true })
      expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 0, { liveEpoch })).toMatchObject({
        expired: true, event: { type: "task.live_replay_expired", payload: { taskID, liveEpoch } },
      })
      const frames: unknown[] = []
      const mounted = taskEventReplay(0, cursor, async frame => { frames.push(JSON.parse(frame)) }, liveEpoch)
      dispatchDelta(taskID, 4)
      const reopened = ProtocolStore.currentTaskLiveEpoch(taskID)
      expect(reopened).toBeGreaterThan(liveEpoch)
      const fresh = ProtocolStore.listTaskLiveEventsAfter(taskID, 0)
      if (fresh.expired) throw new Error("Fresh subscription expired")
      await mounted.deliver(fresh.events[0]!)
      expect(frames).toMatchObject([{ live_epoch: reopened, live_sequence: 1 }])
      expect(ProtocolStore.listTaskLiveEventsAfter(taskID, cursor, { liveEpoch })).toMatchObject({
        expired: true, event: { type: "task.live_replay_expired" },
      })
      expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 0, { liveEpoch: reopened })).toMatchObject({
        expired: false, events: [{ taskID, liveEpoch: reopened, liveSequence: 1, payload: { delta: "delta 4" } }],
      })
      expect(ProtocolStore.listTaskLiveEventsAfter(otherID, 0, { liveEpoch: ProtocolStore.currentTaskLiveEpoch(otherID) })).toMatchObject({
        expired: false, events: [{ taskID: otherID, liveSequence: 1, payload: { delta: "delta 1" } }],
      })
    } })
  })
}

function dispatchDelta(taskID: string, index: number): void {
  ProtocolStore.dispatchEphemeral({
    type: "message.part.delta",
    aggregate: "task",
    taskID,
    sessionID: `ses_${taskID}`,
    source: "test.task-live-replay-retention",
    orderKey: `live/${String(index).padStart(4, "0")}`,
    payload: {
      sessionID: `ses_${taskID}`,
      messageID: "msg_live_replay",
      partID: `prt_${index}`,
      partType: "text",
      field: "text",
      delta: `delta ${index}`,
      value: `delta ${index}`,
    },
  })
}

test("live replay retention reports an expired resume and returns the current window to a fresh subscriber", () => {
  const taskID = "tsk_live_replay_retention"
  dispatchDelta(taskID, 1)
  dispatchDelta(taskID, 2)
  dispatchDelta(taskID, 3)
  expect(ProtocolStore.currentTaskLiveSequence(taskID)).toBe(3)
  const epoch = ProtocolStore.currentTaskLiveEpoch(taskID)
  expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 0, { liveEpoch: epoch })).toMatchObject({
    expired: false,
    events: [1, 2, 3].map((liveSequence) => ({ taskID, liveEpoch: epoch, liveSequence })),
  })

  // Age every retained delta out of the window so the retention floor rises.
  ProtocolStore.compactLiveReplay(Date.now() + RETENTION_WINDOW_MS * 2)

  // A subscriber resuming from a cursor below the floor genuinely missed
  // events; telling it to re-hydrate is the whole point of the floor.
  expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 1, { liveEpoch: epoch })).toMatchObject({ expired: true })
  expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 0, { liveEpoch: epoch })).toMatchObject({
    expired: true,
    event: {
      type: "task.live_replay_expired",
      payload: { taskID, liveEpoch: epoch, reason: "selected task live replay retention expired" },
    },
  })
  expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 0, { liveEpoch: epoch - 1 })).toMatchObject({
    expired: true,
    event: {
      type: "task.live_replay_expired",
      payload: { taskID, liveEpoch: epoch, reason: "selected task live replay epoch changed" },
    },
  })

  // A freshly selected task presents no live cursor at all. It has consumed
  // nothing, so it cannot have fallen behind: expiring it closed the stream
  // immediately on every task switch and cost a full reconnect for a
  // handshake nothing was wrong with.
  expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 0)).toEqual({ expired: false, events: [] })

  // ...and that fresh subscriber still receives what is retained from here on.
  dispatchDelta(taskID, 4)
  const fresh = ProtocolStore.listTaskLiveEventsAfter(taskID, 0)
  expect(fresh.expired).toBe(false)
  expect(fresh.expired ? [] : fresh.events.map((event) => event.liveSequence)).toEqual([4])
})

test("text replay retains the latest complete field value while live subscribers receive every fragment", async () => {
  const taskID = "tsk_text_snapshot_replay"
  const sessionID = "ses_text_snapshot_replay"
  const messageID = "msg_text_snapshot_replay"
  const delivered: string[] = []
  const stop = ProtocolStore.subscribeEvents(
    (event) => {
      const part = event.payload?.part as { text?: string } | undefined
      delivered.push(part?.text ?? String(event.payload?.delta))
    },
    { aggregate: "task", taskID },
  )
  const snapshot = (text: string) =>
    ProtocolStore.dispatchEphemeral({
      type: "message.part.updated",
      aggregate: "task",
      taskID,
      sessionID,
      source: "test.text-snapshot",
      orderKey: "message/text-snapshot",
      payload: { part: { id: "prt_text", messageID, sessionID, type: "text", text } },
    })
  const delta = (text: string, value: string) =>
    ProtocolStore.dispatchEphemeral({
      type: "message.part.delta",
      aggregate: "task",
      taskID,
      sessionID,
      source: "test.text-snapshot",
      orderKey: "message/text-snapshot",
      payload: { partID: "prt_text", messageID, sessionID, partType: "text", field: "text", delta: text, value },
    })
  try {
    snapshot("")
    delta("A", "A")
    snapshot("A")
    const cursor = ProtocolStore.currentTaskLiveSequence(taskID)
    delta("B", "AB")
    snapshot("AB")
    delta("C", "ABC")
    delta("D", "ABCD")
    const replay = ProtocolStore.listTaskLiveEventsAfter(taskID, 0)
    expect(replay).toMatchObject({
      expired: false,
      events: [
        { liveSequence: 5, payload: { part: { id: "prt_text", text: "AB" } } },
        { liveSequence: 7, payload: { delta: "D", value: "ABCD" } },
      ],
    })
    expect(ProtocolStore.listTaskLiveEventsAfter(taskID, cursor, { liveEpoch: ProtocolStore.currentTaskLiveEpoch(taskID) })).toEqual(replay)
    snapshot("Final")
    expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 0)).toMatchObject({
      expired: false,
      events: [{ liveSequence: 8, payload: { part: { id: "prt_text", text: "Final" } } }],
    })
    snapshot("短")
    expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 0)).toMatchObject({
      expired: false,
      events: [{ liveSequence: 9, payload: { part: { id: "prt_text", text: "短" } } }],
    })
    await stop.drain()
    expect(delivered).toEqual(["", "A", "A", "B", "AB", "C", "D", "Final", "短"])
  } finally {
    stop()
  }
})

test("replay keeps exact message and Part identities across Tasks, metadata, transfer and deletion", () => {
  const taskID = "tsk_replay_identities"
  const publish = (type: string, payload: Record<string, unknown>, owner = taskID) =>
    ProtocolStore.dispatchEphemeral({
      type,
      aggregate: "task",
      taskID: owner,
      sessionID: "ses_from",
      source: "test.replay-identities",
      orderKey: "message/replay-identities",
      payload,
    })
  const info = { id: "msg_same", sessionID: "ses_from", value: "before" }
  const part = { id: "prt_same", messageID: info.id, sessionID: info.sessionID, type: "text", text: "before" }
  publish("message.updated", { info })
  publish("message.part.updated", { part })
  publish("message.part.updated", { part: { ...part, id: "prt_other", text: "other Part" } })
  publish("message.part.updated", { part: { ...part, sessionID: "ses_other", text: "other Session" } })
  publish("message.part.updated", { part: { ...part, text: "other Task" } }, "tsk_replay_other")
  publish("message.updated", { info: { ...info, value: "current" } })
  publish("message.part.updated", { part: { ...part, text: "current" } })
  const replay = ProtocolStore.listTaskLiveEventsAfter(taskID, 0)
  if (replay.expired) throw Error("Fresh identity replay expired")
  expect(replay.events.map((event) => event.payload)).toEqual([
    { part: { ...part, id: "prt_other", text: "other Part" } },
    { part: { ...part, sessionID: "ses_other", text: "other Session" } },
    { info: { ...info, value: "current" } },
    { part: { ...part, text: "current" } },
  ])
  publish("message.moved", {
    sourceSessionID: "ses_from",
    info: { ...info, sessionID: "ses_to", value: "current" },
    parts: [{ ...part, sessionID: "ses_to", text: "current" }],
  })
  publish("message.removed", { sessionID: "ses_to", messageID: info.id })
  const retired = ProtocolStore.listTaskLiveEventsAfter(taskID, 0)
  if (retired.expired) throw Error("Fresh deletion replay expired")
  expect(retired.events.map((event) => event.payload)).toEqual([
    { part: { ...part, sessionID: "ses_other", text: "other Session" } },
    { sessionID: "ses_to", messageID: info.id },
  ])
  expect(ProtocolStore.listTaskLiveEventsAfter("tsk_replay_other", 0)).toMatchObject({
    expired: false,
    events: [{ payload: { part: { ...part, text: "other Task" } } }],
  })
})

test("subscription drain settles its accepted prefix while a later delivery has its own lifetime", async () => {
  const taskID = "tsk_subscription_drain"
  let releaseFirst!: () => void
  let releaseThird!: () => void
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const third = new Promise<void>((resolve) => {
    releaseThird = resolve
  })
  const completed: string[] = []
  const stop = ProtocolStore.subscribeEvents(
    async (event) => {
      const value = String(event.payload?.delta)
      if (value === "delta 1") await first
      if (value === "delta 3") await third
      completed.push(value)
    },
    { aggregate: "task", taskID },
  )
  try {
    dispatchDelta(taskID, 1)
    dispatchDelta(taskID, 2)
    const prefix = stop.drain()
    dispatchDelta(taskID, 3)
    releaseFirst()
    await prefix
    expect(completed).toEqual(["delta 1", "delta 2"])
    releaseThird()
    await stop.drain()
    expect(completed).toEqual(["delta 1", "delta 2", "delta 3"])
  } finally {
    releaseFirst()
    releaseThird()
    stop()
  }
})

test("pending Tool snapshots replay the latest input per call and retire at real admission", () => {
  const taskID = "tsk_pending_input_replay"
  const snapshot = (id: string, raw: string) => ProtocolStore.dispatchEphemeral({
    type: "message.part.updated", aggregate: "task", taskID, sessionID: "ses_input_replay",
    source: "test.input-transport", orderKey: "message/input-replay",
    payload: { part: {
      id, sessionID: "ses_input_replay", messageID: "msg_input_replay", type: "tool", tool: "echo",
      state: { status: "pending", raw },
    } },
  })
  snapshot("prt_first", '{"value":"a')
  snapshot("prt_second", '{"value":"b')
  snapshot("prt_first", '{"value":"actual latest')
  const replay = ProtocolStore.listTaskLiveEventsAfter(taskID, 0)
  expect(replay).toMatchObject({ expired: false })
  if (replay.expired) throw new Error("Fresh draft replay expired")
  expect(replay.events.map((event) => event.payload?.part)).toEqual([
    expect.objectContaining({ id: "prt_second", state: { status: "pending", raw: '{"value":"b' } }),
    expect.objectContaining({ id: "prt_first", state: { status: "pending", raw: '{"value":"actual latest' } }),
  ])
  ProtocolStore.dispatchEphemeral({
    type: "message.part.removed", aggregate: "task", taskID, sessionID: "ses_input_replay",
    source: "test.input-transport", orderKey: "message/input-replay",
    payload: { sessionID: "ses_input_replay", messageID: "msg_input_replay", partID: "prt_first", partType: "tool" },
  })
  const retired = ProtocolStore.listTaskLiveEventsAfter(taskID, 0)
  expect(retired).toMatchObject({ expired: false })
  if (retired.expired) throw new Error("Fresh draft retirement replay expired")
  expect(retired.events.map((event) => event.type)).toEqual(["message.part.updated", "message.part.removed"])
  expect(retired.events[0]!.payload?.part).toMatchObject({ id: "prt_second", state: { status: "pending" } })
})

test("positive live cursors require an epoch and a future sequence requests recovery", () => {
  const query = HttpTaskEventQuery.safeParse({ after_live: "8" })
  if (query.success) throw new Error("Expected the paired live cursor error")
  expect(query.error.issues[0]).toMatchObject({ code: "custom", path: ["after_live_epoch"] })
  expect(HttpTaskEventQuery.parse({ after_live: "0" })).toEqual({ after_live: 0 })
  const taskID = Identifier.ascending("task")
  const liveEpoch = ProtocolStore.currentTaskLiveEpoch(taskID)
  expect(HttpTaskEventQuery.parse({ after_live: "8", after_live_epoch: String(liveEpoch) }))
    .toEqual({ after_live: 8, after_live_epoch: liveEpoch })
  dispatchDelta(taskID, 1)
  expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 1)).toMatchObject({
    expired: true, event: { type: "task.live_replay_expired" },
  })
  const result = ProtocolStore.listTaskLiveEventsAfter(taskID, 8, { liveEpoch })
  expect(result).toMatchObject({ expired: true, event: { type: "task.live_replay_expired" } })
})

test("irreversible Task deletion releases both the live sequence and the retention floor", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Delete live Task" })
    const before = ProtocolStore.liveReplayStats()
    dispatchDelta(taskID, 1)
    ProtocolStore.expireTaskLiveReplayForPeer(taskID)
    expect(ProtocolStore.liveReplayStats()).toMatchObject({
      sequenceTasks: before.sequenceTasks + 1, retentionFloorTasks: before.retentionFloorTasks + 1,
    })
    await EngineProtocol.emit(Event.TaskDeleted, { taskID, summary: "Deleted" }, { source: "task.delete" })
    expect(ProtocolStore.liveReplayStats()).toMatchObject({
      sequenceTasks: before.sequenceTasks, retentionFloorTasks: before.retentionFloorTasks,
    })
  } })
}, 30_000)

test("least recently used task expires, hydrates and reopens with a newer safe epoch", () => {
  const oldest = "tsk_oldest"
  const hot = ProtocolStore.currentTaskLiveEpoch("tsk_hot")
  const stale = ProtocolStore.currentTaskLiveEpoch(oldest)
  for (let i = 0; i < 510; i++) ProtocolStore.currentTaskLiveEpoch("tsk_churn_" + i)
  expect(ProtocolStore.currentTaskLiveEpoch("tsk_hot")).toBe(hot)
  dispatchDelta("tsk_new", 1)
  expect(ProtocolStore.liveReplayStats().sequenceTasks).toBe(512)
  expect(ProtocolStore.listTaskLiveEventsAfter(oldest, 0, { liveEpoch: stale })).toMatchObject({
    expired: true, event: { type: "task.live_replay_expired" },
  })
  const liveEpoch = ProtocolStore.currentTaskLiveEpoch(oldest)
  expect(Number.isSafeInteger(liveEpoch)).toBe(true)
  expect(liveEpoch).toBeGreaterThan(stale)
  dispatchDelta(oldest, 1)
  expect(ProtocolStore.listTaskLiveEventsAfter(oldest, 0, { liveEpoch })).toMatchObject({
    expired: false, events: [{ liveSequence: 1, liveEpoch }],
  })
  ProtocolStore.expireTaskLiveReplayForPeer(oldest)
  for (const sequence of [0, 1]) {
    expect(ProtocolStore.listTaskLiveEventsAfter(oldest, sequence, { liveEpoch })).toMatchObject({
      expired: true, event: { type: "task.live_replay_expired" },
    })
  }
})

test("a disconnected peer edit invalidates an equal-sequence cursor for its own Task", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Peer edited" })
    const sessionID = requireTask(taskID).session_id!
    dispatchDelta(taskID, 1)
    const liveEpoch = ProtocolStore.currentTaskLiveEpoch(taskID)
    Database.immediateTransaction(db => recordPeerChange(db, {
      projectID: Instance.project.id, projectGeneration: Instance.projectGeneration,
    }, { lane: "assistant", sessionID }, "peer"))
    expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 1, { liveEpoch })).toMatchObject({
      expired: true, event: { type: "task.live_replay_expired" },
    })
    const hydrated = ProtocolStore.currentTaskLiveEpoch(taskID)
    expect(hydrated).toBeGreaterThan(liveEpoch)
    expect(ProtocolStore.listTaskLiveEventsAfter(taskID, 0, { liveEpoch: hydrated })).toEqual({ expired: false, events: [] })
  } })
})
