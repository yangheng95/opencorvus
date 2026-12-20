import { etag } from "hono/etag"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HttpGlobalTaskListQuery, HttpTaskListQuery } from "../query-schema"
import { HTTPException } from "hono/http-exception"
import z from "zod"
import { projectTaskTurnArtifacts, readTurnArtifactDetails } from "@/conversation/turn-artifacts"
import {
  AgentSessionCancelResult,
  AgentSessionOperatorSteerInput,
  AgentSessionOperatorSteerResult,
  Budget,
  CreateTaskInput,
  GlobalTaskBoard,
  GoalMutationResult,
  Interaction,
  Progress,
  ProjectBoard,
  UserRejectInteractionInput,
  UserReplyInteractionInput,
  TaskBoard,
  TaskRootIngressDebugProjection,
  TaskBrief,
  ConversationTurnArtifactSummary,
  ConversationTurnArtifactDetail,
  TaskMessageInput,
  TaskMessageResult,
  TaskOperatorModelContext,
  TaskAccepted,
  Task,
  TraceEventList,
  UpdateGoalTitleInput,
} from "@/engine/model"
import { ArtifactInlineReadInputSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { artifactCatalogAuthority, artifactContentRange, readTaskArtifactBytes } from "@/artifact-catalog"
import { TaskStatusDetail, taskStatusDetailFromBoard } from "@/status/task-status-snapshot"
import { RewindTaskInput } from "@/engine/rewind"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { abortChildExecutionForSession } from "@/engine/execution-abort"
import { EngineService } from "@/task-api"
import { GlobalTaskService } from "@/task-api/global-task-service"
import { GlobalTaskCreateInput } from "@/task-api/global-task-request"
import { ChannelIngress } from "@/channel/ingress"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { SessionPrompt } from "@/session/prompt"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { buildTaskProjectArchive, ProjectArchiveUnsupportedProjectError } from "@/engine/task-project-archive"
import {
  badRequestOrNamedErrorResponse, errors, namedErrorResponse, operatorSteerRouteErrors,
  TaskCreationBadRequest, TaskProjectConflict, TaskCancellationConflict, WorktreeNotGitResponse,
} from "../error"
import { requestID as resolveRequestID } from "../error-handler"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { lazy } from "@opencorvus-ai/util/lazy"
import { sessionRole, taskIDForSession } from "@/engine/task-session-lineage"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { TaskArchiveRequestBody, TaskCancellationRequestBody } from "@opencorvus-ai/transport-protocol"
import { TaskCancellationProjection } from "@/engine/cancellation-origin"
import {
  BUILD_OBSERVATION_CONTENT_CHUNK_BYTES,
  BuildObservationContentError,
  readBuildObservationContentRange,
} from "@/engine/build-observation-content"
import { archiveTranscript } from "./task-history"
import { TaskEventStreamRoutes } from "./task-event-stream"
import { TaskConversationRoutes, TaskTranscriptRoutes } from "./task-conversation"

export { protocolTaskEvent } from "./task-event-codec"
export { taskEventReplay } from "./task-event-stream"

const ProjectArchiveUnsupportedProjectResponse = z.object({
  message: z.string(),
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
          400: TaskCreationBadRequest,
          412: WorktreeNotGitResponse,
          ...errors(404),
          409: namedErrorResponse(
            "Task project binding or package revision conflict",
            "TaskGlobalProjectBindingError",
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
        )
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
          ...errors(400),
        },
      }),
      validator("query", HttpTaskListQuery),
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
            "Global Task project binding or package revision conflict",
            "TaskGlobalProjectBindingError",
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
          ...errors(400),
        },
      }),
      validator("query", HttpGlobalTaskListQuery),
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
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        requireTaskInCurrentProject(taskID)
        try {
          const archive = await buildTaskProjectArchive({
            taskID,
            transcript: await archiveTranscript(taskID),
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
          ...errors(400, 404),
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        return c.json(await EngineService.getProgress(c.req.valid("param").taskID))
      },
    )
    .route("/", TaskEventStreamRoutes())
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
          409: TaskProjectConflict,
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
        requireTaskInCurrentProject(taskID)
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
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        requireTaskInCurrentProject(taskID)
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", z.object({
        scope: z.enum(["task", "mission"]),
        message_ids: z.string().transform(ids => ids.split(",")).pipe(z.array(z.string().min(1)).min(1).max(48)).optional(),
      })),
      async (c) => {
        const { taskID } = c.req.valid("param")
        requireTaskInCurrentProject(taskID)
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
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", ArtifactInlineReadInputSchema),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        requireTaskInCurrentProject(taskID)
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
        const contentRange = artifactContentRange(read)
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
    .route("/", TaskConversationRoutes())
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
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => c.json(await EngineService.getTaskRootIngressDebug(c.req.valid("param").taskID)),
    )
    .route("/", TaskTranscriptRoutes())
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
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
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
          400: badRequestOrNamedErrorResponse("Invalid or empty task message", "TaskEmptyMessageError"),
          ...errors(404),
          409: namedErrorResponse(
            "Task project binding, request identity, immutable expert-squad profile or attachment conflict",
            "TaskGlobalProjectBindingError",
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
          409: TaskCancellationConflict,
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
          409: TaskCancellationConflict,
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
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("json", RewindTaskInput.omit({ taskID: true })),
      async (c) => {
        const { rewindTask } = await import("@/engine/rewind")
        const { taskID } = c.req.valid("param")
        requireTaskInCurrentProject(taskID)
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
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      async (c) => {
        const { clearRewindCursor } = await import("@/engine/rewind")
        const { taskID } = c.req.valid("param")
        requireTaskInCurrentProject(taskID)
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
          ...errors(400, 404),
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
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
          409: TaskProjectConflict,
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
          200: { description: "Task deleted", content: { "application/json": { schema: resolver(z.literal(true)) } } },
          ...errors(400, 404),
          409: TaskCancellationConflict,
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
          200: { description: "Task archive state updated", content: { "application/json": { schema: resolver(z.literal(true)) } } },
          ...errors(400, 404),
          409: TaskCancellationConflict,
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
          200: { description: "Budget updated", content: { "application/json": { schema: resolver(z.literal(true)) } } },
          ...errors(400, 404),
          409: TaskProjectConflict,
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
          200: { description: "Title updated", content: { "application/json": { schema: resolver(z.literal(true)) } } },
          ...errors(400, 404),
          409: TaskProjectConflict,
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
  const task = requireTaskInCurrentProject(taskID)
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
