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

  let elapsedMs = 0
  let inActiveRun = false
  let segmentAnchorAt: number | undefined
  let observedAt: number | undefined

  for (const { event, ts } of ordered) {
    observedAt = observedAt === undefined ? ts : Math.max(observedAt, ts)
    const status = selectedTaskSseActivityStatus(event)
    if (status === "running") {
      if (inActiveRun && segmentAnchorAt !== undefined) {
        elapsedMs += Math.max(0, ts - segmentAnchorAt)
        segmentAnchorAt = Math.max(segmentAnchorAt, ts)
      } else {
        inActiveRun = true
        segmentAnchorAt = ts
      }
      continue
    }
    if (status === "inactive") {
      if (inActiveRun && segmentAnchorAt !== undefined) {
        elapsedMs += Math.max(0, ts - segmentAnchorAt)
      }
      inActiveRun = false
      segmentAnchorAt = undefined
      continue
    }
    if (inActiveRun && segmentAnchorAt !== undefined) {
      elapsedMs += Math.max(0, ts - segmentAnchorAt)
      segmentAnchorAt = Math.max(segmentAnchorAt, ts)
    }
  }

  return { elapsedMs, observedAt, active: inActiveRun }
}

function recordSelectedTaskSseActivity(input: {
  activityAt: number
  active: boolean
  key: string
  startedAt: number
  runStartedAt?: number
}): void {
  if (!input.key) return
  const previous = elapsedByKey.get(input.key) ?? { key: input.key, elapsedMs: 0 }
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
  const fromEvents =
    input.events && input.events.length > 0
      ? accumulateTaskActiveElapsedFromEvents({ taskID, events: input.events })
      : undefined
  const hydratedDuration =
    fromEvents && fromEvents.elapsedMs > 0
      ? fromEvents.elapsedMs
      : input.settledDurationMs !== undefined && Number.isFinite(input.settledDurationMs) && input.settledDurationMs > 0
        ? input.settledDurationMs
        : 0
  const observedAt = Math.max(fromEvents?.observedAt ?? 0, input.activityAt > 0 ? input.activityAt : 0) || undefined
  const previous = elapsedByKey.get(key)
  if (!input.active) {
    if (hydratedDuration > 0 && (!previous || hydratedDuration > previous.elapsedMs || previous.elapsedMs === 0)) {
      elapsedByKey.set(key, {
        key,
        elapsedMs: Math.max(0, hydratedDuration),
        startedAt,
        observedAt,
        segmentAnchorAt: undefined,
        runStartedAt: input.runStartedAt,
      })
      setActivityRevision((revision) => revision + 1)
    }
    return
  }
  if (fromEvents && fromEvents.elapsedMs > 0 && (!previous || fromEvents.elapsedMs > previous.elapsedMs)) {
    elapsedByKey.set(key, {
      key,
      elapsedMs: fromEvents.elapsedMs,
      startedAt,
      observedAt,
      segmentAnchorAt: observedAt,
      runStartedAt: input.runStartedAt,
    })
    setActivityRevision((revision) => revision + 1)
    return
  }
  if (!Number.isFinite(input.activityAt) || input.activityAt <= 0) return
  recordSelectedTaskSseActivity({
    key,
    active: true,
    startedAt,
    runStartedAt: input.runStartedAt,
    activityAt: input.activityAt,
  })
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
