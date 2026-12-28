import { HTTPException } from "hono/http-exception"
import { HttpCursorTime, HttpEventCursor, httpQueryLimit, HttpTaskTranscriptQuery } from "../query-schema"
import z from "zod"
import { conversationMessageHasDisplay, conversationTranscriptMessageOrder } from "@/conversation/view"
import { CONVERSATION_HISTORY_PAGE_LIMIT } from "@/conversation/history-window"
import { taskRewindCursor } from "@/engine/rewind"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { SessionObservationMicroCompactor } from "@/session/observation-micro-compaction"
import { projectPersistedTaskTranscript } from "@/orchestrator/protocol/message-bridge"
import { protocolTaskEvent } from "./task-event-codec"

export const CONVERSATION_EVENT_PAGE_LIMIT = ProtocolStore.TASK_EVENT_PAGE_LIMIT

export function requireTaskEventCursor(taskID: string, after = 0) {
  try {
    return ProtocolStore.validateTaskEventCursor(taskID, after)
  } catch (error) {
    if (error instanceof RangeError) throw new HTTPException(400, { message: error.message })
    throw error
  }
}

export const ConversationEventPageQuery = z
  .object({
    after: HttpEventCursor.default(0),
    until: HttpEventCursor.optional(),
    limit: httpQueryLimit(2000).default(CONVERSATION_EVENT_PAGE_LIMIT),
    since: HttpCursorTime.optional(),
    directory: z.string().optional(),
  })
  .strict()

export function isPersistedMessageTaskEvent(type: string): boolean {
  return (
    type === "message.moved" ||
    type === "message.updated" ||
    type === "message.part.updated" ||
    type === "message.removed" ||
    type === "message.part.removed"
  )
}

export async function taskSessionIDs(taskID: string) {
  const task = requireTaskInCurrentProject(taskID)
  const rootSessionID = task.session_id
  if (!rootSessionID) {
    return {
      task,
      rootSessionID: "",
      sessionIDs: [] as string[],
    }
  }
  const rootSession = await Session.get(rootSessionID)
  if (rootSession.projectID !== task.project_id) {
    throw new Error(
      `Task ${taskID} root session ${rootSessionID} belongs to project ${rootSession.projectID}, expected ${task.project_id}`,
    )
  }
  const sessionIDs = await Session.treeInProject({ sessionID: rootSessionID, projectID: task.project_id })
  return { task, rootSessionID, sessionIDs }
}

export async function taskTranscriptPage(
  taskID: string,
  sessionIDs: string[],
  query: z.output<typeof HttpTaskTranscriptQuery>,
  beforeOrAt: number | null,
) {
  const { messages, hasMore } = await MessageStore.pageAcrossSessions({
    sessionIDs, before: query.before, beforeOrAt, limit: query.limit,
  })
  const groups = Map.groupBy(messages, message => message.info.sessionID)
  const transcript = projectPersistedTaskTranscript(
    [...groups].flatMap(([id, rows]) => SessionObservationMicroCompactor.projectLatchedReceipts(id, rows))
      .sort(conversationTranscriptMessageOrder), taskID,
  )
  return { transcript, hasMore }
}

// An archive still includes every displayed message. Read pages sequentially
// and discard non-display messages before retaining the archive projection.
export async function archiveTranscript(taskID: string) {
  const { sessionIDs } = await taskSessionIDs(taskID)
  const pages: ReturnType<typeof projectPersistedTaskTranscript>[] = []
  let before: { id: string; timeCreated: number } | undefined
  const beforeOrAt = taskRewindCursor(taskID)
  for (;;) {
    const page = await MessageStore.pageAcrossSessions({
      sessionIDs,
      before,
      beforeOrAt,
      limit: CONVERSATION_HISTORY_PAGE_LIMIT,
    })
    pages.push(projectPersistedTaskTranscript(page.messages, taskID).filter(conversationMessageHasDisplay))
    if (!page.hasMore) return pages.reverse().flat()
    const first = page.messages[0]!.info
    before = { id: first.id, timeCreated: first.time.created }
  }
}

export function conversationEventPage(
  taskID: string,
  input: {
    after: number
    until?: number
    limit: number
    rewindCursor: number | null
    sinceTimestamp?: number | null
  },
) {
  const actualLatestSequence = requireTaskEventCursor(taskID, input.after)
  const effectiveUntil =
    typeof input.until === "number" ? Math.min(input.until, actualLatestSequence) : actualLatestSequence
  const rows = ProtocolStore.listTaskEventsAfter(taskID, input.after, {
    until: effectiveUntil,
    limit: input.limit,
    emittedFrom: input.sinceTimestamp,
    emittedThrough: input.rewindCursor,
  })
  const cursor = rows.reduce((max, event) => Math.max(max, event.sequence), input.after)
  const events = rows.map(protocolTaskEvent)
  return {
    events,
    eventReplay: {
      cursor,
      latestSequence: actualLatestSequence,
      complete: cursor >= effectiveUntil || rows.length === 0,
      limit: input.limit,
      sinceTimestamp: input.sinceTimestamp ?? null,
    },
  }
}
