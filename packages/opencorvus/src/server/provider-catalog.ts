import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { ProviderAccountUsage } from "@/provider/account-usage"

export async function publicProviderCatalog(scope: "project" | "global") {
  const configIssues: Provider.LoadIssue[] = []
  let configAvailable = true
  const config = await (scope === "global" ? Config.getGlobal() : Config.get()).catch((error) => {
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
  const loaded = await (scope === "global"
    ? Provider.catalogGlobal(config, configAvailable)
    : Provider.catalog({ config, configAvailable }))
  const database = loaded.database
  const connected = loaded.providers
  const providers = Object.fromEntries(
    Object.entries({ ...database, ...connected }).filter(([id]) =>
      enabled ? enabled.has(id) && !disabled.has(id) : !disabled.has(id),
    ),
  )
  return {
    all: Object.values(providers).map(Provider.publicProvider),
    default: Object.fromEntries(
      Object.entries(providers).flatMap(([id, provider]) => {
        const first = Provider.selectDefaultChatModel(Object.values(provider.models))
        return first ? [[id, first.id]] : []
      }),
    ),
    connected: Object.keys(connected).filter((id) => id in providers),
    accountUsage: ProviderAccountUsage.capabilities(),
    issues: Provider.dedupeLoadIssues([...configIssues, ...loaded.issues]),
  }
}
