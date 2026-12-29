import { Hono, type Context, type MiddlewareHandler } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { PublicationRead } from "@/bus/publication-read"
import { Config } from "../../config/config"
import {
  AuthReadUnavailableResponse,
  ExpertSquadCatalogCursorErrorResponses,
  badRequestOrNamedErrorResponse,
  errors,
  namedErrorResponse,
} from "../error"
import { resolveIdempotentRequestID } from "@/server/error-handler"
import { GlobalConversationService } from "@/chat/global-chat-service"
import { RightSidebarConversationSessionResponse } from "@/chat/session"
import { GlobalChatStartInput, GlobalChatStartResponse, startGlobalChat } from "@/chat/global-chat-start"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { ExpertSquadCatalogPageSchema, ExpertSquadCatalogSearchQuerySchema } from "@/expert-squad/catalog"
import { MissionSkillCatalog } from "@/mission-skill/catalog"
import { Skill } from "@/skill"
import { UsageStats } from "@/usage"
import { decimalCursor, HttpEmptyQuery, httpQueryLimitWithDefault } from "../query-schema"
import { GlobalAutomationRoutes } from "./global-automations"

// Only the outer Basic auth verifier grants this request-local capability.
// The project router receives the same bindings when the HTTP app delegates.
const operator = Symbol("authenticated operator")
export const operatorAccess = {
  grant(c: Context) {
    c.env = { ...c.env, [operator]: true }
  },
  require: (async (c, next) => {
    if (!c.env?.[operator]) {
      return c.json({
        name: "OperatorAccessForbiddenError",
        data: { message: "This operation requires server operator authentication to be enabled." },
      }, 403)
    }
    c.header("Cache-Control", "private, no-store")
    await next()
  }) satisfies MiddlewareHandler,
  security: [{ basicAuth: [] }],
  responses: {
    401: { description: "Missing or invalid server operator HTTP Basic credentials" },
    403: namedErrorResponse(
      "Operator access is disabled without OPENCORVUS_SERVER_PASSWORD, or the request origin is forbidden",
      "OperatorAccessForbiddenError",
      "RequestOriginForbiddenError",
    ),
  },
}

const GlobalConversationCreateRequest = z
  .object({
    requestID: z
      .string()
      .regex(/\S/, "requestID must not be blank")
      .refine((value) => value.isWellFormed(), "requestID must be well-formed Unicode without unpaired surrogates")
      .trim()
      .min(1)
      .max(200)
      .optional(),
    model: Config.ModelId.optional(),
    variant: z.string().regex(/\S/, "variant must not be blank").trim().min(1).optional(),
  })
  .strict()

const HttpPublicationListQuery = z
  .object({
    projectID: z.string().min(1),
    after: z.string().optional(),
    limit: httpQueryLimitWithDefault(64, 32),
  })
  .strict()

const HttpPublicationReadQuery = z
  .object({
    projectID: z.string().min(1),
    occurrenceID: z.string().min(1),
    field: z.enum(["properties", "causation"]).default("properties"),
    byteOffset: decimalCursor(z.number().int().min(0).default(0)),
    section: z.enum(["deliveries", "receipts", "attempts", "phases", "leases", "grants"]).default("receipts"),
    offset: decimalCursor(z.number().int().min(0).default(0)),
    limit: httpQueryLimitWithDefault(64, 32),
  })
  .strict()

const GlobalComposerReferencesResponse = z
  .object({
    skills: z
      .object({
        skills: Skill.Summary.array(),
        issues: Skill.Warning.array(),
      })
      .strict(),
    expert_squads: z
      .object({
        page: ExpertSquadCatalogPageSchema,
      })
      .strict(),
    mission_skills: MissionSkillCatalog.Response,
  })
  .strict()

export function globalConversationRoutes() {
  return new Hono()
    .get(
      "/publication",
      describeRoute({
        summary: "List durable publication history",
        description: "Requires authenticated server operator access, including for retired project generations.",
        operationId: "global.publication.list",
        security: operatorAccess.security,
        responses: {
          200: {
            description: "Retained source identities, including settled and retired history",
            content: { "application/json": { schema: resolver(PublicationRead.ListResult) } },
          },
          ...operatorAccess.responses,
          ...errors(400),
        },
      }),
      validator("query", HttpPublicationListQuery),
      operatorAccess.require,
      (c) => c.json(PublicationRead.list(c.req.valid("query"))),
    )
    .get(
      "/publication/source",
      describeRoute({
        summary: "Read durable publication evidence",
        description: "Requires authenticated server operator access. Returns the original stored bytes without redaction.",
        operationId: "global.publication.read",
        security: operatorAccess.security,
        responses: {
          200: {
            description: "Original stored source bytes and paged delivery facts",
            content: { "application/json": { schema: resolver(PublicationRead.Result) } },
          },
          ...operatorAccess.responses,
          ...errors(400, 404),
        },
      }),
      validator("query", HttpPublicationReadQuery),
      operatorAccess.require,
      (c) => c.json(PublicationRead.read(c.req.valid("query"))),
    )
    .get(
      "/usage",
      describeRoute({
        summary: "Get natural-period Provider usage",
        description:
          "Aggregate persisted streamed Provider calls across all projects by their event time for one IANA calendar period.",
        operationId: "global.usage",
        responses: {
          200: {
            description: "Natural-period Token, cost, Provider, model, comparison, and time-series statistics",
            content: { "application/json": { schema: resolver(UsageStats.Response) } },
          },
          ...errors(400),
        },
      }),
      validator("query", UsageStats.Query),
      async (c) => c.json(await UsageStats.read(c.req.valid("query"))),
    )
    .route("/", GlobalAutomationRoutes())
    .post(
      "/chat",
      describeRoute({
        summary: "Create Chat in a temporary project",
        description:
          "Create one dated UUID project under the OpenCorvus data directory and one right-sidebar Chat session owned by it. Reuse requestID to recover the same project and session after a lost response.",
        operationId: "global.chat.create",
        responses: {
          201: {
            description: "Chat session with concrete temporary project ownership",
            content: { "application/json": { schema: resolver(RightSidebarConversationSessionResponse) } },
          },
          400: badRequestOrNamedErrorResponse("Chat creation rejected", "ProviderModelNotFoundError", "ConfigCandidateValidationError"),
          409: namedErrorResponse("Chat creation identity conflicts with its accepted input or target", "GlobalCreationAllocationConflictError", "GlobalCreationAcceptedTargetConflictError"),
          410: namedErrorResponse("The accepted Chat or its carrying project is unavailable", "GlobalCreationAcceptedTargetUnavailableError", "GlobalCreationAllocatedProjectUnavailableError"),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", GlobalConversationCreateRequest.optional()),
      async (c) => {
        const body = c.req.valid("json")
        return c.json(
          await GlobalConversationService.createEmpty({
            experience: "chat",
            requestID: resolveIdempotentRequestID(c, body?.requestID),
            model: body?.model,
            variant: body?.variant,
          }),
          201,
        )
      },
    )
    .post(
      "/chat/start",
      describeRoute({
        summary: "Start a global Chat",
        description:
          "Create one visible global Chat, durably accept and schedule its first user message, and return canonical Session streaming coordinates. Retry the same requestID to converge on the same Chat turn.",
        operationId: "global.chat.start",
        responses: {
          202: {
            description: "Global Chat start accepted",
            content: { "application/json": { schema: resolver(GlobalChatStartResponse) } },
          },
          400: badRequestOrNamedErrorResponse("Global Chat start rejected", "ProviderModelNotFoundError", "ConfigCandidateValidationError"),
          409: namedErrorResponse(
            "Global Chat start request identity is already bound to another payload",
            "GlobalChatStartIdentityConflictError",
            "AttachmentMediaTypeConflictError",
          ),
          410: namedErrorResponse(
            "Previously accepted Global Chat target is no longer retained",
            "GlobalCreationAcceptedTargetUnavailableError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", GlobalChatStartInput),
      async (c) => {
        const body = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, body.requestID)
        return c.json(await startGlobalChat({ ...body, ...(requestID ? { requestID } : {}) }), 202)
      },
    )
    .post(
      "/work",
      describeRoute({
        summary: "Create Work in a temporary project",
        description:
          "Create one dated UUID project under the OpenCorvus data directory and one right-sidebar Work session owned by it. Reuse requestID to recover the same project and session after a lost response.",
        operationId: "global.work.create",
        responses: {
          201: {
            description: "Work session with concrete temporary project ownership",
            content: { "application/json": { schema: resolver(RightSidebarConversationSessionResponse) } },
          },
          400: badRequestOrNamedErrorResponse("Work creation rejected", "ProviderModelNotFoundError", "ConfigCandidateValidationError"),
          409: namedErrorResponse("Work creation identity conflicts with its accepted input or target", "GlobalCreationAllocationConflictError", "GlobalCreationAcceptedTargetConflictError"),
          410: namedErrorResponse("The accepted Work or its carrying project is unavailable", "GlobalCreationAcceptedTargetUnavailableError", "GlobalCreationAllocatedProjectUnavailableError"),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", GlobalConversationCreateRequest.optional()),
      async (c) => {
        const body = c.req.valid("json")
        return c.json(
          await GlobalConversationService.createEmpty({
            experience: "work",
            requestID: resolveIdempotentRequestID(c, body?.requestID),
            model: body?.model,
            variant: body?.variant,
          }),
          201,
        )
      },
    )
    .get(
      "/composer-references",
      describeRoute({
        summary: "List global Composer references",
        description:
          "Return the built-in and user-global Skills, Expert Squads, and Mission Skills available before a project-backed Code or Work conversation exists. This read-only route does not create a Project or Session.",
        operationId: "global.composerReferences",
        responses: {
          200: {
            description: "Directory-free Composer reference catalog",
            content: { "application/json": { schema: resolver(GlobalComposerReferencesResponse) } },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const [skills, expertSquadPage, missionSkills] = await Promise.all([
          Skill.globalSummaries(),
          PromptProfileResolver.searchCatalog({ limit: 20 }),
          MissionSkillCatalog.globalSummaries(),
        ])
        return c.json(
          GlobalComposerReferencesResponse.parse({
            skills,
            expert_squads: {
              page: expertSquadPage,
            },
            mission_skills: missionSkills,
          }),
        )
      },
    )
    .get(
      "/composer-expert-squads",
      describeRoute({
        summary: "Search global Composer expert squads",
        description:
          "Returns a bounded page of built-in and user-global Expert Squads without creating a Project or Session.",
        operationId: "global.composerExpertSquads",
        responses: {
          200: {
            description: "Bounded global Composer Expert Squad page",
            content: { "application/json": { schema: resolver(ExpertSquadCatalogPageSchema) } },
          },
          ...ExpertSquadCatalogCursorErrorResponses,
          ...errors(500),
        },
      }),
      validator("query", ExpertSquadCatalogSearchQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        return c.json(
          await PromptProfileResolver.searchCatalog({
            view: query.view,
            query: query.query,
            productPillar: query.productPillar,
            cursor: query.cursor,
            limit: query.limit,
          }),
        )
      },
    )
}
