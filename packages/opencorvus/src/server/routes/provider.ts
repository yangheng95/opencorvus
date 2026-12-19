import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { Config } from "../../config/config"
import { Auth } from "../../auth"
import { Provider } from "../../provider/provider"
import { ProviderDiscovery } from "../../provider/discovery"
import { discoverProviderModels, ProviderConnectionTestResult, testProviderConnection } from "../../provider/operations"
import { NativeAgentRegistryLifecycle } from "@/agent/native-agent-registry-lifecycle"
import { ProviderAuth } from "../../provider/auth"
import { ProviderOAuthFlowStore } from "../../provider/oauth-flow-store"
import { ProviderRemovalReceipt, removeProvider } from "../../provider/removal"
import { AuthReadUnavailableResponse, BAD_REQUEST_SCHEMA, badRequestOrNamedErrorResponse, errors } from "../error"
import { lazy } from "@opencorvus-ai/util/lazy"
import { settleCanonicalProviderCatalogInvalidation, settleProviderRefreshInvalidation } from "../provider-refresh"
import { ProviderAccountUsage } from "../../provider/account-usage"

const ProviderAuthMutationResponse = z
  .object({
    ok: z.literal(true),
    issues: Provider.LoadIssue.array(),
  })
  .strict()

export const ProviderRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List providers",
        description: "Get a list of all available AI providers, including both available and connected ones.",
        operationId: "provider.list",
        responses: {
          200: {
            description: "List of providers",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    all: Provider.Info.array(),
                    default: z.record(z.string(), z.string()),
                    connected: z.array(z.string()),
                    accountUsage: ProviderAccountUsage.Capabilities,
                    issues: Provider.LoadIssue.array(),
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
        const config = await Config.get().catch((error) => {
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

        // Source the complete provider database so locally registered
        // providers remain visible before credentials are configured.
        const loaded = await Provider.catalog({ config, configAvailable })
        const allProviders = loaded.database
        const filteredProviders: Record<string, (typeof allProviders)[string]> = {}
        for (const [key, value] of Object.entries(allProviders)) {
          if ((enabled ? enabled.has(key) : true) && !disabled.has(key)) {
            filteredProviders[key] = value
          }
        }

        const connected = loaded.providers
        const providers = Object.assign(filteredProviders, connected)
        return c.json({
          all: Object.values(providers),
          default: Object.fromEntries(
            Object.entries(providers).flatMap(([k, item]) => {
              const first = Provider.sort(Object.values(item.models))[0]
              return first ? [[k, first.id]] : []
            }),
          ),
          connected: Object.keys(connected),
          accountUsage: ProviderAccountUsage.capabilities(),
          issues: Provider.dedupeLoadIssues([...configIssues, ...loaded.issues]),
        })
      },
    )
    .get(
      "/auth",
      describeRoute({
        summary: "Get provider auth methods",
        description: "Retrieve available authentication methods for all AI providers.",
        operationId: "provider.auth",
        responses: {
          200: {
            description: "Provider auth methods",
            content: {
              "application/json": {
                schema: resolver(z.record(z.string(), z.array(ProviderAuth.Method))),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await ProviderAuth.methods())
      },
    )
    .get(
      "/discovery",
      describeRoute({
        summary: "Scan local Provider credentials, CLIs, and local model runtimes",
        description:
          "Read-only local scan of active environment variables, static shell/registry declarations, external AI/Cloud CLIs, and loopback local runtimes (Ollama and LM Studio). Never exposes raw or partial secret values.",
        operationId: "provider.discovery.scan",
        responses: {
          200: {
            description: "Local Provider discovery report",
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
        return c.json(await ProviderDiscovery.scan({ scope: "project", refresh: refresh === "true" }))
      },
    )
    .post(
      "/discovery/activate",
      describeRoute({
        summary: "Activate a discovered local Provider credential or runtime",
        description:
          "Commit an operator-confirmed local credential or loopback local runtime into user-global credentials/configuration and refresh active Provider catalogs.",
        operationId: "provider.discovery.activate",
        responses: {
          200: {
            description: "Provider discovery activation receipt",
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
            scope: "project",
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
      "/discovery/dismiss",
      describeRoute({
        summary: "Dismiss discovered Provider prompt fingerprints",
        description:
          "Persist dismissed discovery item fingerprints in user-global state so inline banners stay quiet until new credentials or models appear.",
        operationId: "provider.discovery.dismiss",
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
    .delete(
      "/:providerID",
      describeRoute({
        summary: "Delete a project provider",
        description:
          "Commit removal of the project provider declaration, provider model references, enabled or disabled references, and its saved credential under one durable mutation owner.",
        operationId: "provider.remove",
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
            scope: "project",
          }),
        ),
    )
    .post(
      "/refresh",
      describeRoute({
        summary: "Refresh the provider registry",
        description:
          "Pulls api.json from the configured registry URL and atomically replaces the durable canonical catalog declaration. Configured live model identities use the separate models refresh route. The runtime never refreshes implicitly.",
        operationId: "provider.refresh",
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
    .post(
      "/models/refresh",
      describeRoute({
        summary: "Refresh configured provider model lists",
        description:
          "Refresh live model identities for configured providers without refreshing the provider registry declaration, then reset provider state so downstream callers see the updated list.",
        operationId: "provider.models.refresh",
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
        const result = await Provider.refreshModels()
        if (result.ok) {
          const issues = await settleCanonicalProviderCatalogInvalidation()
          return c.json({ ...result, ...(issues.length > 0 ? { issues } : {}) })
        }
        return c.json(result)
      },
    )
    .get(
      "/:providerID/account-usage",
      describeRoute({
        summary: "Get Provider account usage",
        description:
          "Fetch the selected Provider's normalized account usage using server-owned credentials without exposing credentials to the Overlay.",
        operationId: "provider.account.usage",
        responses: {
          200: {
            description: "Provider account usage lookup result",
            content: {
              "application/json": {
                schema: resolver(ProviderAccountUsage.Response),
              },
            },
          },
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("param", z.object({ providerID: z.string().trim().min(1) })),
      async (c) => c.json(await ProviderAccountUsage.read(c.req.valid("param").providerID, await Config.get())),
    )
    .post(
      "/discover-models",
      describeRoute({
        summary: "Discover OpenAI-compatible provider models",
        description:
          "Fetches the explicit OpenAI-compatible /models endpoint for a user-supplied base URL. This route only runs when requested by the operator; provider startup remains offline-first.",
        operationId: "provider.discover.models",
        responses: {
          200: {
            description: "Discovered model IDs",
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
          api: z.string().min(1).meta({ description: "Provider API base URL, usually ending in /v1" }),
          apiKey: z.string().optional().meta({ description: "Optional API key used for model discovery" }),
          providerID: z
            .string()
            .optional()
            .meta({ description: "Optional provider ID whose saved auth key may be used" }),
          npm: z
            .string()
            .optional()
            .meta({ description: "Optional AI SDK package selector (e.g. @ai-sdk/openai-compatible, @ai-sdk/anthropic)" }),
        }),
      ),
      async (c) => {
        const result = await discoverProviderModels(c.req.valid("json"), {
          config: Config.get,
          global: false,
        })
        return c.json(result.body, result.status)
      },
    )
    .post(
      "/:providerID/test",
      describeRoute({
        summary: "Test provider connection",
        description: "Run a minimal live request against a provider using the selected or default model.",
        operationId: "provider.test",
        responses: {
          200: {
            description: "Provider test result",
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
      validator(
        "param",
        z.object({
          providerID: z.string().meta({ description: "Provider ID" }),
        }),
      ),
      validator(
        "json",
        z
          .object({
            modelID: z.string().optional(),
          })
          .optional(),
      ),
      async (c) => {
        const result = await testProviderConnection(c.req.valid("param").providerID, c.req.valid("json")?.modelID, {
          config: Config.get,
          global: false,
        })
        return c.json(result.body, result.status)
      },
    )
    .post(
      "/:providerID/auth/prompts",
      describeRoute({
        summary: "Get auth prompts",
        description: "Return the prompts needed for a specific authentication method.",
        operationId: "provider.auth.prompts",
        responses: {
          200: {
            description: "Auth prompts",
            content: {
              "application/json": {
                schema: resolver(ProviderAuth.Prompt.array()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "param",
        z.object({
          providerID: z.string().meta({ description: "Provider ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          method: z.number().meta({ description: "Auth method index" }),
          inputs: z.record(z.string(), z.string()).optional().meta({ description: "Already collected inputs" }),
        }),
      ),
      async (c) => {
        const providerID = c.req.valid("param").providerID
        const { method, inputs } = c.req.valid("json")
        const result = await ProviderAuth.prompts({ providerID, method, inputs })
        return c.json(result)
      },
    )
    .post(
      "/:providerID/auth/execute",
      describeRoute({
        summary: "Execute Provider credential auth method",
        description: "Execute an API or external credential method with collected inputs.",
        operationId: "provider.auth.execute",
        responses: {
          200: {
            description: "Auth executed successfully",
            content: {
              "application/json": {
                schema: resolver(ProviderAuthMutationResponse),
              },
            },
          },
          ...errors(400),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator(
        "param",
        z.object({
          providerID: z.string().meta({ description: "Provider ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          method: z.number().meta({ description: "Auth method index" }),
          inputs: z.record(z.string(), z.string()).optional().meta({ description: "Collected inputs" }),
        }),
      ),
      async (c) => {
        const providerID = c.req.valid("param").providerID
        const { method, inputs } = c.req.valid("json")
        await ProviderAuth.execute({ providerID, method, inputs })
        const issues = await settleProviderRefreshInvalidation([
          { phase: "cache.provider", run: Provider.reset },
          { phase: "cache.native-agents", run: NativeAgentRegistryLifecycle.reset },
        ])
        return c.json({ ok: true as const, issues })
      },
    )
    .post(
      "/:providerID/oauth/authorize",
      describeRoute({
        summary: "OAuth authorize",
        description: "Initiate OAuth authorization for a specific AI provider to get an authorization URL.",
        operationId: "provider.oauth.authorize",
        responses: {
          200: {
            description: "Authorization URL and method",
            content: {
              "application/json": {
                schema: resolver(ProviderAuth.Authorization),
              },
            },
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
      validator(
        "param",
        z.object({
          providerID: z.string().meta({ description: "Provider ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          method: z.number().meta({ description: "Auth method index" }),
          inputs: z.record(z.string(), z.string()).optional().meta({ description: "Collected inputs" }),
        }),
      ),
      async (c) => {
        const providerID = c.req.valid("param").providerID
        const { method, inputs } = c.req.valid("json")
        const result = await ProviderAuth.authorize({
          providerID,
          method,
          inputs,
        })
        return c.json(result)
      },
    )
    .post(
      "/:providerID/oauth/cancel",
      describeRoute({
        summary: "Cancel pending Provider authorization",
        description: "Release the exact pending OAuth occurrence before credential exchange starts.",
        operationId: "provider.oauth.cancel",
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
        return c.json(await ProviderAuth.cancel({ providerID, method, flowID }))
      },
    )
    .post(
      "/:providerID/oauth/callback",
      describeRoute({
        summary: "OAuth callback",
        description: "Handle the OAuth callback from a provider after user authorization.",
        operationId: "provider.oauth.callback",
        responses: {
          200: {
            description: "OAuth callback processed successfully",
            content: {
              "application/json": {
                schema: resolver(ProviderAuthMutationResponse),
              },
            },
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
      validator(
        "param",
        z.object({
          providerID: z.string().meta({ description: "Provider ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          method: z.number().meta({ description: "Auth method index" }),
          code: z.string().optional().meta({ description: "OAuth authorization code" }),
          flowID: ProviderOAuthFlowStore.FlowID.meta({ description: "Exact authorization flow occurrence to finish" }),
        }),
      ),
      async (c) => {
        const providerID = c.req.valid("param").providerID
        const { method, code, flowID } = c.req.valid("json")
        await ProviderAuth.callback({
          providerID,
          method,
          code,
          flowID,
        })
        const issues = await settleProviderRefreshInvalidation([
          { phase: "cache.provider", run: Provider.reset },
          { phase: "cache.native-agents", run: NativeAgentRegistryLifecycle.reset },
        ])
        return c.json({ ok: true as const, issues })
      },
    ),
)
