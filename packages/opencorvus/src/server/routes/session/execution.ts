import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HttpEmptyQuery } from "@/server/query-schema"
import z from "zod"
import { promptFileRejection } from "@/session/text-mime"
import { PredictionRequest, PredictionResponse, predictNextMessage } from "@/session/composer-prediction"
import { SessionInitializer } from "@/session/initialize"
import { McpPromptTemplateError } from "@/session/command-exec"
import { AttachmentStore } from "@/storage/attachment-store"
import { EffectiveConfig } from "@/config/effective"
import { SessionPrompt } from "@/session/prompt"
import { checkPublicPromptParts } from "@/session/prompt/schema"
import { Message } from "@/session/message"
import { Command } from "@/command"
import {
  badRequestBody,
  badRequestOrNamedErrorResponse,
  errors,
  HookBlockedResponse,
  namedErrorResponse,
  PromptUnavailableResponse,
  SessionExecutionBadRequest,
} from "@/server/error"
import { isCompletedReplyToUserMessage } from "@/session/completed-reply"
import { ProjectMemory } from "@/memory/project-memory"
import { conversationExecutionPrompt } from "@/chat/identity"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { assertActiveProjectSession, getActiveProjectSession } from "@/server/active-project-session"
import { assertPublicSessionOperationAuthority, type MissionPublicSessionOperation } from "@/mission/public-session-authority"
import { Identifier } from "@/id/id"
import { projectPersistedSessionMessage } from "@/orchestrator/protocol/message-bridge"
import { projectedWorkerPublicPromptRejection, validatedRightSidebarConversationTaskID } from "./shared"
import {
  executePublicSessionPrompt,
  publicSessionExecutionFingerprint,
  executePublicSessionExecution,
  convergePromptTurn,
  convergeShellExecution,
} from "./execution-replay"

export { lookupExecutionSession, PublicSessionExecutionTestHooks } from "./execution-replay"

// Every public Session execution mutation requires the caller-visible stable
// request occurrence — the input Message identity. A retry that lost its
// response replays the same identity and converges on the first attempt's
// occurrence instead of starting a second Turn with repeated Tool effects.
const turnOptions = {
  maxSteps: z.number().int().positive().optional(),
  appendSystemPrompt: z.string().trim().min(1).optional(),
}

function turnExtra({ maxSteps, appendSystemPrompt }: { maxSteps?: number; appendSystemPrompt?: string }) {
  return maxSteps || appendSystemPrompt ? { turnOptions: { maxSteps, appendSystemPrompt } } : {}
}

const PublicCanonicalMessageID = z
  .string()
  .regex(Identifier.canonicalPattern("message"), { message: "Invalid canonical message identifier" })

const PublicSessionPromptInput = SessionPrompt.PromptInput.omit({
  sessionID: true,
  author: true,
  noReply: true,
  tools: true,
  includeMcpTools: true,
  extra: true,
  byteMaterializationProjectID: true,
})
  .extend({
    ...turnOptions,
    messageID: PublicCanonicalMessageID.meta({
      description:
        "Caller-minted stable identity of the input Message; retries with the same identity converge on the first attempt",
    }),
  })
  .superRefine((value, ctx) => checkPublicPromptParts(value.parts, ctx))
type SessionPromptRouteBody = z.infer<typeof PublicSessionPromptInput>

const PublicSessionCommandInput = SessionPrompt.CommandInput.omit({ sessionID: true, extra: true })
  .extend({
    ...turnOptions,
    messageID: PublicCanonicalMessageID.meta({
      description:
        "Caller-minted stable identity of the input Message; retries with the same identity converge on the first attempt",
    }),
  })
  .strict()

const PublicSessionShellInput = SessionPrompt.ShellInput.omit({ sessionID: true, extra: true })
  .extend({
    messageID: PublicCanonicalMessageID.meta({
      description:
        "Caller-minted stable identity of the input Message; a retry with the same identity returns the durable occurrence instead of running the command again",
    }),
  })
  .strict()

const fileExecutionForbidden = namedErrorResponse(
  "A declarative hook blocked execution or an attachment belongs to another project",
  "DeclarativeHookBlockedError",
  AttachmentStore.ProjectBoundaryError.Schema,
)

// SessionInitializer runs the same command execution path as session.command.
const commandExecutionErrors = {
  400: badRequestOrNamedErrorResponse(
    "Invalid command request, arguments, definition, model or configuration",
    Command.ArgumentsError.Schema,
    Command.InvalidDefinitionError.Schema,
    "ProviderModelNotFoundError",
    "ConfigCandidateValidationError",
    "MissingModelConfigError",
  ),
  404: namedErrorResponse("Session, task or referenced file not found", "NotFoundError", "FileNotFoundError"),
  409: namedErrorResponse(
    "Mission authority conflict, terminal deletion fence, public Session execution conflict, or the command changed during template lookup",
    "RootSessionExecutionAuthorityError",
    "MissionSessionAuthorityError",
    "SessionDeletionFenceError",
    "PublicSessionExecutionBusyError",
    "PublicSessionPromptIdentityConflictError",
    "TaskGlobalProjectBindingError",
    "CommandProjectionChangedError",
    "AttachmentMediaTypeConflictError",
  ),
  502: namedErrorResponse("MCP prompt template could not be read as text", McpPromptTemplateError.Schema),
}

async function preparePublicSessionPrompt(
  sessionID: string,
  prompt: SessionPromptRouteBody,
  operation: Extract<MissionPublicSessionOperation, "session.prompt" | "session.prompt_async">,
) {
  const session = await getActiveProjectSession(sessionID)
  assertPublicSessionOperationAuthority(session, operation)
  const rejection = projectedWorkerPublicPromptRejection(sessionID)
  if (rejection) {
    return {
      ok: false as const,
      message: rejection,
    }
  }
  if (prompt.agent === "control") {
    return {
      ok: false as const,
      message: "Control Agent messages are accepted only through the typed Control ingress.",
    }
  }
  const fileError = promptFileRejection(prompt.parts, "session.prompt file part")
  if (fileError) return { ok: false as const, message: fileError }
  const runtimeContract = SessionPrompt.getSessionRuntimeContract(sessionID)
  const { maxSteps, appendSystemPrompt, ...identifiedPrompt } = prompt
  const publicSessionPromptIdentity = {
    version: 1 as const,
    fingerprint: publicSessionExecutionFingerprint(prompt),
  }
  const authoredPrompt: Omit<SessionPrompt.PromptInput, "sessionID"> = {
    ...identifiedPrompt,
    author: "user",
    byteMaterializationProjectID: session.projectID,
    extra: {
      ...ProjectMemory.userInputExtra({
        surface: "session.prompt",
        literalText: prompt.parts
          .filter((part): part is Extract<(typeof prompt.parts)[number], { type: "text" }> => part.type === "text")
          .map((part) => part.text)
          .join("\n\n"),
      }),
      ...turnExtra({ maxSteps, appendSystemPrompt }),
      publicSessionPromptIdentity,
    },
  }
  const overlaidPrompt = conversationExecutionPrompt(session, authoredPrompt, await validatedRightSidebarConversationTaskID(session))
  const identity = await resolveSessionMessageIdentity({
    session,
    requestedAgentID:
      runtimeContract?.identity.agentID ?? (session.kind === "assistant" ? overlaidPrompt.agent : undefined),
    config: await EffectiveConfig.effective({ sessionID }),
  })
  return {
    ok: true as const,
    prompt: { ...overlaidPrompt, agent: identity.agentID },
  }
}

export function SessionExecutionRoutes() {
  return new Hono()
    .post(
      "/:sessionID/init",
      describeRoute({
        summary: "Initialize session",
        description:
          "Analyze the current application and create an AGENTS.md file with project-specific agent configurations.",
        operationId: "session.init",
        responses: {
          200: { description: "200", content: { "application/json": { schema: resolver(z.boolean()) } } },
          ...commandExecutionErrors,
          403: HookBlockedResponse,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      validator("query", HttpEmptyQuery),
      validator("json", SessionInitializer.initialize.schema.omit({ sessionID: true, extra: true }).strict()),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const session = await assertActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.init")
        const fingerprint = publicSessionExecutionFingerprint(body)
        const reply = await executePublicSessionExecution({
          sessionID,
          messageID: body.messageID,
          fingerprint,
          execute: () =>
            SessionInitializer.initialize({
              ...body,
              sessionID,
              extra: { publicSessionPromptIdentity: { version: 1, fingerprint } },
            }),
          converge: () => convergePromptTurn(sessionID, body.messageID),
        })
        return c.json(isCompletedReplyToUserMessage(reply, body.messageID))
      },
    )

    .post(
      "/:sessionID/message",
      describeRoute({
        summary: "Send message",
        description:
          "Create and send a new message to a standalone or Coding Assistant session, waiting until assistant output is complete. Mission execution uses mission.wake; projected worker guidance uses the task-scoped operator-steer route.",
        operationId: "session.prompt",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: Message.Assistant.safeExtend({
                      orderKey: z.string().min(1),
                      resolvedRole: z.string().min(1),
                      channel: z.string().min(1),
                      agentID: z.string().min(1),
                      sessionAgentID: z.string().min(1),
                      originSource: z.string(),
                      parentSessionID: z.string().optional(),
                    }),
                    parts: Message.VisiblePart.array(),
                  }),
                ),
              },
            },
          },
          ...errors(404),
          400: SessionExecutionBadRequest,
          403: fileExecutionForbidden,
          409: namedErrorResponse(
            "Mission authority, terminal deletion fence, execution, message identity or selected task project conflict",
            "TaskGlobalProjectBindingError",
            "RootSessionExecutionAuthorityError",
            "MissionSessionAuthorityError",
            "SessionDeletionFenceError",
            "PublicSessionExecutionBusyError",
            "PublicSessionPromptIdentityConflictError",
            "AttachmentMediaTypeConflictError",
          ),
          502: {
            description: "Upstream provider failure or invalid compaction summary during turn preparation",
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
          503: PromptUnavailableResponse,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      validator("query", HttpEmptyQuery),
      validator("json", PublicSessionPromptInput),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const prepared = await preparePublicSessionPrompt(sessionID, body, "session.prompt")
        if (!prepared.ok) return c.json(badRequestBody(prepared.message), 400)
        const msg = await executePublicSessionPrompt(sessionID, { sessionID, ...prepared.prompt })
        return c.json(projectPersistedSessionMessage(msg))
      },
    )
    .post(
      "/:sessionID/command",
      describeRoute({
        summary: "Send command",
        description:
          "Send a new command to a standalone or Coding Assistant session for execution by the AI assistant. Mission execution uses mission.wake; projected worker guidance uses the task-scoped operator-steer route.",
        operationId: "session.command",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: Message.Assistant.safeExtend({ orderKey: z.string().min(1) }),
                    parts: Message.VisiblePart.array(),
                  }),
                ),
              },
            },
          },
          ...commandExecutionErrors,
          403: fileExecutionForbidden,
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      validator("query", HttpEmptyQuery),
      validator("json", PublicSessionCommandInput),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const session = await assertActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.command")
        const rejection = projectedWorkerPublicPromptRejection(sessionID)
        if (rejection) return c.json(badRequestBody(rejection), 400)
        const fileError = promptFileRejection(body.parts ?? [], "session.command file part")
        if (fileError) return c.json(badRequestBody(fileError), 400)
        const fingerprint = publicSessionExecutionFingerprint(body)
        const taskID = await validatedRightSidebarConversationTaskID(session)
        const msg = await executePublicSessionExecution({
          sessionID,
          messageID: body.messageID,
          fingerprint,
          execute: () => {
            const { maxSteps, appendSystemPrompt, ...command } = body
            return SessionPrompt.command({
              ...command,
              sessionID,
              extra: { ...(taskID && { taskID }), ...turnExtra({ maxSteps, appendSystemPrompt }), publicSessionPromptIdentity: { version: 1, fingerprint } },
            })
          },
          converge: () => convergePromptTurn(sessionID, body.messageID),
        })
        return c.json(msg)
      },
    )
    .post(
      "/:sessionID/shell",
      describeRoute({
        summary: "Run shell command",
        description:
          "Execute a shell command within a standalone or Coding Assistant session context and return the AI's response. Mission execution uses mission.wake; projected worker guidance uses the task-scoped operator-steer route.",
        operationId: "session.shell",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: Message.Assistant,
                    parts: Message.VisiblePart.array(),
                  }),
                ),
              },
            },
          },
          ...errors(404),
          400: SessionExecutionBadRequest,
          403: HookBlockedResponse,
          409: namedErrorResponse(
            "Mission authority conflict, terminal deletion fence, or the message identity is already bound to another public Session execution",
            "RootSessionExecutionAuthorityError",
            "MissionSessionAuthorityError",
            "SessionDeletionFenceError",
            "PublicSessionExecutionBusyError",
            "PublicSessionPromptIdentityConflictError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      validator("query", HttpEmptyQuery),
      validator("json", PublicSessionShellInput),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const session = await assertActiveProjectSession(sessionID)
        assertPublicSessionOperationAuthority(session, "session.shell")
        const rejection = projectedWorkerPublicPromptRejection(sessionID)
        if (rejection) return c.json(badRequestBody(rejection), 400)
        const fingerprint = publicSessionExecutionFingerprint(body)
        const msg = await executePublicSessionExecution({
          sessionID,
          messageID: body.messageID,
          fingerprint,
          execute: () =>
            SessionPrompt.shell({
              ...body,
              sessionID,
              extra: { publicSessionPromptIdentity: { version: 1, fingerprint } },
            }),
          converge: () => convergeShellExecution(sessionID, body.messageID),
        })
        return c.json(msg)
      },
    )
    .post(
      "/:sessionID/composer-prediction",
      describeRoute({
        operationId: "session.composerPrediction",
        summary: "Predict an optional next message for a settled conversation",
        responses: {
          200: {
            description: "Editable suggestion or intentional abstention",
            content: { "application/json": { schema: resolver(PredictionResponse) } },
          },
          ...errors(400, 404),
          409: {
            description: "The selected reply is no longer eligible",
            content: { "application/json": { schema: resolver(z.object({ code: z.literal("PredictionSourceChanged") })) } },
          },
          503: {
            description: "The prediction could not be completed",
            content: { "application/json": { schema: resolver(z.object({ code: z.literal("PredictionUnavailable") })) } },
          },
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", HttpEmptyQuery),
      validator("json", PredictionRequest),
      async (c) => {
        const session = await getActiveProjectSession(c.req.valid("param").sessionID)
        c.header("Cache-Control", "no-store")
        try {
          const result = await predictNextMessage(session, c.req.valid("json"), c.req.raw.signal)
          if (!result) return c.json({ code: "PredictionSourceChanged" } as const, 409)
          return c.json(result)
        } catch {
          return c.json({ code: "PredictionUnavailable" } as const, 503)
        }
      },
    )
}
