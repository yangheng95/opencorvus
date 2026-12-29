import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import { sseEncodingResponses, createSerializedSSEWriter, streamAbortSignal, streamProjectSSE } from "../sse"
import z from "zod"
import {
  ControlExecutionInterruptedError,
  ControlMessage,
  ControlMessageOwnerDeletedError,
  ControlProviderError,
} from "@/control/message"
import { ControlMessageInput, ControlMessageResult, PanelMessageStreamEvent } from "@/control/message-schema"
import { PanelCapabilityQuery, PanelCapabilityResponse, panelCapabilities } from "@/panel/capability"
import { Memory } from "@/memory"
import { ProtectedProjectMemoryError } from "@/memory/project-memory"
import { MemoryFileSchema, MemorySearchResultSchema } from "@/memory/types"
import { Instance } from "@/project/instance"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { Log } from "@/util/log"
import { NotFoundError } from "@/storage/db"
import { badRequestOrNamedErrorResponse, errors, namedErrorResponse } from "../error"
import { publicUnknownStreamError, resolveIdempotentRequestID } from "../error-handler"
import { HttpEmptyQuery } from "../query-schema"

const log = Log.create({ service: "server.routes.panel" })
const MissionSessionAuthorityConflict = namedErrorResponse(
  "Mission execution is owned by the canonical Mission API",
  "MissionSessionAuthorityError",
)
export const ControlMessageErrorResponses = {
  400: badRequestOrNamedErrorResponse(
    "Invalid control message request, archived session, missing execution directory, or unavailable provider model",
    "ProviderModelNotFoundError",
    "ConfigCandidateValidationError",
    "MissingModelConfigError",
    "SessionInboxEditUnsupportedError",
    "ProjectDirectoryIntegrityError",
  ),
  404: namedErrorResponse("Session or Task not found in the current project", "NotFoundError"),
  409: namedErrorResponse(
    "Mission execution authority, control request_id conflict, or local execution interruption",
    "MissionSessionAuthorityError",
    "ControlMessageRequestConflictError",
    ControlExecutionInterruptedError.Schema,
  ),
  410: namedErrorResponse(
    "Accepted control conversation for this request_id was deleted",
    ControlMessageOwnerDeletedError.Schema,
  ),
  502: namedErrorResponse(
    "Upstream provider failed while handling control message",
    ControlProviderError.Schema,
  ),
} as const

function projectId() {
  return PersistedProjectContext.currentProject().id
}

const PANEL_MEMORY_SEARCH_PREVIEW_CHARS = 1_200
const panelStreamLifecycle = "Each stream sends start, zero or more tool events, and one terminal done or error event."
const panelResultReferences =
  "The result returns control_session_id, message_id and tool_result_refs. Read assistant text from canonical Session messages. The result omits inline assistant prose."

export function PanelRoutes() {
  return (
    new Hono()
      // === capabilities ===
      .get(
        "/capabilities",
        describeRoute({
          summary: "List panel capabilities",
          description:
            "Return the panel tool actions available on a given surface, including local-action metadata and input schemas.",
          operationId: "panel.capabilities",
          responses: {
            200: {
              description: "Panel capabilities",
              content: { "application/json": { schema: resolver(PanelCapabilityResponse) } },
            },
            ...errors(400),
          },
        }),
        validator("query", PanelCapabilityQuery),
        async (c) => {
          return c.json(panelCapabilities(c.req.valid("query").surface))
        },
      )
      // === message ===
      .post(
        "/message",
        describeRoute({
          summary: "Handle desktop panel message",
          description: `Route a desktop panel chat or button intent through the control message service. ${panelResultReferences}`,
          operationId: "panel.message",
          responses: {
            ...ControlMessageErrorResponses,
            200: {
              description: "Panel message handled",
              content: { "application/json": { schema: resolver(ControlMessageResult) } },
            },
          },
        }),
        validator("query", HttpEmptyQuery),
        validator("json", ControlMessageInput),
        async (c) => {
          const input = c.req.valid("json")
          const requestID = resolveIdempotentRequestID(c, input.request_id)
          if (!input.sessionID && !input.taskID && input.allow_create !== false) {
            await Instance.ensureRegistered()
          }
          return c.json(
            await ControlMessage.handle({
              ...input,
              ...(requestID !== undefined ? { request_id: requestID } : {}),
            }),
          )
        },
      )
      .post(
        "/message/stream",
        describeRoute({
          summary: "Handle desktop panel message with streaming",
          description:
            `Stream desktop panel lifecycle events (start, tool, done or error) via Server-Sent Events. ${panelStreamLifecycle} The done event carries the result. ${panelResultReferences} Subscribe to GET /event for incremental assistant text.`,
          operationId: "panel.message.stream",
          responses: {
            ...sseEncodingResponses,
            ...ControlMessageErrorResponses,
            200: {
              description: panelStreamLifecycle,
              content: { "text/event-stream": { schema: resolver(PanelMessageStreamEvent) } },
            },
          },
        }),
        validator("query", HttpEmptyQuery),
        validator("json", ControlMessageInput),
        async (c) => {
          const rawInput = c.req.valid("json")
          const requestID = resolveIdempotentRequestID(c, rawInput.request_id)
          if (!rawInput.sessionID && !rawInput.taskID && rawInput.allow_create !== false) {
            await Instance.ensureRegistered()
          }
          const input = {
            ...rawInput,
            ...(requestID !== undefined ? { request_id: requestID } : {}),
          }
          const admission = await ControlMessage.admit(input, c.req.raw.signal)
          c.header("X-Accel-Buffering", "no")
          c.header("X-Content-Type-Options", "nosniff")
          return streamProjectSSE(c, Instance.directory, async (stream, bind) => {
            const signal = streamAbortSignal(stream, new DOMException("panel message stream disconnected", "AbortError"))
            const writer = createSerializedSSEWriter(stream, (error) => {
              log.warn("panel message stream write failed", {
                error: error instanceof Error ? error.message : String(error),
              })
            })
            // Never pass provider exceptions to Hono's raw error emitter. Preserve
            // sanitized local cancellation/interruption outcomes distinctly.
            let localStreamError: string | undefined
            const result = await ControlMessage.executeStream(
              admission,
              bind((event) => { void writer.write(JSON.stringify(event)) }),
              { signal },
            ).catch((error) => {
              if (ControlExecutionInterruptedError.isInstance(error)) {
                localStreamError = error.data.message
              }
              return undefined
            })
            if (!signal.aborted) {
              if (!result) stream.markFailed()
              const terminal = PanelMessageStreamEvent.parse(
                result
                  ? { type: "done", result }
                  : localStreamError
                    ? { type: "error", message: localStreamError }
                    : publicUnknownStreamError(),
              )
              void writer.write(JSON.stringify(terminal))
            }
            await writer.idle()
          })
        },
      )
      // === knowledge: memory (was panel-knowledge.ts) ===
      .get(
        "/knowledge/memory",
        describeRoute({
          summary: "List memory files for current project",
          operationId: "panel.knowledge.memory.list",
          responses: {
            200: {
              description: "Memory file list",
              content: { "application/json": { schema: resolver(z.array(MemoryFileSchema)) } },
            },
            ...errors(400, 404),
          },
        }),
        validator("query", HttpEmptyQuery),
        async (c) => {
          const files = Memory.listFiles({ projectId: projectId() })
          return c.json(files)
        },
      )
      .get(
        "/knowledge/memory/:id",
        describeRoute({
          summary: "Get memory file content (all chunks)",
          operationId: "panel.knowledge.memory.get",
          responses: {
            200: {
              description: "Memory file with chunks",
              content: {
                "application/json": {
                  schema: resolver(
                    z.object({
                      file: MemoryFileSchema,
                      content: z.string(),
                    }),
                  ),
                },
              },
            },
            ...errors(400, 404),
          },
        }),
        validator("query", HttpEmptyQuery),
        async (c) => {
          const id = c.req.param("id")
          const record = Memory.readFileInProject({ fileId: id, projectId: projectId() })
          if (!record) throw new NotFoundError({ message: `Memory file not found: ${id}` })
          return c.json({ file: record.file, content: record.content })
        },
      )
      .post(
        "/knowledge/memory/search",
        describeRoute({
          summary: "Search memories",
          description: "Search memory in the current project. Chunk results return matching passages. File results return one representative matching passage per file, with the limit applied to distinct files.",
          operationId: "panel.knowledge.memory.search",
          responses: {
            200: {
              description: "Search results",
              content: {
                "application/json": {
                  schema: resolver(z.array(MemorySearchResultSchema)),
                },
              },
            },
            ...errors(400, 404),
          },
        }),
        validator("query", HttpEmptyQuery),
        validator(
          "json",
          z
            .object({
              query: z.string(),
              limit: z.number().int().min(1).max(50).optional(),
              resultUnit: z.enum(["chunk", "file"]).optional().describe("Result unit. Defaults to chunk."),
            })
            .strict(),
        ),
        async (c) => {
          const { query, limit, resultUnit } = c.req.valid("json")
          const results = Memory.search({
            query,
            projectId: projectId(),
            limit,
            resultUnit,
            passageExcerpts: true,
          })
          return c.json(
            results.map((result) => {
              const { snippet, textCoverage } = Memory.searchPreview(result, PANEL_MEMORY_SEARCH_PREVIEW_CHARS)
              const { onlyChunk: _onlyChunk, ...publicResult } = result
              return {
                ...publicResult,
                content: snippet,
                textCoverage,
              }
            }),
          )
        },
      )
      .delete(
        "/knowledge/memory/:id",
        describeRoute({
          summary: "Delete memory file",
          operationId: "panel.knowledge.memory.delete",
          responses: {
            200: {
              description: "Deleted",
              content: { "application/json": { schema: resolver(z.object({ ok: z.boolean() })) } },
            },
            403: namedErrorResponse(
              "Protected project memory document cannot be deleted",
              ProtectedProjectMemoryError.Schema,
            ),
            ...errors(400, 404),
          },
        }),
        validator("query", HttpEmptyQuery),
        validateEmptyOptionalJsonBody,
        async (c) => {
          const id = c.req.param("id")
          const file = Memory.deleteFileInProject({ fileId: id, projectId: projectId() })
          if (!file) throw new NotFoundError({ message: `Memory file not found: ${id}` })
          return c.json({ ok: true })
        },
      )
  )
}
