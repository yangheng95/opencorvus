import type { TaskConversationResponse } from "@opencorvus-ai/sdk"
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
  task: RuntimeTask
  taskID: string
  activityAt: number
  activity: TaskConversationResponse["activity"]
}): void {
  if (!input.taskID || input.task.id !== input.taskID) return
  const startedAt = Number(input.task.time.started)
  if (!Number.isFinite(startedAt) || startedAt <= 0) return
  const key = taskRuntimeActivityKey({ taskID: input.taskID, startedAt })
  const previous = elapsedByKey.get(key)
  const { runStartedAt, elapsedMs, observedAt, active } = input.activity
  if (previous?.runStartedAt !== undefined && previous.runStartedAt > runStartedAt) return
  const running = active && input.task.status === "running"
  const latest = Math.max(observedAt, input.activityAt)
  const measured = elapsedMs + (running ? latest - observedAt : 0)
  const sameRun = previous?.runStartedAt === runStartedAt
  const anchor = Math.max(latest, sameRun ? previous.observedAt ?? 0 : 0)
  elapsedByKey.set(key, {
    key, startedAt, runStartedAt,
    elapsedMs: Math.max(measured, sameRun ? previous.elapsedMs : 0),
    observedAt: anchor,
    segmentAnchorAt: running ? anchor : undefined,
  })
  setActivityRevision(revision => revision + 1)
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
