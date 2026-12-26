import crypto from "node:crypto"
import { taskPeerCursor } from "@/bus/peer-change"
import { Database } from "@/storage/db"
import { appendConversationLiveEvent } from "./conversation-live-buffer"

const TASK_LIVE_REPLAY_MAX_EVENTS = 4096
const TASK_LIVE_REPLAY_MAX_AGE_MS = 30_000
const TASK_LIVE_REPLAY_SWEEP_MS = 10_000
const TASK_LIVE_REPLAY_MAX_TASKS = 512
const TASK_LIVE_REPLAY_MAX_BYTES = 8 * 1024 * 1024
const TASK_LIVE_REPLAY_TOTAL_BYTES = 64 * 1024 * 1024
const TASK_LIVE_REPLAY_RETIRE_EVENT_TYPES = new Set(["task.settled", "task.stop.settled", "task.deleted"])

type LiveEvent = Parameters<typeof appendConversationLiveEvent>[1] & {
  liveSequence?: number
  liveEpoch?: number
  time: { emitted: number }
}

export function createTaskLiveReplay<EventView extends LiveEvent>(
  expired: (taskID: string, reason: string, epoch?: number) => EventView,
) {
  type TaskLiveReplayResult = { expired: false; events: EventView[] } | { expired: true; event: EventView }
  type TaskLiveReplayIncarnation = {
    epoch: number
    sequence: number
    floor: number
    events: EventView[]
    bytes: number
    retired: boolean
    connection: number
    peerChanged: () => boolean
  }
  const taskLiveReplayIncarnations = new Map<string, TaskLiveReplayIncarnation>()
  let nextTaskLiveEpoch = Math.max(1, Date.now() * 1000 + crypto.randomInt(0, 1000))
  let taskLiveReplaySweepStarted = false

  function residentReplay(taskID: string, validatePeer = true) {
    const state = taskLiveReplayIncarnations.get(taskID)
    if (!state) return
    if (state.connection !== Database.physicalConnectionEpoch() || (validatePeer && state.peerChanged())) {
      taskLiveReplayIncarnations.delete(taskID)
      return
    }
    taskLiveReplayIncarnations.delete(taskID)
    taskLiveReplayIncarnations.set(taskID, state)
    return state
  }

  function allocateReplay(taskID: string) {
    if (!Number.isSafeInteger(nextTaskLiveEpoch + 1)) throw new RangeError("Task live epoch exhausted")
    const state: TaskLiveReplayIncarnation = {
      epoch: ++nextTaskLiveEpoch, sequence: 0, floor: 0, events: [], bytes: 0, retired: false,
      connection: Database.physicalConnectionEpoch(), peerChanged: taskPeerCursor(taskID),
    }
    const entries = taskLiveReplayIncarnations
    entries.delete(taskID)
    if (entries.size >= TASK_LIVE_REPLAY_MAX_TASKS) {
      const retired = entries.entries().find(([, value]) => value.retired)
      entries.delete(retired?.[0] ?? entries.keys().next().value!)
    }
    entries.set(taskID, state)
    return state
  }

  function replayBytes(event: EventView) {
    return Buffer.byteLength(JSON.stringify(event))
  }

  function trimTaskLiveReplay(replay: TaskLiveReplayIncarnation, now: number) {
    const { events } = replay
    const minTime = now - TASK_LIVE_REPLAY_MAX_AGE_MS
    while (events.length && (events.length > TASK_LIVE_REPLAY_MAX_EVENTS ||
      replay.bytes > TASK_LIVE_REPLAY_MAX_BYTES || events[0]!.time.emitted < minTime)) {
      const expired = events.shift()!
      replay.bytes -= replayBytes(expired)
      replay.floor = Math.max(replay.floor, expired.liveSequence ?? 0)
    }
  }

  function compactTaskLiveReplay(now: number) {
    for (const state of taskLiveReplayIncarnations.values()) trimTaskLiveReplay(state, now)
  }

  function retireTaskLiveReplay(taskID: string) {
    const state = taskLiveReplayIncarnations.get(taskID)
    if (!state) return
    state.floor = state.sequence
    state.events = []
    state.bytes = 0
    state.retired = true
  }

  function enforceGlobalReplayBudget() {
    let bytes = 0
    for (const state of taskLiveReplayIncarnations.values()) bytes += state.bytes
    if (bytes <= TASK_LIVE_REPLAY_TOTAL_BYTES) return
    for (const [taskID, state] of taskLiveReplayIncarnations) {
      bytes -= state.bytes
      taskLiveReplayIncarnations.delete(taskID)
      if (bytes <= TASK_LIVE_REPLAY_TOTAL_BYTES) break
    }
  }

  function ensureTaskLiveReplaySweep() {
    if (taskLiveReplaySweepStarted) return
    taskLiveReplaySweepStarted = true
    const timer = setInterval(() => compactTaskLiveReplay(Date.now()), TASK_LIVE_REPLAY_SWEEP_MS)
    const unrefTimer = timer as { unref?: () => void }
    unrefTimer.unref?.()
  }

  function taskLiveReplayExpiredEvent(taskID: string, reason: string) {
    return expired(taskID, reason, taskLiveReplayIncarnations.get(taskID)?.epoch)
  }

  function onCommitted(taskID: string, type: string) {
    if (!TASK_LIVE_REPLAY_RETIRE_EVENT_TYPES.has(type)) return
    if (type === "task.deleted") forgetDeletedTaskLiveReplay(taskID)
    else retireTaskLiveReplay(taskID)
  }

  function append(taskID: string, event: EventView) {
    const resident = residentReplay(taskID, false)
    const replay = !resident || resident.retired ? allocateReplay(taskID) : resident
    event.liveSequence = ++replay.sequence
    event.liveEpoch = replay.epoch
    ensureTaskLiveReplaySweep()
    replay.bytes += replayBytes(event)
    appendConversationLiveEvent(replay.events, event, (previous) => {
      replay.bytes -= replayBytes(previous)
    })
    trimTaskLiveReplay(replay, event.time.emitted)
    enforceGlobalReplayBudget()
  }

  function currentTaskLiveEpoch(taskID: string) {
    return (residentReplay(taskID) ?? allocateReplay(taskID)).epoch
  }

  function currentTaskLiveSequence(taskID: string) {
    return residentReplay(taskID, false)?.sequence ?? 0
  }

  function forgetDeletedTaskLiveReplay(taskID: string) {
    taskLiveReplayIncarnations.delete(taskID)
  }

  function expireTaskLiveReplayForPeer(taskID: string) {
    allocateReplay(taskID)
    return taskLiveReplayExpiredEvent(taskID, "selected task conversation changed in another runtime")
  }

  function listTaskLiveEventsAfter(
    taskID: string,
    liveSequence: number,
    opts?: { liveEpoch?: number },
  ): TaskLiveReplayResult {
    const state = residentReplay(taskID)
    if (state) trimTaskLiveReplay(state, Date.now())
    if (liveSequence === 0 && opts?.liveEpoch === undefined) {
      return { expired: false, events: state?.events.slice() ?? [] }
    }
    if (!state || opts?.liveEpoch !== state.epoch || !Number.isSafeInteger(liveSequence)) {
      return { expired: true, event: taskLiveReplayExpiredEvent(taskID, "selected task live replay epoch changed") }
    }
    if (liveSequence > state.sequence) {
      return { expired: true, event: taskLiveReplayExpiredEvent(taskID, "selected task live replay cursor is ahead") }
    }
    if (liveSequence < state.floor) {
      return { expired: true, event: taskLiveReplayExpiredEvent(taskID, "selected task live replay retention expired") }
    }
    return { expired: false, events: state.events.filter(event => event.liveSequence! > liveSequence) }
  }

  function compactLiveReplay(now = Date.now()) {
    compactTaskLiveReplay(now)
  }

  function liveReplayStats() {
    let events = 0, tasks = 0
    for (const replay of taskLiveReplayIncarnations.values()) {
      events += replay.events.length
      if (replay.events.length) tasks++
    }
    return {
      tasks, events,
      sequenceTasks: taskLiveReplayIncarnations.size,
      retentionFloorTasks: taskLiveReplayIncarnations.size,
    }
  }

  return {
    onCommitted, append, liveReplayStats,
    currentTaskLiveEpoch, currentTaskLiveSequence, forgetDeletedTaskLiveReplay,
    expireTaskLiveReplayForPeer, listTaskLiveEventsAfter, compactLiveReplay,
  }
}
