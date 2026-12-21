import z from "zod"
import { NativeAgentRegistryLifecycle } from "@/agent/native-agent-registry-lifecycle"
import { Provider } from "@/provider/provider"

export async function settleProviderRefreshInvalidation(
  operations: ReadonlyArray<{ phase: string; run: () => Promise<unknown> }>,
): Promise<Provider.LoadIssue[]> {
  const settled = await Promise.allSettled(operations.map((operation) => operation.run()))
  return settled.flatMap((result, index) => {
    if (result.status === "fulfilled") return []
    return [
      {
        phase: operations[index].phase,
        message: result.reason instanceof Error ? result.reason.message : String(result.reason),
      },
    ]
  })
}

export function settleCanonicalProviderCatalogInvalidation(): Promise<Provider.LoadIssue[]> {
  return settleProviderRefreshInvalidation([
    { phase: "cache.provider", run: Provider.resetAll },
    { phase: "cache.native-agents", run: NativeAgentRegistryLifecycle.resetAll },
  ])
}

export const ProviderAuthMutationResponse = z
  .object({
    ok: z.literal(true),
    issues: Provider.LoadIssue.array(),
  })
  .strict()

export const ProviderCatalogRefreshResponse = z.object({
  ok: z.boolean(),
  fetchedAt: z.number().optional(),
  error: z.string().optional(),
  issues: Provider.LoadIssue.array().optional(),
})

export const ProviderModelsRefreshResponse = z.object({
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
})

export async function providerRefreshResponse<T extends { ok: boolean }>(result: T) {
  if (!result.ok) return result
  const issues = await settleCanonicalProviderCatalogInvalidation()
  return { ...result, ...(issues.length > 0 ? { issues } : {}) }
}
