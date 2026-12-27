import { GlobalProviderRoutes } from "./global-provider-routes"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { isAbsolute } from "node:path"
import { validator } from "@/server/validator"
import z from "zod"
import { GlobalBus } from "@/bus/global"
import { PublicationRead } from "@/bus/publication-read"
import { Event as ServerEvent } from "../event"
import { Instance } from "../../project/instance"
import { Project } from "../../project/project"
import { serverHealth } from "../health"
import { Filesystem } from "../../util/filesystem"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Config } from "../../config/config"
import { redactConfigForDiagnostics } from "../../config/core"
import { ConfigCandidateValidationError } from "@/config/candidate-validation"
import { updateGlobalConfigPatch } from "../../config/update-global"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { NativeAgentInfoSchema } from "@/agent/native-agent-info"
import {
  AuthReadUnavailableResponse,
  BAD_REQUEST_SCHEMA,
  ConfigOrAuthReadUnavailableResponse,
  ConfigReadUnavailableResponse,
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
import {
  WelcomeSuggestionLaunchModeSchema,
  WelcomeSuggestions,
  WelcomeSuggestionsResponseSchema,
} from "@/memory/welcome-suggestions"
import { SkillManager } from "@/skill/manager"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { ExpertSquadCatalogPageSchema, ExpertSquadCatalogSearchQuerySchema } from "@/expert-squad/catalog"
import { MissionSkillCatalog } from "@/mission-skill/catalog"
import { Skill } from "@/skill/skill"
import { UsageStats } from "@/usage"
import {
  probeWebEmbedUrl,
  WebEmbedProbeInvalidUrlError,
  WebEmbedProbeResultSchema,
} from "../web-embed-probe"
import { createRsiRoutes } from "./rsi"
import { BrowserExtensionRoutes } from "./browser-extension"
import { GlobalAutomationRoutes } from "./global-automations"
import { GlobalMemoryRoutes } from "./global-memory"
import { GlobalEventRoutes } from "./global-events"

const GlobalConversationCreateRequest = z
  .object({
    requestID: z.string().trim().min(1).max(200).optional(),
    model: Config.ModelId.optional(),
    variant: z.string().trim().min(1).optional(),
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

const globalRoutes = lazy(() =>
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
      validator("json", GlobalConversationCreateRequest.optional()),
      async (c) =>
        c.json(
          await GlobalConversationService.createEmpty({
            experience: "chat",
            requestID: c.req.valid("json")?.requestID,
            model: c.req.valid("json")?.model,
            variant: c.req.valid("json")?.variant,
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
          400: badRequestOrNamedErrorResponse("Work creation rejected", "ProviderModelNotFoundError", "ConfigCandidateValidationError"),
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
            variant: c.req.valid("json")?.variant,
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
          "Read database availability, server version and the runtime-resolved database, data and home paths without opening SQLite.",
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
      async (c) => c.json(await serverHealth()),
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
    .route("/", GlobalProviderRoutes())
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
          400: {
            description: "Invalid global Skill source",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    BAD_REQUEST_SCHEMA,
                    z.object({
                      name: z.literal("SkillInvalidError"),
                      data: z.object({
                        path: z.string(),
                        message: z.string().optional(),
                        issues: z.array(z.record(z.string(), z.unknown())).optional(),
                      }),
                    }),
                  ]),
                ),
              },
            },
          },
        },
      }),
      validator(
        "json",
        SkillManager.InstallInput.extend({
          kind: z.enum(["url", "git"]),
        }).superRefine((input, ctx) => {
          SkillManager.refineInstallSource(input, ctx)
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
    .route("/", GlobalEventRoutes())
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
          409: namedErrorResponse(
            "Non-canonical or syntactically invalid configuration file",
            "NonCanonicalConfigFileError",
            "ConfigJsonError",
          ),
          503: ConfigReadUnavailableResponse,
        },
      }),
      async (c) => {
        return c.json(redactConfigForDiagnostics(await Config.getGlobal()))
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
          400: badRequestOrNamedErrorResponse(
            "Invalid global configuration patch or unknown model reference",
            "ProviderModelNotFoundError",
          ),
          409: namedErrorResponse(
            "Non-canonical or syntactically invalid configuration file, or committed configuration with pending reconciliation",
            "NonCanonicalConfigFileError",
            "ConfigJsonError",
            "GlobalConfigCommittedReconcileError",
          ),
          503: ConfigOrAuthReadUnavailableResponse,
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
          return c.json(redactConfigForDiagnostics(next))
        } catch (error) {
          if (error instanceof Config.GlobalConfigCommittedReconcileError) {
            return c.json(Config.committedMutationReceipt(error), 409)
          }
          if (ConfigCandidateValidationError.isInstance(error)) {
            return c.json(badRequestBody(error.data.message), 400)
          }
          if (Config.InvalidError.isInstance(error)) {
            const issues = error.data.issues ?? []
            const detail =
              issues.length > 0
                ? issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ")
                : error.data.message?.trim() || "invalid configuration"
            return c.json(badRequestBody(`global config: ${detail}`), 400)
          }
          throw error
        }
      },
    )
    .route("/", GlobalMemoryRoutes())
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
          await WelcomeSuggestions.get({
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
            selfOrigin: new URL(c.req.url).origin,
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
        const {
          ownedPromptControllersError,
          hasAnyOwnedPromptControllers,
          retireAllIdleStandbyPromptControllers,
        } = await import("@/engine/runtime")
        await retireAllIdleStandbyPromptControllers()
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

export const GlobalRoutes = Object.assign(() => globalRoutes(), {
  reset() {
    globalRoutes.reset()
    GlobalProviderRoutes.reset()
  },
})
