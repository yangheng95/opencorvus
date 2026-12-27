import { eventProperties, eventTaskID, type ConversationEvent } from "./tree/event-identity"
export { eventTaskID } from "./tree/event-identity"

import { captureApiAuthority, onAuthChange } from "./api-state"
import { createSignal } from "solid-js"
import {
  advanceSseActiveElapsed,
  pauseSseActiveElapsed,
  type SseActiveElapsedState,
} from "../utils/sse-active-elapsed"

type RuntimeTask = { id: string; time: { started?: number }; status?: string }

const [activityRevision, setActivityRevision] = createSignal(0)
const elapsedByKey = new Map<string, SseActiveElapsedState>()

export function taskRuntimeActivityKey(input: { taskID: string; startedAt: number }): string {
  const taskID = input.taskID.trim()
  if (!taskID) return ""
  if (!Number.isFinite(input.startedAt) || input.startedAt <= 0) {
    throw new Error(`task ${taskID} runtime activity requires a positive task.time.started timestamp`)
  }
  return `${captureApiAuthority().revision}:${taskID}:${input.startedAt}`
}

function selectedTaskSseActivityAt(event: ConversationEvent): number {
  const type = String(event?.type || "")
  const emittedAt = Number(event?.emittedAt || event?.emitted_at || event?.timestamp || 0)
  if (Number.isFinite(emittedAt) && emittedAt > 0) return emittedAt
  throw new Error(`selected-task SSE event ${type || "<unknown>"} missing positive emittedAt/timestamp`)
}

function selectedTaskSseActivityStatus(event: ConversationEvent): "" | "running" | "inactive" {
  const properties = eventProperties(event)
  const status = properties.status
  if (status === "running" || status === "inactive") return status
  const type = String(event?.type || "")
  if (type === "task.created" || type === "task.message") return "running"
  if (type === "agent.execution.lifecycle") {
    const lifecycleType = typeof status === "object" && status ? String(status.type || "") : ""
    if (lifecycleType === "streaming" || lifecycleType === "retry") return "running"
  }
  if (type === "task.settled" || type === "task.stop.settled") return "inactive"
  return ""
}

export function accumulateTaskActiveElapsedFromEvents(input: {
  taskID: string
  events: readonly ConversationEvent[]
  runStartedAt?: number
}): { elapsedMs: number; observedAt?: number; active: boolean } {
  const taskID = String(input.taskID || "").trim()
  if (!taskID || input.events.length === 0) return { elapsedMs: 0, active: false }
  const ordered = input.events
    .map((event, index) => {
      const owner = eventTaskID(event)
      if (owner && owner !== taskID) return null
      const ts = Number(event?.emittedAt || event?.emitted_at || event?.timestamp || 0)
      if (!Number.isFinite(ts) || ts <= 0) return null
      return { event, ts, index }
    })
    .filter((entry): entry is { event: ConversationEvent; ts: number; index: number } => entry !== null)
    .sort((left, right) => (left.ts !== right.ts ? left.ts - right.ts : left.index - right.index))

  const boundary = input.runStartedAt ?? 0
  let elapsedMs = 0
  let segmentAnchorAt: number | undefined
  let observedAt: number | undefined
  for (const { event, ts } of ordered) {
    const status = selectedTaskSseActivityStatus(event)
    if (ts >= boundary) {
      observedAt = ts
      if (segmentAnchorAt !== undefined) elapsedMs += ts - Math.max(boundary, segmentAnchorAt)
    }
    // Pre-boundary transitions establish whether a segment crosses the boundary.
    if (status === "inactive") segmentAnchorAt = undefined
    else if (status === "running" || segmentAnchorAt !== undefined) segmentAnchorAt = ts
  }
  return { elapsedMs, observedAt, active: segmentAnchorAt !== undefined }
}

function recordSelectedTaskSseActivity(input: {
  activityAt: number
  active: boolean
  key: string
  startedAt: number
  runStartedAt?: number
}): void {
  if (!input.key) return
  // An unseen key is a fresh run. Only an existing key without an anchor is a resume.
  const previous = elapsedByKey.get(input.key) ?? { key: "", elapsedMs: 0 }
  const next = advanceSseActiveElapsed(previous, input)
  elapsedByKey.set(input.key, next)
  if (
    next.elapsedMs !== previous.elapsedMs ||
    next.observedAt !== previous.observedAt ||
    next.segmentAnchorAt !== previous.segmentAnchorAt
  ) {
    setActivityRevision((revision) => revision + 1)
  }
}

export function recordSelectedTaskSseEventActivity(input: {
  active?: boolean
  event: ConversationEvent
  task: RuntimeTask
  taskID: string
  runStartedAt?: number
}): void {
  const taskID = String(input.taskID || "")
  if (!taskID || String(input.task?.id || "") !== taskID) return
  const owner = eventTaskID(input.event)
  if (owner && owner !== taskID) return
  const startedAt = Number(input.task?.time?.started)
  const status = selectedTaskSseActivityStatus(input.event)
  const hasStarted = Number.isFinite(startedAt) && startedAt > 0
  if (!hasStarted && status !== "running" && input.active !== true && input.task.status !== "running") return
  const key = taskRuntimeActivityKey({ taskID, startedAt })
  const previous = elapsedByKey.get(key)
  const activityAt = selectedTaskSseActivityAt(input.event)
  if (previous?.runStartedAt !== undefined) {
    if (activityAt < previous.runStartedAt) return
    if (input.runStartedAt !== undefined && input.runStartedAt < previous.runStartedAt) return
  }
  if (status === "inactive") {
    if (previous?.segmentAnchorAt !== undefined) {
      recordSelectedTaskSseActivity({
        key,
        active: true,
        startedAt,
        runStartedAt: input.runStartedAt,
        activityAt,
      })
    }
    pauseSelectedTaskSseActivity(key)
    return
  }
  const active =
    input.active ?? (status === "running" || input.task.status === "running" || previous?.segmentAnchorAt !== undefined)
  recordSelectedTaskSseActivity({
    key,
    active,
    startedAt,
    runStartedAt: input.runStartedAt,
    activityAt,
  })
}

export function recordSelectedTaskSseSnapshot(input: {
  active: boolean
  activityAt: number
  task: RuntimeTask
  taskID: string
  events?: readonly ConversationEvent[]
  runStartedAt?: number
  settledDurationMs?: number
}): void {
  const taskID = String(input.taskID || "")
  if (!taskID || String(input.task?.id || "") !== taskID) return
  const startedAt = Number(input.task?.time?.started)
  if (!Number.isFinite(startedAt) || startedAt <= 0) return
  const key = taskRuntimeActivityKey({ taskID, startedAt })
  const stored = elapsedByKey.get(key)
  if (stored?.runStartedAt !== undefined && input.runStartedAt !== undefined && input.runStartedAt < stored.runStartedAt) return

  // A truncated tail may lack a root user. Retain a known boundary, never an unscoped duration.
  const runStartedAt = input.runStartedAt ?? stored?.runStartedAt
  const previous = stored?.runStartedAt === runStartedAt ? stored : undefined
  const fromEvents = accumulateTaskActiveElapsedFromEvents({ taskID, events: input.events ?? [], runStartedAt })
  const transcriptMs = input.runStartedAt === runStartedAt && Number.isFinite(input.settledDurationMs)
    ? input.settledDurationMs ?? 0 : 0
  const activityAt = Number.isFinite(input.activityAt) ? input.activityAt : 0
  const observedAt = Math.max(fromEvents.observedAt ?? 0, activityAt, runStartedAt ?? 0) || undefined
  if (input.active && !fromEvents.elapsedMs && observedAt) {
    const next = advanceSseActiveElapsed(previous ?? { key, elapsedMs: 0 }, {
      key, startedAt, runStartedAt, active: true, activityAt: observedAt,
    })
    elapsedByKey.set(key, next)
  } else {
    const latest = Math.max(observedAt ?? 0, previous?.observedAt ?? 0) || undefined
    elapsedByKey.set(key, {
      key, startedAt, runStartedAt,
      elapsedMs: Math.max(previous?.elapsedMs ?? 0, fromEvents.elapsedMs || transcriptMs),
      observedAt: latest,
      segmentAnchorAt: input.active ? latest : undefined,
    })
  }
  setActivityRevision((revision) => revision + 1)
}

export function pauseSelectedTaskSseActivity(key: string): void {
  if (!key) return
  const previous = elapsedByKey.get(key)
  if (!previous) return
  const next = pauseSseActiveElapsed(previous, key)
  elapsedByKey.set(key, next)
  if (next.segmentAnchorAt !== previous.segmentAnchorAt) {
    setActivityRevision((revision) => revision + 1)
  }
}

export function selectedTaskSseActiveElapsedMs(key: string): number {
  activityRevision()
  if (!key) return 0
  return elapsedByKey.get(key)?.elapsedMs ?? 0
}

onAuthChange(() => {
  elapsedByKey.clear()
  setActivityRevision((revision) => revision + 1)
})
