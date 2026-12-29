import { etag } from "hono/etag"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HTTPException } from "hono/http-exception"
import z from "zod"
import { projectTaskTurnArtifacts, readTurnArtifactDetails } from "@/conversation/turn-artifacts"
import {
  Interaction,
  TaskBoard,
  TaskRootIngressDebugProjection,
  TaskBrief,
  ConversationTurnArtifactSummary,
  ConversationTurnArtifactDetail,
  TaskOperatorModelContext,
  Task,
} from "@/engine/model"
import { ArtifactInlineReadInputSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import {
  ArtifactReadNotFoundError,
  ArtifactReadRangeError,
  artifactCatalogAuthority,
  artifactContentRange,
  readTaskArtifactBytes,
} from "@/artifact-catalog"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { EngineService } from "@/task-api"
import { Identifier } from "@/id/id"
import { errors, namedErrorResponse, TaskModelResolutionBadRequest, TaskProjectConflict } from "../error"
import { decimalCursor, HttpEmptyQuery } from "../query-schema"
import {
  BUILD_OBSERVATION_CONTENT_CHUNK_BYTES,
  BuildObservationContentError,
  readBuildObservationContentRange,
} from "@/engine/build-observation-content"
import { TaskConversationRoutes, TaskTranscriptRoutes } from "./task-conversation"

export function orchestratorArtifacts() {
  return new Hono()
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
        z
          .object({
            file: z.string().min(1),
            side: z.enum(["before", "after"]),
            offset: decimalCursor(z.number().int().nonnegative().default(0)),
            length: decimalCursor(z.number().int().positive().max(BUILD_OBSERVATION_CONTENT_CHUNK_BYTES)),
          })
          .strict(),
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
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
          200: {
            description: "Delivery declarations and exact artifact locators",
            content: { "application/json": { schema: resolver(ConversationTurnArtifactDetail.array()) } },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator(
        "query",
        z
          .object({
            scope: z.enum(["task", "mission"]),
            message_ids: z
              .string()
              .transform((ids) => ids.split(","))
              .pipe(z.array(z.string().min(1)).min(1).max(48))
              .optional(),
          })
          .strict(),
      ),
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
              "Exact immutable Artifact bytes. Responses retain the verified resource media type in Content-Type; Content-Range, Content-Disposition (inline for decodable text or empty EOF chunks, attachment with UTF-8 filename otherwise), and ETag carry chunk metadata.",
            headers: {
              "Content-Type": {
                required: true,
                description: "Verified resource media type (for example text/plain, image/png, or application/octet-stream).",
                schema: { type: "string" },
              },
              "Content-Range": { required: true, schema: { type: "string" } },
              "Content-Disposition": { required: true, schema: { type: "string" } },
              ETag: { required: true, schema: { type: "string" } },
            },
            content: {
              "application/octet-stream": {
                schema: {
                  type: "string",
                  format: "binary",
                  description: "Exact byte range when served as binary octet-stream.",
                },
              },
              "*/*": {
                schema: {
                  type: "string",
                  format: "binary",
                  description: "Exact byte range served with the verified resource media type.",
                },
              },
            },
          },
          ...errors(400, 404, 500),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      validator("json", ArtifactInlineReadInputSchema),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        requireTaskInCurrentProject(taskID)
        let read: Awaited<ReturnType<typeof readTaskArtifactBytes>>
        try {
          read = await readTaskArtifactBytes({
            authority: artifactCatalogAuthority(taskID),
            read: c.req.valid("json"),
          })
        } catch (error) {
          if (error instanceof ArtifactReadNotFoundError) {
            return c.json({ name: "NotFoundError" as const, data: { message: error.message } }, 404)
          }
          if (error instanceof ArtifactReadRangeError) {
            return c.json({ data: { message: error.message }, error: [{ message: error.message }], success: false }, 400)
          }
          throw error
        }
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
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
          400: TaskModelResolutionBadRequest,
          ...errors(404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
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
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      async (c) => {
        return c.json(await EngineService.listTaskInteractions(c.req.valid("param").taskID))
      },
    )
}
