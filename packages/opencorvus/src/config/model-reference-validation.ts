import { Provider } from "@/provider/provider"
import type { Config } from "./config"
import { ConfigCandidateValidationError } from "./candidate-error"
import { activeModelReferences } from "./model-references"

/** Inherited choices can become stale. Only explicitly authored choices are errors. */
export function resolveModelVariant(model: Provider.Model, variant?: string, explicitRoot?: string) {
  if (variant === undefined) return undefined
  if (model.capabilities.reasoning && Object.hasOwn(model.variants ?? {}, variant)) return variant
  if (explicitRoot) {
    throw new ConfigCandidateValidationError({
      message: `${explicitRoot}.variant: Variant "${variant}" is not available for ${model.providerID}/${model.id}`,
    })
  }
  return undefined
}

export async function validateConfigModelReferences(
  input: Config.Info,
  root = "config",
  providerScope: "project" | "global" = "project",
  explicitVariant = true,
) {
  const refs = activeModelReferences(input)
  const protocols = Object.values(input.provider ?? {}).some(
    (p) => p.protocol || Object.values(p.models ?? {}).some((m) => m.provider?.protocol),
  )
  if (!protocols && refs.length === 0 && !(providerScope === "project" && input.plugin?.length)) return true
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
  let supported = true
  for (const ref of refs) {
    const model = Provider.getModelFromCatalog(catalog, ref.providerID, ref.modelID)
    if (ref.variant === undefined) continue
    if (ref.path[0] === "model") {
      supported = !!resolveModelVariant(model, ref.variant, explicitVariant ? root : undefined)
    } else {
      resolveModelVariant(model, ref.variant, [root, ...ref.path.slice(0, -1)].join("."))
    }
  }
  return supported
}
