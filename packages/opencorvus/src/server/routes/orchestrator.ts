import { etag } from "hono/etag"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HttpCursorTime, HttpQueryLimit } from "../query-schema"
import { createSerializedSSEWriter, streamGlobalSSE } from "../sse"
import { HTTPException } from "hono/http-exception"
import z from "zod"
import {
  conversationMessageHasDisplay,
  conversationTranscriptMessageOrder,
  executionProjectionLifecycleEvents,
  projectConversationAgentView,
  projectHistoryAgentView,
  projectConversationView,
} from "@/conversation/view"
import { projectTaskTurnArtifacts, readTurnArtifactDetails } from "@/conversation/turn-artifacts"
import {
  CONVERSATION_TAIL_MESSAGE_LIMIT,
  CONVERSATION_ACTIVITY_MEMBER_LIMIT,
  ConversationHydrationQuery,
  ConversationHistoryQuery,
  ConversationHistoryFields,
  conversationHistoryCursor,
  compareConversationItems,
  conversationExecutionWindow,
  conversationHistoryState,
  conversationHistoryBoundary,
} from "@/conversation/history-window"
import {
  AgentSessionCancelResult,
  AgentSessionOperatorSteerInput,
  AgentSessionOperatorSteerResult,
  Budget,
  CreateTaskInput,
  GlobalTaskBoard,
  GoalMutationResult,
  InjectMessageInput,
  Interaction,
  Progress,
  ProjectBoard,
  UserRejectInteractionInput,
  UserReplyInteractionInput,
  TaskBoard,
  TaskConversationBoard,
  TaskRootIngressDebugProjection,
  TaskBrief,
  TaskConversationEventPage,
  TaskConversationHistoryPage,
  TaskConversationHydration,
  ConversationTurnArtifactSummary,
  ConversationTurnArtifactDetail,
  TaskConversationSessionPage,
  TaskMessageInput,
  TaskMessageResult,
  TaskOperatorModelContext,
  TaskAccepted,
  TaskEvent,
  Task,
  TraceEventList,
  UpdateGoalTitleInput,
} from "@/engine/model"
import { ArtifactInlineReadInputSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { artifactCatalogAuthority, readTaskArtifactBytes } from "@/artifact-catalog"
import { TaskStatusDetail, taskStatusDetailFromBoard } from "@/status/task-status-snapshot"
import { RewindTaskInput, taskRewindCursor } from "@/engine/rewind"
import { requireTask } from "@/engine/store"
import { abortChildExecutionForSession } from "@/engine/execution-abort"
import { EngineService, PlannerFailureError } from "@/task-api"
import { GlobalTaskService } from "@/task-api/global-task-service"
import { GlobalTaskCreateInput } from "@/task-api/global-task-request"
import { ProtocolStore } from "@/protocol/store"
import { SessionWakeHub } from "@/session/wake-hub"
import { ChannelIngress } from "@/channel/ingress"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionObservationMicroCompactor } from "@/session/observation-micro-compaction"
import { TodoStore } from "@/session/todo-store"
import { SessionPrompt } from "@/session/prompt"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { compileConversationBoard } from "@/workbench/board"
import { buildTaskProjectArchive, ProjectArchiveUnsupportedProjectError } from "@/engine/task-project-archive"
import { badRequestOrNamedErrorResponse, CancellationIncompleteResponse, errors, namedErrorResponse, operatorSteerRouteErrors } from "../error"
import { requestID as resolveRequestID } from "../error-handler"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Log } from "@/util/log"
import {
  listTaskConversationAgentSessions,
  isAgentInvocationSession,
} from "@/orchestrator/task-event"
import { sessionBelongsToTask, sessionRole, taskIDForSession, taskSession } from "@/engine/task-session-lineage"
import { bridgePeerPart, ensureTaskMessageProtocolBridge, projectPersistedTaskTranscript } from "@/orchestrator/protocol/message-bridge"
import { BusEvent } from "@/bus/bus-event"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { taskRootDirectory } from "@/engine/task-directory"
import { requireTimelineOrderKeyDomain, timelineOrderKey } from "@/timeline/order"
import { TaskArchiveRequestBody, TaskCancellationRequestBody } from "@opencorvus-ai/transport-protocol"
import { TaskCancellationProjection } from "@/engine/cancellation-origin"
import {
  BUILD_OBSERVATION_CONTENT_CHUNK_BYTES,
  BuildObservationContentError,
  readBuildObservationContentRange,
} from "@/engine/build-observation-content"
import {
  conversationTransportEventDisposition,
  projectConversationTransportEventPayload,
  projectConversationTransportTranscript,
} from "@/conversation/transport"
const log = Log.create({ service: "server.routes.orchestrator" })
const CONVERSATION_EVENT_PAGE_LIMIT = 500
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function requireRouteTaskInCurrentProject(taskID: string) {
  const task = requireTask(taskID)
  const current = Instance.current()
  if (task.project_id !== "global" && (!current || task.project_id === current.project.id)) return task
  throw new HTTPException(404, { message: `Task not found: ${taskID}` })
}

const TASK_LIST_PROJECTION_EVENT_TYPES = new Set([
  "agent.execution.lifecycle",
  "task.created",
  "task.updated",
  "task.started",
  "task.settled",
  "task.infrastructure.failed",
  "task.stop.requested",
  "task.stop.settled",
  "task.rewound",
  "task.deleted",
  "task.archived",
])
const TASK_LIST_PROJECTION_EVENT_PREFIXES = ["goal.", "interaction."] as const

export function isTaskListProjectionEventType(type: string) {
  const normalized = type.replace(/^engine\./, "")
  return (
    TASK_LIST_PROJECTION_EVENT_TYPES.has(normalized) ||
    TASK_LIST_PROJECTION_EVENT_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  )
}

const TaskListQuery = z.object({
  q: z.string().optional(),
  status: z.string().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
})

const ProjectArchiveUnsupportedProjectResponse = z.object({
  message: z.string(),
})

const ConversationEventPageQuery = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  until: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(2000).default(CONVERSATION_EVENT_PAGE_LIMIT),
  since: z.coerce.number().positive().optional(),
})

const TaskBindingList = z.array(
  z.object({
    id: z.string(),
    task_id: z.string(),
    platform: z.string(),
    channel: z.string(),
    thread: z.string(),
    payload: z.record(z.string(), z.unknown()).optional(),
    time_created: z.number().optional(),
    time_updated: z.number().optional(),
  }),
)

export const EngineRoutes = lazy(() =>
  new Hono()
    .use(async (c, next) => {
      if (c.req.path !== "/global/tasks" && Instance.current()) {
        ensureTaskMessageProtocolBridge()
      }
      return next()
    })
    .post(
      "/task",
      describeRoute({
        summary: "Create task",
        operationId: "task.create",
        responses: {
          202: {
            description: "Task accepted",
            content: {
              "application/json": {
                schema: resolver(TaskAccepted),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Task creation rejected",
            "ExternalChildTaskLineageError",
            "TaskCreatorAuthorityError",
            "TaskCreatorSessionError",
            "PromptProfileNotFoundError",
            "ProviderModelNotFoundError",
          ),
          ...errors(404),
          409: namedErrorResponse(
            "Task package revision conflict",
            "TaskExpectedPackageDigestConflictError",
            "TaskCreationContractConflictError",
            "TaskCreationIdentityConflictError",
            "TaskChannelBindingProjectConflictError",
            "TaskPackageRevisionBindingError",
            "AttachmentMediaTypeConflictError",
          ),
          410: namedErrorResponse(
            "Previously accepted Task target is no longer retained",
            "TaskCreationAcceptedTargetUnavailableError",
          ),
        },
      }),
      validator("json", CreateTaskInput),
      async (c) => {
        const input = c.req.valid("json")
        const requestID = c.req.header("x-opencorvus-request-id") ?? undefined
        const taskID = await EngineService.createTask(
          {
            ...input,
            requestID: input.requestID ?? requestID,
          },
          { actor: "user" },
        ).catch((error) => {
          if (error instanceof PlannerFailureError) {
            throw new HTTPException(503, {
              message: error.message,
            })
          }
          throw error
        })
        return c.json(
          {
            task_id: taskID,
            project_id: Instance.project.id,
            directory: Instance.directory,
          },
          202,
        )
      },
    )
    .get(
      "/tasks",
      describeRoute({
        summary: "List project tasks",
        operationId: "task.list",
        responses: {
          200: {
            description: "Project task board",
            content: {
              "application/json": {
                schema: resolver(ProjectBoard),
              },
            },
          },
        },
      }),
      validator("query", TaskListQuery),
      async (c) => {
        const { q: query, status, limit } = c.req.valid("query")
        return c.json(await EngineService.getProjectBoard({ query, status, limit }))
      },
    )
    .post(
      "/global/tasks",
      describeRoute({
        summary: "Create a task in an implicit project",
        description:
          "Create a concrete Git project under the user-scoped OpenCorvus data directory, then create the task in that project.",
        operationId: "task.global.create",
        responses: {
          202: {
            description: "Global task accepted with concrete project ownership",
            content: {
              "application/json": {
                schema: resolver(TaskAccepted),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Global task creation rejected",
            "ExternalChildTaskLineageError",
            "TaskCreatorAuthorityError",
            "TaskCreatorSessionError",
            "GlobalTaskRequestIdentityRequiredError",
            "PromptProfileNotFoundError",
            "ProviderModelNotFoundError",
          ),
          ...errors(404),
          409: namedErrorResponse(
            "Global Task package revision conflict",
            "TaskExpectedPackageDigestConflictError",
            "TaskCreationContractConflictError",
            "TaskCreationIdentityConflictError",
            "TaskChannelBindingProjectConflictError",
            "TaskChannelBindingGlobalCreationConflictError",
            "GlobalCreationAllocationConflictError",
            "GlobalCreationAcceptedTargetConflictError",
            "TaskPackageRevisionBindingError",
            "AttachmentMediaTypeConflictError",
          ),
          410: namedErrorResponse(
            "Previously accepted Global Task target is no longer retained",
            "GlobalCreationAcceptedTargetUnavailableError",
            "GlobalCreationAllocatedProjectUnavailableError",
          ),
        },
      }),
      validator("json", GlobalTaskCreateInput),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(
          await GlobalTaskService.create({
            ...input,
            requestID: input.requestID ?? c.req.header("x-opencorvus-request-id") ?? undefined,
          }),
          202,
        )
      },
    )
    .get(
      "/global/tasks",
      describeRoute({
        summary: "List tasks across projects",
        operationId: "task.global.list",
        responses: {
          200: {
            description: "Global task board",
            content: {
              "application/json": {
                schema: resolver(GlobalTaskBoard),
              },
            },
          },
        },
      }),
      validator(
        "query",
        TaskListQuery
          .extend({
            taskID: Task.shape.id.optional(),
            directory: z.string().optional(),
            limit: HttpQueryLimit.optional(),
            cursor: HttpCursorTime.optional(),
            cursorTaskID: Task.shape.id.optional(),
          })
          .refine((query) => (query.cursor === undefined) === (query.cursorTaskID === undefined), {
            message: "cursor and cursorTaskID must be provided together",
            path: ["cursor"],
          }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        return c.json(
          await EngineService.getGlobalTaskBoard({
            taskID: query.taskID,
            directory: query.directory,
            query: query.q,
            status: query.status,
            limit: query.limit,
            cursor: query.cursor,
            cursorTaskID: query.cursorTaskID,
          }),
        )
      },
    )
    .get(
      "/task/:taskID",
      describeRoute({
        summary: "Get task",
        operationId: "task.get",
        responses: {
          200: {
            description: "Task",
            content: {
              "application/json": {
                schema: resolver(Task),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        return c.json(await EngineService.getTask(c.req.valid("param").taskID))
      },
    )
    .get(
      "/task/:taskID/status",
      describeRoute({
        summary: "Get task status",
        description:
          "Collect current Task activity from the Task Board projection, including diagnostic lifecycle, Requirement acceptance, and per-Slice fact facets. " +
          'The Task `status` field is normalized to "running" or "inactive"; each Goal detail independently exposes exact activity and review associations.',
        operationId: "task.status",
        responses: {
          200: {
            description: "Task status snapshot",
            content: {
              "application/json": {
                schema: resolver(TaskStatusDetail),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        const board = await EngineService.getBoard(c.req.valid("param").taskID)
        return c.json(taskStatusDetailFromBoard(board))
      },
    )
    .get(
      "/task/:taskID/project-archive",
      describeRoute({
        summary: "Download task project archive",
        description:
          "Return a ZIP containing the task project's Git-included files plus the task execution flow exported from OpenCorvus task projections.",
        operationId: "task.projectArchive",
        responses: {
          200: {
            description: "ZIP archive",
            content: {
              "application/zip": {
                schema: resolver(z.string()),
              },
            },
          },
          422: {
            description: "Task project is not a Git worktree",
            content: {
              "application/json": {
                schema: resolver(ProjectArchiveUnsupportedProjectResponse),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        requireRouteTaskInCurrentProject(taskID)
        try {
          const archive = await buildTaskProjectArchive({
            taskID,
            transcript: (await loadFullTaskTranscript(taskID)).filter(conversationMessageHasDisplay),
          })
          return new Response(archive.bytes, {
            status: 200,
            headers: {
              "content-type": "application/zip",
              "content-disposition": `attachment; filename="${archive.filename}"`,
              "content-length": String(archive.bytes.byteLength),
              "x-opencorvus-archive-file-count": String(archive.fileCount),
            },
          })
        } catch (error) {
          if (error instanceof ProjectArchiveUnsupportedProjectError) {
            return c.json({ message: error.message }, 422)
          }
          throw error
        }
      },
    )
    .get(
      "/task/:taskID/bindings",
      describeRoute({
        summary: "List channel bindings for a task",
        description:
          "Return every (platform, channel, thread) binding that points at this task. " +
          "Used by the Mission page to surface inbound channel provenance for a selected task.",
        operationId: "task.bindings",
        responses: {
          200: {
            description: "Channel bindings for the task",
            content: {
              "application/json": {
                schema: resolver(TaskBindingList),
              },
            },
          },
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        await EngineService.getTask(taskID)
        const rows = ChannelIngress.bindingsByTaskID(taskID)
        return c.json(
          rows.map((row) => ({
            id: String(row.id),
            task_id: String(row.task_id),
            platform: String(row.platform),
            channel: String(row.channel),
            thread: String(row.thread),
            payload: (row.payload ?? {}) as Record<string, unknown>,
            time_created: typeof row.time_created === "number" ? row.time_created : undefined,
            time_updated: typeof row.time_updated === "number" ? row.time_updated : undefined,
          })),
        )
      },
    )
    .get(
      "/task/:taskID/progress",
      describeRoute({
        summary: "Get task progress",
        operationId: "task.progress",
        responses: {
          200: {
            description: "Task progress",
            content: {
              "application/json": {
                schema: resolver(Progress),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        return c.json(await EngineService.getProgress(c.req.valid("param").taskID))
      },
    )
    .get(
      "/task/:taskID/events",
      describeRoute({
        summary: "Subscribe to task events",
        operationId: "task.events",
        responses: {
          200: {
            description: "Task event stream",
            content: {
              "text/event-stream": {
                schema: resolver(TaskEvent),
              },
            },
          },
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator(
        "query",
        z.object({
          after: z.string().optional().meta({ description: "Resume after this durable task-event sequence." }),
          after_live: z
            .string()
            .optional()
            .meta({ description: "Resume live projection after this sequence; omit to skip live replay." }),
          after_live_epoch: z
            .string()
            .optional()
            .meta({ description: "The live projection epoch the after_live cursor belongs to." }),
        }),
      ),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        // Task record reads are independent of a live Project instance.
        const task = requireRouteTaskInCurrentProject(taskID)
        taskRootDirectory(task)
        const occurrence = Project.occurrence(task.project_id)
        if (!occurrence) throw new HTTPException(404, { message: `Task not found: ${taskID}` })
        const cursors = c.req.valid("query")
        const after = Math.max(0, parseInt(cursors.after ?? "0", 10) || 0)
        const afterLiveRaw = cursors.after_live
        const shouldReplayLive = afterLiveRaw !== undefined
        const afterLive = shouldReplayLive ? Math.max(0, parseInt(afterLiveRaw ?? "0", 10) || 0) : 0
        const afterLiveEpochRaw = cursors.after_live_epoch
        const afterLiveEpoch =
          afterLiveEpochRaw === undefined ? undefined : Math.max(0, parseInt(afterLiveEpochRaw, 10) || 0)
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream, bind) => {
          const sessionID = taskSession(taskID)
          // No registry to reseed: session role and Task ownership read
          // directly from session.kind and the Session parent chain in the
          // database, so reconnecting observes the durable execution lineage.
          let cursor = after
          let liveCursor = afterLive
          let ready = false
          let peerChanged = false
          let heartbeat: ReturnType<typeof setInterval> | undefined
          let stop = () => {}
          let stopPeer = () => {}
          let finishStream = () => {}
          let closed = false
          const cleanup = (input?: { closeStream?: boolean; error?: unknown }) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            stopPeer()
            stop()
            if (input?.error) {
              log.warn("task event stream write failed", {
                taskID,
                sessionID,
                error: errorMessage(input.error),
              })
            }
            if (input?.closeStream) stream.close()
            finishStream()
          }
          const finished = new Promise<void>((resolve) => {
            finishStream = resolve
          })
          const buffered: Array<{ sequence: number; liveSequence: number; data: string }> = []
          const writer = createSerializedSSEWriter(stream, (error) => cleanup({ error }))
          const writeData = (data: string) => closed ? writer.idle() : writer.write(data)
          let bufferedBytes = 0
          const expireForPeer = async () => {
            const event = ProtocolStore.expireTaskLiveReplayForPeer(taskID)
            await writeData(JSON.stringify(protocolTaskEvent(event)))
            cleanup()
          }
          const forwardEvent = (event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]) => {
            if (peerChanged || closed) return
            if (!event.taskID || event.taskID !== taskID) return
            const isEphemeral = event.sequence === 0
            // Ephemeral events (sequence=0) always pass through — they're not sequenced
            // and not replayed on reconnect. Sequenced events are deduplicated by cursor.
            if (!isEphemeral && event.sequence <= cursor) return
            if (isEphemeral && (event.liveSequence ?? 0) <= liveCursor) return
            if (conversationTransportEventDisposition(event.type, event.payload) === "omit") {
              if (!isEphemeral) cursor = Math.max(cursor, event.sequence)
              else liveCursor = Math.max(liveCursor, event.liveSequence ?? 0)
              return
            }
            const data = JSON.stringify(protocolTaskEvent(event))
            if (!ready) {
              bufferedBytes += Buffer.byteLength(data)
              if (!writer.withinCapacity(buffered.length + 1, bufferedBytes)) return
              buffered.push({ sequence: event.sequence, liveSequence: event.liveSequence ?? 0, data })
              return
            }
            if (!isEphemeral) cursor = Math.max(cursor, event.sequence)
            else liveCursor = Math.max(liveCursor, event.liveSequence ?? 0)
            void writeData(data)
          }
          const catchUp = (until?: number) => {
            if (!ready || closed || peerChanged) return
            for (const event of ProtocolStore.listTaskEventsAfter(taskID, cursor, { until })) forwardEvent(event)
          }
          const enqueueProtocolEvent = bind((event: Parameters<typeof forwardEvent>[0]) => {
            // A local notification can overtake an external commit signal.
            // Fill the durable gap before advancing this connection's cursor.
            if (event.sequence > cursor + 1) catchUp(event.sequence - 1)
            forwardEvent(event)
          })
          try {
            stop = ProtocolStore.subscribeEvents(enqueueProtocolEvent, {
              aggregate: "task",
              taskID,
            })
            const fail = (error: unknown) => cleanup({ closeStream: true, error })
            stopPeer = SessionWakeHub.subscribePeerConversation({
              onPart: bridgePeerPart,
              projectID: occurrence.project.id,
              projectGeneration: occurrence.generation,
              ownsSession: (candidate) => sessionBelongsToTask(candidate, taskID),
              onExternalCommit: bind(() => catchUp()),
              onWake: bind(() => {
                if (closed || peerChanged) return
                peerChanged = true
                if (ready) void expireForPeer().catch(fail)
              }),
              onError: fail,
            })
            if (closed) stopPeer()
            stream.onAbort(() => cleanup())
          const replayed = ProtocolStore.listTaskEventsAfter(taskID, after)
          for (const event of replayed) {
            if (closed) return
            const data = JSON.stringify(protocolTaskEvent(event))
            cursor = Math.max(cursor, event.sequence)
            await writeData(data)
          }
          if (shouldReplayLive) {
            const liveReplay = ProtocolStore.listTaskLiveEventsAfter(taskID, afterLive, {
              liveEpoch: afterLiveEpoch,
            })
            if (liveReplay.expired) {
              await writeData(JSON.stringify(protocolTaskEvent(liveReplay.event)))
              cleanup()
              return
            }
            for (const event of liveReplay.events) {
              if (closed) return
              liveCursor = Math.max(liveCursor, event.liveSequence ?? 0)
              if (conversationTransportEventDisposition(event.type, event.payload) === "omit") continue
              await writeData(JSON.stringify(protocolTaskEvent(event)))
            }
          }
          if (closed) {
            await writer.idle()
            return
          }
          if (peerChanged) {
            await expireForPeer()
            return
          }
          ready = true
          catchUp()
          buffered.splice(0).forEach((item) => {
            if (item.sequence > 0) {
              if (item.sequence <= cursor) return
              cursor = Math.max(cursor, item.sequence)
            } else {
              if (item.liveSequence <= liveCursor) return
              liveCursor = Math.max(liveCursor, item.liveSequence)
            }
            void writeData(item.data)
          })
          const connData = JSON.stringify(
            taskEvent(taskID, {
              type: "task.connected",
              properties: {
                taskID,
                summary: "Task event stream connected",
              },
            }),
          )
          await writeData(connData)
          if (closed) {
            await writer.idle()
            return
          }
            heartbeat = setInterval(
              bind(() => {
                const data = JSON.stringify(
                  taskEvent(taskID, {
                    type: "task.heartbeat",
                    properties: {
                      taskID,
                      summary: "Task event stream heartbeat",
                    },
                  }),
                )
                void writeData(data)
              }),
              10_000,
            )
            heartbeat.unref?.()
            await finished
            await writer.idle()
          } finally {
            cleanup()
          }
        })
      },
    )
    .get(
      "/task/:taskID/build-observation/:artifactID/content",
      describeRoute({
        summary: "Read an exact Build observation content range",
        description:
          "Read one bounded byte range from the before or after Git blob selected by a Task-owned Build Host observation.",
        operationId: "task.buildObservationContent",
        responses: {
          200: {
            description: "Exact Git blob byte range",
            content: {
              "application/octet-stream": {
                schema: resolver(z.string()),
              },
            },
          },
          ...errors(400, 404),
          422: namedErrorResponse("The selected side is absent or its Git blob cannot be read", "UnknownError"),
        },
      }),
      validator(
        "param",
        z.object({
          taskID: Task.shape.id,
          artifactID: Identifier.schema("artifact"),
        }),
      ),
      validator(
        "query",
        z.object({
          file: z.string().min(1),
          side: z.enum(["before", "after"]),
          offset: z.coerce.number().int().nonnegative().default(0),
          length: z.coerce.number().int().positive().max(BUILD_OBSERVATION_CONTENT_CHUNK_BYTES),
        }),
      ),
      async (c) => {
        const { taskID, artifactID } = c.req.valid("param")
        requireRouteTaskInCurrentProject(taskID)
        try {
          const content = await readBuildObservationContentRange({
            taskID,
            artifactID,
            ...c.req.valid("query"),
            signal: c.req.raw.signal,
          })
          const endInclusive = content.endExclusive === content.offset ? content.offset : content.endExclusive - 1
          return new Response(content.bytes, {
            status: 200,
            headers: {
              "content-type": "application/octet-stream",
              "content-length": String(content.bytes.byteLength),
              "accept-ranges": "bytes",
              "content-range": `bytes ${content.offset}-${endInclusive}/${content.objectBytes}`,
              "x-opencorvus-git-object": content.objectID,
              "x-opencorvus-object-bytes": String(content.objectBytes),
              "x-opencorvus-content-complete": content.complete ? "1" : "0",
              "x-opencorvus-content-binary": content.isBinary ? "1" : "0",
            },
          })
        } catch (error) {
          if (error instanceof BuildObservationContentError) {
            const status =
              error.code === "artifact_not_found" || error.code === "file_not_found"
                ? 404
                : error.code === "invalid_range"
                  ? 400
                  : 422
            throw new HTTPException(status, { message: error.message })
          }
          throw error
        }
      },
    )
    .get(
      "/task/:taskID/turn-artifacts",
      describeRoute({
        summary: "Project terminal artifacts onto the owning Task turn",
        operationId: "task.turnArtifacts",
        responses: {
          200: {
            description: "Terminal artifact summaries keyed by assistant message",
            content: {
              "application/json": {
                schema: resolver(ConversationTurnArtifactSummary.array()),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        requireRouteTaskInCurrentProject(taskID)
        return c.json(projectTaskTurnArtifacts({ taskID }))
      },
    )
    .get(
      "/task/:taskID/turn-artifacts/detail",
      describeRoute({
        summary: "Read verified delivery records by Task turn or as one Mission child catalog",
        operationId: "task.turnArtifactDetails",
        responses: {
          200: { description: "Delivery declarations and exact artifact locators",
            content: { "application/json": { schema: resolver(ConversationTurnArtifactDetail.array()) } } },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", z.object({
        scope: z.enum(["task", "mission"]),
        message_ids: z.string().transform(ids => ids.split(",")).pipe(z.array(z.string().min(1)).min(1).max(48)).optional(),
      })),
      async (c) => {
        const { taskID } = c.req.valid("param")
        requireRouteTaskInCurrentProject(taskID)
        const { scope, message_ids } = c.req.valid("query")
        return c.json(await readTurnArtifactDetails(taskID, scope, message_ids))
      },
    )
    .post(
      "/task/:taskID/artifact-read",
      describeRoute({
        summary: "Read one exact Task deliverable Artifact chunk",
        operationId: "task.readConversationArtifact",
        responses: {
          200: {
            description:
              "Exact immutable Artifact bytes. Content-Range, Content-Type, Content-Disposition, and ETag carry the verified chunk metadata.",
            content: {
              "application/octet-stream": {
                schema: { type: "string", format: "binary" },
              },
            },
          },
          ...errors(400, 404, 500),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", ArtifactInlineReadInputSchema),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        requireRouteTaskInCurrentProject(taskID)
        const read = await readTaskArtifactBytes({
          authority: artifactCatalogAuthority(taskID),
          read: c.req.valid("json"),
        })
        const bytes = Uint8Array.from(read.bytes)
        const expectedBytes = read.byteEnd - read.byteStart
        if (bytes.byteLength !== expectedBytes) {
          throw new Error(
            `Conversation Artifact byte response expected ${expectedBytes} bytes, received ${bytes.byteLength}`,
          )
        }
        const contentRange =
          read.totalBytes === 0
            ? "bytes */0"
            : `bytes ${read.byteStart}-${read.byteEnd - 1}/${read.totalBytes}`
        const disposition = read.filename
          ? `attachment; filename*=UTF-8''${encodeURIComponent(read.filename)}`
          : "inline"
        return c.body(bytes, 200, {
          "Content-Disposition": disposition,
          "Content-Range": contentRange,
          "Content-Type": read.mediaType,
          ETag: `"sha256:${read.sha256}"`,
        })
      },
    )
    .get(
      "/task/:taskID/conversation/board",
      describeRoute({
        summary: "Refresh the conversation board and recent execution summaries",
        operationId: "task.conversation.board",
        responses: {
          200: { description: "Conversation board", content: { "application/json": { schema: resolver(TaskConversationBoard) } } },
          304: { description: "Conversation board is unchanged" },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      etag({ weak: true }),
      async (c) => {
        const { taskID } = c.req.valid("param")
        requireRouteTaskInCurrentProject(taskID)
        const { board } = compileConversationBoard(taskID, listTaskConversationAgentSessions(taskID))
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
                schema: resolver(TaskConversationHydration),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", ConversationHydrationQuery),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        const query = c.req.valid("query")
        requireTask(taskID)
        const rewindCursor = taskRewindCursor(taskID)
        const tailLimit = query.tail_limit ?? CONVERSATION_TAIL_MESSAGE_LIMIT
        const { sessionIDs } = await taskSessionIDs(taskID, { scope: "task" })
        const agentSessions = listTaskConversationAgentSessions(taskID)
        const primary = new Set(agentSessions
          .filter(session => session.stage === "root" || session.stage === "orchestrator")
          .map(session => session.sessionID))
        const primaryIDs = sessionIDs.filter(id => primary.has(id))
        const { board, executionProjection } = compileConversationBoard(taskID, agentSessions)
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
          lastSequence: latestSequence,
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
          ...errors(404),
        },
      }),
      validator(
        "query",
        ConversationHistoryFields.extend({
          after_live_sequence: z
            .string()
            .optional()
            .meta({ description: "Resume the live transcript after this sequence." }),
          after_live_epoch: z
            .string()
            .optional()
            .meta({ description: "The live projection epoch the after_live_sequence cursor belongs to." }),
        }).transform((query, ctx) => ({ ...query, before: conversationHistoryCursor(query, ctx) })),
      ),
      validator("param", z.object({ taskID: Task.shape.id, sessionID: z.string().min(1) })),
      async (c) => {
        const { taskID, sessionID } = c.req.valid("param")
        const task = requireTask(taskID)
        const rewindCursor = taskRewindCursor(taskID)
        const cursors = c.req.valid("query")
        const afterLiveSequence = Math.max(0, Number.parseInt(cursors.after_live_sequence ?? "0", 10) || 0)
        const afterLiveEpoch = Math.max(0, Number.parseInt(cursors.after_live_epoch ?? "0", 10) || 0)
        // Rewinding changes membership without producing live Message events.
        // A historical snapshot has no live cursor to resume after a clear.
        const liveEpoch = rewindCursor == null ? ProtocolStore.currentTaskLiveEpoch() : 0
        const lastLiveSequence = rewindCursor == null ? ProtocolStore.currentTaskLiveSequence(taskID) : 0
        const replay = !cursors.before && rewindCursor == null && cursors.after_live_sequence !== undefined &&
          cursors.after_live_epoch !== undefined && afterLiveSequence <= lastLiveSequence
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
          const { sessionIDs } = await taskSessionIDs(taskID, { scope: "task" })
          if (sessionIDs.includes(sessionID)) {
            const page = await taskTranscriptPage(taskID, [sessionID], cursors, rewindCursor)
            transcript = page.transcript
            hasMore = page.hasMore
          }
        }
        const history = conversationHistoryBoundary(delta ? null : transcript[0], hasMore, cursors.limit)
        const events = history.oldestTimestamp == null ? [] : ProtocolStore.taskExecutionEvents(taskID, {
          sessionID,
          from: hasMore ? history.oldestTimestamp : 0,
          before: cursors.before?.timeCreated ?? Number.MAX_SAFE_INTEGER,
        }, rewindCursor).map(protocolTaskEvent)
        return c.json({
          transcript: projectConversationTransportTranscript(transcript),
          removedMessageIDs,
          lastLiveSequence,
          liveEpoch,
          transcriptMode: delta ? "delta" : "snapshot",
          events,
          view: projectConversationView({ transcript, ledgerSessions: listTaskConversationAgentSessions(taskID) }),
          history,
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
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", ConversationHistoryQuery),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        const query = c.req.valid("query")
        const { sessionIDs } = await taskSessionIDs(taskID, { scope: "task" })
        const rewindCursor = taskRewindCursor(taskID)
        const { transcript, hasMore } = await taskTranscriptPage(taskID, sessionIDs, query, rewindCursor)
        const history = conversationHistoryBoundary(transcript[0], hasMore, query.limit)
        const events = history.oldestTimestamp == null ? [] : ProtocolStore.taskExecutionEvents(
          taskID, { from: history.oldestTimestamp, before: query.before?.timeCreated ?? Number.MAX_SAFE_INTEGER }, rewindCursor,
        ).map(protocolTaskEvent)
        const agentSessions = listTaskConversationAgentSessions(taskID)
        const view = projectConversationView({ transcript, ledgerSessions: agentSessions })
        return c.json({
          turnArtifacts: projectTaskTurnArtifacts({ taskID, view }),
          transcript: projectConversationTransportTranscript(transcript),
          events,
          agentView: projectHistoryAgentView(transcript, events, agentSessions),
          view,
          history,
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
          ...errors(404),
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
    .get(
      "/task/:taskID/brief",
      describeRoute({
        summary: "Get task brief",
        operationId: "task.brief",
        responses: {
          200: {
            description: "Task brief",
            content: {
              "application/json": {
                schema: resolver(TaskBrief),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        return c.json(await EngineService.getBrief({ taskID: c.req.valid("param").taskID }))
      },
    )
    .get(
      "/task/:taskID/board",
      describeRoute({
        summary: "Get task board",
        operationId: "task.board",
        responses: {
          200: {
            description: "Task board",
            content: {
              "application/json": {
                schema: resolver(TaskBoard),
              },
            },
          },
          304: { description: "Current task board is unchanged; ETag identifies the complete JSON projection" },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      etag({ weak: true }),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        const board = await EngineService.getBoard(taskID)
        c.header("ETag", board.snapshotVersion)
        return c.json(board)
      },
    )
    .get(
      "/task/:taskID/debug/task-root-ingresses",
      describeRoute({
        summary: "Get Task-root ingress debug projection",
        operationId: "task.debug.taskRootIngresses",
        responses: {
          200: {
            description: "Task-root ingress debug projection",
            content: { "application/json": { schema: resolver(TaskRootIngressDebugProjection) } },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => c.json(await EngineService.getTaskRootIngressDebug(c.req.valid("param").taskID)),
    )
    .get(
      "/task/:taskID/transcript",
      describeRoute({
        summary: "Get task transcript",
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
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        return c.json(await loadFullTaskTranscript(c.req.valid("param").taskID))
      },
    )
    .get(
      "/task/:taskID/operator-model-context",
      describeRoute({
        summary: "Get task operator model context",
        description:
          "Return the agent and effective model that a task-level operator message will use. " +
          "This mirrors the task message append path so overlay model controls do not guess from raw config.",
        operationId: "task.operatorModelContext",
        responses: {
          200: {
            description: "Task operator model context",
            content: {
              "application/json": {
                schema: resolver(TaskOperatorModelContext),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        return c.json(await EngineService.getTaskOperatorModelContext(c.req.valid("param").taskID))
      },
    )
    .get(
      "/task/:taskID/interactions",
      describeRoute({
        summary: "List task interactions",
        operationId: "task.interactions",
        responses: {
          200: {
            description: "Task interactions",
            content: {
              "application/json": {
                schema: resolver(Interaction.array()),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        return c.json(await EngineService.listTaskInteractions(c.req.valid("param").taskID))
      },
    )
    .post(
      "/task/:taskID/message",
      describeRoute({
        summary: "Handle task message",
        description: "Use the same requestID and authored input to recover an accepted Message and ingress. A new input needs a new request ID.",
        operationId: "task.message",
        responses: {
          202: {
            description: "Task message durably accepted for delivery",
            content: {
              "application/json": {
                schema: resolver(TaskMessageResult),
              },
            },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Request identity, immutable expert-squad profile or attachment conflict",
            "TaskOperatorMessageRequestConflictError",
            "TaskPackageRevisionBindingError",
            "AttachmentMediaTypeConflictError",
          ),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", TaskMessageInput),
      async (c) => {
        return c.json(await EngineService.handleTaskMessage(c.req.valid("param").taskID, c.req.valid("json")), 202)
      },
    )
    .post(
      "/task/:taskID/inject",
      describeRoute({
        summary: "Inject message into running task",
        operationId: "task.inject",
        responses: {
          200: {
            description: "Message injected",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    appended: z.boolean(),
                    orchestratorWoken: z.boolean(),
                    status: z.string(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", InjectMessageInput),
      async (c) => {
        return c.json(await EngineService.injectMessage(c.req.valid("param").taskID, c.req.valid("json").message))
      },
    )
    .post(
      "/task/:taskID/session/:sessionID/operator-steer",
      describeRoute({
        summary: "Steer a task agent session through operator coordination",
        description:
          "Accept a human-authored steer message for one target sub-agent session. " +
          "The route records a durable operator-originated agent_coordination_request and wakes the orchestrator. " +
          "The caller must generate request_id before the first attempt and reuse it only with the identical task, " +
          "target session, and canonical message after a lost response; that replay returns the original accepted " +
          "occurrence, while changed semantics return HTTP 409. The server never generates a replacement ID. " +
          "It never appends a task-root operator message and never writes a direct child-session reply.",
        operationId: "task.session.operatorSteer",
        responses: {
          202: {
            description: "Operator steer request accepted",
            content: {
              "application/json": {
                schema: resolver(AgentSessionOperatorSteerResult),
              },
            },
          },
          ...operatorSteerRouteErrors(400, 404, 409),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id, sessionID: z.string().min(1) })),
      validator("json", AgentSessionOperatorSteerInput),
      async (c) => {
        const params = c.req.valid("param")
        const input = c.req.valid("json")
        return c.json(await EngineService.operatorSteerAgentSession(params.taskID, params.sessionID, input), 202)
      },
    )
    .post(
      "/task/:taskID/session/:sessionID/cancel",
      describeRoute({
        summary: "Cancel a task agent session",
        description:
          "Abort the active SessionLoop for a non-orchestrator task agent session. " +
          "For projected child sessions, also cancel their owned SessionPrompt and durable Task ingress delivery.",
        operationId: "task.session.cancel",
        responses: {
          200: {
            description: "Agent session cancelled",
            content: {
              "application/json": {
                schema: resolver(AgentSessionCancelResult),
              },
            },
          },
          ...errors(400, 404),
          409: CancellationIncompleteResponse,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id, sessionID: z.string().min(1) })),
      async (c) => {
        const params = c.req.valid("param")
        const target = await assertDirectAgentSession(params.taskID, params.sessionID)
        using _runtimeContractOwnership = SessionRuntimeContractStore.claimOperation(
          params.sessionID,
          target.runtimeContract,
          "agent session cancellation",
        )
        const cancellation = await abortChildExecutionForSession({
          taskID: params.taskID,
          sessionID: params.sessionID,
          origin: createExecutionCancellationOrigin({
            actor: "user",
            source: "engine.child_execution_abort",
            surface: "orchestrator",
            requestID: resolveRequestID(c),
            reason: "agent session cancelled",
            targetSessionID: params.sessionID,
            taskID: params.taskID,
          }),
        })
        return c.json({
          task_id: params.taskID,
          session_id: params.sessionID,
          cancelled: cancellation.cancelled,
        })
      },
    )
    .post(
      "/task/:taskID/cancel",
      describeRoute({
        summary: "Cancel task",
        operationId: "task.cancel",
        responses: {
          202: {
            description: "Task cancellation accepted or completed",
            content: {
              "application/json": {
                schema: resolver(TaskCancellationProjection),
              },
            },
          },
          ...errors(400, 404),
          409: CancellationIncompleteResponse,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", TaskCancellationRequestBody),
      async (c) => {
        const body = c.req.valid("json")
        const taskID = c.req.valid("param").taskID
        return c.json(
          await EngineService.requestTaskCancellation(taskID, {
            origin: {
              actor: "user",
              source: "task.cancel",
              surface: body.surface,
              requestID: resolveRequestID(c),
              reason: body.reason,
            },
          }),
          202,
        )
      },
    )
    .post(
      "/task/:taskID/rewind",
      describeRoute({
        summary: "Rewind the visible Task conversation timeline",
        operationId: "task.rewind",
        responses: {
          200: {
            description: "Rewind applied",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    taskID: z.string(),
                    cursorTime: z.number(),
                    rewindCount: z.number(),
                    anchorKind: z.enum(["cursorTime", "message"]),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", RewindTaskInput.omit({ taskID: true })),
      async (c) => {
        const { rewindTask } = await import("@/engine/rewind")
        const { taskID } = c.req.valid("param")
        requireRouteTaskInCurrentProject(taskID)
        const body = c.req.valid("json")
        const result = await rewindTask({
          taskID,
          ...body,
        })
        return c.json(result)
      },
    )
    .post(
      "/task/:taskID/rewind/clear",
      describeRoute({
        summary: "Clear the Task conversation visibility cursor",
        operationId: "task.clearRewindCursor",
        responses: {
          200: {
            description: "Cursor cleared",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        const { clearRewindCursor } = await import("@/engine/rewind")
        const { taskID } = c.req.valid("param")
        requireRouteTaskInCurrentProject(taskID)
        await clearRewindCursor(taskID)
        return c.json(true)
      },
    )
    .get(
      "/session/:sessionID/trace",
      describeRoute({
        summary: "Get session AgentTrace events",
        operationId: "session.trace",
        responses: {
          200: {
            description: "Session AgentTrace events",
            content: {
              "application/json": {
                schema: resolver(TraceEventList),
              },
            },
          },
        },
      }),
      validator("param", z.object({ sessionID: z.string().min(1) })),
      async (c) => {
        return c.json(await EngineService.getSessionTrace(c.req.valid("param").sessionID))
      },
    )
    .get(
      "/task/:taskID/trace",
      describeRoute({
        summary: "Get task AgentTrace events (all sessions)",
        operationId: "task.trace",
        responses: {
          200: {
            description: "Aggregated task AgentTrace events",
            content: {
              "application/json": {
                schema: resolver(TraceEventList),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ taskID: z.string().min(1) })),
      async (c) => {
        return c.json(await EngineService.getTaskTrace(c.req.valid("param").taskID))
      },
    )
    .post(
      "/interaction/:interactionID/reply",
      describeRoute({
        summary: "Reply to interaction",
        operationId: "interaction.reply",
        responses: {
          200: {
            description: "Interaction resolved",
            content: {
              "application/json": {
                schema: resolver(Interaction),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ interactionID: Interaction.shape.id })),
      validator("json", UserReplyInteractionInput.omit({ userInput: true })),
      async (c) => {
        const interactionID = c.req.valid("param").interactionID
        const input = c.req.valid("json")
        return c.json(
          await EngineService.replyUserInteraction(interactionID, {
            ...input,
            userInput: {
              surface: "http.interaction",
              text: input.message?.trim() || JSON.stringify(input.answers ?? input.decision ?? "allow_once"),
              structured: {
                ...(input.decision ? { decision: input.decision } : {}),
                ...(input.answers ? { answers: input.answers } : {}),
              },
            },
          }),
        )
      },
    )
    .post(
      "/interaction/:interactionID/reject",
      describeRoute({
        summary: "Reject interaction",
        operationId: "interaction.reject",
        responses: {
          200: {
            description: "Interaction rejected",
            content: {
              "application/json": {
                schema: resolver(Interaction),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ interactionID: Interaction.shape.id })),
      validator("json", UserRejectInteractionInput.omit({ userInput: true })),
      async (c) => {
        const interactionID = c.req.valid("param").interactionID
        const input = c.req.valid("json")
        return c.json(
          await EngineService.rejectUserInteraction(interactionID, {
            ...input,
            userInput: {
              surface: "http.interaction",
              text: input.message?.trim() || "Interaction rejected",
            },
          }),
        )
      },
    )
    .patch(
      "/goal/:goalID",
      describeRoute({
        summary: "Update goal title",
        operationId: "goal.updateTitle",
        responses: {
          200: {
            description: "Goal updated",
            content: { "application/json": { schema: resolver(GoalMutationResult) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ goalID: z.string() })),
      validator("json", UpdateGoalTitleInput),
      async (c) => {
        return c.json(await EngineService.updateGoalTitle(c.req.valid("param").goalID, c.req.valid("json")))
      },
    )
    .delete(
      "/goal/:goalID",
      describeRoute({
        summary: "Delete goal",
        operationId: "goal.delete",
        responses: {
          200: {
            description: "Goal deleted",
            content: { "application/json": { schema: resolver(GoalMutationResult) } },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ goalID: z.string() })),
      async (c) => {
        return c.json(
          await EngineService.deleteGoal(c.req.valid("param").goalID, {
            projectID: PersistedProjectContext.currentProject().id,
          }),
        )
      },
    )
    .delete(
      "/task/:taskID",
      describeRoute({
        summary: "Delete task",
        operationId: "task.delete",
        responses: {
          200: { description: "Task deleted" },
          ...errors(400, 404),
          409: CancellationIncompleteResponse,
          500: namedErrorResponse(
            "Task deletion failed or committed with cleanup diagnostics",
            "TaskArtifactDeletionCommittedError",
            "UnknownError",
          ),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", TaskCancellationRequestBody),
      async (c) => {
        const body = c.req.valid("json")
        return c.json(
          await EngineService.deleteTask(c.req.valid("param").taskID, {
            projectID: PersistedProjectContext.currentProject().id,
            origin: {
              actor: "user",
              source: "task.delete",
              surface: body.surface,
              requestID: resolveRequestID(c),
              reason: body.reason,
            },
          }),
        )
      },
    )
    .patch(
      "/task/:taskID/archive",
      describeRoute({
        summary: "Archive or restore task",
        description: "Stop and archive a task, or restore an archived task without restarting it.",
        operationId: "task.setArchived",
        responses: {
          200: { description: "Task archive state updated" },
          ...errors(400, 404),
          409: CancellationIncompleteResponse,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", TaskArchiveRequestBody),
      async (c) => {
        const body = c.req.valid("json")
        return c.json(
          await EngineService.setTaskArchived(
            c.req.valid("param").taskID,
            body.archived,
            body.archived
              ? {
                  origin: {
                    actor: "user",
                    source: "task.archive",
                    surface: body.surface,
                    requestID: resolveRequestID(c),
                    reason: body.reason,
                  },
                }
              : undefined,
          ),
        )
      },
    )
    .patch(
      "/task/:taskID/budget",
      describeRoute({
        summary: "Update task budget",
        operationId: "task.updateBudget",
        responses: {
          200: { description: "Budget updated" },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", z.object({ budget: Budget.nullable() })),
      async (c) => {
        const { budget } = c.req.valid("json")
        return c.json(await EngineService.updateTaskBudget(c.req.valid("param").taskID, budget))
      },
    )
    .patch(
      "/task/:taskID/title",
      describeRoute({
        summary: "Update task title",
        operationId: "task.updateTitle",
        responses: {
          200: { description: "Title updated" },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator(
        "json",
        z.object({
          title: z
            .string()
            .transform((value) => value.trim())
            .pipe(z.string().min(1).max(200)),
        }),
      ),
      async (c) => {
        const { title } = c.req.valid("json")
        return c.json(await EngineService.updateTaskTitle(c.req.valid("param").taskID, title))
      },
    ),
)

async function assertDirectAgentSession(taskID: string, sessionID: string) {
  const task = requireRouteTaskInCurrentProject(taskID)
  const owningTask = taskIDForSession(sessionID)
  if (owningTask !== taskID) {
    throw new HTTPException(404, {
      message: `Session ${sessionID} does not belong to task ${taskID}`,
    })
  }
  const kind = sessionRole(sessionID)
  if (!kind) {
    throw new HTTPException(404, {
      message: `Session ${sessionID} has no task agent kind`,
    })
  }
  const session = await Session.getInProject({ sessionID, projectID: task.project_id })
  const installed = SessionPrompt.getSessionRuntimeContract(sessionID)
  if (!installed || installed.identity.identityKind !== "projected-worker") {
    throw new HTTPException(400, {
      message: `Session ${sessionID} has no projected worker runtime identity for agent session control`,
    })
  }
  try {
    const runtimeContract = SessionPrompt.validateSessionRuntimeContractForContinuation({
      sessionID,
      expectedSessionKind: kind,
      expectedTaskID: taskID,
      expectedAgentID: installed.identity.agentID,
      expectedWorkerTurnDescriptor: {
        id: installed.identity.workerTurnDescriptorID,
        hash: installed.identity.workerTurnDescriptorHash,
      },
      requireWorkerTurnDescriptor: true,
      requireRuntimeContract: true,
    })
    if (!runtimeContract || runtimeContract.identity.identityKind !== "projected-worker") {
      throw new Error(`Session ${sessionID} projected worker runtime identity disappeared during agent session control`)
    }
    RuntimeTemplateRegistry.get(runtimeContract.identity.baseRole)
    return { session, runtimeContract }
  } catch (error) {
    throw new HTTPException(400, {
      message: error instanceof Error ? error.message : String(error),
    })
  }
}

function taskEvent(taskID: string, event: { type: string; properties: Record<string, unknown> }, sequence?: number) {
  const now = Date.now()
  const eventID = `${now}-${Math.random().toString(36).slice(2, 10)}`
  const seq = sequence ?? 0
  return {
    event_id: eventID,
    task_id: taskID,
    orderKey: timelineOrderKey({ domain: "protocol", time: now, sequence: seq, id: eventID }),
    type: event.type.replace("engine.", ""),
    emittedAt: now,
    timestamp: now,
    sequence: seq,
    summary: typeof event.properties.summary === "string" ? event.properties.summary : event.type,
    payload: event.properties,
  }
}

function isPersistedMessageTaskEvent(type: string): boolean {
  return (
    type === "message.moved" ||
    type === "message.updated" ||
    type === "message.part.updated" ||
    type === "message.removed" ||
    type === "message.part.removed"
  )
}

type TaskTranscriptScope = "current-project" | "task"

async function taskSessionIDs(taskID: string, input: { scope?: TaskTranscriptScope } = {}) {
  const task = input.scope === "task" ? requireTask(taskID) : requireRouteTaskInCurrentProject(taskID)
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

async function taskTranscriptPage(
  taskID: string,
  sessionIDs: string[],
  query: z.output<typeof ConversationHistoryQuery>,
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

async function loadFullTaskTranscript(taskID: string, input: { scope?: TaskTranscriptScope } = {}) {
  const { sessionIDs } = await taskSessionIDs(taskID, input)
  const sessions = await Promise.all(sessionIDs.map(sessionID => Session.messages({ sessionID })))
  return projectPersistedTaskTranscript(sessions.flat().sort(conversationTranscriptMessageOrder), taskID)
}

function conversationEventPage(
  taskID: string,
  input: {
    after: number
    until?: number
    limit: number
    rewindCursor: number | null
    sinceTimestamp?: number | null
  },
) {
  const latestSequence = typeof input.until === "number" ? input.until : ProtocolStore.latestTaskSequence(taskID)
  const rows = ProtocolStore.listTaskEventsAfter(taskID, input.after, {
    until: latestSequence,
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
      latestSequence,
      complete: cursor >= latestSequence || rows.length === 0,
      limit: input.limit,
      sinceTimestamp: input.sinceTimestamp ?? null,
    },
  }
}

export function taskListProtocolEvent(event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]) {
  const notify = BusEvent.resolveNotify(event.type, event.payload ?? {})
  return {
    type: event.type.replace("engine.", ""),
    taskID: event.taskID ?? null,
    sequence: event.sequence,
    source: event.source,
    ...(notify ? { notify } : {}),
    ...(notify ? { notificationDetails: taskListNotificationDetails(event) } : {}),
  }
}

function taskListNotificationDetails(event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]): string {
  return JSON.stringify(
    {
      type: event.type.replace("engine.", ""),
      taskID: event.taskID ?? null,
      sequence: event.sequence,
      summary: event.summary ?? (event.payload as Record<string, unknown> | undefined)?.summary ?? "",
      payload: event.payload ?? {},
    },
    null,
    2,
  )
}

export function protocolTaskEvent(event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]) {
  // Schema (protocol/schema.ts) requires `emitted_at` to be a positive int.
  // Reading `time.emitted || time.created || Date.now()` was a rule-1
  // cascading substitute that silently repaired schema-invalid rows — if we ever
  // reach that branch the upstream writer is broken and the right answer
  // is to crash loudly, not to stamp envelopes with a client-local clock.
  const timestamp = event.time.emitted
  if (!(typeof timestamp === "number" && timestamp > 0)) {
    throw new Error(`protocolTaskEvent: event ${event.id} missing time.emitted (schema-invariant violated)`)
  }
  const notify = BusEvent.resolveNotify(event.type, event.payload ?? {})
  const orderKey = typeof event.orderKey === "string" && event.orderKey.length > 0 ? event.orderKey : undefined
  if (!orderKey) throw new Error(`protocolTaskEvent: event ${event.id} (${event.type}) missing orderKey`)
  const source = typeof event.source === "string" && event.source.length > 0 ? event.source : undefined
  if (!source) throw new Error(`protocolTaskEvent: event ${event.id} (${event.type}) missing source`)
  const payload = projectConversationTransportEventPayload(event.type, event.payload || {})
  if (event.type === "agent.execution.lifecycle" || event.type === "session.error") {
    requireTimelineOrderKeyDomain(orderKey, `protocolTaskEvent: event ${event.id} (${event.type}) envelope`, "session")
  }
  return {
    event_id: event.id,
    task_id: event.taskID,
    orderKey,
    source,
    ...(event.sessionID ? { session_id: event.sessionID } : {}),
    ...(event.correlationID ? { correlation_id: event.correlationID } : {}),
    ...(event.causationID ? { causation_id: event.causationID } : {}),
    type: event.type.replace("engine.", ""),
    emittedAt: timestamp,
    timestamp,
    sequence: event.sequence,
    ...(event.liveSequence !== undefined ? { live_sequence: event.liveSequence } : {}),
    ...(event.liveEpoch !== undefined ? { live_epoch: event.liveEpoch } : {}),
    summary: event.summary,
    payload,
    ...(notify ? { notify } : {}),
  }
}
