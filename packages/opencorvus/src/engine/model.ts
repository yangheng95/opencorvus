import { UserUploadList } from "./upload-schema"
import z from "zod"
import { EvidenceLocatorListSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { BusEvent } from "@/bus/bus-event"
import {
  TaskStopRequestedBusPayload,
  TaskStopSettledPayload,
  TASK_STOP_REQUESTED_EVENT_TYPE,
  TASK_STOP_SETTLED_EVENT_TYPE,
} from "@/engine/cancellation-origin"
import { ENGINE_ARTIFACT_KINDS } from "@/engine/engine.sql"
import { AGENT_COORDINATION_DECISIONS } from "@/engine/agent-coordination-decision"
import { Identifier } from "@/id/id"
import { MailboxAcknowledgementPayload, MailboxAgentMessagePayload } from "@/engine/mailbox-event"
import { TEAM_BOARD_EVENT_TYPE, TEAM_MESSAGE_EVENT_TYPE, TeamBoardEventPayload, TeamMessagePayload } from "@/engine/team-collaboration-event"
import { CheckConfig } from "./check-config"
import { Interaction, Artifact, AgentExecutionOccurrence, TaskExecutionProjection, TaskBoard, TaskEvent } from "./model-task"

export {
  Budget,
  CreateTaskInput,
  CreateTaskInputShape,
  withNonEmptyTaskRequest,
  TaskActivityStatus,
  Task,
  Goal,
  Interaction,
  Artifact,
  ReplyInteractionInput,
  RejectInteractionInput,
  UserReplyInteractionInput,
  UserRejectInteractionInput,
  UpdateGoalTitleInput,
  GoalMutationResult,
  ReplaceGoalContractInput,
  UpdateTaskChecksInput,
  TaskAccepted,
  TaskMessageInput,
  TaskMessageResult,
  TaskOperatorModelContext,
  TaskBrief,
  AgentInvocationNode,
  AgentInvocationEdge,
  SessionInvocationTopology,
  AgentExecutionLifecycleEvent,
  AgentExecutionOccurrence,
  TaskStopBoundary,
  TaskExecutionProjection,
  TaskRootIngressDebugProjection,
  TaskBoard,
  Progress,
  ProjectBoard,
  GlobalTaskBoard,
  TaskEvent,
} from "./model-task"
export {
  TaskConversationSessionView,
  ConversationTurnArtifactSummary,
  ConversationTurnArtifactDetail,
  TaskConversationBoard,
  TaskConversationHydration,
  SessionPendingQuestion,
  SessionEvent,
  SessionResolvedQuestion,
  SessionConversationConnectionSnapshot,
  SessionConnectedEvent,
  SessionProtocolEventType,
  SessionProtocolEvent,
  SessionStreamEvent,
  SessionConversationHydration,
  SessionConversationHistoryPage,
  TaskConversationEventPage,
  TaskConversationHistoryPage,
  TaskConversationSessionPage,
  AgentSessionOperatorSteerInput,
  AgentSessionOperatorSteerResult,
  AgentSessionCancelResult,
} from "./model-conversation"
export { UserUploadInput, UserUploadList, UserUploadBytesList } from "./upload-schema"
export { CheckConfig, NamedCheckConfig, NamedCheckFamily } from "./check-config"


/** AgentTrace event surfaced to the overlay debug panel. Shape mirrors what
 *  the trace JSONL writer persists; payload is open-ended (`record<string, any>`)
 *  because llm_request / agent_turn / helper_llm_call carry different
 *  fields and the UI renders them with kind-aware components. */
export const TraceEvent = z.object({
  ts: z.number(),
  kind: z.string(),
  sessionID: z.string().optional(),
  parentSessionID: z.string().optional(),
  taskID: z.string().optional(),
  agentName: z.string().optional(),
  agentMode: z.string().optional(),
  payload: z.record(z.string(), z.any()).optional(),
})

export const TraceEventList = z.object({
  ok: z.literal(true),
  events: TraceEvent.array(),
  /** Resolved trace directory the server reads from. Surfaced so the overlay's
   *  empty state can show the operator WHICH directory was scanned — the
   *  "events:[]" failure mode otherwise hides a path mismatch (e.g. overlay
   *  bound to project root while agents wrote traces in a benchmark temp dir
   *  via OPENCORVUS_AGENT_TRACE_DIR override). */
  traceDir: z.string(),
  /** Whether AgentTrace.isEnabled() returned true. False = no traces are
   *  being written regardless of dir resolution; OPENCORVUS_AGENT_TRACE=0
   *  was set on the server process. */
  enabled: z.boolean(),
})

export const ReviewStreamPhase = z.literal("integrity")
export const ReviewStreamStep = z.enum(["manifest", "runtime", "visual", "specialist", "agent", "post_repair"])

export const Event = {
  TaskCreated: BusEvent.define("task.created", z.object({ taskID: Identifier.schema("task"), summary: z.string() }), {
    tier: 3,
  }),
  TaskUpdated: BusEvent.define("task.updated", z.object({
    taskID: Identifier.schema("task"),
    summary: z.string(),
    archiveUpdated: z.literal(true).optional(),
  }), {
    tier: 3,
  }),
  TaskDeleted: BusEvent.define(
    "task.deleted",
    z
      .object({ taskID: Identifier.schema("task"), summary: z.string() })
      .strict(),
    { tier: 2 },
  ),
  ArtifactPersisted: BusEvent.define(
    "artifact.persisted",
    z.object({
      taskID: Identifier.schema("task"),
      artifactID: Identifier.schema("artifact"),
      kind: z.enum(ENGINE_ARTIFACT_KINDS),
      catalogRevision: z.number().int().positive(),
    }),
    { tier: 3 },
  ),
  TaskStopRequested: BusEvent.define(TASK_STOP_REQUESTED_EVENT_TYPE, TaskStopRequestedBusPayload, {
    tier: 3,
  }),
  TaskStopSettled: BusEvent.define(
    TASK_STOP_SETTLED_EVENT_TYPE,
    TaskStopSettledPayload.extend({ taskID: Identifier.schema("task") }),
    { tier: 2 },
  ),
  TaskSettled: BusEvent.define(
    "task.settled",
    z
      .object({
        taskID: Identifier.schema("task"),
        ingressID: Identifier.schema("artifact"),
        dispositionID: Identifier.schema("artifact"),
        assistantMessageID: Identifier.schema("message").optional(),
        summary: z.string(),
      })
      .strict(),
    { tier: 2 },
  ),
  TaskInfrastructureFailed: BusEvent.define(
    "task.infrastructure.failed",
    z.object({
      taskID: Identifier.schema("task"),
      component: z.string().min(1),
      operation: z.string().min(1),
      summary: z.string().min(1),
      details: z.string().min(1),
      errorName: z.string().min(1).optional(),
      evidenceLocators: EvidenceLocatorListSchema.length(1),
    }),
    { tier: 1 },
  ),
  /** User rewound the task timeline to a specific anchor event. Events
   *  with time_created > cursorTime are filtered from UI-facing queries.
   *  Overlay subscribers reload their filtered view on receipt. */
  TaskRewound: BusEvent.define(
    "task.rewound",
    z.object({
      taskID: Identifier.schema("task"),
      cursorTime: z.number().int().nonnegative(),
      anchorEventID: z.string().optional(),
      reason: z.string().optional(),
      anchorKind: z.enum(["cursorTime", "message"]),
    }),
  ),
  InteractionRequested: BusEvent.define(
    "interaction.requested",
    z.object({
      taskID: Identifier.schema("task"),
      interactionID: Identifier.schema("interaction"),
      requestType: Interaction.shape.type,
      summary: z.string(),
    }),
    { tier: 1, badge: true },
  ),
  InteractionResolved: BusEvent.define(
    "interaction.resolved",
    z.object({
      taskID: Identifier.schema("task"),
      interactionID: Identifier.schema("interaction"),
      status: z.enum(["answered", "rejected", "expired"]),
      summary: z.string(),
    }),
  ),
  TaskMessageRecorded: BusEvent.define(
    "task.message",
    z.object({
      taskID: Identifier.schema("task"),
      source: z.string(),
      summary: z.string(),
      messageID: Identifier.schema("message"),
    }),
    { tier: 3 },
  ),
  MessageInjected: BusEvent.define(
    "message.injected",
    z.object({
      taskID: Identifier.schema("task"),
      text: z.string(),
      summary: z.string(),
    }),
  ),
  MailboxMessage: BusEvent.define("mailbox.message", MailboxAgentMessagePayload, (payload) =>
    payload.attention || payload.category === "notification" ? { tier: 2 } : { tier: 3 },
  ),
  MailboxAcknowledged: BusEvent.define("mailbox.acknowledged", MailboxAcknowledgementPayload, { tier: 3 }),
  TeamMessage: BusEvent.define(TEAM_MESSAGE_EVENT_TYPE, TeamMessagePayload, { tier: 3 }),
  TeamBoardEvent: BusEvent.define(TEAM_BOARD_EVENT_TYPE, TeamBoardEventPayload, { tier: 3 }),
  AgentCoordinationRequested: BusEvent.define(
    "agent.coordination.requested",
    z.object({
      taskID: Identifier.schema("task"),
      requestID: Identifier.schema("artifact"),
      sessionID: Identifier.schema("session"),
      agent: z.string(),
      blocking: z.boolean(),
      severity: z.enum(["info", "blocked", "failure"]),
      summary: z.string(),
    }),
    { tier: 2 },
  ),
  AgentCoordinationResponded: BusEvent.define(
    "agent.coordination.responded",
    z.object({
      taskID: Identifier.schema("task"),
      requestID: Identifier.schema("artifact"),
      responseID: Identifier.schema("artifact"),
      actionID: Identifier.schema("artifact"),
      sessionID: Identifier.schema("session"),
      decision: z.enum(AGENT_COORDINATION_DECISIONS),
      summary: z.string(),
    }),
    { tier: 2 },
  ),
  AgentCoordinationActionUpdated: BusEvent.define(
    "agent.coordination.action",
    z.object({
      taskID: Identifier.schema("task"),
      requestID: Identifier.schema("artifact"),
      responseID: Identifier.schema("artifact"),
      actionID: Identifier.schema("artifact"),
      sessionID: Identifier.schema("session"),
      action: z.enum(["cancel_worker", "redispatch_worker", "ask_user"]),
      status: z.enum(["pending", "completed", "failed", "superseded"]),
      summary: z.string(),
    }),
    { tier: 2 },
  ),
  ReviewStreamStarted: BusEvent.define(
    "review.stream.started",
    z.object({
      taskID: Identifier.schema("task"),
      reviewID: z.string().min(1),
      phase: ReviewStreamPhase,
      sessionID: z.string().optional(),
      agentID: z.string().min(1),
    }),
    { tier: 3 },
  ),
  ReviewStreamProgress: BusEvent.define(
    "review.stream.progress",
    z.object({
      taskID: Identifier.schema("task"),
      reviewID: z.string().min(1),
      phase: ReviewStreamPhase,
      agentID: z.string().min(1),
      currentStep: ReviewStreamStep.optional(),
      activity: z.string().optional(),
      reviewerID: z.string().optional(),
      roundID: z.string().optional(),
      attempt: z.number(),
      elapsedMs: z.number(),
      summary: z.string().optional(),
    }),
    { tier: 3 },
  ),
  ReviewStreamChunk: BusEvent.define(
    "review.stream.chunk",
    z.object({
      taskID: Identifier.schema("task"),
      reviewID: z.string().min(1),
      phase: ReviewStreamPhase,
      agentID: z.string().min(1),
      kind: z.literal("reasoning"),
      delta: z.string(),
      attempt: z.number(),
    }),
    { tier: 3 },
  ),
}
