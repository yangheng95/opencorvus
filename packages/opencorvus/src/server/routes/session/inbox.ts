import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import z from "zod"
import { EffectiveConfig } from "@/config/effective"
import { SessionPrompt } from "@/session/prompt"
import { promptFileRejection } from "@/session/text-mime"
import { Plugin } from "@/plugin"
import { preflightInboxSelection } from "@/session/inbox-admission"
import { nonBlankUnicodeString } from "@/util/unicode-schema"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import {
  badRequestBody,
  errors,
  ExecutionUnavailableResponse,
  namedErrorResponse,
  SessionExecutionBadRequest,
  SessionInboxBadRequest,
} from "@/server/error"
import { ProjectMemory } from "@/memory/project-memory"
import { conversationExecutionPrompt } from "@/chat/identity"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { requestIdentityParameters, requestIdentitySources, resolveIdempotentRequestID } from "@/server/error-handler"
import { AttachmentStore } from "@/storage/attachment-store"
import { withAttachmentAdmissions } from "@/storage/attachment-retention"
import { NotFoundError } from "@/storage/db"
import { HttpEmptyQuery, HttpEventCursor } from "@/server/query-schema"
import { getActiveProjectSession } from "@/server/active-project-session"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { Identifier } from "@/id/id"
import { projectedWorkerPublicPromptRejection, validatedRightSidebarConversationTaskID } from "./shared"

export function SessionInboxRoutes() {
  return new Hono()
    .get(
      "/:sessionID/inbox",
      describeRoute({
        summary: "Get session inbox queue",
        description:
          "Return the durable dual-lane inbox projection (next_turn follow-ups, next_step steers, parked state, and capabilities) for a session.",
        operationId: "session.inbox.get",
        responses: {
          200: {
            description: "Current session inbox projection",
            content: { "application/json": { schema: resolver(SessionInbox.View) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", z.strictObject({})),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        await getActiveProjectSession(sessionID)
        SessionInbox.recoverDeadOwnerClaim(sessionID)
        return c.json(SessionInbox.view(sessionID))
      },
    )
    .post(
      "/:sessionID/inbox",
      describeRoute({
        summary: "Enqueue session inbox message",
        description:
          "Persist an interactive follow-up (next_turn) or mid-turn steering (next_step) message into the session's durable inbox and wake the driver without blocking on turn completion. " +
          `For idempotent acceptance, supply ${requestIdentitySources}. All supplied headers and body.requestID must agree. ` +
          "The direct /message and /shell endpoints use messageID to identify a message.",
        operationId: "session.inbox.enqueue",
        parameters: requestIdentityParameters,
        responses: {
          200: {
            description: "Accepted inbox entry and updated projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    item: SessionInbox.Entry,
                    view: SessionInbox.View,
                    deduplicated: z.boolean(),
                    position: z.number().int(),
                  }),
                ),
              },
            },
          },
          400: SessionExecutionBadRequest,
          403: namedErrorResponse("The attachment belongs to another project", AttachmentStore.ProjectBoundaryError.Schema),
          404: namedErrorResponse("Session or stored attachment not found", NotFoundError.Schema),
          503: ExecutionUnavailableResponse,
          409: namedErrorResponse(
            "Inbox request identity, attachment media type, Mission authority or selected task project conflict",
            AttachmentStore.MediaTypeConflictError.Schema,
            "TaskGlobalProjectBindingError",
            "SessionInboxRequestConflictError",
            "MissionSessionAuthorityError",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator(
        "json",
        z
          .object({
            requestID: nonBlankUnicodeString({ maxLength: 200, blankMessage: "requestID must not be blank" }).optional().describe(
              "Idempotency key for inbox acceptance. Reuse it when retrying the same submission. It is distinct from messageID on direct /message and /shell requests.",
            ),
            lane: SessionInbox.Lane.optional().default("next_turn"),
            wakeup: z.boolean().optional().default(true),
            agent: z.string().optional(),
            model: SessionInbox.ModelSelection.optional(),
            variant: SessionInbox.EnqueueInput.shape.variant,
            parts: SessionInbox.EnqueueInput.shape.parts,
          })
          .strict(),
      ),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const body = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, body.requestID)
        const session = await getActiveProjectSession(sessionID)
        const fileError = promptFileRejection(body.parts, "session.inbox file part")
        if (fileError) return c.json(badRequestBody(fileError), 400)
        if (session.kind !== "assistant" && session.kind !== "mission") {
          return c.json(badRequestBody(`Session kind ${session.kind} does not accept direct inbox prompts`), 400)
        }
        if (
          session.time.archived !== undefined &&
          !(requestID && SessionInbox.hasRequest(sessionID, requestID))
        ) {
          throw new SessionInbox.EditUnsupportedError({
            sessionID,
            itemID: requestID ?? "new",
            message: `Session ${sessionID} is archived and cannot accept or execute inbox turns until restored`,
          })
        }
        const literalText = SessionInbox.literalText(body.parts)
        return withAttachmentAdmissions(async () => {
          if (session.kind === "mission") {
            await preflightInboxSelection(session, { ...body, requestID, agent: "mission" }, c.req.raw.signal)
            const result = SessionInboxRunner.enqueueAndWake({
              sessionID,
              directory: session.directory,
              admitNew: (db, inbox) => {
                if (SessionInbox.canEnqueueMissionSessionInTransaction(db, inbox)) return
                assertPublicSessionOperationAuthority(session, "session.prompt_async")
              },
              requestID,
              lane: body.lane,
              wakeup: body.wakeup,
              sourceKind: "mission",
              author: "user",
              agent: "mission",
              model: body.model,
              variant: body.variant,
              parts: body.parts,
              metadata: {
                ...ProjectMemory.userInputExtra({ surface: "session.inbox", literalText }),
                surface: "panel",
              },
            })
            return c.json({ accepted: true as const, ...result })
          }
          const rejection = projectedWorkerPublicPromptRejection(sessionID)
          if (rejection) return c.json(badRequestBody(rejection), 400)
          if (body.agent === "control") {
            return c.json(badRequestBody("Control Agent messages are accepted only through the typed Control ingress."), 400)
          }
          const runtimeContract = SessionPrompt.getSessionRuntimeContract(sessionID)
          const baseExtra: Record<string, unknown> = {
            ...ProjectMemory.userInputExtra({ surface: "session.inbox", literalText }),
          }
          const overlaid = conversationExecutionPrompt(session, {
            author: "user",
            agent: body.agent,
            model: body.model,
            parts: body.parts,
            extra: baseExtra,
          }, await validatedRightSidebarConversationTaskID(session))
          const identity = await resolveSessionMessageIdentity({
            session,
            requestedAgentID: runtimeContract?.identity.agentID ?? overlaid.agent,
            config: await EffectiveConfig.effective({ sessionID }),
          })
          const port = await Plugin.openHarnessPort(sessionID)
          // The harness preflights the assistant submission once, using the resolved header or body identity.
          const receipt = await port.submit({
            type: "steer",
            ...(requestID ? { submissionID: requestID, requestID } : {}),
            lane: body.lane,
            wakeup: body.wakeup,
            sourceKind: "user",
            author: "user",
            agent: identity.agentID,
            ...(body.variant ? { variant: body.variant } : {}),
            ...(body.model ? { model: body.model } : {}),
            parts: body.parts as unknown as Record<string, unknown>[],
            ...(overlaid.extra ? { metadata: overlaid.extra } : {}),
          }, { signal: c.req.raw.signal })
          const detail = receipt.detail as {
            item: SessionInbox.Entry
            view: SessionInbox.View
            deduplicated: boolean
            position: number
          }
          return c.json({
            accepted: true as const,
            item: detail.item,
            view: detail.view,
            deduplicated: detail.deduplicated,
            position: detail.position,
          })
        })
      },
    )
    .post(
      "/:sessionID/inbox/resume",
      describeRoute({
        summary: "Resume parked session inbox",
        description: "Wake the session driver to resume draining parked inbox items (for example after Stop).",
        operationId: "session.inbox.resume",
        responses: {
          200: {
            description: "Resume status and updated inbox projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    resumed: z.boolean(),
                    view: SessionInbox.View,
                  }),
                ),
              },
            },
          },
          ...errors(404),
          400: SessionInboxBadRequest,
          503: ExecutionUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const session = await getActiveProjectSession(sessionID)
        const result = SessionInboxRunner.resumeParked({ sessionID, directory: session.directory })
        return c.json({ accepted: true as const, ...result })
      },
    )
    .patch(
      "/:sessionID/inbox/:itemID",
      describeRoute({
        summary: "Update pending session inbox item",
        description:
          "Edit using the original expectedText, steer while running, or send first and resume when parked. Move by zero-based toIndex within next_turn while running or the full resume order (next_step then next_turn) when parked. Supply expectedNeighborID for a one-place move across that neighbor.",
        operationId: "session.inbox.update",
        responses: {
          200: {
            description: "Updated session inbox projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    view: SessionInbox.View,
                  }),
                ),
              },
            },
          },
          ...errors(404),
          400: SessionInboxBadRequest,
          503: ExecutionUnavailableResponse,
          409: namedErrorResponse(
            "Queued item is no longer pending, its text or position changed, or steering is unavailable",
            "SessionInboxItemNotPendingError",
            "SessionInboxEditConflictError",
            "SessionInboxMoveConflictError",
            "SessionInboxSteerUnavailableError",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session"),
          itemID: Identifier.schema("session_inbox_item"),
        }),
      ),
      validator(
        "json",
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("edit"), expectedText: z.string(), text: z.string().min(1) }).strict(),
          z.object({
            kind: z.literal("move"),
            toIndex: z.number().int().min(0),
            expectedNeighborID: Identifier.schema("session_inbox_item").optional(),
          }).strict(),
          z.object({ kind: z.literal("steer") }).strict(),
          z.object({ kind: z.literal("send_now") }).strict(),
        ]),
      ),
      async (c) => {
        const { sessionID, itemID } = c.req.valid("param")
        const action = c.req.valid("json")
        const session = await getActiveProjectSession(sessionID)
        let view: SessionInbox.View
        switch (action.kind) {
          case "edit":
            view = SessionInbox.edit({ sessionID, itemID, expectedText: action.expectedText, text: action.text }).view
            break
          case "move":
            view = SessionInbox.move({
              sessionID,
              itemID,
              toIndex: action.toIndex,
              expectedNeighborID: action.expectedNeighborID,
            }).view
            break
          case "steer":
            view = SessionInbox.move({ sessionID, itemID, kind: "steer" }).view
            break
          case "send_now":
            view = SessionInboxRunner.sendNow({ sessionID, directory: session.directory, itemID }).view
            break
        }
        return c.json({ accepted: true as const, view })
      },
    )
    .delete(
      "/:sessionID/inbox/:itemID",
      describeRoute({
        summary: "Remove pending session inbox item",
        description: "Cancel and remove a single pending item from the session inbox.",
        operationId: "session.inbox.remove",
        responses: {
          200: {
            description: "Updated session inbox projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    view: SessionInbox.View,
                  }),
                ),
              },
            },
          },
          ...errors(404),
          400: SessionInboxBadRequest,
          409: namedErrorResponse("Queued item is no longer pending", "SessionInboxItemNotPendingError"),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session"),
          itemID: Identifier.schema("session_inbox_item"),
        }),
      ),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const { sessionID, itemID } = c.req.valid("param")
        await getActiveProjectSession(sessionID)
        const { view } = SessionInbox.remove({ sessionID, itemID })
        return c.json({ accepted: true as const, view })
      },
    )
    .delete(
      "/:sessionID/inbox",
      describeRoute({
        summary: "Clear pending session inbox",
        description: "Clear both pending lanes at the reviewed inbox revision. On conflict, review the latest queue before confirming again.",
        operationId: "session.inbox.clear",
        responses: {
          200: {
            description: "Cleared count and empty session inbox projection",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    accepted: z.literal(true),
                    removedCount: z.number().int().nonnegative(),
                    view: SessionInbox.View,
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          409: namedErrorResponse("The pending queue changed", "SessionInboxClearConflictError"),
        },
      }),
      validator("query", z.strictObject({ expectedRevision: HttpEventCursor })),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const { expectedRevision } = c.req.valid("query")
        await getActiveProjectSession(sessionID)
        const { removedCount, view } = SessionInbox.clear({ sessionID, expectedRevision, reason: "operator_clear" })
        return c.json({ accepted: true as const, removedCount, view })
      },
    )
}
