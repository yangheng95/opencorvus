import { BuildFileObservation } from "@/snapshot/types"
import z from "zod"
import { PermissionRequest } from "@/permission/types"
import {
  ArtifactCatalogEntrySchema,
  ArtifactCatalogProviderErrorSchema,
  ArtifactProducerSchema,
  ArtifactReadLocatorSchema,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { TaskArtifactRefSchema } from "@opencorvus-ai/plugin/task-artifact"
import { CONVERSATION_AGENT_ACTIVITY_STATUSES, VisibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import { BusEvent } from "@/bus/bus-event"
import { SessionInbox } from "@/session/inbox"
import { Identifier } from "@/id/id"
import { Message } from "@/session/message"
import { Request as QuestionRequest } from "@/question/types"
import { Todo } from "@/session/todo"
import { FileDiff } from "@/snapshot/types"
import { Artifact, AgentExecutionOccurrence, TaskExecutionProjection, TaskBoard, TaskEvent } from "./model-task"

const MessageVisibleWithPartsArray = z.lazy(() => Message.VisibleWithParts.array())
const ConversationSourceActivityIdentity = {
  id: z.string().min(1),
  messageID: z.string().min(1),
  orderKey: z.string().min(1),
}

const TaskConversationAgentActivityItem = z.discriminatedUnion("type", [
  z.object({
    id: z.string().min(1),
    messageID: z.string().min(1),
    orderKey: z.string().min(1),
    type: z.literal("text"),
    text: z.string().min(1),
  }),
  z.object({
    id: z.string().min(1),
    messageID: z.string().min(1),
    orderKey: z.string().min(1),
    type: z.literal("tool"),
    tool: z.string().min(1),
    callID: z.string().min(1).optional(),
    state: z.record(z.string(), z.unknown()),
  }),
  z.object({
    id: z.string().min(1),
    messageID: z.string().min(1),
    orderKey: z.string().min(1),
    type: z.literal("patch"),
    files: z.array(z.unknown()),
  }),
  z.object({
    id: z.string().min(1),
    messageID: z.string().min(1),
    orderKey: z.string().min(1),
    type: z.literal("file"),
    filename: z.string().min(1),
  }),
  z.object({
    id: z.string().min(1),
    messageID: z.string().min(1),
    orderKey: z.string().min(1),
    type: z.literal("part-error"),
    title: z.string().min(1).optional(),
    message: z.string().min(1),
  }),
  Message.SourceUrlPayload.pick({ type: true, sourceId: true, url: true, title: true }).extend(
    ConversationSourceActivityIdentity,
  ),
  Message.SourceDocumentPayload.pick({
    type: true,
    sourceId: true,
    mediaType: true,
    title: true,
    filename: true,
  }).extend(ConversationSourceActivityIdentity),
  Message.SourceFilePayload.pick({ type: true, sourceId: true, path: true, title: true, range: true }).extend(
    ConversationSourceActivityIdentity,
  ),
])

const TaskConversationSessionViewBase = z.object({
  sessionID: z.string(),
  agentID: z.string(),
  memberName: z.string().min(1).optional(),
  memberResponsibility: z.string().min(1).optional(),
  memberBoundary: z.string().min(1).optional(),
  memberOwnedPaths: z.array(z.string().min(1)).optional(),
  orderKey: z.string().min(1),
  stage: z.string(),
  parentSessionID: z.string().optional(),
  messageIDs: z.array(z.string()),
  lastDisplayMessageID: z.string().optional(),
  firstMessageTime: z.number(),
  lastMessageTime: z.number(),
  firstObservedAt: z.number().optional(),
  lastObservedAt: z.number().optional(),
  status: z.enum(CONVERSATION_AGENT_ACTIVITY_STATUSES).optional(),
  activity: TaskConversationAgentActivityItem.array(),
  todos: Todo.Info.array(),
  todoUpdatedAt: z.number().int().nonnegative(),
  errorReason: z.string().min(1).optional(),
  inputPreview: z
    .object({
      text: z.string(),
      messageID: z.string(),
      observedAt: z.number(),
      source: z.literal("user_message"),
    })
    .optional(),
  placement: z.literal("top_level"),
})

export const TaskConversationSessionView = z.union([
  TaskConversationSessionViewBase.extend({
    executionID: Identifier.schema("message"),
    inputMessageID: Identifier.schema("message"),
  })
    .strict()
    .refine((value) => value.executionID === value.inputMessageID, {
      message: "executionID must equal the canonical inputMessageID occurrence identity",
      path: ["executionID"],
    }),
  TaskConversationSessionViewBase.strict(),
])

const TaskConversationMessageView = z.object({
  messageID: z.string(),
  inputMessageID: Identifier.schema("message"),
  orderKey: z.string().min(1),
  sessionID: z.string(),
  sessionAgentID: z.string(),
  agentID: z.string(),
  stage: z.string(),
  parentSessionID: z.string().optional(),
  time: z.number(),
  placement: z.literal("top_level"),
})

const TaskConversationView = z.object({
  topLevelSessionIDs: z.array(z.string()),
  sessions: TaskConversationSessionView.array(),
  messages: TaskConversationMessageView.array(),
})

const TaskConversationAgentView = z.object({
  topLevelExecutionIDs: z.array(Identifier.schema("message")),
  sessions: TaskConversationSessionView.array(),
  messages: TaskConversationMessageView.array(),
})

export const ConversationTurnArtifactSummary = z
  .object({
    messageID: Identifier.schema("message"),
    userMessageID: Identifier.schema("message"),
    task: z
      .object({
        id: Identifier.schema("task"),
        title: z.string(),
        status: z.enum(["settled", "stopped"]),
        reason: z.string().optional(),
        catalogAvailable: z.boolean(),
      })
      .strict(),
    scope: z.enum(["task", "mission"]),
    settlementEventID: Identifier.schema("protocol_event"),
  })
  .strict()

export const ConversationTurnArtifactDetail = z
  .object({
    messageID: Identifier.schema("message").nullable(),
    declaredOutputs: z.array(
      z
        .object({
          declarationLocator: ArtifactReadLocatorSchema,
          producer: ArtifactProducerSchema.nullable(),
          label: z.string(),
          artifactType: z.string().optional(),
          resources: TaskArtifactRefSchema.array(),
        })
        .strict(),
    ),
    entries: ArtifactCatalogEntrySchema.array(),
    catalogComplete: z.boolean(),
    providerErrors: ArtifactCatalogProviderErrorSchema.array(),
  })
  .strict()

const TaskConversationEventReplay = z.object({
  cursor: z.number().int().nonnegative(),
  latestSequence: z.number().int().nonnegative(),
  complete: z.boolean(),
  limit: z.number().int().positive(),
  sinceTimestamp: z.number().nullable().optional(),
})

const TaskConversationHistoryState = z.object({
  oldestTimestamp: z.number().nullable(),
  oldestOrderKey: z.string().nullable(),
  oldestMessageID: z.string().nullable().optional(),
  hasMore: z.boolean(),
  limit: z.number().int().positive(),
})

export const TaskConversationBoard = TaskBoard.extend({
  artifacts: Artifact.omit({ payload: true }).strict().array(),
  buildObservations: z.array(z.object({
    id: Identifier.schema("artifact"),
    session_id: z.string().nullable(),
    task_id: z.string(),
    contribution_commit_ref: z.string().nullable(),
    published_commit_ref: z.string().nullable(),
    diff_base_ref: z.string().nullable(),
    diff_head_ref: z.string().nullable(),
    diffs: BuildFileObservation.array(),
  })),
  executionProjection: TaskExecutionProjection.extend({
    total: z.number().int().nonnegative(),
    occurrences: AgentExecutionOccurrence.omit({ events: true }).strict().array(),
  }),
})

export const TaskConversationHydration = z.object({
  lastSequence: z.number().int().nonnegative(),
  activity: z.object({
    runStartedAt: z.number().int().nonnegative(),
    elapsedMs: z.number().int().nonnegative(),
    observedAt: z.number().int().nonnegative(),
    active: z.boolean(),
  }),
  board: TaskConversationBoard,
  transcript: MessageVisibleWithPartsArray,
  events: TaskEvent.array(),
  eventReplay: TaskConversationEventReplay,
  history: TaskConversationHistoryState,
  agentView: TaskConversationAgentView,
  view: TaskConversationView,
  turnArtifacts: ConversationTurnArtifactSummary.array(),
})

const SessionBoardEnvelope = z.object({
  kind: z.literal("session"),
  sessionID: z.string(),
  status: z.string(),
  composerReferences: VisibleComposerReferences,
  title: z.string().nullable().optional(),
  directory: z.string().nullable().optional(),
  selectedTaskID: z.string().nullable().optional(),
  changes: z.array(
    z.object({
      file: z.string(),
      before: z.string().optional(),
      after: z.string().optional(),
      additions: z.number(),
      deletions: z.number(),
      status: z.enum(["added", "deleted", "modified"]).optional(),
    }),
  ),
})

const SessionPendingPermission = PermissionRequest.safeExtend({ orderKey: z.string().min(1) })

export const SessionPendingQuestion = QuestionRequest.extend({
  orderKey: z.string().min(1),
})

const SessionEventEnvelope = z.object({
  event_id: z.string(),
  session_id: z.string(),
  orderKey: z.string().min(1),
  emittedAt: z.number().int().positive(),
  timestamp: z.number(),
  sequence: z.number().int().nonnegative().optional(),
  summary: z.string(),
  notify: BusEvent.NotifyDescriptorSchema.optional(),
})

const SessionEvent = SessionEventEnvelope.extend({
  type: z.string(),
  payload: z.record(z.string(), z.any()),
})

export const SessionResolvedQuestion = SessionEvent.extend({
  type: z.enum(["question.replied", "question.rejected", "question.expired", "question.abandoned"]),
  payload: z.object({ request: SessionPendingQuestion }).catchall(z.unknown()),
}).meta({ ref: "SessionResolvedQuestion" })

export const SessionConversationConnectionSnapshot = z
  .object({
    changes: FileDiff.array(),
    pendingPermissions: SessionPendingPermission.array(),
    pendingQuestions: SessionPendingQuestion.array(),
    resolvedQuestions: SessionResolvedQuestion.array(),
    transcript: z.array(
      z.object({
        info: z.intersection(
          Message.VisibleInfo,
          z.object({
            channel: z.string(),
            resolvedRole: z.string(),
            agentID: z.string(),
            sessionAgentID: z.string(),
            originSource: z.string(),
            parentSessionID: z.string().optional(),
            participantEvidence: z.any().optional(),
          }),
        ),
        parts: z.array(Message.VisiblePart),
      }),
    ),
    view: TaskConversationView,
    agentView: TaskConversationAgentView,
    history: TaskConversationHistoryState,
    inbox: SessionInbox.View.optional(),
  })
  .meta({ ref: "SessionConversationConnectionSnapshot" })

export const SessionConnectedEvent = SessionEventEnvelope.extend({
  type: z.literal("session.connected"),
  payload: z.object({
    sessionID: z.string(),
    conversationSnapshot: SessionConversationConnectionSnapshot,
  }),
}).meta({ ref: "SessionConnectedEvent" })

export const SessionProtocolEventType = z.enum([
  "agent.execution.lifecycle",
  "config.changed",
  "message.updated",
  "message.moved",
  "message.removed",
  "message.part.updated",
  "message.part.delta",
  "message.part.removed",
  "permission.asked",
  "permission.replied",
  "permission.terminated",
  "question.asked",
  "question.replied",
  "question.rejected",
  "question.expired",
  "question.abandoned",
  "session.diff",
  "session.deleted",
  "session.error",
  "session.heartbeat",
  "session.inbox.updated",
])

export const SessionProtocolEvent = SessionEventEnvelope.extend({
  type: SessionProtocolEventType,
  payload: z.record(z.string(), z.any()),
}).meta({ ref: "SessionProtocolEvent" })

export const SessionStreamEvent = z
  .discriminatedUnion("type", [SessionConnectedEvent, SessionProtocolEvent])
  .meta({ ref: "SessionStreamEvent" })

export const SessionConversationHydration = z.object({
  board: SessionBoardEnvelope,
  pendingQuestions: SessionPendingQuestion.array(),
  resolvedQuestions: SessionResolvedQuestion.array(),
  pendingPermissions: SessionPendingPermission.array(),
  transcript: MessageVisibleWithPartsArray,
  events: SessionEvent.array(),
  history: TaskConversationHistoryState,
  agentView: TaskConversationAgentView,
  view: TaskConversationView,
  turnArtifacts: ConversationTurnArtifactSummary.array(),
})

export const SessionConversationHistoryPage = z.object({
  turnArtifacts: ConversationTurnArtifactSummary.array(),
  agentView: TaskConversationAgentView,
  transcript: MessageVisibleWithPartsArray,
  events: SessionEvent.array(),
  view: TaskConversationView,
  history: TaskConversationHistoryState,
})

export const TaskConversationEventPage = z.object({
  events: TaskEvent.array(),
  eventReplay: TaskConversationEventReplay,
})

export const TaskConversationHistoryPage = z.object({
  nextEventSequence: z.number().int().nonnegative().nullable().optional()
    .describe("Repeat the same history query with after_event_sequence until null."),
  turnArtifacts: ConversationTurnArtifactSummary.array(),
  agentView: TaskConversationAgentView,
  transcript: MessageVisibleWithPartsArray,
  events: TaskEvent.array(),
  view: TaskConversationView,
  history: TaskConversationHistoryState,
})

export const TaskConversationSessionPage = TaskConversationHistoryPage.omit({ agentView: true, turnArtifacts: true }).extend({
  removedMessageIDs: z.array(Identifier.schema("message")),
  lastLiveSequence: z.number().int().nonnegative(),
  liveEpoch: z.number().int().positive(),
  transcriptMode: z.enum(["snapshot", "delta"]),
})

export const AgentSessionOperatorSteerInput = z
  .object({
    request_id: Identifier.schema("artifact").describe(
      "Caller-generated stable operator-steer occurrence ID. Generate it before the first attempt and reuse it only for an exact retry of the same task, target session, and canonical message after a lost response. Exact replay returns the original receipt; changed semantics return OperatorSteerRequestConflictError (HTTP 409). The server never generates this ID for the caller.",
    ),
    message: z
      .string()
      .trim()
      .min(1)
      .describe("Canonical operator steer message bound to request_id; an exact retry must send the same message."),
  })
  .strict()
  .describe("A caller-owned idempotent operator-steer occurrence for one task and target session.")

export const AgentSessionOperatorSteerResult = z.object({
  task_id: Identifier.schema("task"),
  session_id: Identifier.schema("session"),
  request_id: Identifier.schema("artifact"),
  wake_status: z.literal("accepted"),
})

export const AgentSessionCancelResult = z.object({
  task_id: Identifier.schema("task"),
  session_id: Identifier.schema("session"),
  cancelled: z.boolean(),
})
