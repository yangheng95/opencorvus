import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import z from "zod"
import { NativeAgentRegistryLifecycle } from "@/agent/native-agent-registry-lifecycle"
import { Auth } from "@/auth"
import { assertAuthDisconnectAllowedByAutomations } from "@/config/automation-model-dependencies"
import { Provider } from "@/provider/provider"
import { ProviderAuth } from "@/provider/auth"
import { AuthReadUnavailableResponse, badRequestOrNamedErrorResponse, errors, namedErrorResponse } from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { lazy } from "@opencorvus-ai/util/lazy"
import { settleProviderRefreshInvalidation } from "../provider-refresh"

const AuthMutationResponse = z
  .object({
    ok: z.literal(true),
    issues: Provider.LoadIssue.array(),
  })
  .strict()

const AuthSetProviderIDParam = z.object({
  providerID: Auth.ProviderKeySchema,
})

const AuthRemoveProviderIDParam = z.object({
  providerID: Auth.RemovalProviderKeySchema,
})

export const AuthRoutes = lazy(() =>
  new Hono()
    .put(
      "/:providerID",
      describeRoute({
        summary: "Set auth credentials",
        description: "Set authentication credentials",
        operationId: "auth.set",
        responses: {
          200: {
            description: "Successfully set authentication credentials",
            content: {
              "application/json": {
                schema: resolver(AuthMutationResponse),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid auth credential request or provider key",
            Auth.InvalidProviderKeyError.Schema,
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", AuthSetProviderIDParam),
      validator("json", Auth.Info),
      async (c) => {
        const providerID = c.req.valid("param").providerID
        const info = c.req.valid("json")
        await Auth.set(providerID, info)
        const issues = await settleProviderRefreshInvalidation([
          { phase: "cache.provider", run: Provider.resetAll },
          { phase: "cache.native-agents", run: NativeAgentRegistryLifecycle.resetAll },
        ])
        return c.json({ ok: true as const, issues })
      },
    )
    .delete(
      "/:providerID",
      describeRoute({
        summary: "Remove auth credentials",
        description: "Remove authentication credentials",
        operationId: "auth.remove",
        responses: {
          200: {
            description: "Successfully removed authentication credentials",
            content: {
              "application/json": {
                schema: resolver(AuthMutationResponse),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid provider key",
            Auth.InvalidProviderKeyError.Schema,
          ),
          409: namedErrorResponse(
            "Provider credential is still referenced by active scheduled automations",
            "ProviderInUseByAutomationError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("param", AuthRemoveProviderIDParam),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const providerID = c.req.valid("param").providerID
        await assertAuthDisconnectAllowedByAutomations(providerID)
        await ProviderAuth.disconnect(providerID)
        const issues = await settleProviderRefreshInvalidation([
          { phase: "cache.provider", run: Provider.resetAll },
          { phase: "cache.native-agents", run: NativeAgentRegistryLifecycle.resetAll },
        ])
        return c.json({ ok: true as const, issues })
      },
    ),
)
