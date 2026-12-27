import type { VisibleMessageWithParts } from "@opencorvus-ai/sdk"
import { projectDirectoryKey } from "../utils/project-directory"
import { eventTaskID, type ConversationEvent } from "./tree/event-identity"
import { t } from "../utils/i18n"
import { batch } from "solid-js"
import { ApiAuthorityChangedError } from "./api"
import { applyEvent as replayTaskEventToTree, deferConversationTreeProjection, resetWriter } from "./tree-writer"
import {
  rootTaskSessionID, type TaskBoard, boardStore, setBoardStore, setTaskSequence, activeTaskID,
  activeSessionID, type BoardSource,
} from "../store/board"
import { resetConversationAgentView } from "../store/conversation-agents"
import { recordSelectedTaskSseEventActivity, recordSelectedTaskSseSnapshot } from "./task-runtime-activity"
import { formatErrorDetails } from "./diagnostics"
import { AppLog } from "../utils/log"
import { conversationEventOwner } from "./event-policy"
import { requireNonnegativeInteger } from "./conversation-history-path"
import { captureMainReadingPosition } from "../store/conversation-ui"
import { transcriptActivityTimestamp } from "./conversation-decode"

export function logConversationAsyncError(
  context: string,
  error: unknown,
  extra: { taskID?: string; sessionID?: string; source?: string } = {},
): void {
  AppLog.error("conversation", context, {
    ...extra,
    error: formatErrorDetails(error),
    diagnosticID: `conversation:${context}:${extra.taskID || extra.sessionID || "global"}`,
    diagnosticTitle: t("stream.update"),
    diagnosticMessage: context,
    diagnosticDetails: formatErrorDetails(error),
  })
}

export function resetConversationProjection(options: { scrollIntent?: "preserve" | "bottom"; cause?: string }): void {
  captureMainReadingPosition()
  batch(() => {
    resetConversationAgentView()
    resetWriter(options)
  })
}

export function latestTranscriptRunTiming(
  transcript: VisibleMessageWithParts[],
  rootSessionID?: string,
): {
  runStartedAt?: number
  settledDurationMs?: number
} {
  let latestRootUserCreated = 0
  let latestAnyUserCreated = 0
  const assistantIntervals: Array<[number, number]> = []
  for (const item of transcript) {
    const info = item.info
    const created = Number(info.time?.created || 0)
    if (info.role === "user" && created > 0) {
      if (created > latestAnyUserCreated) latestAnyUserCreated = created
      const sessionID = typeof (info as { sessionID?: unknown }).sessionID === "string"
        ? (info as { sessionID: string }).sessionID
        : undefined
      if (!rootSessionID || !sessionID || sessionID === rootSessionID) {
        if (created > latestRootUserCreated) latestRootUserCreated = created
      }
    }
    if (info.role === "assistant" && created > 0) {
      const completed = Number((info.time as { completed?: number } | undefined)?.completed || 0)
      const end = completed >= created ? completed : created
      if (end > created) assistantIntervals.push([created, end])
    }
  }
  const runStartedAt =
    latestRootUserCreated > 0
      ? latestRootUserCreated
      : latestAnyUserCreated > 0
        ? latestAnyUserCreated
        : undefined
  let mergedActiveMs = 0
  if (assistantIntervals.length > 0) {
    assistantIntervals.sort((left, right) => left[0] - right[0])
    let [curStart, curEnd] = assistantIntervals[0]!
    for (let i = 1; i < assistantIntervals.length; i++) {
      const [start, end] = assistantIntervals[i]!
      if (start <= curEnd) {
        if (end > curEnd) curEnd = end
      } else {
        mergedActiveMs += curEnd - curStart
        curStart = start
        curEnd = end
      }
    }
    mergedActiveMs += curEnd - curStart
  }
  const latestAssistantEnd = assistantIntervals.reduce((max, [, end]) => Math.max(max, end), 0)
  const latestRunSpan =
    runStartedAt !== undefined && latestAssistantEnd >= runStartedAt
      ? latestAssistantEnd - runStartedAt
      : 0
  const settledDurationMs = Math.max(mergedActiveMs, latestRunSpan) || undefined
  return { runStartedAt, settledDurationMs }
}

export function recordHydratedSelectedTaskActivity(input: {
  board: TaskBoard
  transcript: VisibleMessageWithParts[]
  events?: readonly ConversationEvent[]
  taskID: string
}): void {
  const task = input.board.task
  const timing = latestTranscriptRunTiming(input.transcript, task.sessionID)
  recordSelectedTaskSseSnapshot({
    task,
    taskID: input.taskID,
    events: input.events,
    active: task.status === "running",
    activityAt: transcriptActivityTimestamp(input.transcript),
    runStartedAt: timing.runStartedAt,
    settledDurationMs: timing.settledDurationMs,
  })
}

export function rollbackConversationProjection(cause: string, scrollIntent: "preserve" | "bottom" = "preserve"): void {
  setBoardStore("board", null)
  setTaskSequence(0)
  resetConversationProjection({ scrollIntent, cause })
}

export function commitConversationEvents(input: {
  events: ConversationEvent[]
  cause: string
  taskID?: string
  replayActivity?: boolean
  assertActive?: () => void
}): void {
  const accepted: ConversationEvent[] = []
  batch(() => {
    try {
      deferConversationTreeProjection(() => {
        for (const event of input.events) {
          input.assertActive?.()
          const owner = eventTaskID(event)
          if (input.taskID && owner && owner !== input.taskID) throw new Error("conversation replay task identity mismatch")
          if (conversationEventOwner(event.type) === "tree-writer" && replayTaskEventToTree(event) === false) continue
          if (input.taskID) accepted.push(event)
        }
      })
      input.assertActive?.()
      const task = boardStore.board?.task
      if (input.replayActivity !== false && task?.time?.started && input.taskID) {
        for (const event of accepted) recordSelectedTaskSseEventActivity({
          event, task, taskID: input.taskID,
        })
      }
    } catch (error) {
      if (
        !(error instanceof ApiAuthorityChangedError) &&
        !(error instanceof DOMException && error.name === "AbortError")
      ) {
        rollbackConversationProjection(`${input.cause}-rollback`)
      }
      throw error
    }
  })
}

export function sourceKey(source: BoardSource): string {
  return `${source.kind}:${source.id}`
}

export function requireDirectory(directory: string | undefined, label: string): string {
  const trimmed = String(directory || "").trim()
  if (!trimmed) throw new Error(`${label} requires a project directory`)
  return trimmed
}

export function activeSourceMatches(source: BoardSource): boolean {
  return source.kind === "task" ? activeTaskID() === source.id : activeSessionID() === source.id
}

export function sourceMatches(left: BoardSource | null, right: BoardSource | null): boolean {
  return !!left && !!right && left.kind === right.kind && left.id === right.id
}

export function conversationHydratePath(source: BoardSource, tailLimit: number, directory: string): string {
  const prefix = source.kind === "task" ? "task" : "session"
  const params = new URLSearchParams({ tail_limit: String(tailLimit) })
  const trimmed = String(directory || "").trim()
  if (trimmed) params.set("directory", trimmed)
  return `${prefix}/${encodeURIComponent(source.id)}/conversation?${params.toString()}`
}

export function conversationRequestDirectory(source: BoardSource, directory: string | undefined): string {
  const trimmed = String(directory || source.directory || "").trim()
  if (source.kind === "session") return requireDirectory(trimmed, "hydrateConversation")
  return trimmed
}

function hydratedTaskDirectory(board: Record<string, unknown>, taskID: string): string {
  const task = board.task
  if (!task || typeof task !== "object") throw new Error(`task ${taskID} conversation board missing task`)
  const directory = (task as Record<string, unknown>).directory
  return requireDirectory(typeof directory === "string" ? directory : "", `task ${taskID} conversation board`)
}

function hydratedConversationRootSessionID(source: BoardSource, board: Record<string, unknown>): string {
  if (source.kind === "session") {
    const kind = String(board.kind || "").trim()
    const sessionID = String(board.sessionID || "").trim()
    if (kind !== "session" || sessionID !== source.id) {
      throw new Error(
        `session ${source.id} conversation board identity mismatch: ${JSON.stringify({ kind, sessionID })}`,
      )
    }
    return sessionID
  }
  const task = board.task
  if (!task || typeof task !== "object") throw new Error(`task ${source.id} conversation board missing task`)
  const taskID = String((task as Record<string, unknown>).id || "").trim()
  if (taskID !== source.id) {
    throw new Error(`task ${source.id} conversation board identity mismatch: ${JSON.stringify({ taskID })}`)
  }
  const sessionID = String((task as Record<string, unknown>).sessionID || "").trim()
  if (!sessionID) throw new Error(`task ${source.id} conversation board missing root sessionID`)
  return sessionID
}

export function linkedReplayController(parent?: AbortSignal) {
  const controller = new AbortController()
  const abort = () => controller.abort(parent.reason)
  if (parent?.aborted) abort()
  else parent?.addEventListener("abort", abort, { once: true })
  return { controller, release: () => parent?.removeEventListener("abort", abort) }
}

export function waitForReplayTurn(signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw signal.reason ?? new DOMException("Conversation replay aborted", "AbortError")
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, 0)
    function done() {
      signal.removeEventListener("abort", abort)
      resolve()
    }
    function abort() {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      reject(signal.reason ?? new DOMException("Conversation replay aborted", "AbortError"))
    }
    signal.addEventListener("abort", abort, { once: true })
  })
}

export function readTaskWatermark(data: object) {
  const sequence = requireNonnegativeInteger("lastLiveSequence" in data ? data.lastLiveSequence : undefined, "lastLiveSequence")
  const epoch = requireNonnegativeInteger("liveEpoch" in data ? data.liveEpoch : undefined, "liveEpoch")
  if (!epoch) throw new Error("Task conversation requires a positive live epoch")
  return { sequence, epoch }
}

export function decodeSnapshotIdentity(source: BoardSource, board: Record<string, unknown>, requested: string) {
  const rootSessionID = hydratedConversationRootSessionID(source, board)
  if (source.kind === "session") return { rootSessionID, responseDirectory: requested }
  const responseDirectory = hydratedTaskDirectory(board, source.id)
  const selected = boardStore.selectedSource
  const owner = selected?.kind === "task" && selected.id === source.id ? selected.directory : undefined
  if ([requested, source.directory, owner].some(directory =>
    directory && projectDirectoryKey(directory) !== projectDirectoryKey(responseDirectory)))
    throw new Error("Task conversation directory mismatch")
  const expectedRoot = rootTaskSessionID()
  if (expectedRoot && expectedRoot !== rootSessionID) throw new Error("Task conversation root session mismatch")
  return { rootSessionID, responseDirectory }
}
