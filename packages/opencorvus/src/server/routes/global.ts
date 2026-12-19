import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { isAbsolute } from "node:path"
import { validator } from "@/server/validator"
import { streamGlobalSSE } from "../sse"
import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { toolProgressSuperseded } from "@/session/tool-part-facts"
import { PublicationRead } from "@/bus/publication-read"
import { Event as ServerEvent, globalEnvelope } from "../event"
import { Instance } from "../../project/instance"
import { Project } from "../../project/project"
import { Installation } from "@/installation"
import { Log } from "../../util/log"
import { Filesystem } from "../../util/filesystem"
import { lazy } from "../../util/lazy"
import { Config } from "../../config/config"
import { Auth } from "../../auth"
import { ConfigCandidateValidationError } from "@/config/candidate-validation"
import { Provider } from "../../provider/provider"
import { ProviderAuth } from "../../provider/auth"
import { ProviderDiscovery } from "../../provider/discovery"
import { McpDiscovery } from "../../mcp/discovery"
import { ProviderOAuthFlowStore } from "../../provider/oauth-flow-store"
import { ProviderRemovalReceipt, removeProvider } from "../../provider/removal"
import { discoverProviderModels, ProviderConnectionTestResult, testProviderConnection } from "../../provider/operations"
import { updateGlobalConfigPatch } from "../../config/update-global"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { NativeAgentInfoSchema } from "@/agent/native-agent-info"
import { Database } from "../../storage/db"
import {
  AuthReadUnavailableResponse,
  BAD_REQUEST_SCHEMA,
  ExpertSquadCatalogCursorErrorResponses,
  SkillMarketInputErrorResponse,
  OwnedPromptControllersResponse,
  badRequestBody,
  badRequestOrNamedErrorResponse,
  errors,
  namedErrorResponse,
} from "../error"
import { GlobalConversationService } from "@/chat/global-chat-service"
import { RightSidebarConversationSessionResponse } from "@/chat/session"
import { GlobalChatStartInput, GlobalChatStartResponse, startGlobalChat } from "@/chat/global-chat-start"
import { ImplicitProject } from "@/project/implicit-project"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import {
  WelcomeSuggestionLaunchModeSchema,
  WelcomeSuggestions,
  WelcomeSuggestionsResponseSchema,
} from "@/memory/welcome-suggestions"
import { SkillManager } from "@/skill/manager"
import { settleCanonicalProviderCatalogInvalidation, settleProviderRefreshInvalidation } from "../provider-refresh"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { ExpertSquadCatalogPageSchema, ExpertSquadCatalogSearchQuerySchema } from "@/expert-squad/catalog"
import { MissionSkillCatalog } from "@/mission-skill/catalog"
import { Skill } from "@/skill/skill"
import {
  AutomationCreationConflictError,
  AutomationDeletionConflictError,
  AutomationCreationUnavailableError,
  AutomationRevisionConflictError,
  AutomationUpdateConflictError,
  AutomationUpdateUnavailableError,
  AutomationRunningConflictError,
  AutomationManualRunPendingError,
  AutomationManualRunReceiptUnavailableError,
  AutomationRunOutcomes,
  AutomationService,
} from "@/scheduler/automation-service"
import { ProviderAccountUsage } from "@/provider/account-usage"
import { UsageStats } from "@/usage"
import {
  probeWebEmbedUrl,
  WebEmbedProbeInvalidUrlError,
  WebEmbedProbeResultSchema,
} from "../web-embed-probe"
import { createRsiRoutes } from "./rsi"
import { BrowserExtensionRoutes } from "./browser-extension"

const log = Log.create({ service: "server" })

const GlobalProviderAuthMutationResponse = z
  .object({
    ok: z.literal(true),
    issues: Provider.LoadIssue.array(),
  })
  .strict()

const GlobalConversationCreateRequest = z
  .object({
    requestID: z.string().trim().min(1).max(200).optional(),
    model: Config.ModelId.optional(),
  })
  .strict()

const AutomationTarget = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("session"), sessionId: z.string().min(1) }).strict(),
  z.object({ scope: z.literal("project"), projectIds: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ scope: z.literal("global") }).strict(),
])

const AutomationView = z
  .object({
    id: z.string(),
    revisionId: z.string(),
    name: z.string(),
    target: AutomationTarget,
    targetSession: z.object({ id: z.string(), title: z.string(), directory: z.string() }).strict().nullable(),
    recurrence: z.string(),
    executionMode: z.enum(["local", "worktree"]),
    model: z.object({ providerID: z.string(), modelID: z.string() }).nullable(),
    reasoningEffort: z.string().nullable(),
    prompt: z.string(),
    status: z.enum(["active", "paused"]),
    lastRun: z.number().nullable(),
    pendingState: z.enum(["running", "retry_wait"]).nullable(),
    nextRun: z.number().nullable(),
    failureCount: z.number(),
    lastError: z.string().nullable(),
  })
  .strict()

const AutomationDisposition = z.enum(["mission_closed", "target_deleted", "superseded", "owner_unresolved"]).nullable()

const AutomationRunViewSchema = z
  .object({
    id: z.string(),
    automationId: z.string(),
    fireId: z.string(),
    targetScope: z.enum(["session", "project", "global"]),
    targetProjectId: z.string().nullable(),
    session: z
      .object({
        id: z.string(),
        title: z.string(),
        directory: z.string(),
        kind: z.string(),
        experience: z.enum(["chat", "work"]).nullable(),
        productPillar: z.enum(["code", "work"]).nullable(),
      })
      .nullable(),
    outcome: z.enum(AutomationRunOutcomes),
    disposition: AutomationDisposition,
    closureEventID: z.string().nullable(),
    startedAt: z.number(),
    completedAt: z.number().nullable(),
    error: z.string().nullable(),
  })
  .strict()

const AutomationFireHistoryViewSchema = z
  .object({
    fireId: z.string(),
    automationId: z.string(),
    automationRevisionId: z.string(),
    origin: z.enum(["scheduled", "manual_api", "manual_tool"]),
    scheduledDueAt: z.number(),
    createdAt: z.number(),
    startedAt: z.number().nullable(),
    completedAt: z.number().nullable(),
    state: z.enum(["scheduled", "running", "retry_wait", "succeeded", "failed", "partial", "disposition"]),
    attemptCount: z.number(),
    retryAt: z.number().nullable(),
    error: z.string().nullable(),
    runs: z.array(
      z
        .object({
          id: z.string(),
          targetScope: z.enum(["session", "project", "global"]),
          targetProjectId: z.string().nullable(),
          sessionId: z.string().nullable(),
          outcome: z.enum(AutomationRunOutcomes),
          disposition: AutomationDisposition,
          closureEventID: z.string().nullable(),
          startedAt: z.number(),
          completedAt: z.number().nullable(),
          error: z.string().nullable(),
        })
        .strict(),
    ),
  })
  .strict()

const AutomationDefinitionInput = z
  .object({
    name: z.string().min(1),
    target: AutomationTarget,
    recurrence: z.string().min(1),
    executionMode: z.enum(["local", "worktree"]).optional(),
    model: z.object({ providerID: z.string().min(1), modelID: z.string().min(1) }).optional(),
    reasoningEffort: z.string().min(1).optional(),
    prompt: z.string().min(1),
  })
  .strict()

const CreateAutomationBody = AutomationDefinitionInput.extend({
  requestID: z.string().trim().min(1).max(200).optional(),
}).strict()

const UpdateAutomationBody = AutomationDefinitionInput.partial()
  .extend({
    expectedRevisionId: z.string().min(1),
    requestID: z.string().trim().min(1).max(200).optional(),
    model: z
      .object({ providerID: z.string().min(1), modelID: z.string().min(1) })
      .nullable()
      .optional(),
    reasoningEffort: z.string().min(1).nullable().optional(),
    status: z.enum(["active", "paused"]).optional(),
  })
  .strict()

const RunAutomationBody = z.object({ requestID: z.string().trim().min(1).max(200).optional() }).strict().optional()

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

const GlobalUserMemoryNoteSchema = z
  .object({
    id: z.string(),
    content: z.string(),
    sourceProjectID: z.string().nullable(),
    sourceSessionID: z.string().nullable(),
    timeCreated: z.number(),
    timeUpdated: z.number(),
  })
  .strict()

const GlobalUserMemoryDocumentSchema = z
  .object({
    filename: z.literal("USER_MEMORY.MD"),
    scope: z.literal("global"),
    content: z.string(),
    revision: z.number().int().nonnegative(),
    tokenCount: z.number().int().nonnegative(),
    tokenLimit: z.number().int().positive(),
    status: z.string(),
    pendingChanges: z.number().int().nonnegative(),
    notes: z.array(GlobalUserMemoryNoteSchema),
    timeCreated: z.number(),
    timeUpdated: z.number(),
  })
  .strict()

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export const GlobalRoutes = lazy(() =>
  new Hono()
    .get(
      "/publication",
      describeRoute({
        summary: "List durable publication history",
        operationId: "global.publication.list",
        responses: {
          200: {
            description: "Retained source identities, including settled and retired history",
            content: { "application/json": { schema: resolver(PublicationRead.ListResult) } },
          },
            ...errors(400),
        },
      }),
      validator("query", PublicationRead.ListInput),
      (c) => c.json(PublicationRead.list(c.req.valid("query"))),
    )
    .get(
      "/publication/source",
      describeRoute({
        summary: "Read durable publication evidence",
        operationId: "global.publication.read",
        responses: {
          200: {
            description: "Original stored source bytes and paged delivery facts",
            content: { "application/json": { schema: resolver(PublicationRead.Result) } },
          },
            ...errors(400, 404),
        },
      }),
      validator("query", PublicationRead.Input),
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
    .get(
      "/automations",
      describeRoute({
        summary: "List scheduled automations",
        description: "The bound conversation’s live title and directory are included in targetSession when available. The target retains the exact scheduled identity.",
        operationId: "global.automations.list",
        responses: {
          200: {
            description: "Scheduled automations with explicit targets",
            content: { "application/json": { schema: resolver(z.array(AutomationView)) } },
          },
          ...errors(400),
        },
      }),
      (c) => c.json(AutomationService.list()),
    )
    .post(
      "/automations",
      describeRoute({
        summary: "Create a scheduled automation",
        description: "Reuse requestID with the original input to recover the same accepted definition after a lost response.",
        operationId: "global.automations.create",
        responses: {
          201: {
            description: "Created scheduled automation",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    id: z.string(),
                    revisionId: z.string(),
                    name: z.string(),
                    nextRun: z.number().nullable(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          409: {
            description: "The creation request is already bound to a different definition",
            content: { "application/json": { schema: resolver(AutomationCreationConflictError.Schema) } },
          },
          410: {
            description: "The accepted scheduled automation was deleted",
            content: { "application/json": { schema: resolver(AutomationCreationUnavailableError.Schema) } },
          },
        },
      }),
      validator("json", CreateAutomationBody),
      async (c) => {
        const { requestID, ...input } = c.req.valid("json")
        return c.json(await AutomationService.create(input, requestID), 201)
      },
    )
    .patch(
      "/automations/:id",
      describeRoute({
        summary: "Update a scheduled automation",
        description: "Reuse requestID and the original expectedRevisionId and inputs to recover the accepted revision after a lost response.",
        operationId: "global.automations.update",
        responses: {
          200: {
            description: "Updated scheduled automation with live metadata for its bound conversation when available",
            content: { "application/json": { schema: resolver(AutomationView) } },
          },
          ...errors(400, 404),
          409: {
            description: "Observed definition changed, its execution is running, or the update request is bound to different inputs",
            content: {
              "application/json": {
                schema: resolver(z.union([
                  AutomationRevisionConflictError.Schema,
                  AutomationRunningConflictError.Schema,
                  AutomationUpdateConflictError.Schema,
                ])),
              },
            },
          },
          410: {
            description: "The scheduled automation accepted for this update was deleted",
            content: { "application/json": { schema: resolver(AutomationUpdateUnavailableError.Schema) } },
          },
        },
      }),
      validator("json", UpdateAutomationBody),
      async (c) => {
        const { requestID, ...input } = c.req.valid("json")
        return c.json(await AutomationService.update({ ...input, id: c.req.param("id") }, requestID))
      },
    )
    .post(
      "/automations/:id/run",
      describeRoute({
        summary: "Run a scheduled automation now",
        description: "Reuse requestID to retrieve the same accepted manual Fire after a lost response. A new requestID starts a distinct run when the automation is available.",
        operationId: "global.automations.run",
        responses: {
          200: {
            description: "Current target receipts for one accepted manual Fire",
            content: { "application/json": { schema: resolver(z.array(AutomationRunViewSchema)) } },
          },
          ...errors(400, 404),
          409: {
            description: "An execution conflicts, or the accepted Fire has pending or unavailable target receipts",
            content: { "application/json": { schema: resolver(z.union([
              AutomationRunningConflictError.Schema,
              AutomationManualRunPendingError.Schema,
              AutomationManualRunReceiptUnavailableError.Schema,
            ])) } },
          },
        },
      }),
      validator("json", RunAutomationBody),
      async (c) => c.json(await AutomationService.runNow(c.req.param("id"), c.req.valid("json")?.requestID)),
    )
    .get(
      "/automations/:id/fires",
      describeRoute({
        summary: "List scheduled automation Fire history",
        description:
          "Lists logical Fire occurrences with immutable target-run receipts, including terminal Fires that reserved no target runs.",
        operationId: "global.automations.fires",
        responses: {
          200: {
            description: "Scheduled automation Fire history",
            content: { "application/json": { schema: resolver(z.array(AutomationFireHistoryViewSchema)) } },
          },
          ...errors(400, 404),
        },
      }),
      (c) => c.json(AutomationService.listFireHistory(c.req.param("id"))),
    )
    .get(
      "/automations/:id/runs",
      describeRoute({
        summary: "List scheduled automation target executions",
        operationId: "global.automations.runs",
        responses: {
          200: {
            description: "Scheduled automation target-execution history; use /fires for logical occurrence history",
            content: { "application/json": { schema: resolver(z.array(AutomationRunViewSchema)) } },
          },
          ...errors(400, 404),
        },
      }),
      (c) => c.json(AutomationService.listRuns(c.req.param("id"))),
    )
    .delete(
      "/automations/:id",
      describeRoute({
        summary: "Delete a scheduled automation",
        description: "Reuse requestID and expectedRevisionId to recover the accepted deletion receipt.",
        operationId: "global.automations.delete",
        responses: {
          200: {
            description: "Deleted scheduled automation receipt",
            content: {
              "application/json": { schema: resolver(z.object({ id: z.string(), name: z.string() }).strict()) },
            },
          },
          ...errors(400, 404),
          409: {
            description: "Observed definition changed, its execution is running, or the deletion request belongs to another revision",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    AutomationRevisionConflictError.Schema,
                    AutomationRunningConflictError.Schema,
                    AutomationDeletionConflictError.Schema,
                  ]),
                ),
              },
            },
          },
        },
      }),
      validator("query", z.object({
        expectedRevisionId: z.string().min(1),
        requestID: z.string().trim().min(1).max(200).optional(),
      })),
      (c) => {
        const { expectedRevisionId, requestID } = c.req.valid("query")
        return c.json(AutomationService.remove(c.req.param("id"), expectedRevisionId, requestID))
      },
    )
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
          400: badRequestOrNamedErrorResponse("Chat creation rejected", "ProviderModelNotFoundError"),
          409: namedErrorResponse("Chat creation identity conflicts with its accepted input or target", "GlobalCreationAllocationConflictError", "GlobalCreationAcceptedTargetConflictError"),
          410: namedErrorResponse("The accepted Chat or its carrying project is unavailable", "GlobalCreationAcceptedTargetUnavailableError", "GlobalCreationAllocatedProjectUnavailableError"),
        },
      }),
      validator("json", GlobalConversationCreateRequest.optional()),
      async (c) =>
        c.json(
          await GlobalConversationService.createEmpty({
            experience: "chat",
            requestID: c.req.valid("json")?.requestID,
            model: c.req.valid("json")?.model,
          }),
          201,
        ),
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
          400: badRequestOrNamedErrorResponse("Global Chat start rejected", "ProviderModelNotFoundError"),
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
      validator("json", GlobalChatStartInput),
      async (c) => c.json(await startGlobalChat(c.req.valid("json")), 202),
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
          400: badRequestOrNamedErrorResponse("Work creation rejected", "ProviderModelNotFoundError"),
          409: namedErrorResponse("Work creation identity conflicts with its accepted input or target", "GlobalCreationAllocationConflictError", "GlobalCreationAcceptedTargetConflictError"),
          410: namedErrorResponse("The accepted Work or its carrying project is unavailable", "GlobalCreationAcceptedTargetUnavailableError", "GlobalCreationAllocatedProjectUnavailableError"),
        },
      }),
      validator("json", GlobalConversationCreateRequest.optional()),
      async (c) =>
        c.json(
          await GlobalConversationService.createEmpty({
            experience: "work",
            requestID: c.req.valid("json")?.requestID,
            model: c.req.valid("json")?.model,
          }),
          201,
        ),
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
          ...errors(500),
        },
      }),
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
    .get(
      "/health",
      describeRoute({
        summary: "Get health",
        description:
          "Get health information about the OpenCorvus server, including its durable database availability, runtime-resolved on-disk paths, and optional evidence that this process backed up a stale database before creating a fresh database. This control-plane route does not open SQLite. The DB path is resolved by `Database.Path()` and is the current SQLite location for this server process — UIs should read this rather than rebuilding the path from a template.",
        operationId: "global.health",
        responses: {
          200: {
            description: "Health information",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    healthy: z.boolean(),
                    version: z.string(),
                    paths: z.object({
                      database: z.string(),
                      data: z.string(),
                      home: z.string(),
                    }),
                    databaseUnavailable: z
                      .object({
                        message: z.string(),
                        path: z.string(),
                        operation: z.string(),
                        code: z.string(),
                        errno: z.number().optional(),
                        byteOffset: z.number().optional(),
                      })
                      .optional(),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        const { Global } = await import("../../global")
        const databaseUnavailable = Database.unavailable()
        return c.json({
          healthy: databaseUnavailable === undefined,
          version: Installation.VERSION,
          paths: {
            database: Database.Path(),
            data: Global.Path.data,
            home: Global.Path.home,
          },
          ...(databaseUnavailable ? { databaseUnavailable } : {}),
        })
      },
    )
    .get(
      "/agents",
      describeRoute({
        summary: "List primary assistants for global configuration",
        description: "Resolve primary assistants from global configuration without requiring an active project.",
        operationId: "global.agents.list",
        responses: {
          200: {
            description: "Global primary assistant list",
            content: { "application/json": { schema: resolver(NativeAgentInfoSchema.array()) } },
          },
        },
      }),
      async (c) => {
        const config = await Config.getGlobal()
        return c.json(await PrimaryAssistantRegistry.list({ config }))
      },
    )
    .get(
      "/providers",
      describeRoute({
        summary: "List providers for a new global task",
        description:
          "Resolve the provider/model catalog from global configuration without requiring an active project.",
        operationId: "global.providers.list",
        responses: {
          200: {
            description: "Global provider catalog",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    catalog: z.object({
                      all: Provider.Info.array(),
                      default: z.record(z.string(), z.string()),
                      connected: z.array(z.string()),
                      accountUsage: ProviderAccountUsage.Capabilities,
                      issues: Provider.LoadIssue.array(),
                    }),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        const configIssues: Provider.LoadIssue[] = []
        let configAvailable = true
        const config = await Config.getGlobal().catch((error) => {
          configAvailable = false
          const authError = Auth.findReadError(error)
          configIssues.push({
            phase: authError ? "auth.read" : "config.read",
            message: authError?.message ?? (error instanceof Error ? error.message : String(error)),
          })
          return {} as Config.Info
        })
        const disabled = new Set(config.disabled_providers ?? [])
        const enabled = config.enabled_providers ? new Set(config.enabled_providers) : undefined
        const loaded = await Provider.catalogGlobal(config, configAvailable)
        const database = loaded.database
        const connected = loaded.providers
        const providers = Object.fromEntries(
          Object.entries({ ...database, ...connected }).filter(([id]) =>
            enabled ? enabled.has(id) && !disabled.has(id) : !disabled.has(id),
          ),
        )
        return c.json({
          catalog: {
            all: Object.values(providers),
            default: Object.fromEntries(
              Object.entries(providers).flatMap(([id, provider]) => {
                const first = Provider.sort(Object.values(provider.models))[0]
                return first ? [[id, first.id]] : []
              }),
            ),
            connected: Object.keys(connected).filter((id) => id in providers),
            accountUsage: ProviderAccountUsage.capabilities(),
            issues: Provider.dedupeLoadIssues([...configIssues, ...loaded.issues]),
          },
        })
      },
    )
    .get(
      "/providers/:providerID/account-usage",
      describeRoute({
        summary: "Get global Provider account usage",
        description:
          "Fetch normalized account usage with global Provider configuration without requiring an active project.",
        operationId: "global.providers.account.usage",
        responses: {
          200: {
            description: "Provider account usage lookup result",
            content: { "application/json": { schema: resolver(ProviderAccountUsage.Response) } },
          },
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("param", z.object({ providerID: z.string().trim().min(1) })),
      async (c) => c.json(await ProviderAccountUsage.read(c.req.valid("param").providerID, await Config.getGlobal())),
    )
    .get(
      "/providers/auth",
      describeRoute({
        summary: "Get global Provider auth methods",
        description: "Retrieve built-in Provider authentication methods without requiring an active project.",
        operationId: "global.providers.auth",
        responses: {
          200: {
            description: "Global Provider auth methods",
            content: {
              "application/json": { schema: resolver(z.record(z.string(), z.array(ProviderAuth.Method))) },
            },
          },
        },
      }),
      async (c) => c.json(await ProviderAuth.methods("global")),
    )
    .get(
      "/providers/discovery",
      describeRoute({
        summary: "Scan global Provider credentials, CLIs, and local model runtimes",
        description:
          "Read-only local scan of active environment variables, static shell/registry declarations, external AI/Cloud CLIs, and loopback local runtimes without requiring an active project.",
        operationId: "global.providers.discovery.scan",
        responses: {
          200: {
            description: "Global Provider discovery report",
            content: {
              "application/json": {
                schema: resolver(ProviderDiscovery.Report),
              },
            },
          },
          ...errors(400),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", z.object({ refresh: z.enum(["true", "false"]).optional() })),
      async (c) => {
        const { refresh } = c.req.valid("query")
        return c.json(await ProviderDiscovery.scan({ scope: "global", refresh: refresh === "true" }))
      },
    )
    .post(
      "/providers/discovery/activate",
      describeRoute({
        summary: "Activate a discovered local Provider credential or runtime globally",
        description:
          "Commit an operator-confirmed local credential or loopback local runtime into user-global credentials/configuration without requiring an active project.",
        operationId: "global.providers.discovery.activate",
        responses: {
          200: {
            description: "Global Provider discovery activation receipt",
            content: {
              "application/json": {
                schema: resolver(ProviderDiscovery.ActivationResult),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid discovery activation request or unavailable target",
            "ProviderDiscoveryTargetNotFoundError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("json", z.object({ targetID: z.string().trim().min(1) }).strict()),
      async (c) => {
        try {
          const { targetID } = c.req.valid("json")
          const result = await ProviderDiscovery.activate({
            targetID,
            scope: "global",
            invalidate: settleCanonicalProviderCatalogInvalidation,
          })
          return c.json(result)
        } catch (error) {
          if (ProviderDiscovery.TargetNotFoundError.isInstance(error)) {
            return c.json(error.toObject(), 400)
          }
          throw error
        }
      },
    )
    .post(
      "/providers/discovery/dismiss",
      describeRoute({
        summary: "Dismiss global discovered Provider prompt fingerprints",
        description:
          "Persist dismissed discovery item fingerprints in user-global state without requiring an active project.",
        operationId: "global.providers.discovery.dismiss",
        responses: {
          200: {
            description: "Updated dismissed fingerprint count",
            content: {
              "application/json": {
                schema: resolver(ProviderDiscovery.DismissResult),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z
          .object({
            fingerprints: z.array(z.string().trim().min(1)).max(128),
            restore: z.boolean().optional(),
          })
          .strict(),
      ),
      async (c) => {
        const { fingerprints, restore } = c.req.valid("json")
        return c.json(await ProviderDiscovery.dismiss({ fingerprints, restore }))
      },
    )
    .get(
      "/mcp/discovery",
      describeRoute({
        summary: "Scan global external MCP server configurations",
        description:
          "Read-only static scan of user-global Claude Code, OpenAI Codex, DeepSeek Harness (DSH), and Cursor MCP configurations without requiring an active project.",
        operationId: "global.mcp.discovery.scan",
        responses: {
          200: {
            description: "Global external MCP discovery report",
            content: {
              "application/json": {
                schema: resolver(McpDiscovery.Report),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({ refresh: z.enum(["true", "false"]).optional() })),
      async (c) => {
        const { refresh } = c.req.valid("query")
        return c.json(await McpDiscovery.scan({ scope: "global", refresh: refresh === "true" }))
      },
    )
    .post(
      "/mcp/discovery/import",
      describeRoute({
        summary: "Import discovered external MCP servers into global configuration",
        description:
          "Commit operator-confirmed external MCP server definitions into user-global OpenCorvus configuration without requiring an active project.",
        operationId: "global.mcp.discovery.import",
        responses: {
          200: {
            description: "Global external MCP import receipt",
            content: {
              "application/json": {
                schema: resolver(McpDiscovery.ImportResult),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid external MCP import request or unavailable target",
            "McpDiscoveryTargetNotFoundError",
          ),
        },
      }),
      validator("json", McpDiscovery.ImportInput),
      async (c) => {
        try {
          return c.json(await McpDiscovery.importItems({ scope: "global", request: c.req.valid("json") }))
        } catch (error) {
          if (McpDiscovery.TargetNotFoundError.isInstance(error)) {
            return c.json(error.toObject(), 400)
          }
          throw error
        }
      },
    )
    .post(
      "/mcp/discovery/dismiss",
      describeRoute({
        summary: "Dismiss global external MCP discovery prompt fingerprints",
        description:
          "Persist or restore dismissed external MCP discovery fingerprints in user-global state without requiring an active project.",
        operationId: "global.mcp.discovery.dismiss",
        responses: {
          200: {
            description: "Updated dismissed fingerprint count",
            content: {
              "application/json": {
                schema: resolver(McpDiscovery.DismissResult),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", McpDiscovery.DismissInput),
      async (c) => {
        return c.json(await McpDiscovery.dismiss(c.req.valid("json")))
      },
    )
    .post(
      "/providers/:providerID/auth/prompts",
      describeRoute({
        summary: "Get global Provider auth prompts",
        description: "Return prompts for a built-in Provider authentication method without a project.",
        operationId: "global.providers.auth.prompts",
        responses: {
          200: {
            description: "Provider auth prompts",
            content: { "application/json": { schema: resolver(ProviderAuth.Prompt.array()) } },
          },
          ...errors(400),
        },
      }),
      validator("param", z.object({ providerID: z.string() })),
      validator(
        "json",
        z.object({
          method: z.number(),
          inputs: z.record(z.string(), z.string()).optional(),
        }),
      ),
      async (c) => {
        const { providerID } = c.req.valid("param")
        const { method, inputs } = c.req.valid("json")
        return c.json(await ProviderAuth.prompts({ providerID, method, inputs, scope: "global" }))
      },
    )
    .post(
      "/providers/:providerID/auth/execute",
      describeRoute({
        summary: "Execute global Provider credential auth",
        description: "Execute a built-in Provider API or external credential method without a project.",
        operationId: "global.providers.auth.execute",
        responses: {
          200: {
            description: "Provider auth executed",
            content: { "application/json": { schema: resolver(GlobalProviderAuthMutationResponse) } },
          },
          ...errors(400),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("param", z.object({ providerID: z.string() })),
      validator(
        "json",
        z.object({
          method: z.number(),
          inputs: z.record(z.string(), z.string()).optional(),
        }),
      ),
      async (c) => {
        const { providerID } = c.req.valid("param")
        const { method, inputs } = c.req.valid("json")
        await ProviderAuth.execute({ providerID, method, inputs, scope: "global" })
        const issues = await settleProviderRefreshInvalidation([
          { phase: "cache.provider", run: Provider.resetAll },
          { phase: "cache.primary-assistants", run: PrimaryAssistantRegistry.resetAll },
        ])
        return c.json({ ok: true as const, issues })
      },
    )
    .post(
      "/providers/:providerID/oauth/authorize",
      describeRoute({
        summary: "Authorize a global Provider subscription",
        description: "Start built-in Provider OAuth without requiring an active project.",
        operationId: "global.providers.oauth.authorize",
        responses: {
          200: {
            description: "Provider authorization",
            content: { "application/json": { schema: resolver(ProviderAuth.Authorization) } },
          },
          400: badRequestOrNamedErrorResponse(
            "Provider OAuth authorization request rejected",
            "ProviderAuthProviderNotFound",
            "ProviderAuthMethodNotFound",
            "ProviderAuthMethodAuthorizationTypeMismatch",
          ),
          409: badRequestOrNamedErrorResponse(
            "Provider OAuth exchange is already active",
            "ProviderAuthOAuthExchangeActiveError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("param", z.object({ providerID: z.string() })),
      validator(
        "json",
        z.object({
          method: z.number(),
          inputs: z.record(z.string(), z.string()).optional(),
        }),
      ),
      async (c) => {
        const { providerID } = c.req.valid("param")
        const { method, inputs } = c.req.valid("json")
        return c.json(await ProviderAuth.authorize({ providerID, method, inputs, scope: "global" }))
      },
    )
    .post(
      "/providers/:providerID/oauth/cancel",
      describeRoute({
        summary: "Cancel pending Provider authorization",
        description: "Release the exact pending OAuth occurrence before credential exchange starts.",
        operationId: "global.providers.oauth.cancel",
        responses: {
          200: {
            description: "Pending authorization released",
            content: { "application/json": { schema: resolver(ProviderAuth.Cancellation) } },
          },
          ...errors(400),
          409: badRequestOrNamedErrorResponse(
            "Provider OAuth exchange is already active",
            "ProviderAuthOAuthExchangeActiveError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("param", z.object({ providerID: z.string() })),
      validator("json", z.object({ method: z.number(), flowID: ProviderOAuthFlowStore.FlowID })),
      async (c) => {
        const { providerID } = c.req.valid("param")
        const { method, flowID } = c.req.valid("json")
        return c.json(await ProviderAuth.cancel({ providerID, method, flowID, scope: "global" }))
      },
    )
    .post(
      "/providers/:providerID/oauth/callback",
      describeRoute({
        summary: "Complete global Provider subscription authorization",
        description: "Complete built-in Provider OAuth without requiring an active project.",
        operationId: "global.providers.oauth.callback",
        responses: {
          200: {
            description: "Provider authorization completed",
            content: { "application/json": { schema: resolver(GlobalProviderAuthMutationResponse) } },
          },
          ...errors(400),
          409: badRequestOrNamedErrorResponse(
            "Provider OAuth callback occurrence conflicts with the current credential or settlement",
            "ProviderCredentialExchangeReplacedError",
            "ProviderCredentialExchangeFailedError",
            "ProviderAuthOAuthExchangeActiveError",
            "ProviderAuthOAuthExchangeUncertainError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("param", z.object({ providerID: z.string() })),
      validator(
        "json",
        z.object({
          method: z.number(),
          code: z.string().optional(),
          flowID: ProviderOAuthFlowStore.FlowID,
        }),
      ),
      async (c) => {
        const { providerID } = c.req.valid("param")
        const { method, code, flowID } = c.req.valid("json")
        await ProviderAuth.callback({ providerID, method, code, flowID, scope: "global" })
        const issues = await settleProviderRefreshInvalidation([
          { phase: "cache.provider", run: Provider.resetAll },
          { phase: "cache.primary-assistants", run: PrimaryAssistantRegistry.resetAll },
        ])
        return c.json({ ok: true as const, issues })
      },
    )
    .post(
      "/providers/discover-models",
      describeRoute({
        summary: "Discover global Provider models",
        description: "Fetch an explicit OpenAI-compatible model endpoint using global Provider configuration.",
        operationId: "global.providers.discover.models",
        responses: {
          200: {
            description: "Discovered model identifiers",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    ok: z.boolean(),
                    models: z.array(z.string()),
                    count: z.number(),
                    error: z.string().optional(),
                  }),
                ),
              },
            },
          },
          ...errors(400),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator(
        "json",
        z.object({
          api: z.string().min(1),
          apiKey: z.string().optional(),
          providerID: z.string().optional(),
          npm: z.string().optional(),
        }),
      ),
      async (c) => {
        const result = await discoverProviderModels(c.req.valid("json"), {
          config: Config.getGlobal,
          global: true,
        })
        return c.json(result.body, result.status)
      },
    )
    .post(
      "/providers/:providerID/test",
      describeRoute({
        summary: "Test a global Provider connection",
        description: "Run a minimal live Provider request using global configuration without an active project.",
        operationId: "global.providers.test",
        responses: {
          200: {
            description: "Provider connection result",
            content: {
              "application/json": {
                schema: resolver(ProviderConnectionTestResult),
              },
            },
          },
          400: {
            description: "Invalid request or Provider test precondition",
            content: {
              "application/json": {
                schema: resolver(z.union([BAD_REQUEST_SCHEMA, ProviderConnectionTestResult])),
              },
            },
          },
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("param", z.object({ providerID: z.string() })),
      validator("json", z.object({ modelID: z.string().optional() }).optional()),
      async (c) => {
        const result = await testProviderConnection(c.req.valid("param").providerID, c.req.valid("json")?.modelID, {
          config: Config.getGlobal,
          global: true,
        })
        return c.json(result.body, result.status)
      },
    )
    .post(
      "/providers/refresh",
      describeRoute({
        summary: "Refresh the global provider registry",
        description:
          "Refresh the canonical provider catalog declaration without requiring an active project. Configured live model identities use the separate models refresh route.",
        operationId: "global.providers.refresh",
        responses: {
          200: {
            description: "Refresh outcome",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    ok: z.boolean(),
                    fetchedAt: z.number().optional(),
                    error: z.string().optional(),
                    issues: Provider.LoadIssue.array().optional(),
                  }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        const result = await Provider.refreshCatalog()
        if (result.ok) {
          const issues = await settleCanonicalProviderCatalogInvalidation()
          return c.json({ ...result, ...(issues.length > 0 ? { issues } : {}) })
        }
        return c.json(result)
      },
    )
    .delete(
      "/providers/:providerID",
      describeRoute({
        summary: "Delete a global provider",
        description:
          "Commit removal of the global provider declaration, provider model references, enabled or disabled references, and its saved credential under one durable mutation owner.",
        operationId: "global.providers.remove",
        responses: {
          200: {
            description: "Provider removal receipt",
            content: { "application/json": { schema: resolver(ProviderRemovalReceipt) } },
          },
          ...errors(400),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("param", z.object({ providerID: z.string().trim().min(1) })),
      async (c) =>
        c.json(
          await removeProvider({
            providerID: c.req.valid("param").providerID,
            scope: "global",
          }),
        ),
    )
    .post(
      "/providers/models/refresh",
      describeRoute({
        summary: "Refresh global configured provider model lists",
        description:
          "Refresh live model identities from saved global provider credentials without requiring an active project or refreshing the provider registry declaration.",
        operationId: "global.providers.models.refresh",
        responses: {
          200: {
            description: "Refresh result",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    ok: z.boolean(),
                    fetchedAt: z.number().optional(),
                    providers: z
                      .array(
                        z.object({
                          providerID: z.string(),
                          count: z.number(),
                          ids: z.array(z.string()),
                        }),
                      )
                      .optional(),
                    error: z.string().optional(),
                    issues: Provider.LoadIssue.array().optional(),
                  }),
                ),
              },
            },
          },
          503: AuthReadUnavailableResponse,
        },
      }),
      async (c) => {
        const result = await Provider.refreshModels(await Config.getGlobal())
        if (result.ok) {
          const issues = await settleCanonicalProviderCatalogInvalidation()
          return c.json({ ...result, ...(issues.length > 0 ? { issues } : {}) })
        }
        return c.json(result)
      },
    )
    .get(
      "/skill/market",
      describeRoute({
        summary: "List the global Skill market",
        description: "List the single current Skill Market provider without requiring an active project.",
        operationId: "global.skill.market",
        responses: {
          200: {
            description: "Skill market entries",
            content: { "application/json": { schema: resolver(SkillManager.MarketProvider.array()) } },
          },
        },
      }),
      async (c) => c.json(await SkillManager.market()),
    )
    .get(
      "/skill/market/search",
      describeRoute({
        summary: "Search the global Skill Market",
        description: "Search exact Skill candidates and project live global installation status.",
        operationId: "global.skill.market.search",
        responses: {
          200: {
            description: "Skill Market candidates",
            content: { "application/json": { schema: resolver(SkillManager.MarketEntry.array()) } },
          },
          ...errors(400, 502),
        },
      }),
      validator("query", SkillManager.MarketSearchInput),
      async (c) => c.json(await SkillManager.searchMarket(c.req.valid("query"))),
    )
    .get(
      "/skill/market/detail",
      describeRoute({
        summary: "Inspect a global Skill Market candidate",
        description: "Download and validate one exact candidate bundle without installing it.",
        operationId: "global.skill.market.detail",
        responses: {
          200: {
            description: "Validated Skill Market candidate detail",
            content: { "application/json": { schema: resolver(SkillManager.MarketDetail) } },
          },
          ...errors(400, 502),
          400: SkillMarketInputErrorResponse,
        },
      }),
      validator("query", SkillManager.MarketInspectInput),
      async (c) => c.json(await SkillManager.inspectMarket(c.req.valid("query"))),
    )
    .post(
      "/skill/market/install",
      describeRoute({
        summary: "Install an inspected global Skill Market candidate",
        description: "Install exactly one candidate only when its current content matches the inspected digest.",
        operationId: "global.skill.market.install",
        responses: {
          200: {
            description: "Installed Skill Market candidate",
            content: { "application/json": { schema: resolver(SkillManager.MarketInstallResult) } },
          },
          ...errors(400, 502),
          400: SkillMarketInputErrorResponse,
        },
      }),
      validator("json", SkillManager.MarketInstallInput),
      async (c) => c.json(await SkillManager.installMarket(c.req.valid("json"))),
    )
    .post(
      "/skill/install",
      describeRoute({
        summary: "Install a global Skill market source",
        description: "Install a git or URL Skill source into global configuration without an active project.",
        operationId: "global.skill.install",
        responses: {
          200: {
            description: "Installed Skill source",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    source: z.string(),
                    path: z.string().optional(),
                    kind: z.enum(["url", "git"]),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        SkillManager.InstallInput.extend({
          kind: z.enum(["url", "git"]),
        }),
      ),
      async (c) => c.json(await SkillManager.install(c.req.valid("json"))),
    )
    .get(
      "/projects/discover",
      describeRoute({
        summary: "Discover local OpenCorvus projects",
        description:
          "List registered OpenCorvus project directories together with projects discovered in the server launch directory and its direct children. This is a control-plane discovery route and does not require an active project directory.",
        operationId: "global.projects.discover",
        responses: {
          200: {
            description: "Discovered projects",
            content: {
              "application/json": {
                schema: resolver(Project.Discovery),
              },
            },
          },
          ...errors(400, 500),
        },
      }),
      async (c) => c.json(await Project.discoverFromLaunchDirectory()),
    )
    .get(
      "/projects/check-directory",
      describeRoute({
        summary: "Check an existing workspace directory",
        description: "Resolve an explicitly supplied absolute directory on the server without registering a project or opening a workspace.",
        operationId: "global.projects.checkDirectory",
        responses: {
          200: {
            description: "Existing workspace directory",
            content: { "application/json": { schema: resolver(z.object({ directory: z.string() })) } },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid or unavailable directory",
            "ProjectDirectoryIntegrityError",
            "InvalidDirectoryError",
          ),
          ...errors(500),
        },
      }),
      validator("query", z.object({
        path: z.string().trim().min(1).refine((value) => isAbsolute(Filesystem.windowsPath(value)), {
          message: "Expected an absolute server directory",
        }),
      })),
      async (c) => c.json({ directory: await Project.inspectWorkspaceDirectory(c.req.valid("query").path) }),
    )
    .post(
      "/projects/anonymous",
      describeRoute({
        summary: "Create an anonymous project",
        description:
          "Create a dated anonymous Git project under the server-owned OpenCorvus application-data directory for a connected UI without an explicit project.",
        operationId: "global.projects.anonymous",
        responses: {
          201: {
            description: "Anonymous project",
            content: {
              "application/json": {
                schema: resolver(ImplicitProject.Anonymous),
              },
            },
          },
        },
      }),
      async (c) => c.json(ImplicitProject.Anonymous.parse(await ImplicitProject.create()), 201),
    )
    .get(
      "/event",
      describeRoute({
        summary: "Get global events",
        description: "Subscribe to global events from the OpenCorvus system using server-sent events.",
        operationId: "global.event",
        responses: {
          200: {
            description: "Event stream",
            content: {
              "text/event-stream": {
                schema: resolver(
                  z
                    .object({
                      directory: z.string(),
                      payload: BusEvent.payloads(),
                    })
                    .meta({
                      ref: "GlobalEvent",
                    }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        log.info("global event connected")
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream, bind) => {
          let heartbeat: ReturnType<typeof setInterval> | undefined
          let finishStream = () => {}
          let closed = false
          const cleanup = (input?: { closeStream?: boolean; error?: unknown }) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            GlobalBus.off("event", handler)
            if (input?.error) {
              log.warn("global event stream write failed", { error: errorMessage(input.error) })
            }
            if (input?.closeStream) stream.close()
            finishStream()
          }
          const finished = new Promise<void>((resolve) => {
            finishStream = resolve
          })
          let handler = (_event: any) => {}
          const writeData = (data: string) => {
            if (closed) return Promise.resolve()
            return stream.writeSSE({ data }).catch((error) => {
              cleanup({ closeStream: true, error })
            })
          }
          handler = bind((event: any) => {
            if (toolProgressSuperseded(event.payload)) return
            void writeData(JSON.stringify(event))
          })
          try {
            await writeData(JSON.stringify(globalEnvelope("global", ServerEvent.Connected, {})))
            if (closed) return
            GlobalBus.on("event", handler)

            // Send heartbeat every 10s to prevent stalled proxy streams.
            heartbeat = setInterval(
              bind(() => {
                void writeData(JSON.stringify(globalEnvelope("global", ServerEvent.Heartbeat, {})))
              }),
              10_000,
            )
            heartbeat.unref?.()

            stream.onAbort(() => {
              cleanup()
              log.info("global event disconnected")
            })
            await finished
          } finally {
            cleanup()
          }
        })
      },
    )
    .get(
      "/config",
      describeRoute({
        summary: "Get global configuration",
        description: "Retrieve the current global OpenCorvus configuration settings and preferences.",
        operationId: "global.config.get",
        responses: {
          200: {
            description: "Get global config info",
            content: {
              "application/json": {
                schema: resolver(Config.Info),
              },
            },
          },
          409: namedErrorResponse("Non-canonical configuration file", "NonCanonicalConfigFileError"),
        },
      }),
      async (c) => {
        return c.json(await Config.getGlobal())
      },
    )
    .patch(
      "/config",
      describeRoute({
        summary: "Update global configuration",
        description: "Update global OpenCorvus configuration settings and preferences.",
        operationId: "global.config.update",
        responses: {
          200: {
            description: "Successfully updated global config",
            content: {
              "application/json": {
                schema: resolver(Config.Info),
              },
            },
          },
          ...errors(400),
          409: namedErrorResponse("Non-canonical configuration file", "NonCanonicalConfigFileError"),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("json", z.record(z.string(), z.unknown())),
      async (c) => {
        const partial = c.req.valid("json") as Config.ProjectMergePatch
        try {
          Config.assertNoProjectOwnedConfig(partial)
        } catch (error) {
          return c.json(badRequestBody(error instanceof Error ? error.message : String(error)), 400)
        }
        try {
          const next = await updateGlobalConfigPatch(partial)
          return c.json(next)
        } catch (error) {
          if (error instanceof Config.GlobalConfigCommittedReconcileError) {
            return c.json(Config.committedMutationReceipt(error), 409)
          }
          if (ConfigCandidateValidationError.isInstance(error)) {
            return c.json(badRequestBody(error.data.message), 400)
          }
          if (Config.InvalidError.isInstance(error)) {
            const issues = error.data.issues ?? []
            if (!issues) throw error
            const message = issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ")
            return c.json(badRequestBody(`global config: ${message}`), 400)
          }
          throw error
        }
      },
    )
    .get(
      "/user-memory",
      describeRoute({
        summary: "Get personal preferences (Global USER_MEMORY.MD) and explicit preference notes",
        operationId: "global.userMemory.get",
        responses: {
          200: {
            description: "Personal preferences document and explicit notes",
            content: {
              "application/json": {
                schema: resolver(GlobalUserMemoryDocumentSchema),
              },
            },
          },
        },
      }),
      async (c) => {
        const cfg = await Config.getGlobal().catch(() => undefined)
        return c.json(GlobalUserMemory.read({ tokenLimit: cfg?.experimental?.memory?.global_token_limit }))
      },
    )
    .put(
      "/user-memory",
      describeRoute({
        summary: "Directly update personal preferences Markdown with optimistic revision check",
        operationId: "global.userMemory.update",
        responses: {
          200: {
            description: "Updated personal preferences document",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .object({
                      document: GlobalUserMemoryDocumentSchema,
                    })
                    .strict(),
                ),
              },
            },
          },
          ...errors(400),
          409: namedErrorResponse(
            "Personal preferences were modified concurrently",
            "GlobalUserMemoryUpdateConflictError",
          ),
        },
      }),
      validator(
        "json",
        z
          .object({
            content: z.string().max(32_000),
            expectedRevision: z.number().int().nonnegative(),
          })
          .strict(),
      ),
      async (c) => {
        const { content, expectedRevision } = c.req.valid("json")
        const cfg = await Config.getGlobal().catch(() => undefined)
        const tokenLimit = cfg?.experimental?.memory?.global_token_limit
        try {
          const document = GlobalUserMemory.updateContent({
            content,
            expectedRevision,
            tokenLimit,
          })
          return c.json({ document })
        } catch (error) {
          if (error instanceof GlobalUserMemory.UpdateConflictError) {
            return c.json(
              {
                name: "GlobalUserMemoryUpdateConflictError" as const,
                data: {
                  message: error.message,
                  expectedRevision: error.expectedRevision,
                  actualRevision: error.actualRevision,
                },
              },
              409,
            )
          }
          if (error instanceof GlobalUserMemory.CapacityExceededError) {
            return c.json(badRequestBody(error.message), 400)
          }
          return c.json(badRequestBody(errorMessage(error)), 400)
        }
      },
    )
    .post(
      "/user-memory/notes",
      describeRoute({
        summary: "Add an explicit cross-project user preference note to Global USER_MEMORY.MD",
        operationId: "global.userMemory.addNote",
        responses: {
          200: {
            description: "Created global preference note and updated document",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .object({
                      note: GlobalUserMemoryNoteSchema,
                      organize: z.object({ status: z.string(), revision: z.number().int().nonnegative() }),
                      document: GlobalUserMemoryDocumentSchema,
                    })
                    .strict(),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", z.object({ content: z.string().trim().min(1).max(4000) }).strict()),
      async (c) => {
        const { content } = c.req.valid("json")
        let note: GlobalUserMemory.GlobalNoteRecord
        try {
          note = GlobalUserMemory.addNote({ content })
        } catch (error) {
          return c.json(badRequestBody(errorMessage(error)), 400)
        }
        const organize = await GlobalUserMemory.organize().catch(() => ({
          status: "retry_wait",
          revision: GlobalUserMemory.read().revision,
        }))
        return c.json({
          note,
          organize,
          document: GlobalUserMemory.read(),
        })
      },
    )
    .delete(
      "/user-memory/notes/:noteID",
      describeRoute({
        summary: "Delete an explicit cross-project user preference note and reconcile Global USER_MEMORY.MD",
        operationId: "global.userMemory.deleteNote",
        responses: {
          200: {
            description: "Deletion receipt and updated Global USER_MEMORY.MD",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .object({
                      deleted: z.boolean(),
                      organize: z.object({ status: z.string(), revision: z.number().int().nonnegative() }),
                      document: GlobalUserMemoryDocumentSchema,
                    })
                    .strict(),
                ),
              },
            },
          },
        },
      }),
      validator("param", z.object({ noteID: z.string().trim().min(1) })),
      async (c) => {
        const { noteID } = c.req.valid("param")
        const deleted = GlobalUserMemory.removeNote(noteID)
        const organize = deleted
          ? await GlobalUserMemory.organize().catch(() => ({
              status: "retry_wait",
              revision: GlobalUserMemory.read().revision,
            }))
          : { status: GlobalUserMemory.read().status, revision: GlobalUserMemory.read().revision }
        return c.json({
          deleted,
          organize,
          document: GlobalUserMemory.read(),
        })
      },
    )
    .post(
      "/user-memory/organize",
      describeRoute({
        summary: "Consolidate Global USER_MEMORY.MD from active cross-project preference signals and notes",
        operationId: "global.userMemory.organize",
        responses: {
          200: {
            description: "Global USER_MEMORY.MD consolidation receipt",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .object({
                      result: z.object({ status: z.string(), revision: z.number().int().nonnegative() }),
                      document: GlobalUserMemoryDocumentSchema,
                    })
                    .strict(),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        const result = await GlobalUserMemory.organize()
        const cfg = await Config.getGlobal().catch(() => undefined)
        return c.json({
          result,
          document: GlobalUserMemory.read({ tokenLimit: cfg?.experimental?.memory?.global_token_limit }),
        })
      },
    )
    .get(
      "/welcome-suggestions",
      describeRoute({
        summary: "Read cached personalized quick-start suggestions for the Welcome Page",
        operationId: "global.welcomeSuggestions.get",
        responses: {
          200: {
            description: "Instant cached personalized or curated starter welcome suggestions",
            content: {
              "application/json": {
                schema: resolver(WelcomeSuggestionsResponseSchema),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        z
          .object({
            directory: z.string().optional(),
            locale: z.string().optional(),
            launchMode: WelcomeSuggestionLaunchModeSchema.optional(),
          })
          .strict(),
      ),
      async (c) => {
        const query = c.req.valid("query")
        return c.json(
          WelcomeSuggestions.get({
            directory: query.directory,
            locale: query.locale,
            launchMode: query.launchMode,
          }),
        )
      },
    )
    .post(
      "/welcome-suggestions/refresh",
      describeRoute({
        summary: "Synthesize or refresh personalized quick-start suggestions for the Welcome Page",
        operationId: "global.welcomeSuggestions.refresh",
        responses: {
          200: {
            description: "Refreshed welcome suggestions",
            content: {
              "application/json": {
                schema: resolver(WelcomeSuggestionsResponseSchema),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "json",
        z
          .object({
            directory: z.string().optional(),
            locale: z.string().optional(),
            launchMode: WelcomeSuggestionLaunchModeSchema.optional(),
            force: z.boolean().optional(),
          })
          .strict(),
      ),
      async (c) => {
        const body = c.req.valid("json")
        const refreshed = await WelcomeSuggestions.refresh({
          directory: body.directory,
          locale: body.locale,
          launchMode: body.launchMode,
          force: body.force,
          abort: c.req.raw.signal,
        })
        return c.json(refreshed)
      },
    )
    .get(
      "/web-embed-probe",
      describeRoute({
        summary: "Inspect whether an HTTP(S) URL permits browser iframe embedding",
        description:
          "Probe response X-Frame-Options, Content-Security-Policy frame-ancestors, and HTML metadata for web UI Right Dock previews.",
        operationId: "global.webEmbedProbe",
        responses: {
          200: {
            description: "Web embed policy and page metadata",
            content: {
              "application/json": {
                schema: resolver(WebEmbedProbeResultSchema),
              },
            },
          },
          400: {
            description: "Invalid probe URL",
            content: {
              "application/json": {
                schema: resolver(BAD_REQUEST_SCHEMA),
              },
            },
          },
        },
      }),
      validator(
        "query",
        z.object({
          url: z.string().trim().min(1),
          viewerOrigin: z.string().trim().min(1).optional(),
        }),
      ),
      async (c) => {
        const { url, viewerOrigin } = c.req.valid("query")
        try {
          const result = await probeWebEmbedUrl({
            url,
            viewerOrigin,
            signal: c.req.raw.signal,
          })
          return c.json(result)
        } catch (error) {
          if (error instanceof WebEmbedProbeInvalidUrlError) {
            return c.json(badRequestBody(error.message), 400)
          }
          throw error
        }
      },
    )
    .post(
      "/dispose",
      describeRoute({
        summary: "Dispose instance",
        description: "Clean up and dispose all OpenCorvus instances, releasing all resources.",
        operationId: "global.dispose",
        responses: {
          200: {
            description: "Global disposed",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          409: OwnedPromptControllersResponse,
        },
      }),
      async (c) => {
        const { ownedPromptControllersError, hasAnyOwnedPromptControllers } = await import("@/engine/runtime")
        if (hasAnyOwnedPromptControllers()) {
          throw ownedPromptControllersError("global.dispose")
        }
        await Instance.disposeAll()
        GlobalBus.emit("event", {
          directory: "global",
          payload: {
            type: ServerEvent.Disposed.type,
            properties: {},
          },
        })
        return c.json(true)
      },
    )
    .route("/browser-extension", BrowserExtensionRoutes())
    .route("/rsi", createRsiRoutes("global")),
)
