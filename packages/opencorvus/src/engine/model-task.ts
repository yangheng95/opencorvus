import { authoredInputOpenApiBranches, hasAuthoredInput } from "@/control/message-schema"
import { UserUploadList, TaskAttachment } from "./upload-schema"
import z from "zod"
import { InteractionUserInput } from "@/memory/interaction-user-input"
import { ProductPillarSchema } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import { CrossTaskArtifactSourceListSchema, EngineArtifactLocatorSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { BusEvent } from "@/bus/bus-event"
import { TaskCancellationProjection } from "@/engine/cancellation-origin"
import { ENGINE_ARTIFACT_KINDS } from "@/engine/engine.sql"
import { Identifier } from "@/id/id"
import { ChannelId } from "@/channel/catalog"
import { validateChannelDestination } from "@opencorvus-ai/channel-config"
import { nonBlankUntrimmedUnicodeString } from "@/util/unicode-schema"
import { TaskTeamSnapshotSchema } from "@/engine/team-collaboration-event"
import { Message } from "@/session/message"
import { StreamRequestIdentity } from "@/session/stream-request"
import { PermissionDecision } from "@/permission/decision"
import { Answer as QuestionAnswer } from "@/question/types"
import { isModelReference } from "@/provider/model-ref"
import { SESSION_KINDS } from "@/session/session.sql"
import { ExpertSquadPackageRevisionBindingSchema } from "./expert-squad-package-revision-binding"
import { CheckConfig } from "./check-config"
import { AcceptanceSpecSchema } from "@/acceptance/types"
import { RequirementSchema } from "@/requirements/types"

export const Budget = z
  .object({
    maxExecutorGroups: z.number().int().positive(),
  })
  .strict()

const ChannelBinding = z
  .object({
    platform: ChannelId,
    channel: nonBlankUntrimmedUnicodeString(),
    thread: nonBlankUntrimmedUnicodeString(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .superRefine((binding, ctx) => {
    const issue = validateChannelDestination({
      platform: binding.platform,
      channel: binding.channel,
      thread: binding.thread,
    })
    if (issue) {
      ctx.addIssue({
        code: "custom",
        path: [issue.field],
        message: issue.message,
      })
    }
  })


export const CreateTaskInputShape = z
  .object({
    project: z.string().optional(),
    /**
     * Canonical execution repository for this Task. The Task remains owned by
     * the caller's durable project namespace, while every Session and tool cwd
     * is bound to this exact registered directory.
     */
    directory: z.string().trim().min(1).optional(),
    requestID: z.string().trim().min(1).max(200).optional(),
    artifactSources: CrossTaskArtifactSourceListSchema.optional(),
    source: z.string().optional(),
    productPillar: ProductPillarSchema,
    model: z
      .string()
      .refine(isModelReference, {
        message: 'Model must be in the format "provider/model".',
      })
      .optional(),
    variant: z.string().trim().min(1).optional(),
    title: z.string().trim().max(200).optional(),
    request: z.string(),
    /** File attachments (images / PDF / text / audio / video). The preferred
     *  form is the canonical URL returned by POST /attachment. External API
     *  callers may still submit raw base64, which is materialized once at this
     *  boundary; every downstream layer uses references. */
    attachments: UserUploadList.optional(),
    // User-facing priority metadata. It affects Work Ledger presentation; it
    // does not grant Host scheduling authority over Task execution.
    priority: z.enum(["critical", "high", "normal", "low"]).optional(),
    promptProfile: z
      .string()
      .min(1)
      .describe(
        "Exact manually selected or creator-selected Expert Squad identity. Automatic natural-language creators search and inspect installed candidates first, then choose Dynamic only when none is very well matched. Task creation freezes this identity; it never performs hidden semantic routing.",
      ),
    expectedPackageDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    budget: Budget.optional(),
    checks: CheckConfig.optional(),
    channelBinding: ChannelBinding.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()

export function withNonEmptyTaskRequest<T extends z.ZodType<{ request: string; attachments?: readonly unknown[] }>>(
  schema: T,
) {
  return schema
    .refine((input) => hasAuthoredInput(input.request, input.attachments), {
      path: ["request"],
      message: "Task request must be non-empty unless attachments are provided",
    })
    .meta({
      anyOf: authoredInputOpenApiBranches("request"),
    })
}

export const CreateTaskInput = withNonEmptyTaskRequest(CreateTaskInputShape)

/** Public HTTP Task creation schema excludes Mission-only cross-Task Artifact imports. */
export const PublicCreateTaskInput = withNonEmptyTaskRequest(
  CreateTaskInputShape.omit({ artifactSources: true }).strict(),
)

export const TaskActivityStatus = z.enum(["running", "inactive"])
export type TaskActivityStatus = z.infer<typeof TaskActivityStatus>

export const Task = z.object({
  id: Identifier.schema("task"),
  orderKey: z.string().min(1),
  projectID: z.string(),
  directory: z.string().optional(),
  sessionID: Identifier.schema("session").nullable().optional(),
  requestID: z.string().optional(),
  source: z.string(),
  productPillar: ProductPillarSchema,
  title: z.string(),
  request: z.string(),
  status: TaskActivityStatus,
  cancellation: TaskCancellationProjection.optional(),
  priority: z.enum(["critical", "high", "normal", "low"]),
  packageRevisionBinding: ExpertSquadPackageRevisionBindingSchema,
  blockingReason: z.string().optional(),
  budget: Budget.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  /** Persisted attachment references carried from task creation. */
  attachments: TaskAttachment.array().optional(),
  time: z.object({
    created: z.number(),
    updated: z.number(),
    started: z.number(),
    archived: z.number().optional(),
  }),
})

const TaskListTask = Task.pick({
  id: true,
  orderKey: true,
  projectID: true,
  directory: true,
  sessionID: true,
  requestID: true,
  source: true,
  productPillar: true,
  title: true,
  status: true,
  priority: true,
  packageRevisionBinding: true,
  time: true,
})

export const Interaction = z.object({
  id: Identifier.schema("interaction"),
  taskID: Identifier.schema("task"),
  orderKey: z.string().min(1),
  responseOrderKey: z.string().min(1).optional(),
  sessionID: Identifier.schema("session").nullable().optional(),
  externalID: z.string(),
  type: z.enum(["permission", "question"]),
  status: z.enum(["pending", "answered", "rejected", "expired"]),
  title: z.string(),
  body: z.string(),
  payload: z.record(z.string(), z.unknown()).optional(),
  response: z.record(z.string(), z.unknown()).optional(),
  time: z.object({
    created: z.number(),
    updated: z.number(),
    resolved: z.number().optional(),
  }),
})

export const Artifact = z.object({
  id: Identifier.schema("artifact"),
  taskID: Identifier.schema("task"),
  locator: EngineArtifactLocatorSchema,
  kind: z.enum(ENGINE_ARTIFACT_KINDS),
  label: z.string(),
  payload: z.record(z.string(), z.unknown()).optional(),
  time: z.object({
    created: z.number(),
    updated: z.number(),
  }),
})

const ProgressSnapshot = z.object({
  id: Identifier.schema("progress"),
  taskID: Identifier.schema("task"),
  summary: z.string(),
  payload: z.record(z.string(), z.unknown()).optional(),
  time: z.object({
    created: z.number(),
    updated: z.number(),
  }),
})

/** Session prompts physically owned by this process for one Task. */
const OwnedPromptSession = z.object({
  sessionID: Identifier.schema("session"),
  kind: z.string(),
  lastActivityMs: z.number(),
})

export const ReplyInteractionInput = z.object({
  decision: PermissionDecision.optional(),
  autoReply: z.boolean(),
  message: z.string().optional(),
  answers: z.array(QuestionAnswer).optional(),
})

export const RejectInteractionInput = z.object({
  autoReply: z.boolean(),
  message: z.string().optional(),
})

export const UserReplyInteractionInput = ReplyInteractionInput.omit({ autoReply: true }).extend({
  userInput: InteractionUserInput,
})

export const UserRejectInteractionInput = RejectInteractionInput.omit({ autoReply: true }).extend({
  userInput: InteractionUserInput,
})

export const UpdateGoalTitleInput = z
  .object({
    title: z.string().min(1),
  })
  .strict()

export const GoalMutationResult = z
  .object({
    goalID: Identifier.schema("goal"),
    supersedeOf: Identifier.schema("goal").optional(),
    goalGraphProjectionArtifactLocator: EngineArtifactLocatorSchema,
  })
  .strict()

export const ReplaceGoalContractInput = z
  .object({
    title: z.string().min(1),
    acceptance_specs: z.array(AcceptanceSpecSchema).min(1),
  })
  .strict()

export const UpdateTaskChecksInput = z
  .object({
    checks: CheckConfig,
  })
  .strict()

export const TaskAccepted = z.object({
  task_id: Identifier.schema("task"),
  project_id: z.string().min(1),
  directory: z.string().min(1),
})

export const TaskMessageInput = z
  .object({
    requestID: z.string().trim().min(1).max(200).optional(),
    text: z.string(),
    source: z.string().min(1),
    model: z
      .string()
      .refine(isModelReference, {
        message: 'Model must be in the format "provider/model".',
      })
      .optional(),
    variant: z.string().trim().min(1).nullable().optional(),
    user_id: z.string().optional(),
    attachments: UserUploadList.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    /** Overlay bridge envelope fields. They identify how a rendered message was
     *  displayed, not what the operator asked. The task service accepts them so
     *  replay/resume clients can reuse bridge-stamped message objects, but task
     *  semantics still come only from `text`, `source`, `user_id`, and
     *  `attachments`. */
    resolvedRole: z.string().optional(),
    channel: z.string().optional(),
  })
  .strict()
  .refine(input => hasAuthoredInput(input.text, input.attachments), {
    path: ["text"],
    message: "Task message requires text or an attachment",
  })
  .meta({
    anyOf: authoredInputOpenApiBranches("text"),
  })

const TaskMessageUserInfo = z.lazy(() =>
  Message.User.extend({
    orderKey: z.string().min(1),
    resolvedRole: z.string().min(1),
    channel: z.string().min(1),
    agentID: z.string().min(1),
    sessionAgentID: z.string().min(1),
    originSource: z.string(),
  }).meta({
    ref: "TaskMessageUserInfo",
  }),
)
const TaskMessageUserPart = z.lazy(() =>
  Message.Part.and(
    z.object({
      orderKey: z.string().min(1),
    }),
  ).meta({
    ref: "TaskMessageUserPart",
  }),
)

export const TaskMessageResult = z.object({
  message: z.string(),
  wake_status: z.literal("accepted"),
  ingress_id: Identifier.schema("artifact").optional(),
  /** The persisted user `Message` row + parts the server just wrote.
   *  Returned so the overlay can insert the real message into its store
   *  immediately (no client-side synthetic placeholder; rule 22). The
   *  subsequent SSE `message.updated` / `message.part.updated` events
   *  carry the same ids and idempotently update the same rows. Absent
   *  when the task has no session_id (e.g. failed task short-circuit). */
  user_message: z
    .object({
      info: TaskMessageUserInfo,
      parts: z.array(TaskMessageUserPart),
    })
    .optional(),
})

export const TaskOperatorModelContext = z.object({
  taskID: Identifier.schema("task"),
  sessionID: Identifier.schema("session"),
  agent: z.string(),
  variant: z.string().optional(),
  model: z.object({
    providerID: z.string(),
    modelID: z.string(),
  }),
})

export const TaskBrief = z.object({
  content: z.string(),
  goals: z.array(
    z.object({
      description: z.string(),
      criteria: z.string(),
    }),
  ),
})

const TaskChannelBinding = z.object({
  id: z.string(),
  platform: z.string(),
  channel: z.string(),
  thread: z.string(),
  payload: z.record(z.string(), z.unknown()).optional(),
  time: z.object({
    created: z.number(),
    updated: z.number(),
  }),
})

const TaskBoardFailure = z.object({
  source: z.enum(["task", "interaction"]),
  title: z.string(),
  summary: z.string(),
})

const TaskBoardNextStep = z.object({
  kind: z.enum(["resolve_blocker", "observe", "review_acceptance", "message"]),
  title: z.string(),
  detail: z.string().optional(),
})

const TaskBoardOverview = z.object({
  headline: z.string(),
  summary: z.string(),
  currentFailure: TaskBoardFailure.optional(),
  nextStep: TaskBoardNextStep,
  controls: z.object({
    canCancel: z.boolean(),
  }),
})

const TaskBoardRequirement = z.object({
  id: z.string(),
  description: z.string(),
  acceptanceCriteria: RequirementSchema.shape.acceptance,
  nonGoals: RequirementSchema.shape.non_goals,
  type: z.enum(["explicit", "inferred", "system"]),
  priority: z.enum(["blocking", "advisory"]),
  claimingDeliverySliceRevisionIDs: z.array(Identifier.schema("goal")),
})

const TaskBoardArchitect = z.object({
  summary: z.string(),
  contractCount: z.number(),
  categories: z.array(z.string()),
  decisions: z
    .array(
      z.object({
        key: z.string(),
        value: z.string(),
        reason: z.string(),
        goalID: z.string().nullable(),
      }),
    )
    .optional(),
})

const TaskBoardDeliverySliceActivity = z.object({
  sessionIDs: z.array(Identifier.schema("session")),
  activeSessionIDs: z.array(Identifier.schema("session")),
  evidenceArtifactIDs: z.array(Identifier.schema("artifact")),
})

const TaskBoardDeliverySliceReviewAssociation = z.object({
  artifactID: Identifier.schema("artifact"),
  deliverySliceRevisionID: Identifier.schema("goal"),
  judgment: z.enum(["accepted", "rejected", "inconclusive"]),
})

const TaskBoardGoal = z.object({
  goalID: z.string(),
  deliverySliceID: Identifier.schema("goal"),
  deliverySliceRevisionID: Identifier.schema("goal"),
  revision: z.number().int().positive(),
  priorRevisionID: Identifier.schema("goal").optional(),
  orderKey: z.string().min(1),
  goalTitle: z.string(),
  goalObjective: z.string().optional(),
  kind: z.string(),
  ownedPaths: z.array(z.string()),
  activity: TaskBoardDeliverySliceActivity,
  reviewAssociations: TaskBoardDeliverySliceReviewAssociation.array(),
  orderIndex: z.number().int(),
  priority: z.enum(["blocking", "advisory"]),
  acceptanceSpecs: AcceptanceSpecSchema.array().optional(),
  /** Build observations attributed through exact dispatch lineage and owned paths. */
  contribution: z.object({
    observationArtifactIDs: z.array(Identifier.schema("artifact")),
    sessionIDs: z.array(Identifier.schema("session")),
    files: z.array(
      z.object({
        file: z.string().min(1),
        status: z.string().min(1),
        additions: z.number().int().nonnegative(),
        deletions: z.number().int().nonnegative(),
        isBinary: z.boolean(),
      }),
    ),
    contributionCommitRefs: z.array(z.string().min(1)),
    publishedCommitRefs: z.array(z.string().min(1)),
    diffRefs: z.array(
      z.object({
        base: z.string().min(1),
        head: z.string().min(1),
      }),
    ),
  }),
})

const TaskBoardProcessIncident = z.object({
  id: z.string().min(1),
  streamRequest: StreamRequestIdentity.optional(),
  source: z.enum(["session_stream", "execution_lifecycle", "infrastructure"]),
  sessionID: Identifier.schema("session").optional(),
  inputMessageID: Identifier.schema("message").optional(),
  processOccurrenceID: z.string().min(1).optional(),
  affectedExecutions: z
    .array(
      z.object({
        sessionID: Identifier.schema("session"),
        inputMessageID: Identifier.schema("message").optional(),
      }),
    )
    .optional(),
  errorName: z.string().min(1),
  message: z.string().optional(),
  assistantMessageID: Identifier.schema("message").optional(),
  emittedAt: z.number().int().positive(),
})

const AgentInvocationStatus = z.object({
  type: z.string(),
  reason: z.string().optional(),
  error: z.string().optional(),
  emittedAt: z.number(),
})

const AgentInvocationNode = z.object({
  sessionID: z.string(),
  orderKey: z.string().min(1),
  agent: z.string(),
  kind: z.enum(SESSION_KINDS),
  title: z.string().optional(),
  parentSessionID: z.string().optional(),
  parentAgentSessionID: z.string().optional(),
  time: z.object({
    created: z.number(),
    updated: z.number(),
  }),
})

const AgentInvocationEdge = z.object({
  fromSessionID: z.string(),
  toSessionID: z.string(),
  relation: z.literal("agent_call"),
  viaSessionIDs: z.array(z.string()).optional(),
})

const SessionInvocationTopology = z.object({
  taskID: Identifier.schema("task"),
  rootSessionID: z.string().optional(),
  nodes: AgentInvocationNode.array(),
  edges: AgentInvocationEdge.array(),
  topLevelSessionIDs: z.array(z.string()),
})

const AgentExecutionLifecycleEvent = z.object({
  eventID: Identifier.schema("protocol_event"),
  sequence: z.number().int().positive(),
  status: AgentInvocationStatus.omit({ emittedAt: true }),
  emittedAt: z.number().int().positive(),
})

export const AgentExecutionOccurrence = z.object({
  inputMessageID: Identifier.schema("message"),
  sessionID: Identifier.schema("session"),
  agent: z.string().min(1),
  kind: z.enum(SESSION_KINDS),
  preparedAt: z.number().int().positive().optional(),
  events: AgentExecutionLifecycleEvent.array(),
  latest: AgentExecutionLifecycleEvent.optional(),
})

const TaskStopBoundary = z.object({
  eventID: Identifier.schema("protocol_event"),
  settledAt: z.number().int().positive(),
})

export const TaskExecutionProjection = z.object({
  taskID: Identifier.schema("task"),
  occurrences: AgentExecutionOccurrence.array(),
  stopBoundaries: TaskStopBoundary.array(),
})

const TaskRootIngressReducerProjection = z.union([
  z.object({
    state: z.literal("host_fault"),
    reason: z.enum([
      "evidence_violation",
      "policy_drift",
      "decision_ambiguous",
      "outcome_ambiguous",
      "turn_without_activation",
      "interaction_ambiguous",
    ]),
  }),
  z.object({
    state: z.literal("exhausted"),
    reason: z.enum(["semantic_limit", "activation_limit", "deadline", "runtime_error"]),
  }),
  z.object({
    state: z.literal("terminal_inapplicable"),
    boundary: z.enum(["stopped", "deleted"]),
  }),
  z.object({ state: z.literal("resolved"), decisionIDs: z.array(z.string()) }),
  z.object({
    state: z.literal("leased"),
    activationID: z.string(),
    ownerOccurrenceID: z.string(),
    expiresAt: z.number().int(),
  }),
  z.object({ state: z.literal("reconcile_required"), requestIDs: z.array(z.string()) }),
  z.object({ state: z.literal("waiting"), interactionID: z.string(), resumeAt: z.number().int().optional() }),
  z.object({ state: z.literal("cancelling"), requestEventID: z.string() }),
  z.object({ state: z.literal("ready") }),
])

const TaskRootIngressDebugEntry = z.object({
  ingressID: z.string(),
  source: z.enum(["message", "protocol_event", "engine_artifact", "task", "inline"]),
  sourceID: z.string(),
  executionEpoch: z.number().int().positive(),
  sequence: z.number().int().positive(),
  acceptedAt: z.number().int(),
  activationIDs: z.array(z.string()),
  activations: z.array(
    z.object({
      activationID: z.string(),
      ownerOccurrenceID: z.string(),
      activatedAt: z.number().int(),
      expiresAt: z.number().int(),
    }),
  ),
  semanticTurnIDs: z.array(z.string()),
  semanticAttemptIDs: z.array(z.string()),
  decisions: z.array(
    z.object({
      receiptID: z.string(),
      assistantMessageID: z.string(),
      command: z.string(),
    }),
  ),
  projection: TaskRootIngressReducerProjection,
})

export const TaskRootIngressDebugProjection = z.discriminatedUnion("status", [
  z.object({ status: z.literal("available"), entries: TaskRootIngressDebugEntry.array() }),
  z.object({ status: z.literal("unavailable"), error: z.string().min(1) }),
])

// ---------------------------------------------------------------------------
// TaskBoard — full board projection
// ---------------------------------------------------------------------------

const TaskProject = z.object({
  id: z.string(),
  name: z.string().optional(),
  worktree: z.string(),
})

export const TaskBoard = z.object({
  lastSequence: z.number().optional(),
  snapshotVersion: z.string().min(1),
  task: Task,
  project: TaskProject.optional(),
  interactions: Interaction.array(),
  channels: TaskChannelBinding.array(),
  artifacts: Artifact.array(),
  sessionInvocationTopology: SessionInvocationTopology,
  executionProjection: TaskExecutionProjection,
  /** Append-only process failures; independent from each Session's latest status. */
  processIncidents: TaskBoardProcessIncident.array(),
  overview: TaskBoardOverview,
  brief: z.object({
    content: z.string(),
    updated_at: z.number(),
  }),

  /** Structured requirements from Requirements Agent output */
  requirements: TaskBoardRequirement.array().optional(),
  /** Architect Agent consensus summary */
  architect: TaskBoardArchitect.optional(),
  /** Current Delivery Slice revisions with independent fact facets. */
  goals: TaskBoardGoal.array(),
  /** Dynamic team roster, shared team board, and peer collaboration messages. */
  team: TaskTeamSnapshotSchema.optional(),
})

export const Progress = z.object({
  task: Task,
  goals: TaskBoardGoal.array(),
  pendingInteractions: Interaction.array(),
  snapshots: ProgressSnapshot.array(),
  ownedPromptSessions: OwnedPromptSession.array(),
})

const ProjectTaskSummary = z.object({
  task: TaskListTask,
  project: TaskProject.nullable().optional(),
  owned_prompt_sessions: OwnedPromptSession.array(),
  pending_interactions: z.number().int(),
  pending_interaction_items: Interaction.array(),
  updated_at: z.number(),
})

const TaskListSummary = z.object({
  total_tasks: z.number().int(),
  running_tasks: z.number().int(),
  inactive_tasks: z.number().int(),
})

export const ProjectBoard = z.object({
  project: TaskProject,
  summary: TaskListSummary,
  tasks: ProjectTaskSummary.array(),
})

export const GlobalTaskBoard = z.object({
  summary: TaskListSummary,
  tasks: ProjectTaskSummary.array(),
})

/** Internal continuation uses the same pair as the global task query. */
export type GlobalTaskCursor = { cursor: number; cursorTaskID: string }
export type GlobalTaskListFilter = Partial<GlobalTaskCursor> & {
  taskID?: string
  limit?: number
  query?: string
  status?: TaskActivityStatus
  directory?: string
}

export const TaskEvent = z.object({
  event_id: Identifier.schema("protocol_event"),
  task_id: Identifier.schema("task"),
  orderKey: z.string().min(1),
  source: z.string().min(1),
  session_id: Identifier.schema("session").optional(),
  correlation_id: z.string().min(1).optional(),
  // Durable causation can be an event, message or evidence Artifact.
  causation_id: z.string().min(1).optional(),
  type: z.string(),
  emittedAt: z.number().int().positive(),
  timestamp: z.number(),
  sequence: z.number().int().nonnegative().optional(),
  live_sequence: z.number().int().positive().optional(),
  live_epoch: z.number().int().positive().optional(),
  summary: z.string(),
  payload: z.record(z.string(), z.unknown()),
  notify: BusEvent.NotifyDescriptorSchema.optional(),
})
