import { Hono } from "hono"
import { listSideChats } from "@/chat/side-chat"
import { SideChatSourceError } from "@/chat/side-chat-identity"
import { describeRoute, resolver } from "hono-openapi"
import { optionalJsonRequestBody, validateEmptyOptionalJsonBody, validateOptionalJsonRequestBody, validator } from "@/server/validator"
import z from "zod"
import { Config } from "@/config/config"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Session } from "@/session"
import { Plugin } from "@/plugin"
import { Todo } from "@/session/todo"
import { TodoStore } from "@/session/todo-store"
import { EngineService, SessionDeleteResult } from "@/task-api"
import {
  BAD_REQUEST_SCHEMA,
  badRequestBody,
  errors,
  namedErrorResponse,
  SessionForkConflict,
  WorktreeNotGitResponse,
} from "@/server/error"
import { resolveIdempotentRequestID, requestID as resolveRequestID } from "@/server/error-handler"
import { sessionAbortPeer } from "@/server/native-control-peer"
import { assertActiveProjectSession, getActiveProjectSession } from "@/server/active-project-session"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import {
  assertPublicSessionCreateAuthority,
  assertPublicSessionOperationAuthority,
  MissionSessionAuthorityError,
  PublicSessionKindAuthorityError,
} from "@/mission/public-session-authority"
import { ProjectConversationCreationUnavailableError } from "@/session/deletion-cleanup"
import { HttpEmptyQuery, HttpQueryBoolean, SessionArchiveDeleteQuery, SessionArchiveTimestamp } from "@/server/query-schema"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { nonBlankUnicodeString } from "@/util/unicode-schema"
import { SessionControl } from "@/session/control"
import { currentControlLease } from "@/engine/control-lease"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { PermissionAuthority } from "@/permission/authority"
import { Question } from "@/question"
import { ArchivedSessionMutationError, assertSessionAndTaskNotArchived } from "@/session/archive-target"
import { awaitSessionPromptFinishedInScope, cancelSessionPromptInScope, requestSessionPromptSubtreeCancellation } from "@/engine/cancellation-scope"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { retireSessionExecutionRuntimes } from "@/session/runtime-retirement"
import { settleOwnerlessCancelledSessions } from "@/session/ownerless-cancellation"
import {
  compactionRequestControlID,
  CompactionRequestHeaderSchema,
  compactionRequestKey,
  compactionRequests,
  readCompactionRequestHeader,
  log,
  MissionSessionAuthorityConflict,
} from "./shared"
import { PublicSessionPromptIdentityConflictError } from "./execution-replay"

const deletedForkResponse = {
  description: "Previously forked session for this request ID was deleted",
  content: { "application/json": { schema: resolver(ProjectConversationCreationUnavailableError.Schema) } },
}


const SessionCopyBadRequest = {
  description: "Invalid copy request, or archived/nested source when purpose is side-chat",
  content: {
    "application/json": { schema: resolver(z.union([BAD_REQUEST_SCHEMA, SideChatSourceError.Schema])) },
  },
}

const SideChatCreateBody = z
  .object({
    requestID: nonBlankUnicodeString({ maxLength: 200, blankMessage: "requestID must not be blank" }).optional(),
  })
  .strict()

const AbortBody = z
  .object({
    clearInbox: z.boolean().optional(),
    stopBackground: z.boolean().optional(),
    expectedInputMessageID: Identifier.schema("message").optional(),
    expectedControlID: Identifier.schema("session_control").optional(),
  })
  .strict()
  .refine(
    (body) => !(body.clearInbox === true && (body.expectedInputMessageID !== undefined || body.expectedControlID !== undefined)),
    {
      path: ["clearInbox"],
      message: "clearInbox cannot be combined with scoped expectedInputMessageID or expectedControlID",
    },
  )

export function SessionLifecycleRoutes() {
  return new Hono()
    .get(
      "/:sessionID",
      describeRoute({
        summary: "Get session",
        description: "Retrieve detailed information about a specific OpenCorvus session.",
        tags: ["Session"],
        operationId: "session.get",
        responses: {
          200: {
            description: "Get session",
            content: { "application/json": { schema: resolver(Session.Info) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Session.get.schema,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await getActiveProjectSession(sessionID)
        log.info("session.get", { sessionID, session })
        return c.json(session)
      },
    )
    .get(
      "/:sessionID/children",
      describeRoute({
        summary: "Get session children",
        tags: ["Session"],
        description: "Retrieve all child execution sessions owned by the specified parent session.",
        operationId: "session.children",
        responses: {
          200: {
            description: "List of children",
            content: { "application/json": { schema: resolver(Session.Info.array()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Session.children.schema,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        return c.json(await Session.children(sessionID))
      },
    )
    .get(
      "/:sessionID/forks",
      describeRoute({
        summary: "List session forks",
        tags: ["Session"],
        description:
          "Retrieve all live standalone sessions directly forked from the specified source session in the current project.",
        operationId: "session.forks",
        responses: {
          200: {
            description: "List of direct session forks",
            content: { "application/json": { schema: resolver(Session.Info.array()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Session.forks.schema,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        return c.json(await Session.forks(sessionID))
      },
    )
    .get(
      "/:sessionID/todo",
      describeRoute({
        summary: "Get session todos",
        description: "Retrieve the todo list associated with a specific session, showing tasks and action items.",
        operationId: "session.todo",
        responses: {
          200: {
            description: "Todo list",
            content: { "application/json": { schema: resolver(Todo.Info.array()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertActiveProjectSession(sessionID)
        return c.json(await TodoStore.get(sessionID))
      },
    )
    .post(
      "/provision",
      describeRoute({
        summary: "Provision a standalone assistant session in a fresh worktree",
        description:
          "Replay the same project request ID (via `body.requestID`, `Idempotency-Key`, `X-Request-Id`, or `x-opencorvus-request-id`) to recover the committed session and its worktree directory.",
        operationId: "session.provision",
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: false,
            description: "Optional standard idempotency key for safely retrying session worktree provisioning.",
            schema: { type: "string", minLength: 1 },
          },
          {
            name: "X-Request-Id",
            in: "header",
            required: false,
            description: "Optional standard request ID header for safely retrying session worktree provisioning.",
            schema: { type: "string", minLength: 1 },
          },
          {
            name: "x-opencorvus-request-id",
            in: "header",
            required: false,
            description: "Optional OpenCorvus request ID header for safely retrying session worktree provisioning.",
            schema: { type: "string", minLength: 1 },
          },
        ],
        responses: {
          200: { description: "Provisioned session", content: { "application/json": { schema: resolver(Session.Info) } } },
          ...errors(400),
          409: namedErrorResponse(
            "Provision requestID was already used with different creation input",
            "SessionProvisionReplayConflictError",
          ),
          410: {
            description: "Provisioned session was deleted",
            content: { "application/json": { schema: resolver(ProjectConversationCreationUnavailableError.Schema) } },
          },
          412: WorktreeNotGitResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "json",
        z
          .object({
            requestID: nonBlankUnicodeString({ maxLength: 200, blankMessage: "requestID must not be blank" }).optional(),
            title: Session.TitleSchema.optional(),
          })
          .strict()
          .optional(),
      ),
      async (c) => {
        const body = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, body?.requestID)
        if (!requestID) {
          return c.json(
            badRequestBody("requestID is required via body.requestID, Idempotency-Key, X-Request-Id, or x-opencorvus-request-id"),
            400,
          )
        }
        if (Project.isGitRepo(Instance.directory)) {
          await Instance.ensureRegistered()
        }
        return c.json(await Session.provisionWorktree({ requestID, title: body?.title }))
      },
    )
    // === mutate: CRUD ===
    .post(
      "/",
      describeRoute({
        summary: "Create session",
        description: "Create a new OpenCorvus session for interacting with AI assistants and managing conversations.",
        operationId: "session.create",
        parameters: [
          {
            name: "x-opencorvus-request-id",
            in: "header",
            required: false,
            description: "Optional idempotency key for safely retrying standalone session creation with matching semantics.",
            schema: { type: "string", minLength: 1 },
          },
        ],
        responses: {
          400: {
            description: "Invalid session creation payload or disallowed managed session kind",
            content: {
              "application/json": {
                schema: resolver(z.union([BAD_REQUEST_SCHEMA, PublicSessionKindAuthorityError.Schema])),
              },
            },
          },
          ...errors(404),
          409: namedErrorResponse(
            "Session creation conflicts with managed ownership or an existing request ID",
            MissionSessionAuthorityError.Schema,
            "SessionCreateReplayConflictError",
            "PublicSessionPromptIdentityConflictError",
          ),
          410: {
            description: "Previously created session for this request ID was deleted",
            content: {
              "application/json": {
                schema: resolver(ProjectConversationCreationUnavailableError.Schema),
              },
            },
          },
          200: {
            description: "Successfully created session",
            content: { "application/json": { schema: resolver(Session.Info) } },
          },
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", Session.create.schema.strict()),
      async (c) => {
        const input = c.req.valid("json")
        assertPublicSessionCreateAuthority(input.kind)
        const explicitRequestID = resolveIdempotentRequestID(c)
        if (input.parentID) {
          if (input.metadata?.configOverlay !== undefined) {
            throw new Session.ChildSessionConfigError({
              sessionID: "pending",
              parentID: input.parentID,
              message: `Child session under parent ${input.parentID} cannot own a config overlay.`,
            })
          }
          await Session.assertLineageInProject({
            sessionID: input.parentID,
            projectID: Instance.project.id,
          })
        } else if (input.metadata?.configOverlay !== undefined) {
          const parsedOverlay = Config.applyOverlayPatch({}, Config.Overlay.parse(input.metadata.configOverlay))
          const baseConfig = await Config.get()
          const candidateConfig = Config.mergeOverlay(baseConfig, parsedOverlay)
          await validateConfigModelReferences(candidateConfig, "configOverlay", "project", !!parsedOverlay.variant)
          const activeProfile = candidateConfig.prompt_profile?.active?.trim()
          if (activeProfile) {
            await PromptProfileResolver.assertKnownProfileID({
              projectDirectory: Instance.project.worktree,
              profileID: activeProfile,
              config: candidateConfig,
            })
          }
        }
        await Instance.ensureRegistered()
        if (!explicitRequestID) {
          return c.json(await Session.create(input))
        }
        try {
          return c.json(await Session.createWithRequestID({ ...input, requestID: explicitRequestID }))
        } catch (error) {
          if (error instanceof Session.MessageOccurrenceClaimConflictError) {
            throw new PublicSessionPromptIdentityConflictError({
              sessionID: error.existingSessionID,
              messageID: error.messageID,
              message: `Message ${error.messageID} is already bound to another Session`,
            })
          }
          throw error
        }
      },
    )
    .delete(
      "/:sessionID",
      describeRoute({
        summary: "Delete session",
        description:
          "Retire a Task-, Mission-, Panel- or Global-Chat-owned session as an immutable audit tombstone. " +
          "A standalone session without durable domain ownership is physically deleted with its conversation runtime data. " +
          "SessionDeleteResult reports retainedProjectMemoryEntries, the count of unresolved project-memory inputs retained for recovery across the session tree.",
        operationId: "session.delete",
        responses: {
          200: {
            description: "Session deletion disposition",
            content: { "application/json": { schema: resolver(SessionDeleteResult) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Session archive changed, execution has not settled, or session still owns a Task",
            "ArchiveTargetChangedError",
            "MissionSessionAuthorityError",
            "SessionDeletionFenceError",
            "SessionDeletionInProgressError",
            "SessionDeletionRuntimeNotSettledError",
            "TaskCancellationIncompleteError",
            "TaskBoundSessionDeletionError",
          ),
          500: namedErrorResponse(
            "Session deletion failed or committed with cleanup diagnostics",
            "TaskArtifactDeletionCommittedError",
            "UnknownError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session"),
        }),
      ),
      validator(
        "query",
        SessionArchiveDeleteQuery.extend({
          deleteTasks: HttpQueryBoolean.optional(),
        }).strict(),
      ),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const query = c.req.valid("query")
        const projectID = PersistedProjectContext.currentProject().id
        const replay = await EngineService.replaySessionDeletion(sessionID, {
          projectID,
          authority: { surface: "public_session" },
        })
        if (replay) return c.json(replay)
        const session = await Session.getInProject({ sessionID, projectID })
        assertPublicSessionOperationAuthority(session, "session.delete")
        const result = await EngineService.deleteSession(sessionID, {
          deleteTasks: query.deleteTasks === true,
          expectedArchivedAt: query.expectedArchivedAt,
          projectID,
          cancellationOrigin: {
            actor: "user",
            source: "session.delete",
            surface: "api",
            requestID: resolveRequestID(c),
            reason: "Session deletion requested",
            sessionID,
          },
        })
        return c.json(result)
      },
    )
    .patch(
      "/:sessionID",
      describeRoute({
        summary: "Update session",
        description: "Update properties of an existing session, such as title or other metadata.",
        operationId: "session.update",
        responses: {
          200: {
            description: "Successfully updated session",
            content: { "application/json": { schema: resolver(Session.Info) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Session update conflicts with Mission or Task lifecycle authority, archived immutability, terminal deletion fence, or incomplete archive cancellation",
            "MissionSessionAuthorityError",
            "RootSessionExecutionAuthorityError",
            "ArchivedSessionMutationError",
            "SessionDeletionFenceError",
            "TaskCancellationIncompleteError",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session"),
        }),
      ),
      validator(
        "json",
        z
          .object({
            title: Session.TitleSchema.optional(),
            time: z
              .object({
                archived: SessionArchiveTimestamp.nullable(),
              })
              .strict()
              .optional(),
          })
          .strict()
          .refine((value) => value.title !== undefined || value.time !== undefined, {
            message: "Session update requires title or time.archived",
          })
          .meta({
            anyOf: [{ required: ["title"] }, { required: ["time"] }],
          }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const updates = c.req.valid("json")
        const normalizedTitle = updates.title

        const session = await getActiveProjectSession(sessionID)
        if (updates.time?.archived !== undefined) {
          assertPublicSessionOperationAuthority(session, "session.archive")
          if (updates.time.archived !== null) {
            const origin = createExecutionCancellationOrigin({
              actor: "user",
              source: "session.abort",
              surface: "api",
              requestID: resolveRequestID(c),
              reason: "Session archived",
              targetSessionID: session.id,
            })
            const subtree = await requestSessionPromptSubtreeCancellation({
              sessionID: session.id,
              projectID: session.projectID,
              handle: "session.update.archive",
              origin,
            })
            const subtreeSessions = subtree.promptSessions.length > 0 ? subtree.promptSessions : [session]
            const subtreeSessionIDs = subtreeSessions.map((entry) => entry.id)
            for (const entry of subtreeSessions.toReversed()) {
              await awaitSessionPromptFinishedInScope({
                session: entry,
                handle: "session.update.archive",
                publishTerminalStatus: false,
              })
            }
            await settleOwnerlessCancelledSessions(subtreeSessions, {
              reason: "Session archived",
              cancellation: origin,
              signal: c.req.raw.signal,
            })
            await Question.cancelPendingForSessions({
              projectID: session.projectID,
              sessionIDs: subtreeSessionIDs,
              reason: "Session archived",
            })
            await PermissionAuthority.cancelPendingForSessions(subtreeSessionIDs, "Session archived", "user")
            await retireSessionExecutionRuntimes(subtreeSessions, {
              reason: "Session archived",
              cancellation: origin,
              signal: c.req.raw.signal,
            })
          }
          return c.json(await Session.setArchived({ sessionID, title: normalizedTitle, time: updates.time.archived }))
        }
        if (normalizedTitle !== undefined) {
          assertPublicSessionOperationAuthority(session, "session.update")
          assertSessionAndTaskNotArchived(session, "rename")
          return c.json(await Session.setTitle({ sessionID, title: normalizedTitle }))
        }
        return c.json(session)
      },
    )

    .post(
      "/:sessionID/fork",
      describeRoute({
        summary: "Fork session",
        description:
          "Create an independent root session by branching an existing session (in full, strictly before messageID, or inclusively through throughMessageID), optionally in an isolated Git worktree. Copying retained history does not require an available execution model; sending in the copy uses its normal runtime admission.",
        operationId: "session.fork",
        responses: {
          200: { description: "200", content: { "application/json": { schema: resolver(Session.Info) } } },
          400: SessionCopyBadRequest,
          ...errors(404),
          409: SessionForkConflict,
          410: deletedForkResponse,
          412: WorktreeNotGitResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Session.fork.schema.shape.sessionID,
        }),
      ),
      validator(
        "json",
        z
          .object({
            requestID: z.string().trim().min(1).optional(),
            messageID: Session.fork.schema.shape.messageID,
            throughMessageID: Session.fork.schema.shape.throughMessageID,
            purpose: z.enum(["fork", "side-chat"]).optional(),
            isolation: Session.fork.schema.shape.isolation,
            settledOnly: Session.fork.schema.shape.settledOnly,
            title: Session.TitleSchema.optional().describe("Custom title for a forked session; rejected when purpose is side-chat"),
          })
          .strict()
          .superRefine((body, ctx) => {
            if (body.requestID !== undefined && body.requestID.length > 200) {
              ctx.addIssue({
                code: "custom",
                path: ["requestID"],
                message: "Too big: expected string to have <=200 characters",
              })
            }
            if (body.messageID && body.throughMessageID) {
              ctx.addIssue({
                code: "custom",
                path: ["throughMessageID"],
                message: "session.fork accepts either messageID (exclusive) or throughMessageID (inclusive), not both",
              })
            }
            if (body.purpose === "side-chat" && body.isolation === "worktree") {
              ctx.addIssue({
                code: "custom",
                path: ["isolation"],
                message: "Cannot open a side chat in an isolated worktree.",
              })
            }
            if (body.purpose === "side-chat" && body.title !== undefined) {
              ctx.addIssue({
                code: "custom",
                path: ["title"],
                message: "Side chats derive their title from the source conversation and do not accept title.",
              })
            }
          })
          .meta({
            allOf: [
              { not: { required: ["messageID", "throughMessageID"] } },
              {
                not: {
                  required: ["purpose", "isolation"],
                  properties: {
                    purpose: { const: "side-chat" },
                    isolation: { const: "worktree" },
                  },
                },
              },
              {
                not: {
                  required: ["purpose", "title"],
                  properties: {
                    purpose: { const: "side-chat" },
                  },
                },
              },
            ],
          })
          .optional(),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json") ?? {}
        const requestID = resolveIdempotentRequestID(c, body.requestID)
        const session = await assertActiveProjectSession(sessionID)
        if (body.purpose !== "side-chat") {
          assertPublicSessionOperationAuthority(session, "session.fork")
        }
        const port = await Plugin.openHarnessPort(sessionID)
        const receipt = await port.submit({
          type: "fork",
          submissionID: resolveRequestID(c),
          ...(requestID ? { requestID } : {}),
          ...(body.messageID ? { messageID: body.messageID } : {}),
          ...(body.throughMessageID ? { throughMessageID: body.throughMessageID } : {}),
          ...(body.purpose ? { purpose: body.purpose } : {}),
          ...(body.isolation ? { isolation: body.isolation } : {}),
          ...(body.settledOnly !== undefined ? { settledOnly: body.settledOnly } : {}),
          ...(body.title ? { title: body.title } : {}),
        })
        return c.json(receipt.detail?.session as Session.Info)
      },
    )
    .post(
      "/:sessionID/abort",
      describeRoute({
        summary: "Abort session",
        description:
          "Abort an active session's ongoing AI processing and foreground command execution. Detached background processes, persistent shells, and background subagents remain running unless stopBackground is true.",
        operationId: "session.abort",
        requestBody: optionalJsonRequestBody(AbortBody),
        responses: {
          200: {
            description: "True on abort admission, false if the expected input is no longer executing",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Session abort conflicts with Mission or Task lifecycle authority",
            "MissionSessionAuthorityError",
            "RootSessionExecutionAuthorityError",
            "TaskCancellationIncompleteError",
          ),
        },
      }),
      validator("header", CompactionRequestHeaderSchema),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session"),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const abortBody = await validateOptionalJsonRequestBody(c.req.raw, AbortBody, {
          invalidMessage: "Invalid session abort payload",
        })
        const session = await assertActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.abort")
        const { clearInbox, stopBackground, expectedInputMessageID } = abortBody
        const compactionRequestID = readCompactionRequestHeader(c.req.header("x-opencorvus-compaction-request"))
        const pending = compactionRequestID
          ? compactionRequests.get(compactionRequestKey(sessionID, compactionRequestID))
          : undefined
        const expectedControlID =
          pending?.controlID ??
          (compactionRequestID ? compactionRequestControlID(sessionID, compactionRequestID) : undefined) ??
          abortBody.expectedControlID
        const peer = sessionAbortPeer(c.req.raw, sessionID, "session", clearInbox, expectedInputMessageID, session.directory, expectedControlID, stopBackground === true)
        if (peer) return peer
        const port = await Plugin.openHarnessPort(session.id)
        // Opening the port yields. Check the physical occurrence afterwards,
        // in the same synchronous pass as the driver's interrupt admission.
        if (expectedControlID !== undefined) {
          const control = SessionControl.get(expectedControlID)
          const lease = currentControlLease("session_control", expectedControlID)
          const owner = SessionPromptOwner.current(sessionID)
          if (
            control?.sessionID !== sessionID ||
            control.status !== "pending" ||
            (control.kind !== "manual_summarize" && control.kind !== "compaction_request") ||
            !lease || lease.expires_at <= Date.now() ||
            lease.owner_occurrence_id !== owner?.generation ||
            owner.generation !== SessionPromptState.localOwnerGeneration(sessionID, session.directory)
          ) return c.json(false)
        }
        const receipt = await port.submit({
          type: "interrupt",
          submissionID: resolveRequestID(c),
          surface: "session",
          reason: "session aborted",
          expectedInputMessageID,
          ...(expectedControlID ? { expectedControlID } : {}),
          clearInbox: clearInbox === true,
          ...(stopBackground === true ? { stopBackground: true } : {}),
        })
        return c.json(receipt.detail?.aborted === true)
      },
    )

    .get(
      "/:sessionID/side-chat",
      describeRoute({
        summary: "List side conversations",
        operationId: "session.sideChats",
        responses: {
          200: {
            description: "Side conversations for this source",
            content: { "application/json": { schema: resolver(Session.Info.array()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", HttpEmptyQuery),
      async (c) => c.json(await listSideChats(c.req.valid("param").sessionID)),
    )
    .post(
      "/:sessionID/side-chat",
      describeRoute({
        summary: "Open side conversation",
        operationId: "session.createSideChat",
        description:
          "Create an independent assistant Session with completed source history as visible reference context. The source may continue running. Supply optional requestID for retry idempotency matching POST /session/{sessionID}/fork. Copying retained history does not require an available execution model; sending in the side conversation uses its normal runtime admission.",
        requestBody: optionalJsonRequestBody(SideChatCreateBody),
        responses: {
          200: {
            description: "Created side conversation",
            content: { "application/json": { schema: resolver(Session.Info) } },
          },
          ...errors(400, 404),
          400: SessionCopyBadRequest,
          409: SessionForkConflict,
          410: deletedForkResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const sideChatBody = await validateOptionalJsonRequestBody(c.req.raw, SideChatCreateBody, {
          invalidMessage: "Invalid side conversation request payload",
        })
        const requestID = resolveIdempotentRequestID(c, sideChatBody.requestID)
        await assertActiveProjectSession(sessionID)
        const port = await Plugin.openHarnessPort(sessionID)
        const receipt = await port.submit({
          type: "fork",
          submissionID: resolveRequestID(c),
          ...(requestID ? { requestID } : {}),
          purpose: "side-chat",
        })
        return c.json(receipt.detail?.session as Session.Info)
      },
    )
}
