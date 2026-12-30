/**
 * Task timeline rewind — the single entry point for "回到这一步".
 *
 * Rewind is a Task projection cursor that filters UI-facing history. Task
 * worktrees are Task-owned execution resources and are not mutated by a
 * conversation projection operation.
 */
import z from "zod"
import { Identifier } from "@/id/id"
import { MessageTable } from "@/session/session.sql"
import { Database, NotFoundError, and, eq } from "@/storage/db"
import { Log } from "@/util/log"
import { taskIDForSession } from "./task-session-lineage"
import { Event } from "./model"
import { EngineProtocol } from "./protocol"
import { findTask } from "./store"
import { requireExecutableTask, TaskExecutionIneligibleError } from "./task"
import { taskHasActiveSessionInTransaction } from "./task-observation"
import { ProtocolStore } from "@/protocol/store"

const log = Log.create({ service: "engine-rewind" })
export const RewindTaskInput = z.object({
  taskID: Identifier.schema("task"),
  anchor: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("cursorTime"),
      cursorTime: z.number().int().positive(),
      anchorEventID: z.string().optional(),
    }).strict(),
    z.object({
      kind: z.literal("message"),
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message"),
    }).strict(),
  ]),
  reason: z.string().optional(),
}).strict()
export type RewindTaskInput = z.infer<typeof RewindTaskInput>

export interface RewindTaskResult {
  taskID: string
  cursorTime: number
  rewindCount: number
  anchorKind: RewindTaskInput["anchor"]["kind"]
}

function requireMessageAnchor(input: Extract<RewindTaskInput["anchor"], { kind: "message" }>) {
  const row = Database.use((db) =>
    db
      .select()
      .from(MessageTable)
      .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
      .get(),
  )
  if (!row) {
    throw new NotFoundError({ message: `Message not found: ${input.messageID} in session ${input.sessionID}` })
  }
  return row
}

function ensureAnchorBelongsToTask(taskID: string, sessionID: string) {
  const owner = taskIDForSession(sessionID)
  if (owner !== taskID) {
    throw new NotFoundError({ message: `Session ${sessionID} does not belong to task ${taskID}` })
  }
}

export async function rewindTask(raw: RewindTaskInput): Promise<RewindTaskResult> {
  const input = RewindTaskInput.parse(raw)
  const result = Database.immediateTransaction((db) => {
    const task = findTask(input.taskID)
    if (!task) {
      throw new NotFoundError({ message: `Task not found: ${input.taskID}` })
    }
    requireExecutableTask(db, input.taskID)
    if (taskHasActiveSessionInTransaction(db, input.taskID)) {
      throw new TaskExecutionIneligibleError(input.taskID)
    }

    const cursorTime = (() => {
      if (input.anchor.kind === "cursorTime") return input.anchor.cursorTime
      ensureAnchorBelongsToTask(input.taskID, input.anchor.sessionID)
      return requireMessageAnchor(input.anchor).time_created
    })()

    const now = Date.now()
    const appliedRewinds = ProtocolStore.listTaskScopedEventRowsByType(input.taskID, Event.TaskRewound.type).filter(
      (event) => {
        const cursor = event.payload?.cursorTime
        return Number.isSafeInteger(cursor) && Number(cursor) > 0
      },
    ).length
    const nextCount = appliedRewinds + 1
    const anchorEventID = input.anchor.kind === "cursorTime" ? input.anchor.anchorEventID : input.anchor.messageID

    EngineProtocol.emitInTransaction(
      Event.TaskRewound,
      {
        taskID: input.taskID,
        cursorTime,
        anchorEventID,
        reason: input.reason,
        anchorKind: input.anchor.kind,
      },
      { source: "engine.rewindTask", emittedAt: now },
    )

    return {
      taskID: input.taskID,
      cursorTime,
      rewindCount: nextCount,
      anchorKind: input.anchor.kind,
    }
  })
  log.info("task rewound", {
    ...result,
    anchorEventID: input.anchor.kind === "cursorTime" ? input.anchor.anchorEventID : input.anchor.messageID,
    reason: input.reason,
  })
  return result
}

/**
 * Clear a task's rewind cursor. This restores visibility only.
 */
export async function clearRewindCursor(taskID: string): Promise<void> {
  const cleared = Database.immediateTransaction((db) => {
    const task = findTask(taskID)
    if (!task) throw new NotFoundError({ message: `Task not found: ${taskID}` })
    requireExecutableTask(db, taskID)
    return appendTaskRewindClearedInTransaction(taskID, Date.now(), "engine.clearRewindCursor")
  })
  if (cleared) log.info("task rewind cursor cleared", { taskID })
}

export function appendTaskRewindClearedInTransaction(taskID: string, now: number, source: string, expectedEventID?: string) {
  const current = activeRewind(taskID)
  if (!current || (expectedEventID !== undefined && current.eventID !== expectedEventID)) return false
  EngineProtocol.emitInTransaction(
    Event.TaskRewound,
    { taskID, cursorTime: 0, reason: "cursor cleared", anchorKind: "cursorTime" },
    { source, emittedAt: now },
  )
  return true
}

/** A repeated rewind to the very same millisecond is a different occurrence. */
export function captureSessionRewindInTransaction(db: Database.TxOrDb, sessionID: string) {
  const taskID = taskIDForSession(sessionID)
  if (!taskID) return
  requireExecutableTask(db, taskID)
  return activeRewind(taskID)?.eventID
}

export function clearAdmittedRewindInTransaction(db: Database.TxOrDb, sessionID: string, eventID: string) {
  const taskID = taskIDForSession(sessionID)
  if (!taskID) return
  requireExecutableTask(db, taskID)
  appendTaskRewindClearedInTransaction(taskID, Date.now(), "session.compaction", eventID)
}

function activeRewind(taskID: string) {
  const event = ProtocolStore.listTaskScopedEventRowsByType(taskID, Event.TaskRewound.type, {
    order: "seq_desc",
    limit: 1,
  })[0]
  const cursor = event?.payload?.cursorTime
  if (event && Number.isSafeInteger(cursor) && Number(cursor) > 0) {
    return { eventID: event.id, cursorTime: Number(cursor) }
  }
}

export function taskRewindCursor(taskID: string): number | null {
  return activeRewind(taskID)?.cursorTime ?? null
}
