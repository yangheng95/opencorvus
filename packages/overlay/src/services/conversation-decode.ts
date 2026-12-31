import type { TaskConversationEventsResponse, VisibleMessageWithParts } from "@opencorvus-ai/sdk"
import { isRecord } from "./tree/event-identity"
import { apiJson, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"
import type { BoardSource } from "../store/board"
import { requireNonnegativeInteger } from "./conversation-history-path"

export type EventReplay = Required<TaskConversationEventsResponse["eventReplay"]>

export function parseEventReplay(raw: unknown): EventReplay {
  if (!isRecord(raw)) throw new Error("conversation hydrate missing eventReplay")
  const cursor = requireNonnegativeInteger(raw.cursor, "eventReplay.cursor")
  const latestSequence = requireNonnegativeInteger(raw.latestSequence, "eventReplay.latestSequence")
  const limit = requireNonnegativeInteger(raw.limit, "eventReplay.limit")
  const sinceTimestamp = raw.sinceTimestamp == null
    ? null
    : requireNonnegativeInteger(raw.sinceTimestamp, "eventReplay.sinceTimestamp")
  const complete = raw.complete
  // An exhausted filtered page may end before the task's latest sequence.
  if (!limit || typeof complete !== "boolean" || cursor > latestSequence || (!complete && cursor === latestSequence))
    throw new Error("conversation eventReplay inconsistent bounds")
  return { cursor, latestSequence, limit, sinceTimestamp, complete }
}

export function requireArray<T = unknown>(raw: unknown, name: string): T[] {
  if (!Array.isArray(raw)) throw new Error(`conversation payload ${name} must be an array`)
  return raw
}

export function requireObject(raw: unknown, name: string): Record<string, unknown> {
  if (!isRecord(raw)) {
    throw new Error(`conversation payload ${name} must be an object`)
  }
  return raw
}

export function parseConversationTurnArtifacts(
  raw: unknown,
): Array<NonNullable<import("../store/card-tree").CardNode["turnArtifacts"]>[number]> {
  return requireArray(raw, "turn artifacts").map((value, index) => {
    const summary = requireObject(value, `turn artifacts[${index}]`)
    const task = requireObject(summary.task, `turn artifacts[${index}].task`)
    const messageID = String(summary.messageID || "").trim()
    const userMessageID = String(summary.userMessageID || "").trim()
    const taskID = String(task.id || "").trim()
    const status = String(task.status || "")
    if (!messageID || !userMessageID || !taskID) {
      throw new Error(`turn artifacts[${index}] is missing message or Task identity`)
    }
    if (status !== "settled" && status !== "stopped") {
      throw new Error(`turn artifacts[${index}].task.status invalid: ${JSON.stringify(task.status)}`)
    }
    const scope = summary.scope
    const settlementEventID = String(summary.settlementEventID || "").trim()
    if (!settlementEventID || (scope !== "task" && scope !== "mission")) {
      throw new Error(`turn artifacts[${index}] has invalid settlement identity`)
    }
    return {
      messageID,
      userMessageID,
      task: {
        id: taskID,
        title: String(task.title || ""),
        status,
        ...(typeof task.reason === "string" && task.reason ? { reason: task.reason } : {}),
        catalogAvailable: typeof task.catalogAvailable === "boolean" ? task.catalogAvailable : true,
      },
      scope,
      settlementEventID,
    }
  })
}

export async function readConversationTurnArtifacts(
  source: BoardSource,
  directory: string,
  authority: ApiAuthority,
  signal?: AbortSignal,
) {
  if (source.kind === "session" && source.sessionKind !== "mission") return []
  const path =
    source.kind === "task"
      ? `task/${encodeURIComponent(source.id)}/turn-artifacts`
      : `session/${encodeURIComponent(source.id)}/turn-artifacts`
  return parseConversationTurnArtifacts(
    await apiJson(directoryScopedPath(path, directory, "refresh conversation turn artifacts"), { authority, signal }),
  )
}

export function parseRewindCursor(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null
  const value = requireNonnegativeInteger(raw, "rewindCursor")
  if (value === 0) {
    throw new Error(`conversation board rewindCursor invalid: ${JSON.stringify(raw)}`)
  }
  return value
}

export function parseTaskActivity(raw: unknown) {
  const value = requireObject(raw, "activity")
  const runStartedAt = requireNonnegativeInteger(value.runStartedAt, "activity.runStartedAt")
  const observedAt = requireNonnegativeInteger(value.observedAt, "activity.observedAt")
  const elapsedMs = requireNonnegativeInteger(value.elapsedMs, "activity.elapsedMs")
  if (typeof value.active !== "boolean" || observedAt < runStartedAt || elapsedMs > observedAt - runStartedAt) {
    throw new Error("Invalid task activity interval")
  }
  return { active: value.active, runStartedAt, observedAt, elapsedMs }
}

export function transcriptActivityTimestamp(transcript: VisibleMessageWithParts[]): number {
  let activityAt = 0
  for (const message of transcript) {
    const messageTime = message?.info?.time
    const completed = messageTime && "completed" in messageTime ? messageTime.completed : undefined
    activityAt = Math.max(activityAt, requireNonnegativeInteger(completed ?? messageTime?.created, "message.time"))
    for (const part of Array.isArray(message?.parts) ? message.parts : []) {
      const time: unknown = "time" in part ? part.time : undefined
      if (isRecord(time) && (time.end !== undefined || time.start !== undefined))
        activityAt = Math.max(activityAt, requireNonnegativeInteger(time.end ?? time.start, "part.time"))
    }
  }
  return activityAt
}
