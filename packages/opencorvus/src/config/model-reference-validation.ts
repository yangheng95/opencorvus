import { Provider } from "@/provider/provider"
import type { Config } from "./config"
import { ConfigCandidateValidationError } from "./candidate-error"
import { activeModelReferences } from "./model-references"

export async function validateConfigModelReferences(
  input: Config.Info,
  root = "config",
  providerScope: "project" | "global" = "project",
) {
  const refs = activeModelReferences(input)
  const protocols = Object.values(input.provider ?? {}).some(
    (p) => p.protocol || Object.values(p.models ?? {}).some((m) => m.provider?.protocol),
  )
  if (!protocols && refs.length === 0 && !(providerScope === "project" && input.plugin?.length)) return
  const catalog = await Provider.validationCatalog(input, providerScope)
  const conflict = catalog.issues.find((issue) => issue.code && issue.providerID && input.provider?.[issue.providerID])
  if (conflict)
    throw new ConfigCandidateValidationError({
      message: `${root}.provider.${conflict.providerID}: ${conflict.message}`,
    })
  const pluginFailures = catalog.issues.filter((issue) => issue.phase === "plugin.catalog")
  if (pluginFailures.length) {
    throw new ConfigCandidateValidationError({
      message: `${root}.plugin: ${pluginFailures.map((issue) => issue.message).join("\n")}`,
    })
  }
  for (const ref of refs) {
    Provider.getModelFromCatalog(catalog, ref.providerID, ref.modelID)
  }
}
