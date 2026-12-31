import { etag } from "hono/etag"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HttpEmptyQuery, HttpTaskHistoryQuery, HttpTaskTranscriptQuery, HttpTaskSessionQuery } from "../query-schema"
import z from "zod"
import {
  conversationLiveWatermark,
  executionProjectionLifecycleEvents,
  projectConversationAgentView,
  projectHistoryAgentView,
  projectConversationView,
} from "@/conversation/view"
import { projectTaskTurnArtifacts } from "@/conversation/turn-artifacts"
import { taskConversationActivity } from "@/conversation/task-activity"
import {
  CONVERSATION_TAIL_MESSAGE_LIMIT,
  CONVERSATION_ACTIVITY_MEMBER_LIMIT,
  ConversationHydrationQuery,
  compareConversationItems,
  conversationExecutionWindow,
  conversationHistoryState,
  conversationHistoryBoundary,
  conversationHistoryEventWindow,
} from "@/conversation/history-window"
import {
  TaskConversationBoard,
  TaskConversationEventPage,
  TaskConversationHistoryPage,
  TaskConversationHydration,
  TaskConversationSessionPage,
  Task,
} from "@/engine/model"
import { taskRewindCursor } from "@/engine/rewind"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { EngineService } from "@/task-api"
import { ProtocolStore } from "@/protocol/store"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { TodoStore } from "@/session/todo-store"
import { compileConversationBoard } from "@/workbench/board"
import { errors, TaskProjectConflict } from "../error"
import { Identifier } from "@/id/id"
import { NotFoundError } from "@/storage/db"
import {
  listTaskConversationAgentSessions,
  isAgentInvocationSession,
} from "@/orchestrator/task-event"
import { projectPersistedTaskTranscript } from "@/orchestrator/protocol/message-bridge"
import { projectConversationTransportTranscript } from "@/conversation/transport"
import { protocolTaskEvent } from "./task-event-codec"
import {
  CONVERSATION_EVENT_PAGE_LIMIT,
  ConversationEventPageQuery,
  isPersistedMessageTaskEvent,
  taskSessionIDs,
  taskTranscriptPage,
  conversationEventPage,
  requireTaskEventCursor,
} from "./task-history"

function taskHistoryPage(
  taskID: string,
  transcript: ReturnType<typeof projectPersistedTaskTranscript>,
  hasMore: boolean,
  query: z.output<typeof HttpTaskHistoryQuery>,
  rewindCursor: number | null,
  sessionID?: string,
) {
  const history = conversationHistoryBoundary(transcript[0], hasMore, query.limit)
  const window = conversationHistoryEventWindow(history, query.before)
  if (!window) return { history, events: [], nextEventSequence: null }
  const page = ProtocolStore.taskExecutionEvents(taskID, {
    ...window, sessionID, after: query.after_event_sequence,
  }, rewindCursor)
  return { history, events: page.events.map(protocolTaskEvent), nextEventSequence: page.nextEventSequence }
}

function conversationRewindWatermark(taskID: string, rewindCursor: number | null) {
  // Rewinding changes membership without producing live Message events.
  // Epoch one is reserved outside the live allocation range so every
  // historical snapshot expires once the rewind cursor is cleared.
  return rewindCursor == null
    ? conversationLiveWatermark(taskID, ProtocolStore)
    : { liveEpoch: 1, lastLiveSequence: 0 }
}

export function TaskConversationRoutes() {
  return new Hono()
    .get(
      "/task/:taskID/conversation/board",
      describeRoute({
        summary: "Refresh the conversation board and recent execution summaries",
        operationId: "task.conversation.board",
        responses: {
          200: { description: "Conversation board", content: { "application/json": { schema: resolver(TaskConversationBoard) } } },
          304: { description: "Conversation board is unchanged" },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      etag({ weak: true }),
      async (c) => {
        const { taskID } = c.req.valid("param")
        requireTaskInCurrentProject(taskID)
        const { board } = compileConversationBoard(taskID)
        c.header("ETag", board.snapshotVersion)
        return c.json(board)
      },
    )
    .get(
      "/task/:taskID/conversation",
      describeRoute({
        summary: "Hydrate task conversation state",
        description:
          "Load the current task board plus the persisted conversation inputs " +
          "needed to rebuild the overlay conversation tree before SSE resumes.",
        operationId: "task.conversation",
        responses: {
          200: {
            description: "Task conversation hydrate payload",
            content: {
              "application/json": {
                schema: resolver(TaskConversationHydration.extend({
                  lastLiveSequence: TaskConversationSessionPage.shape.lastLiveSequence,
                  liveEpoch: TaskConversationSessionPage.shape.liveEpoch,
                })),
              },
            },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", ConversationHydrationQuery),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        const query = c.req.valid("query")
        const { sessionIDs } = await taskSessionIDs(taskID)
        const rewindCursor = taskRewindCursor(taskID)
        const watermark = conversationRewindWatermark(taskID, rewindCursor)
        const tailLimit = query.tail_limit ?? CONVERSATION_TAIL_MESSAGE_LIMIT
        const { board, executionProjection, agentSessions } = compileConversationBoard(taskID)
        const primary = new Set(agentSessions
          .filter(session => session.stage === "root" || session.stage === "orchestrator")
          .map(session => session.sessionID))
        const primaryIDs = sessionIDs.filter(id => primary.has(id))
        // Progress cards are keyed by physical Session. Earlier occurrences have
        // their own transcript and must never inherit the latest tool state.
        const latestBySession = new Map(board.executionProjection.occurrences.map(row => [row.sessionID, row]))
        const members = agentSessions.filter(isAgentInvocationSession)
          .sort((a, b) => (b.latestStatusEmittedAt ?? b.timeUpdated) - (a.latestStatusEmittedAt ?? a.timeUpdated))
          .slice(0, CONVERSATION_ACTIVITY_MEMBER_LIMIT)
        const latest = (sessionIDs: string[], limit: number) =>
          MessageStore.pageAcrossSessions({ sessionIDs, limit, beforeOrAt: rewindCursor })
        const [globalPage, protectedPage, agentActivityByExecution, todoSnapshotsBySession] =
          await Promise.all([
            latest(sessionIDs, tailLimit),
            primaryIDs.length === sessionIDs.length ? null : latest(primaryIDs, tailLimit),
            MessageStore.latestConversationAgentActivityByExecution({
              executions: members.map(({ sessionID }) => ({
                sessionID,
                inputMessageID: latestBySession.get(sessionID)?.inputMessageID,
              })),
              beforeOrAt: rewindCursor,
            }),
            Promise.resolve(TodoStore.getBySessionIDs(agentSessions.map((session) => session.sessionID))),
          ])
        const globalTranscript = projectPersistedTaskTranscript(globalPage.messages, taskID)
        const visible = new Map(globalTranscript.slice(-tailLimit).map(message => [message.info.id, message]))
        const protectedMessages = protectedPage?.messages.filter(message => !visible.has(message.info.id)) ?? []
        if (protectedMessages.length) {
          for (const message of projectPersistedTaskTranscript(protectedMessages, taskID)) {
            visible.set(message.info.id, message)
          }
        }
        const transcript = [...visible.values()].sort(compareConversationItems)
        // Only the global page proves continuous coverage. Protected rows can precede an unknown gap.
        const history = conversationHistoryState(globalTranscript, transcript, tailLimit)
        if (globalPage.hasMore) history.hasMore = true
        const latestSequence = Number(board.lastSequence)
        if (!Number.isInteger(latestSequence) || latestSequence < 0) {
          throw new Error(`conversation hydrate board.lastSequence invalid: ${JSON.stringify(board.lastSequence)}`)
        }
        const eventPage = conversationEventPage(taskID, {
          after: 0,
          until: latestSequence,
          limit: CONVERSATION_EVENT_PAGE_LIMIT,
          rewindCursor,
          sinceTimestamp: history.hasMore ? history.oldestTimestamp : null,
        })
        const view = projectConversationView({ transcript, ledgerSessions: agentSessions })
        const turnArtifacts = projectTaskTurnArtifacts({ taskID, view })
        const occurrences = conversationExecutionWindow(executionProjection.occurrences, transcript)
        const agentView = projectConversationAgentView(
          transcript,
          executionProjectionLifecycleEvents({ occurrences }),
          agentSessions,
          agentActivityByExecution,
          todoSnapshotsBySession,
          occurrences,
        )
        return c.json({
          ...watermark,
          lastSequence: latestSequence,
          activity: taskConversationActivity(board.task, latestSequence, rewindCursor),
          board,
          transcript: projectConversationTransportTranscript(transcript),
          events: eventPage.events,
          eventReplay: eventPage.eventReplay,
          history,
          agentView,
          view,
          turnArtifacts,
        })
      },
    )
    .get(
      "/task/:taskID/conversation/session/:sessionID",
      describeRoute({
        summary: "Get one task conversation session transcript",
        description:
          "Read one bounded page of a task session or resume its live changes. Omit the history cursor for the newest page.",
        operationId: "task.conversation.session",
        responses: {
          200: {
            description: "Task conversation session transcript",
            content: {
              "application/json": {
                schema: resolver(TaskConversationSessionPage),
              },
            },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("query", HttpTaskSessionQuery),
      validator("param", z.object({ taskID: Task.shape.id, sessionID: Identifier.schema("session") })),
      async (c) => {
        const { taskID, sessionID } = c.req.valid("param")
        const task = requireTaskInCurrentProject(taskID)
        const { sessionIDs } = await taskSessionIDs(taskID)
        if (!sessionIDs.includes(sessionID)) {
          throw new NotFoundError({ message: `Session ${sessionID} does not belong to task ${taskID}` })
        }
        const rewindCursor = taskRewindCursor(taskID)
        const cursors = c.req.valid("query")
        requireTaskEventCursor(taskID, cursors.after_event_sequence)
        const { after_live_sequence: afterLiveSequence, after_live_epoch: afterLiveEpoch } = cursors
        const { liveEpoch, lastLiveSequence } = conversationRewindWatermark(taskID, rewindCursor)
        const replay = !cursors.before && rewindCursor == null && afterLiveSequence !== undefined &&
          afterLiveEpoch !== undefined && afterLiveSequence <= lastLiveSequence
          ? ProtocolStore.listTaskLiveEventsAfter(taskID, afterLiveSequence, { liveEpoch: afterLiveEpoch })
          : undefined
        const delta = replay && !replay.expired
        let transcript: ReturnType<typeof projectPersistedTaskTranscript> = []
        let hasMore = false
        let removedMessageIDs: string[] = []
        if (delta) {
          if (!task.session_id) throw new Error(`task conversation ${taskID} missing root session`)
          const changedMessageIDs = new Set<string>()
          for (const event of replay.events) {
            const payload = event.payload && typeof event.payload === "object" ? event.payload : {}
            const movedFromRequestedSession =
              event.type === Message.Event.Moved.type &&
              "sourceSessionID" in payload &&
              payload.sourceSessionID === sessionID
            if (
              (event.sessionID !== sessionID && !movedFromRequestedSession) ||
              !isPersistedMessageTaskEvent(event.type)
            ) {
              continue
            }
            const info =
              payload.info && typeof payload.info === "object" ? (payload.info as Record<string, unknown>) : {}
            const part =
              payload.part && typeof payload.part === "object" ? (payload.part as Record<string, unknown>) : {}
            const messageID = String(payload.messageID || info.id || part.messageID || "")
            if (messageID) changedMessageIDs.add(messageID)
          }
          const changed = await MessageStore.byIDs({
            sessionID,
            messageIDs: [...changedMessageIDs],
          })
          transcript = projectPersistedTaskTranscript(changed, taskID)
          for (const message of changed) changedMessageIDs.delete(message.info.id)
          removedMessageIDs = [...changedMessageIDs]
        } else {
          const page = await taskTranscriptPage(taskID, [sessionID], cursors, rewindCursor)
          transcript = page.transcript
          hasMore = page.hasMore
        }
        return c.json({
          ...taskHistoryPage(taskID, delta ? [] : transcript, hasMore, cursors, rewindCursor, sessionID),
          transcript: projectConversationTransportTranscript(transcript),
          removedMessageIDs,
          lastLiveSequence,
          liveEpoch,
          transcriptMode: delta ? "delta" : "snapshot",
          view: projectConversationView({ transcript, ledgerSessions: listTaskConversationAgentSessions(taskID) }),
        })
      },
    )
    .get(
      "/task/:taskID/conversation/history",
      describeRoute({
        summary: "Page older task conversation transcript",
        description:
          "Read a bounded page of messages, execution events and delivery receipts. Omit the cursor for the newest page.",
        operationId: "task.conversation.history",
        responses: {
          200: {
            description: "Task conversation history page",
            content: {
              "application/json": {
                schema: resolver(TaskConversationHistoryPage),
              },
            },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpTaskHistoryQuery),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        const query = c.req.valid("query")
        const { sessionIDs } = await taskSessionIDs(taskID)
        const rewindCursor = taskRewindCursor(taskID)
        requireTaskEventCursor(taskID, query.after_event_sequence)
        const { transcript, hasMore } = await taskTranscriptPage(taskID, sessionIDs, query, rewindCursor)
        const page = taskHistoryPage(taskID, transcript, hasMore, query, rewindCursor)
        const agentSessions = listTaskConversationAgentSessions(taskID)
        const view = projectConversationView({ transcript, ledgerSessions: agentSessions })
        return c.json({
          turnArtifacts: projectTaskTurnArtifacts({ taskID, view }),
          transcript: projectConversationTransportTranscript(transcript),
          ...page,
          agentView: projectHistoryAgentView(transcript, page.events, agentSessions),
          view,
        })
      },
    )
    .get(
      "/task/:taskID/conversation/events",
      describeRoute({
        summary: "Page task conversation replay events",
        description:
          "Return a bounded protocol_event slice for rebuilding task conversation history after the initial hydrate.",
        operationId: "task.conversation.events",
        responses: {
          200: {
            description: "Task conversation event page",
            content: {
              "application/json": {
                schema: resolver(TaskConversationEventPage),
              },
            },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", ConversationEventPageQuery),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        const query = c.req.valid("query")
        await EngineService.getTask(taskID)
        return c.json(
          conversationEventPage(taskID, {
            after: query.after,
            until: query.until,
            limit: query.limit,
            rewindCursor: taskRewindCursor(taskID),
            sinceTimestamp: query.since ?? null,
          }),
        )
      },
    )
}

export function TaskTranscriptRoutes() {
  return new Hono()
    .get(
      "/task/:taskID/transcript",
      describeRoute({
        summary: "Page task transcript, newest messages first by page",
        operationId: "task.transcript",
        responses: {
          200: {
            description: "Task session messages including tool calls",
            content: {
              "application/json": {
                schema: resolver(Message.VisibleWithParts.array()),
              },
            },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpTaskTranscriptQuery),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        const {sessionIDs} = await taskSessionIDs(taskID)
        const page = await taskTranscriptPage(taskID, sessionIDs, c.req.valid("query"), taskRewindCursor(taskID))
        return c.json(page.transcript)
      },
    )
}
