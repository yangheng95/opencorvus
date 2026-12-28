import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { Session } from "@/session"
import { projectHistoryAgentView, projectConversationView } from "@/conversation/view"
import { projectMissionTurnArtifacts } from "@/conversation/turn-artifacts"
import { Instance } from "@/project/instance"
import { SessionSummary } from "@/session/summary"
import { MessageStore } from "@/session/message-store"
import { errors, TaskProjectConflict } from "@/server/error"
import { standaloneQuestionSnapshot } from "@/protocol/session-mirror"
import { listConversationAgentSessionsForSessionTree } from "@/orchestrator/task-event"
import {
  ConversationTurnArtifactSummary,
  SessionConversationHistoryPage,
  SessionConversationHydration,
  SessionResolvedQuestion,
} from "@/engine/model"
import { isRightSidebarConversationSession, rightSidebarConversationExperience } from "@/chat/session"
import { resolveSessionActivityStatus } from "@/session/lifecycle"
import { getActiveProjectSession } from "@/server/active-project-session"
import { Identifier } from "@/id/id"
import { Question } from "@/question"
import { visibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import {
  CONVERSATION_TAIL_MESSAGE_LIMIT,
  ConversationHydrationQuery,
} from "@/conversation/history-window"
import { HttpSessionHistoryQuery } from "@/server/query-schema"
import { projectConversationTransportTranscript } from "@/conversation/transport"
import {
  sessionConversationExecutionEvents,
  sessionConversationPage,
  sessionConversationTailProjection,
  protocolSessionEvent,
  pendingPermissionsForConversation,
} from "./projection"

export function SessionConversationRoutes() {
  return new Hono()
    .get(
      "/:sessionID/turn-artifacts",
      describeRoute({
        summary: "Project Mission child Task artifacts onto their owning turns",
        operationId: "session.turnArtifacts",
        responses: {
          200: {
            description: "Mission artifact summaries keyed by assistant message",
            content: {
              "application/json": {
                schema: resolver(ConversationTurnArtifactSummary.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      validator("query", z.strictObject({})),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await getActiveProjectSession(sessionID)
        if (session.kind !== "mission") return c.json([])
        const sessionIDs = await Session.treeInProject({ sessionID, projectID: Instance.project.id })
        return c.json(projectMissionTurnArtifacts({ sessionIDs }))
      },
    )
    .get(
      "/:sessionID/conversation",
      describeRoute({
        summary: "Hydrate session conversation state",
        description:
          "Load the persisted conversation inputs needed to rebuild the overlay conversation tree for a supervisor session before SSE resumes.",
        operationId: "session.conversation",
        responses: {
          200: {
            description: "Session conversation hydrate payload",
            content: {
              "application/json": {
                schema: resolver(SessionConversationHydration),
              },
            },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      validator("query", ConversationHydrationQuery),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const query = c.req.valid("query")
        const session = await getActiveProjectSession(sessionID)
        const tailLimit = query.tail_limit ?? CONVERSATION_TAIL_MESSAGE_LIMIT
        const conversation = await sessionConversationTailProjection(session, tailLimit)
        const { sessionIDs, transcript, history, view, agentView, selectedTaskID, executionEvents } = conversation
        const sessionIDSet = new Set(sessionIDs)
        const readPendingQuestions = await Question.pendingSnapshotReader()
        const board = {
          kind: "session" as const,
          sessionID,
          status: session.time.archived !== undefined ? "archived" : resolveSessionActivityStatus(sessionID),
          composerReferences: visibleComposerReferences(MessageStore.openingInputText(sessionID)),
          title: session.title ?? null,
          directory: session.directory ?? null,
          changes: await SessionSummary.diff({ sessionID }),
          ...(isRightSidebarConversationSession(session)
            ? {
                selectedTaskID: selectedTaskID ?? null,
                experience: rightSidebarConversationExperience(session),
              }
            : {}),
        }
        const turnArtifacts =
          session.kind === "mission"
            ? projectMissionTurnArtifacts({
                sessionIDs,
                messageIDs: transcript.map(row => row.info.id),
              })
            : []
        const pendingPermissions = await pendingPermissionsForConversation(session.projectID, sessionIDSet)
        const questionSnapshot = standaloneQuestionSnapshot(session.projectID, sessionIDSet, readPendingQuestions())
        const { pendingQuestions } = questionSnapshot
        const resolvedQuestions = questionSnapshot.resolvedQuestions.map((question) =>
          SessionResolvedQuestion.parse(question),
        )
        return c.json({
          board,
          pendingQuestions,
          resolvedQuestions,
          pendingPermissions,
          transcript: projectConversationTransportTranscript(transcript),
          events: executionEvents.map(protocolSessionEvent),
          view,
          turnArtifacts,
          agentView,
          history,
        })
      },
    )
    .get(
      "/:sessionID/conversation/history",
      describeRoute({
        summary: "Page older session conversation transcript",
        description: "Read a bounded page of the session tree or just the named session. Omit the cursor for the newest page.",
        operationId: "session.conversation.history",
        responses: {
          200: {
            description: "Session conversation history page",
            content: { "application/json": { schema: resolver(SessionConversationHistoryPage) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", HttpSessionHistoryQuery),
      async (c) => {
        const { id: sessionID, projectID, kind } = await getActiveProjectSession(c.req.valid("param").sessionID)
        const query = c.req.valid("query")
        const sessionIDs = query.scope === "session"
          ? [sessionID]
          : await Session.treeInProject({ sessionID, projectID })
        const { transcript, history } = await sessionConversationPage(sessionIDs, query.limit, query.before)
        const agentSessions = listConversationAgentSessionsForSessionTree({ sessionID, projectID })
        const view = projectConversationView({ transcript, ledgerSessions: agentSessions })
        // Standalone pages own the input occurrences projected from their messages.
        const events = sessionConversationExecutionEvents(view).map(protocolSessionEvent)
        return c.json({
          turnArtifacts: kind === "mission"
            ? projectMissionTurnArtifacts({ sessionIDs, messageIDs: transcript.map(row => row.info.id) })
            : [],
          transcript: projectConversationTransportTranscript(transcript),
          events,
          agentView: projectHistoryAgentView(transcript, events, agentSessions),
          view,
          history,
        })
      },
    )
}
