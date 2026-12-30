import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import { HttpEmptyQuery } from "../query-schema"
import z from "zod"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Config } from "../../config/config"
import { publicProviderCatalog } from "../provider-catalog"
import { Provider } from "../../provider/provider"
import { Auth } from "@/auth"
import { ProviderAuth } from "../../provider/auth"
import { ProviderDiscovery } from "../../provider/discovery"
import { McpDiscovery } from "../../mcp/discovery"
import { ProviderOAuthFlowStore } from "../../provider/oauth-flow-store"
import { ProviderRemovalReceipt, removeProvider } from "../../provider/removal"
import {
  discoverProviderModels,
  DiscoverProviderModelsInput,
  DiscoverProviderModelsResult,
  ProviderAuthMethodIndex,
  ProviderAuthMethodInput,
  ProviderConnectionTestInput,
  ProviderConnectionTestResult,
  testProviderConnection,
} from "../../provider/operations"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { AuthReadUnavailableResponse, BAD_REQUEST_SCHEMA, badRequestOrNamedErrorResponse, errors, namedErrorResponse } from "../error"
import {
  providerRefreshResponse,
  ProviderAuthMutationResponse,
  ProviderCatalogRefreshResponse,
  ProviderModelsRefreshResponse,
  settleCanonicalProviderCatalogInvalidation,
  settleProviderRefreshInvalidation,
} from "../provider-refresh"
import { ProviderAccountUsage } from "@/provider/account-usage"

const ProviderIDParam = z.object({
  providerID: z
    .string()
    .min(1)
    .regex(/\S/, "providerID must contain non-whitespace characters")
    .meta({ description: "Provider ID" }),
})

export const GlobalProviderRoutes = lazy(() =>
  new Hono()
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
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        return c.json({ catalog: await publicProviderCatalog("global") })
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
          ...errors(400),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          providerID: z
            .string()
            .min(1)
            .regex(/\S/, "providerID must contain non-whitespace characters"),
        }),
      ),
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
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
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
      validator("query", z.object({ refresh: z.enum(["true", "false"]).optional() }).strict()),
      async (c) => {
        const { refresh } = c.req.valid("query")
        return c.json(await ProviderDiscovery.scanForConfirmation({ scope: "global", refresh: refresh === "true" }))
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
          409: {
            description: "Inspected provider candidate changed",
            content: { "application/json": { schema: resolver(ProviderDiscovery.StaleSelectionError.Schema) } },
          },
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ProviderDiscovery.ActivationInput),
      async (c) => {
        try {
          const result = await ProviderDiscovery.activate({
            ...c.req.valid("json"),
            scope: "global",
            invalidate: settleCanonicalProviderCatalogInvalidation,
          })
          return c.json(result)
        } catch (error) {
          if (ProviderDiscovery.StaleSelectionError.isInstance(error)) return c.json(error.toObject(), 409)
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
      validator("query", HttpEmptyQuery),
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
      validator("query", z.object({ refresh: z.enum(["true", "false"]).optional() }).strict()),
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
          409: namedErrorResponse(
            "External MCP discovery target changed since scan",
            "McpDiscoveryTargetChangedError",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", McpDiscovery.ImportInput),
      async (c) => {
        try {
          return c.json(await McpDiscovery.importItems({ scope: "global", request: c.req.valid("json") }))
        } catch (error) {
          if (McpDiscovery.TargetChangedError.isInstance(error)) {
            return c.json(error.toObject(), 409)
          }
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
      validator("query", HttpEmptyQuery),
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
          400: badRequestOrNamedErrorResponse(
            "Provider auth prompt request rejected",
            "ProviderAuthProviderNotFound",
            "ProviderAuthMethodNotFound",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", ProviderIDParam),
      validator("json", ProviderAuthMethodInput),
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
            content: { "application/json": { schema: resolver(ProviderAuthMutationResponse) } },
          },
          400: badRequestOrNamedErrorResponse(
            "Provider auth execution request rejected",
            "ProviderAuthProviderNotFound",
            "ProviderAuthMethodNotFound",
            "ProviderAuthMethodExecutionTypeMismatch",
            "ProviderAuthExecuteFailed",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", ProviderIDParam),
      validator("json", ProviderAuthMethodInput),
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
      validator("query", HttpEmptyQuery),
      validator("param", ProviderIDParam),
      validator("json", ProviderAuthMethodInput),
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
          400: badRequestOrNamedErrorResponse(
            "Provider OAuth cancel request rejected or pending flow missing",
            "ProviderAuthOauthMissing",
          ),
          409: badRequestOrNamedErrorResponse(
            "Provider OAuth exchange is already active",
            "ProviderAuthOAuthExchangeActiveError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", ProviderIDParam),
      validator("json", z.object({ method: ProviderAuthMethodIndex, flowID: ProviderOAuthFlowStore.FlowID }).strict()),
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
            content: { "application/json": { schema: resolver(ProviderAuthMutationResponse) } },
          },
          400: badRequestOrNamedErrorResponse(
            "Provider OAuth callback request rejected or pending flow missing",
            "ProviderAuthOauthMissing",
          ),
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
      validator("query", HttpEmptyQuery),
      validator("param", ProviderIDParam),
      validator(
        "json",
        z
          .object({
            method: ProviderAuthMethodIndex,
            code: z.string().optional(),
            flowID: ProviderOAuthFlowStore.FlowID,
          })
          .strict(),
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
                schema: resolver(DiscoverProviderModelsResult),
              },
            },
          },
          400: {
            description: "Invalid discovery request or API base URL",
            content: {
              "application/json": {
                schema: resolver(z.union([BAD_REQUEST_SCHEMA, DiscoverProviderModelsResult])),
              },
            },
          },
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", DiscoverProviderModelsInput),
      async (c) => {
        const result = await discoverProviderModels(c.req.valid("json"), {
          signal: c.req.raw.signal,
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
      validator("query", HttpEmptyQuery),
      validator("param", ProviderIDParam),
      validator("json", ProviderConnectionTestInput.optional()),
      async (c) => {
        const result = await testProviderConnection(c.req.valid("param").providerID, c.req.valid("json")?.modelID, {
          protocol: c.req.valid("json")?.protocol,
          npm: c.req.valid("json")?.npm,
          signal: c.req.raw.signal,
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
                schema: resolver(ProviderCatalogRefreshResponse),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        return c.json(await providerRefreshResponse(await Provider.refreshCatalog()))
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
          400: badRequestOrNamedErrorResponse(
            "Invalid provider removal or unresolved model reference after removal",
            Provider.ModelNotFoundError.Schema,
            Auth.InvalidProviderKeyError.Schema,
          ),
          409: namedErrorResponse(
            "Provider is still referenced by active scheduled automations",
            "ProviderInUseByAutomationError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "param",
        z.object({
          providerID: z
            .string()
            .min(1)
            .regex(/\S/, "providerID must contain non-whitespace characters"),
        }),
      ),
      validateEmptyOptionalJsonBody,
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
        summary: "Refresh global built-in opencorvus provider model list",
        description:
          "Refresh live model identities for the built-in opencorvus provider from saved global credentials via /v1/models and /v1/model/info without requiring an active project or refreshing the provider registry declaration. For custom OpenAI-compatible providers, use POST /global/providers/discover-models.",
        operationId: "global.providers.models.refresh",
        responses: {
          200: {
            description: "Refresh result",
            content: {
              "application/json": {
                schema: resolver(ProviderModelsRefreshResponse),
              },
            },
          },
          ...errors(400),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        return c.json(await providerRefreshResponse(await Provider.refreshModels(await Config.getGlobal())))
      },
    ),
)
