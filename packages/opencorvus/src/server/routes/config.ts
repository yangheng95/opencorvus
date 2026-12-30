import { rejectDuplicateJsonObjectKeys } from "../json-duplicate-key"
import { readSessionGenomePin } from "@/rsi/session-pin"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { Identifier } from "@/id/id"
import z from "zod"
import { Config } from "../../config/config"
import { redactConfigForDiagnostics } from "../../config/core"
import { LocalEnvironment } from "@/config/schema"
import { ProjectEnvironmentConflict } from "@/config/project-write"
import { ConfigCandidateValidationError } from "@/config/candidate-validation"
import { EffectiveConfig } from "@/config/effective"
import { EngineConfig } from "../../engine/config"
import { ConversationCapability } from "@/conversation/capability"
import { Provider } from "../../provider/provider"
import { PromptCatalog } from "../../config/prompt-catalog"
import { mapValues } from "remeda"
import {
  AuthReadUnavailableResponse,
  BAD_REQUEST_SCHEMA,
  badRequestBody,
  badRequestOrNamedErrorResponse,
  committedConfigReceiptSchema,
  ConfigOrAuthReadUnavailableResponse,
  errors,
  namedErrorResponse,
  StoredConfigConflictResponse,
} from "../error"
import { Instance } from "@/project/instance"
import { Log } from "../../util/log"
import { HttpEmptyQuery } from "../query-schema"
import { lazy } from "@opencorvus-ai/util/lazy"
import { testNetworkProxy } from "../../util/network-proxy-test"
import { assertActiveProjectSession } from "../active-project-session"

const ExpectedLocalEnvironmentSchema = LocalEnvironment.nullable()

const ProjectPatch = z
  .record(z.string(), z.unknown())
  .describe(
    "RFC 7396 JSON Merge Patch for project configuration. When local_environment is present, expectedLocalEnvironment (LocalEnvironment or null for creation) is required.",
  )
  .superRefine((body, ctx) => {
    const hasEnv = Object.hasOwn(body, "local_environment")
    const hasExpected = Object.hasOwn(body, "expectedLocalEnvironment")
    if (hasEnv !== hasExpected) {
      ctx.addIssue({
        code: "custom",
        path: ["expectedLocalEnvironment"],
        message: "A local_environment patch requires its expectedLocalEnvironment baseline (null for creation).",
      })
      return
    }
    if (!hasExpected) return
    const parsed = ExpectedLocalEnvironmentSchema.safeParse(body.expectedLocalEnvironment)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          ...issue,
          path: ["expectedLocalEnvironment", ...issue.path],
        })
      }
    }
  })

const log = Log.create({ service: "server" })

const NetworkProxyTestRequest = z
  .object({
    proxy: Config.NetworkProxy,
  })
  .strict()
  .meta({ ref: "NetworkProxyTestRequest" })

const NetworkProxyTestResponse = z
  .object({
    ok: z.boolean(),
    status: z.enum(["connected", "error"]),
    targetUrl: z.string(),
    statusCode: z.number().optional(),
    durationMs: z.number(),
    message: z.string(),
  })
  .meta({ ref: "NetworkProxyTestResponse" })

export function configResponse(raw: Config.Info) {
  const { max_executor_groups } = EngineConfig.fromAssistantConfig(raw.assistant)
  return redactConfigForDiagnostics({ ...raw, assistant: { ...raw.assistant, max_executor_groups } })
}

export const ConfigRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "Get configuration",
        description: "Retrieve the current OpenCorvus configuration settings and preferences.",
        operationId: "config.get",
        responses: {
          200: {
            description: "Get config info",
            content: {
              "application/json": {
                schema: resolver(Config.Info),
              },
            },
          },
          ...errors(400),
          409: StoredConfigConflictResponse,
          503: ConfigOrAuthReadUnavailableResponse,
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        return c.json(configResponse(await Config.get()))
      },
    )
    .patch(
      "/",
      describeRoute({
        summary: "Update configuration (JSON Merge Patch)",
        description:
          "Apply a JSON Merge Patch. For local_environment supply expectedLocalEnvironment alongside the patch (null for creation). Only the fields touched by the patch are compared.",
        operationId: "config.update",
        responses: {
          200: {
            description: "Successfully updated config",
            content: {
              "application/json": {
                schema: resolver(Config.Info),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid configuration patch or unknown model reference",
            "ProviderModelNotFoundError",
          ),
          409: namedErrorResponse(
            "Configuration location, syntax, schema, environment baseline, active scheduled automation provider dependency, or post-write reconciliation conflict",
            ProjectEnvironmentConflict.Schema,
            "NonCanonicalConfigFileError",
            z.object(Config.JsonError.Schema.shape),
            "ConfigInvalidError",
            "ProviderInUseByAutomationError",
            committedConfigReceiptSchema("ProjectConfigCommittedReconcileError"),
          ),
          503: ConfigOrAuthReadUnavailableResponse,
        },
      }),
      // RFC 7396 patches can contain null deletion sentinels, so validate the
      // fully merged candidate instead of attempting to parse the sparse patch.
      validator("query", HttpEmptyQuery),
      rejectDuplicateJsonObjectKeys,
      validator("json", ProjectPatch),
      async (c) => {
        const rawBody = c.req.valid("json")
        const expectedLocalEnvironment = Object.hasOwn(rawBody, "expectedLocalEnvironment")
          ? ExpectedLocalEnvironmentSchema.parse(rawBody.expectedLocalEnvironment)
          : undefined
        const { expectedLocalEnvironment: _expected, ...partial } = rawBody
        try {
          const previous = await Config.get()
          const updated = await Config.updateProjectPatch(partial, undefined, expectedLocalEnvironment)
          const removedProviders = Object.keys(previous.provider ?? {}).filter(
            (id) => !Object.hasOwn(updated.provider ?? {}, id),
          )
          if (removedProviders.length > 0) {
            const { clearRemovedProviderSessionOverlays } = await import("@/provider/removal")
            for (const providerID of removedProviders) {
              clearRemovedProviderSessionOverlays(Instance.project.id, Instance.directory, providerID)
            }
          }
          return c.json(configResponse(updated))
        } catch (error) {
          if (Config.ProjectConfigDisabledError.isInstance(error)) {
            return c.json(badRequestBody(error.data.message), 400)
          }
          if (ProjectEnvironmentConflict.isInstance(error)) return c.json(error.toObject(), 409)
          if (error instanceof Config.ProjectConfigCommittedReconcileError) {
            return c.json(Config.committedMutationReceipt(error), 409)
          }
          if (ConversationCapability.InvalidAssignmentError.isInstance(error)) {
            return c.json(badRequestBody(error.data.message), 400)
          }
          if (ConfigCandidateValidationError.isInstance(error)) {
            return c.json(badRequestBody(error.data.message), 400)
          }
          throw error
        }
      },
    )
    .post(
      "/proxy/test",
      describeRoute({
        summary: "Test network proxy",
        description:
          "Run a single HTTP request through the submitted network.proxy settings. This uses the edited proxy draft directly and never falls back to a direct request.",
        operationId: "config.proxy.test",
        responses: {
          200: {
            description: "Proxy test result",
            content: {
              "application/json": {
                schema: resolver(NetworkProxyTestResponse),
              },
            },
          },
          400: {
            description: "Invalid request or proxy test draft",
            content: {
              "application/json": {
                schema: resolver(z.union([BAD_REQUEST_SCHEMA, NetworkProxyTestResponse])),
              },
            },
          },
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", NetworkProxyTestRequest),
      async (c) => {
        const { proxy } = c.req.valid("json")
        const result = await testNetworkProxy(proxy)
        if (!proxy.url?.trim()) return c.json(result, 400)
        return c.json(result)
      },
    )
    .get(
      "/prompt",
      describeRoute({
        summary: "List prompt catalog",
        description:
          "Returns all configurable prompt slots (system-scope and agent-scope) with their defaults and any user overrides from config.",
        operationId: "config.prompt",
        responses: {
          200: {
            description: "Prompt catalog entries",
            content: {
              "application/json": {
                schema: resolver(z.array(PromptCatalog.EntrySchema)),
              },
            },
          },
          ...errors(400, 404),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator(
        "query",
        z
          .object({
            sessionID: Identifier.schema("session")
              .optional()
              .meta({ description: "Optional root or child session id for session-effective prompt catalog view" }),
          })
          .strict(),
      ),
      async (c) => {
        const query = c.req.valid("query")
        if (!query.sessionID) return c.json(await PromptCatalog.list())
        await assertActiveProjectSession(query.sessionID)
        const config = await EffectiveConfig.effective({ sessionID: query.sessionID })
        const pin = readSessionGenomePin(query.sessionID)
        const list = () => PromptCatalog.list({ config })
        return c.json(await (pin ? GenomeTreeCache.providePin(pin, list) : list()))
      },
    )
    .get(
      "/providers",
      describeRoute({
        summary: "List config providers",
        description: "Get a list of all configured AI providers and their default models.",
        operationId: "config.providers",
        responses: {
          200: {
            description: "List of providers",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    providers: Provider.Info.array(),
                    default: z.record(z.string(), z.string()),
                  }),
                ),
              },
            },
          },
          ...errors(400),
          409: StoredConfigConflictResponse,
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        using _ = log.time("providers")
        const providers = await Provider.list().then((x) => mapValues(x, (item) => Provider.publicProvider(item)))
        return c.json({
          providers: Object.values(providers),
          default: Object.fromEntries(
            Object.entries(providers).flatMap(([id, item]) => {
              const first = Provider.selectDefaultChatModel(Object.values(item.models))
              return first ? [[id, first.id]] : []
            }),
          ),
        })
      },
    ),
)
