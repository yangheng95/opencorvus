import type { Hooks } from "@opencorvus-ai/plugin"
import { ProviderAuth } from "@/provider/auth"
import { ProviderCredentialExchange } from "@/provider/credential-exchange"
import { Auth } from "@/auth"

const [providerID, mode, boundary] = process.argv.slice(2)
if (!providerID || !process.send) throw new Error("Exchange worker requires a provider and a parent process channel")

const hooks: Hooks[] = [
  {
    auth: {
      provider: providerID,
      methods: [
        {
          type: "oauth",
          label: "Killed exchange fixture",
          authorize: async () => ({
            url: "https://auth.example.test/killed-exchange",
            instructions: "fixture",
            method: "code" as const,
            callback: async () => ({ type: "success" as const, key: "new-key-that-must-not-be-persisted" }),
          }),
        },
      ],
    },
  },
]

const block = async ({ flowID }: { flowID: string }) => {
  process.send!({ boundary, flowID })
  await new Promise<void>(() => undefined)
}
if (boundary === "write") ProviderCredentialExchange.TestHooks.afterCredentialWrite = block
else ProviderCredentialExchange.TestHooks.afterCredentialReady = block

const start = Promise.withResolvers<unknown>()
process.once("message", start.resolve)
process.send("loaded")
if ((await start.promise) !== "start") throw new Error("Expected exchange start")

if (mode === "refresh") {
  const current = await Auth.get(providerID)
  if (current?.type !== "oauth") throw new Error("refresh fixture requires an OAuth credential")
  await ProviderCredentialExchange.refreshCredential({
    providerID,
    current,
    exchange: async () => ({ type: "oauth", access: "new-access", refresh: "new-refresh", expires: 999 }),
  })
} else {
  using _hooks = ProviderAuth.TestHooks.installGlobalAuthHooksForTest(hooks)
  const authorization = await ProviderAuth.authorize({ providerID, method: 0, scope: "global" })
  await ProviderAuth.callback({
    providerID,
    method: 0,
    code: "accepted-code",
    flowID: authorization.flowID,
    scope: "global",
  })
}
