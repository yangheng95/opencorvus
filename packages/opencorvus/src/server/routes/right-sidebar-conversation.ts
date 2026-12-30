import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import z from "zod"
import { Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { Identifier } from "@/id/id"
import { resolveSessionActivityStatus } from "@/session/lifecycle"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { PersistedProjectContext } from "../persisted-project-context"
import { Config } from "@/config/config"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { EngineService, SessionDeleteResult } from "@/task-api"
import { NotFoundError } from "@/storage/db"
import { PermissionAuthority } from "@/permission/authority"
import { Question } from "@/question"
import { awaitSessionPromptFinishedInScope, cancelSessionPromptInScope } from "@/engine/cancellation-scope"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { retireSessionExecutionRuntimes } from "@/session/runtime-retirement"
import { settleOwnerlessCancelledSessions } from "@/session/ownerless-cancellation"
import { requestID as resolveRequestID, resolveIdempotentRequestID } from "../error-handler"
import { ConversationAbortTarget, sessionAbortPeer } from "../native-control-peer"
import {
  RightSidebarConversationSessionResponse,
  ProjectConversationCreationConflictError,
  ProjectConversationCreationUnavailableError,
  createProjectConversationSession,
  isRightSidebarConversationSession,
  listRightSidebarConversationSessions,
  rightSidebarConversationExperience,
  rightSidebarConversationSelectedTaskID,
  setRightSidebarConversationSelectedTask,
  type ConversationExperience,
} from "@/chat/session"
import { AuthReadUnavailableResponse, CancellationIncompleteResponse, badRequestOrNamedErrorResponse, errors, namedErrorResponse, TaskProjectConflict } from "../error"
import { HttpEmptyQuery, SessionArchiveDeleteQuery, httpQueryLimit, HttpSessionPageQuery } from "../query-schema"
import { nonBlankUnicodeString } from "@/util/unicode-schema"

const ConversationSessionQuery = HttpSessionPageQuery.safeExtend({
  limit: httpQueryLimit(100).default(20),
}).strict()

const ConversationSessionSelectionInput = z
  .object({
    taskID: Identifier.schema("task").nullable(),
  })
  .strict()

const ConversationSessionCreateInput = z
  .object({
    requestID: nonBlankUnicodeString({ maxLength: 200, blankMessage: "requestID must not be blank" }).optional(),
    title: Session.TitleSchema.optional(),
    model: Config.ModelId.optional(),
    variant: nonBlankUnicodeString({ blankMessage: "variant must not be blank" }).optional(),
  })
  .strict()

const ConversationSessionUpdateInput = z
  .object({
    title: Session.TitleSchema,
  })
  .strict()

const ConversationAbortInput = z.object({
  stopKind: z.enum(["foreground", "background"]),
  expectedInputMessageID: Identifier.schema("message").optional(),
  expectedUpdatedAt: z.number().optional(),
}).strict().refine((input) => input.stopKind === "foreground"
  ? input.expectedInputMessageID !== undefined
  : input.expectedUpdatedAt !== undefined && input.expectedInputMessageID === undefined)

const ConversationSessionArchiveInput = z.object({ archived: z.boolean() }).strict()

const ConversationSessionsResponse = z.object({
  sessions: Session.Info.array(),
  nextCursor: z
    .object({
      updated: z.number(),
      sessionID: z.string(),
    })
    .optional(),
})

function experienceLabel(experience: ConversationExperience): "Chat" | "Work" {
  return experience === "work" ? "Work" : "Chat"
}

async function assertRightSidebarConversationSession(
  sessionID: string,
  experience: ConversationExperience,
  owner: { project: { id: string }; directory: string } = Instance,
) {
  const label = experienceLabel(experience)
  const session = await Session.assertLineageInProject({ sessionID, projectID: owner.project.id })
  if (
    session.projectID !== owner.project.id ||
    !(await Project.sameFilesystemLocation(session.directory, owner.directory)) ||
    !isRightSidebarConversationSession(session) ||
    rightSidebarConversationExperience(session) !== experience
  ) {
    throw new NotFoundError({ message: `${label} session not found: ${sessionID}` })
  }
  return session
}

async function sanitizeRightSidebarConversationSession(session: Session.Info): Promise<Session.Info> {
  const selectedTaskID = rightSidebarConversationSelectedTaskID(session)
  if (!selectedTaskID) return session
  let live = false
  try {
    const task = await EngineService.getTask(selectedTaskID)
    live = task.projectID === session.projectID && task.directory === session.directory
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error
  }
  if (live) return session
  const metadata = session.metadata && typeof session.metadata === "object" ? { ...session.metadata } : {}
  const conversation =
    metadata.conversation && typeof metadata.conversation === "object"
      ? { ...(metadata.conversation as Record<string, unknown>), selectedTaskID: null }
      : metadata.conversation
  return {
    ...session,
    metadata: { ...metadata, ...(conversation ? { conversation } : {}) },
  }
}

async function closeRightSidebarConversationSession(
  session: Session.Info,
  experience: ConversationExperience,
  handle: string,
  source: "right_sidebar.abort" | "right_sidebar.archive",
  requestID: string,
  publishTerminalStatus: boolean,
): Promise<void> {
  const reason = `${experienceLabel(experience)} stopped`
  const origin = createExecutionCancellationOrigin({
    actor: "right_sidebar_conversation",
    source,
    surface: "right_sidebar",
    requestID,
    reason,
    targetSessionID: session.id,
  })
  cancelSessionPromptInScope({ session, origin, settleBeforeReuse: true })
  await awaitSessionPromptFinishedInScope({ session, handle, publishTerminalStatus })
  await settleOwnerlessCancelledSessions([session], {
    reason,
    cancellation: origin,
  })
  await Question.cancelPendingForSessions({
    projectID: session.projectID,
    sessionIDs: [session.id],
    reason,
  })
  await PermissionAuthority.cancelPendingForSessions([session.id], reason, "user")
  if (source === "right_sidebar.archive") {
    await retireSessionExecutionRuntimes([session], {
      reason,
      cancellation: origin,
    })
  }
}

export function RightSidebarConversationRoutes(experience: ConversationExperience) {
  const label = experienceLabel(experience)
  const operation = `coding.${experience}`
  return new Hono()
    .post(
      "/session",
      describeRoute({
        summary: `Create right sidebar ${label} session`,
        description: `Create a project-bound ${label} session for the right sidebar. Reuse requestID with the same initial title (including omission), model and variant to recover the accepted session with its current title. Prompting and history use canonical /session routes.`,
        operationId: `${operation}.session.create`,
        responses: {
          201: {
            description: `${label} session accepted for this creation request`,
            content: {
              "application/json": {
                schema: resolver(RightSidebarConversationSessionResponse),
              },
            },
          },
          409: {
            description: "Creation input conflicts with the accepted identity or the accepted session is being deleted",
            content: { "application/json": { schema: resolver(ProjectConversationCreationConflictError.Schema) } },
          },
          410: {
            description: "The accepted session was deleted",
            content: { "application/json": { schema: resolver(ProjectConversationCreationUnavailableError.Schema) } },
          },
          503: AuthReadUnavailableResponse,
          400: badRequestOrNamedErrorResponse(
            "Conversation selection rejected", "ProviderModelNotFoundError", "ConfigCandidateValidationError",
          ),
        },
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: false,
            description: "Optional standard idempotency key for safely retrying project conversation creation.",
            schema: { type: "string", minLength: 1 },
          },
          {
            name: "X-Request-Id",
            in: "header",
            required: false,
            description: "Optional standard request ID header for safely retrying project conversation creation.",
            schema: { type: "string", minLength: 1 },
          },
          {
            name: "x-opencorvus-request-id",
            in: "header",
            required: false,
            description: "Optional OpenCorvus request ID header for safely retrying project conversation creation.",
            schema: { type: "string", minLength: 1 },
          },
        ],
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ConversationSessionCreateInput.optional()),
      async (c) => {
        const input = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, input?.requestID)
        const resolveOverlay = async () => {
          if (!input?.model && !input?.variant) return undefined
          const base = await Config.get()
          const overlay = Config.Overlay.parse({
            ...(input.model ? { model: input.model } : {}),
            ...(input.variant ? { variant: input.variant } : {}),
          })
          const preview = Config.previewOverlayUpdate(base, {}, overlay)
          await validateConfigModelReferences(preview.effective, "conversation.configOverlay", "project", !!input.variant)
          return preview.nextOverlay
        }
        const preResolvedOverlay = Project.get(Instance.project.id) ? undefined : await resolveOverlay()
        await Instance.ensureRegistered()
        const session = await createProjectConversationSession({
          experience,
          requestID,
          title: input?.title,
          model: input?.model,
          variant: input?.variant,
          resolveConfigOverlay: preResolvedOverlay !== undefined ? async () => preResolvedOverlay : resolveOverlay,
        })
        return c.json({ session }, 201)
      },
    )
    .get(
      "/sessions",
      describeRoute({
        summary: `List right sidebar ${label} sessions`,
        description: `List project-bound right sidebar ${label} sessions. Prompting and history use canonical /session routes.`,
        operationId: `${operation}.sessions.list`,
        responses: {
          200: {
            description: `${label} sessions`,
            content: {
              "application/json": {
                schema: resolver(ConversationSessionsResponse),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", ConversationSessionQuery),
      async (c) => {
        const input = c.req.valid("query")
        const page = await listRightSidebarConversationSessions({ ...input, experience })
        return c.json({
          ...page,
          sessions: await Promise.all(page.sessions.map(sanitizeRightSidebarConversationSession)),
        })
      },
    )
    .get(
      "/session/:sessionID",
      describeRoute({
        summary: `Claim right sidebar ${label} session`,
        description: `Validate and return an existing project-bound right sidebar ${label} session.`,
        operationId: `${operation}.session.get`,
        responses: {
          200: {
            description: `${label} session`,
            content: {
              "application/json": {
                schema: resolver(RightSidebarConversationSessionResponse),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const session = await assertRightSidebarConversationSession(c.req.valid("param").sessionID, experience)
        return c.json({ session: await sanitizeRightSidebarConversationSession(session) })
      },
    )
    .patch(
      "/session/:sessionID",
      describeRoute({
        summary: `Update right sidebar ${label} session`,
        description: `Update a project-bound right sidebar ${label} session.`,
        operationId: `${operation}.session.update`,
        responses: {
          200: {
            description: `Updated ${label} session`,
            content: {
              "application/json": {
                schema: resolver(RightSidebarConversationSessionResponse),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", HttpEmptyQuery),
      validator("json", ConversationSessionUpdateInput),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await assertRightSidebarConversationSession(sessionID, experience)
        const updates = c.req.valid("json")
        let session = await Session.get(sessionID)
        if (updates.title !== undefined) {
          session = await Session.setTitle({ sessionID, title: updates.title })
        }
        return c.json({ session })
      },
    )
    .delete(
      "/session/:sessionID",
      describeRoute({
        summary: `Delete right sidebar ${label} session`,
        description:
          `Retire a project-bound right sidebar ${label} session. ` +
          "Domain-owned sessions retain immutable audit history. Standalone sessions report their physical cleanup disposition. " +
          "SessionDeleteResult reports retainedProjectMemoryEntries, the count of unresolved project-memory inputs retained for recovery across the session tree.",
        operationId: `${operation}.session.delete`,
        responses: {
          200: {
            description: `Deleted ${label} session`,
            content: {
              "application/json": {
                schema: resolver(SessionDeleteResult),
              },
            },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Session archive changed, deletion is in progress, or a Task or cancellation blocks deletion",
            "SessionDeletionInProgressError",
            "ArchiveTargetChangedError",
            "TaskBoundSessionDeletionError",
            "TaskCancellationIncompleteError",
          ),
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", SessionArchiveDeleteQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const owner = PersistedProjectContext.use()
        const projectID = owner.project.id
        const replay = await EngineService.replaySessionDeletion(sessionID, {
          projectID,
          authority: { surface: "right_sidebar", experience },
        })
        if (replay) return c.json(replay)
        await assertRightSidebarConversationSession(sessionID, experience, owner)
        const result = await EngineService.deleteSession(sessionID, {
          expectedArchivedAt: c.req.valid("query").expectedArchivedAt,
          projectID,
          cancellationOrigin: {
            actor: "user",
            source: "session.delete",
            surface: "right-sidebar",
            requestID: resolveRequestID(c),
            reason: `${experienceLabel(experience)} deleted`,
          },
        })
        return c.json(result)
      },
    )
    .patch(
      "/session/:sessionID/archive",
      describeRoute({
        summary: `Archive or restore right sidebar ${label} session`,
        description: `Stop and archive a ${label} session, or restore it without restarting execution.`,
        operationId: `${operation}.session.setArchived`,
        responses: {
          200: {
            description: `${label} archive state updated`,
            content: { "application/json": { schema: resolver(RightSidebarConversationSessionResponse) } },
          },
          ...errors(400, 404),
          409: CancellationIncompleteResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", HttpEmptyQuery),
      validator("json", ConversationSessionArchiveInput),
      async (c) => {
        const session = await assertRightSidebarConversationSession(c.req.valid("param").sessionID, experience)
        const { archived } = c.req.valid("json")
        if (archived && session.time.archived === undefined) {
          await closeRightSidebarConversationSession(
            session,
            experience,
            `${operation}.session.setArchived`,
            "right_sidebar.archive",
            resolveRequestID(c),
            false,
          )
        }
        return c.json({
          session: await Session.setArchived({
            sessionID: session.id,
            time: archived ? Date.now() : null,
          }),
        })
      },
    )
    .post(
      "/session/:sessionID/abort",
      describeRoute({
        summary: `Abort right sidebar ${label} session`,
        description: `Stop active processing for a project-bound right sidebar ${label} session.`,
        operationId: `${operation}.session.abort`,
        responses: {
          200: {
            description: `True on admission, false if the confirmed ${label} execution changed`,
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
          409: CancellationIncompleteResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", HttpEmptyQuery),
      validator("json", ConversationAbortInput),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await assertRightSidebarConversationSession(sessionID, experience)
        const target = ConversationAbortTarget.parse(c.req.valid("json"))
        const peer = sessionAbortPeer(c.req.raw, sessionID, experience, target, session.directory)
        if (peer) return peer
        // Keep admission synchronous through cancelSessionPromptInScope, including on the owning peer.
        if (session.time.archived !== undefined) return c.json(false)
        if (target.stopKind === "foreground") {
          if (!SessionPromptState.ownsExecutingInput(sessionID, session.directory, target.expectedInputMessageID))
            return c.json(false)
        } else if (session.time.updated !== target.expectedUpdatedAt || resolveSessionActivityStatus(sessionID) !== "idle") {
          return c.json(false)
        }
        await closeRightSidebarConversationSession(
          session,
          experience,
          `${operation}.session.abort`,
          "right_sidebar.abort",
          resolveRequestID(c),
          true,
        )
        return c.json(true)
      },
    )
    .patch(
      "/session/:sessionID/selection",
      describeRoute({
        summary: `Update right sidebar ${label} task selection`,
        description: `Persist the selected project task for a right sidebar ${label} session. The selected task is stored in session metadata and remains project-bound.`,
        operationId: `${operation}.session.selection.update`,
        responses: {
          200: {
            description: `${label} session with updated selection`,
            content: {
              "application/json": {
                schema: resolver(RightSidebarConversationSessionResponse),
              },
            },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", HttpEmptyQuery),
      validator("json", ConversationSessionSelectionInput),
      async (c) => {
        const session = await assertRightSidebarConversationSession(c.req.valid("param").sessionID, experience)
        const { taskID } = c.req.valid("json")
        if (taskID !== null) {
          const task = await EngineService.getTask(taskID)
          if (task.projectID !== session.projectID || task.directory !== session.directory) {
            throw new NotFoundError({ message: `Task not found: ${taskID}` })
          }
        }
        const updated = await setRightSidebarConversationSelectedTask({ session, taskID })
        return c.json({ session: updated })
      },
    )
}
