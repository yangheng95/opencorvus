import { Hono, type Context } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { Session } from "@/session"
import { Plugin } from "@/plugin"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { SessionSummary } from "@/session/summary"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { Snapshot } from "@/snapshot"
import { badRequestBody, BAD_REQUEST_SCHEMA, errors, namedErrorResponse, SessionRewindConflict } from "@/server/error"
import { assertActiveProjectSession, getActiveProjectSession } from "@/server/active-project-session"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { HttpQueryLimit } from "@/server/query-schema"
import { Identifier } from "@/id/id"
import { NamedError } from "@opencorvus-ai/util/error"
import { SessionContext } from "@/session/context"
import { SessionRewind } from "@/session/rewind"
import { EditUnsupportedError } from "@/session/inbox-replay"
import { SessionRewindApplyError } from "@/session/fork-errors"
import { SessionControl } from "@/session/control"
import { SessionPrompt } from "@/session/prompt"
import { CompactionHandoff } from "@/session/compaction-handoff"
import { CompactionCancelledError, findCompactionCancelledError, isCompactionNotSmallerError } from "@/session/loop-compaction-control"
import { Provider } from "@/provider/provider"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { compactionRequests, MissionSessionAuthorityConflict } from "./shared"

async function mutateContent<T>(sessionID: string, mutate: () => Promise<T>) {
  Session.assertExternalMutationAllowed(sessionID)
  return mutate()
}

function mutationError(c: Context, error: unknown) {
  if (error instanceof Session.BusyError) {
    return c.json(badRequestBody(error.message, [{ code: "session_busy", path: ["sessionID"], message: error.message }]), 400)
  }
  if (!(error instanceof Session.ImmutableContentError)) throw error
  const message = {
    immutable_message: "This message is part of the execution history and cannot be changed.",
    immutable_part: "This message part cannot be changed.",
    immutable_tool_request: "A recorded tool request cannot be changed or deleted separately.",
    immutable_tool_outcome: "A recorded tool result cannot be changed.",
  }[error.code]
  const path = [error.code === "immutable_message" ? "messageID" : "partID"]
  return c.json(badRequestBody(message, [{ code: error.code, path, message }]), 400)
}

function findCompactionSummaryInvalidError(error: unknown): InstanceType<typeof Message.CompactionSummaryInvalidError> | undefined {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current)
    if (Message.CompactionSummaryInvalidError.isInstance(current)) return current
    if (typeof current === "object" && "cause" in current) {
      current = (current as { cause?: unknown }).cause
      continue
    }
    break
  }
  return undefined
}

export function SessionMessageRoutes() {
  return new Hono()
    .get(
      "/:sessionID/diff",
      describeRoute({
        summary: "Get message diff",
        description: "Read the saved session comparison. With messageID, compare recorded steps for that input or assistant message, excluding inherited execution history.",
        operationId: "session.diff",
        responses: {
          200: {
            description: "Successfully retrieved diff",
            content: { "application/json": { schema: resolver(Snapshot.FileDiff.array()) } },
          },
          ...errors(400),
          404: namedErrorResponse("Session or message not found", "NotFoundError"),
          500: {
            description: "Recorded snapshot comparison failed",
            content: {
              "application/json": { schema: resolver(z.union([Snapshot.SnapshotIntegrityError.Schema, NamedError.Unknown.Schema])) },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionSummary.diff.schema.shape.sessionID,
        }),
      ),
      validator(
        "query",
        z.object({
          messageID: SessionSummary.diff.schema.shape.messageID,
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const params = c.req.valid("param")
        await assertActiveProjectSession(params.sessionID)
        const result = await SessionSummary.diff({
          sessionID: params.sessionID,
          messageID: query.messageID,
        })
        return c.json(result)
      },
    )
    .post(
      "/:sessionID/summarize",
      describeRoute({
        summary: "Summarize session",
        description: "Generate a concise summary of the session using AI compaction to preserve key information.",
        operationId: "session.summarize",
        responses: {
          200: {
            description: "Summarized session",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          400: {
            description: "Invalid compaction request, empty session, or unavailable model",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    BAD_REQUEST_SCHEMA,
                    EditUnsupportedError.Schema,
                    NamedError.Unknown.Schema.extend({ name: z.literal("EmptySessionCompactionError") }),
                    Provider.ModelNotFoundError.Schema,
                    MissingModelConfigError.Schema,
                  ]),
                ),
              },
            },
          },
          ...errors(404),
          409: namedErrorResponse(
            "Mission or root session execution authority conflict, or compaction cancelled",
            "MissionSessionAuthorityError",
            "RootSessionExecutionAuthorityError",
            CompactionCancelledError.name,
          ),
          502: {
            description: "Upstream provider failure or incomplete compaction summary",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    Message.CompactionSummaryInvalidError.Schema,
                    Message.CompactionContinuationMissingError.Schema,
                    Message.APIError.Schema,
                  ]),
                ),
              },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          providerID: z.string().trim().min(1),
          modelID: z.string().trim().min(1),
          auto: z.boolean().optional().default(false),
          focus: z.string().optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const session = await getActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.summarize")
        const requestID = c.req.header("x-opencorvus-compaction-request")
        if (requestID && compactionRequests.has(requestID)) return c.json(badRequestBody("Duplicate compaction request"), 400)
        const pending: { sessionID: string; controlID?: string } = { sessionID }
        if (requestID) compactionRequests.set(requestID, pending)
        try {
          const success = await SessionContext.provide(session, () =>
            provideInitializedProjectExecution({
              directory: session.directory,
              fn: async () => {
                try {
                  const receipt = await (await Plugin.openHarnessPort(sessionID)).submit({
                    type: "compact",
                    model: { providerID: body.providerID, modelID: body.modelID },
                    auto: body.auto,
                    ...(body.focus ? { focus: body.focus } : {}),
                    wait: !requestID,
                  })
                  if (!requestID) return receipt.detail?.validSummary === true
                  const controlID = receipt.detail?.controlID
                  const control = typeof controlID === "string" ? SessionControl.get(controlID) : undefined
                  const source = control?.payload.source_user_message_id
                  if (!control || control.sessionID !== sessionID || typeof source !== "string") {
                    throw new Error("Compaction admission did not identify its Session control and source")
                  }
                  pending.controlID = control.id
                  const summary = await SessionPrompt.loop({
                    sessionID, result_mode: "summary", summary_source_message_id: source, summary_control_id: control.id,
                  })
                  return CompactionHandoff.isCheckpoint(summary)
                } catch (error) {
                  if (isCompactionNotSmallerError(error)) return false
                  throw error
                }
              },
            }),
          )
          return c.json(success)
        } catch (error) {
          const cancelled = findCompactionCancelledError(error, { sessionID, controlID: pending.controlID })
          if (cancelled) {
            if (pending.controlID) {
              let persisted = SessionControl.get(pending.controlID)
              if (persisted?.status === "pending") {
                SessionControl.cancelPendingUnleased({
                  sessionID,
                  controlIDs: [pending.controlID],
                  error: `CompactionCancelledError: ${cancelled.data.message}`,
                  payload: {
                    error_name: "CompactionCancelledError",
                    error_reason: "cancelled",
                    error_message: cancelled.data.message,
                    error_data: cancelled.data,
                  },
                })
                persisted = SessionControl.get(pending.controlID)
              }
              if (persisted?.status === "consumed") {
                const committedID = persisted.payload.result_summary_message_id
                if (typeof committedID === "string") {
                  const committed = await MessageStore.get({ sessionID, messageID: committedID }).catch(() => undefined)
                  if (committed) return c.json(CompactionHandoff.isCheckpoint(committed))
                }
              }
            }
            return c.json(cancelled.toObject(), 409)
          }
          const invalidSummary = findCompactionSummaryInvalidError(error)
          if (invalidSummary) {
            return c.json(invalidSummary.toObject(), 502)
          }
          throw error
        } finally {
          if (requestID) compactionRequests.delete(requestID)
        }
      },
    )

    .get(
      "/:sessionID/message",
      describeRoute({
        summary: "Get session messages",
        description: "Retrieve all messages in a session, including user prompts and AI responses.",
        operationId: "session.messages",
        responses: {
          200: {
            description: "List of messages",
            content: { "application/json": { schema: resolver(Message.VisibleWithParts.array()) } },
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
      validator(
        "query",
        z.object({
          limit: HttpQueryLimit.optional(),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        const messages = await Session.messages({
          sessionID,
          limit: query.limit,
        })
        return c.json(messages)
      },
    )
    .get(
      "/:sessionID/message/:messageID",
      describeRoute({
        summary: "Get message",
        description: "Retrieve a specific message from a session by its message ID.",
        operationId: "session.message",
        responses: {
          200: {
            description: "Message",
            content: {
              "application/json": {
                schema: resolver(Message.VisibleWithParts),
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
          messageID: Identifier.schema("message").meta({ description: "Message ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await assertActiveProjectSession(params.sessionID)
        return c.json(await MessageStore.get({ sessionID: params.sessionID, messageID: params.messageID }))
      },
    )
    .get(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        summary: "Get message part",
        description: "Retrieve one exact persisted part from a specific session message.",
        operationId: "session.messagePart",
        responses: {
          200: {
            description: "Message part",
            content: {
              "application/json": {
                schema: resolver(Message.VisiblePart),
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
          messageID: Identifier.schema("message").meta({ description: "Message ID" }),
          partID: Identifier.schema("part").meta({ description: "Part ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await assertActiveProjectSession(params.sessionID)
        return c.json(await MessageStore.part(params))
      },
    )
    .delete(
      "/:sessionID/message/:messageID",
      describeRoute({
        summary: "Delete message",
        description:
          "Permanently delete a specific message (and all of its parts) from a session. This does not revert any file changes that may have been made while processing the message.",
        operationId: "session.deleteMessage",
        responses: {
          200: {
            description: "Successfully deleted message",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
          messageID: Identifier.schema("message").meta({ description: "Message ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await Session.getInProject({
          sessionID: params.sessionID,
          projectID: PersistedProjectContext.currentProject().id,
        })
        return mutateContent(params.sessionID, () => Session.removeMessage(params)).then(() => c.json(true), (error) => mutationError(c, error))
      },
    )
    .delete(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        description: "Delete a part from a message",
        operationId: "part.delete",
        responses: {
          200: {
            description: "Successfully deleted part",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
          messageID: Identifier.schema("message").meta({ description: "Message ID" }),
          partID: Identifier.schema("part").meta({ description: "Part ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await assertActiveProjectSession(params.sessionID)
        return mutateContent(params.sessionID, () => Session.removePart(params)).then(() => c.json(true), (error) => mutationError(c, error))
      },
    )
    .patch(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        description: "Update a part in a message",
        operationId: "part.update",
        responses: {
          200: {
            description: "Successfully updated part",
            content: { "application/json": { schema: resolver(Message.VisiblePart) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
          messageID: Identifier.schema("message").meta({ description: "Message ID" }),
          partID: Identifier.schema("part").meta({ description: "Part ID" }),
        }),
      ),
      validator("json", Message.Part),
      async (c) => {
        const params = c.req.valid("param")
        const body = c.req.valid("json")
        const identity = { id: params.partID, messageID: params.messageID, sessionID: params.sessionID }
        for (const key of ["id", "messageID", "sessionID"] as const) {
          if (body[key] === identity[key]) continue
          const message = `Message part ${key} must match the request path.`
          return c.json(badRequestBody(message, [{ code: "part_identity_mismatch", path: [key], message }]), 400)
        }
        await assertActiveProjectSession(params.sessionID)
        return mutateContent(params.sessionID, () => Session.editPart(body)).then((part) => c.json(part), (error) => mutationError(c, error))
      },
    )

    .post(
      "/:sessionID/rewind",
      describeRoute({
        summary: "Preview or apply session file rewind and conversation fork",
        description:
          "Preview or restore workspace files modified after targetMessageID from durable snapshots and file checkpoints, optionally forking the conversation without deleting audit history.",
        operationId: "session.rewind",
        responses: {
          200: {
            description: "Session rewind result",
            content: {
              "application/json": {
                schema: resolver(SessionRewind.ResultSchema),
              },
            },
          },
          ...errors(400, 404),
          409: SessionRewindConflict,
          500: {
            description: "File rewind failed",
            content: {
              "application/json": {
                schema: resolver(z.union([
                  SessionRewindApplyError.Schema,
                  Snapshot.SnapshotIntegrityError.Schema,
                  NamedError.Unknown.Schema,
                ])),
              },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "json",
        z
          .object({
            targetMessageID: z.string().min(1),
            expectedPreviewToken: z.string().min(1).optional(),
            applyFiles: z.boolean().optional(),
            forkConversation: z.boolean().optional(),
          })
          .strict(),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const result = await SessionRewind.rewindAndFork({
          sessionID,
          targetMessageID: body.targetMessageID,
          expectedPreviewToken: body.expectedPreviewToken,
          applyFiles: body.applyFiles === true,
          forkConversation: body.forkConversation === true,
        })
        // Coverage details belong to internal callers until the wire contract includes them.
        return c.json(SessionRewind.ResultSchema.parse(result))
      },
    )
}
