import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HttpEmptyQuery, HttpGlobalTaskListQuery, HttpTaskListQuery } from "../query-schema"
import z from "zod"
import { CreateTaskInput, PublicCreateTaskInput, GlobalTaskBoard, Progress, ProjectBoard, TaskAccepted, Task } from "@/engine/model"
import { TaskStatusDetail, taskStatusDetailFromBoard } from "@/status/task-status-snapshot"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { requireTask } from "@/engine/store"
import { taskRootDirectory } from "@/engine/task-directory"
import { EngineService } from "@/task-api"
import { GlobalTaskService } from "@/task-api/global-task-service"
import { GlobalTaskCreateInput } from "@/task-api/global-task-request"
import { ChannelIngress } from "@/channel/ingress"
import { buildTaskProjectArchive, ProjectArchiveUnsupportedProjectError } from "@/engine/task-project-archive"
import {
  badRequestOrNamedErrorResponse,
  errors,
  namedErrorResponse,
  TaskCreationBadRequest,
  TaskProjectConflict,
  WorktreeNotGitResponse,
} from "../error"
import { Instance } from "@/project/instance"
import { requestIdentityParameters, requestIdentitySources, resolveIdempotentRequestID } from "../error-handler"
import { archiveTranscript } from "./task-history"
import { TaskEventStreamRoutes } from "./task-event-stream"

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

export function orchestratorReads() {
  return new Hono()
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
            "Task project binding, package revision, or workspace inspection conflict",
            "TaskGlobalProjectBindingError",
            "TaskExpectedPackageDigestConflictError",
            "TaskCreationContractConflictError",
            "TaskCreationIdentityConflictError",
            "TaskChannelBindingProjectConflictError",
            "TaskPackageRevisionBindingError",
            "AttachmentMediaTypeConflictError",
            "ExecutionCapsuleTreeInspectionConflictError",
          ),
          410: namedErrorResponse(
            "Previously accepted Task target is no longer retained",
            "TaskCreationAcceptedTargetUnavailableError",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", PublicCreateTaskInput),
      async (c) => {
        const input = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, input.requestID)
        await Instance.ensureRegistered()
        const taskID = await EngineService.createTask(
          {
            ...input,
            ...(requestID !== undefined ? { requestID } : {}),
          },
          { actor: "user" },
        )
        const task = requireTask(taskID)
        return c.json(
          {
            task_id: taskID,
            project_id: task.project_id,
            directory: taskRootDirectory(task),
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
          "Create a Git project under the user-scoped OpenCorvus data directory, then create the task in that project. " +
          `Supply ${requestIdentitySources}. Conflicting header or body identifiers return HTTP 400.`,
        operationId: "task.global.create",
        parameters: requestIdentityParameters,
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
            "PromptProfilePackageCorruptError",
            "ProviderModelNotFoundError",
            "ConfigCandidateValidationError",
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
      validator("query", HttpEmptyQuery),
      validator("json", GlobalTaskCreateInput),
      async (c) => {
        const input = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, input.requestID)
        return c.json(
          await GlobalTaskService.create({
            ...input,
            ...(requestID !== undefined ? { requestID } : {}),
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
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
          'Task `status` reports execution activity as "running" or "inactive". Archived Tasks expose the archive timestamp in `time.archived` independently of execution activity. ' +
          "Each Goal detail exposes exact activity and review associations.",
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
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
      validator("query", HttpEmptyQuery),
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json(await EngineService.getProgress(c.req.valid("param").taskID))
      },
    )
    .route("/", TaskEventStreamRoutes())
}
