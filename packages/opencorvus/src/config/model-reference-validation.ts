import { Provider } from "@/provider/provider"
import type { Config } from "./config"
import { ConfigCandidateValidationError } from "./candidate-error"
import { activeModelReferences } from "./model-references"

function assertHttpEndpointUrl(raw: unknown, fieldPath: string): void {
  if (typeof raw !== "string") return
  const value = raw.trim()
  if (!value) {
    throw new ConfigCandidateValidationError({
      message: `${fieldPath}: API URL must be a non-empty http:// or https:// URL.`,
    })
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new ConfigCandidateValidationError({
      message: `${fieldPath}: API URL must be an absolute http:// or https:// URL.`,
    })
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigCandidateValidationError({
      message: `${fieldPath}: API URL must use http:// or https:// (got ${parsed.protocol}).`,
    })
  }
}

function isLinkLocalMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  return host === "169.254.169.254" || host.startsWith("169.254.") || host.startsWith("fe80:")
}

function assertPositiveIntegerLimit(value: unknown, fieldPath: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new ConfigCandidateValidationError({
      message: `${fieldPath}: token limit must be a positive integer.`,
    })
  }
  return value
}

function validateProviderAndChannelDeclarations(input: Config.Info, root: string): void {
  for (const [providerID, providerConfig] of Object.entries(input.provider ?? {})) {
    if (!providerID.trim() || providerID.trim() !== providerID) {
      throw new ConfigCandidateValidationError({
        message: `${root}.provider: Provider ID ${JSON.stringify(providerID)} must be non-empty without leading or trailing whitespace.`,
      })
    }
    if (!providerConfig || typeof providerConfig !== "object") continue
    if (providerConfig.api !== undefined) {
      assertHttpEndpointUrl(providerConfig.api, `${root}.provider.${providerID}.api`)
    }
    if (providerConfig.options && typeof providerConfig.options === "object" && "baseURL" in providerConfig.options) {
      const baseURL = (providerConfig.options as Record<string, unknown>).baseURL
      if (baseURL !== undefined) {
        assertHttpEndpointUrl(baseURL, `${root}.provider.${providerID}.options.baseURL`)
      }
    }
    for (const [modelID, modelConfig] of Object.entries(providerConfig.models ?? {})) {
      if (!modelID.trim() || modelID.trim() !== modelID) {
        throw new ConfigCandidateValidationError({
          message: `${root}.provider.${providerID}.models: Model ID ${JSON.stringify(modelID)} must be non-empty without leading or trailing whitespace.`,
        })
      }
      if (!modelConfig || typeof modelConfig !== "object") continue
      const modelOptions = (modelConfig as { options?: Record<string, unknown> }).options
      if (modelOptions && typeof modelOptions === "object" && modelOptions.baseURL !== undefined) {
        assertHttpEndpointUrl(modelOptions.baseURL, `${root}.provider.${providerID}.models.${modelID}.options.baseURL`)
      }
      const limit = modelConfig.limit
      if (limit && typeof limit === "object") {
        const context = assertPositiveIntegerLimit(
          limit.context,
          `${root}.provider.${providerID}.models.${modelID}.limit.context`,
        )
        const output = assertPositiveIntegerLimit(
          limit.output,
          `${root}.provider.${providerID}.models.${modelID}.limit.output`,
        )
        const inputLimit = assertPositiveIntegerLimit(
          limit.input,
          `${root}.provider.${providerID}.models.${modelID}.limit.input`,
        )
        if (context !== undefined && output !== undefined && output > context) {
          throw new ConfigCandidateValidationError({
            message: `${root}.provider.${providerID}.models.${modelID}.limit.output: output limit (${output}) cannot exceed context limit (${context}).`,
          })
        }
        if (context !== undefined && inputLimit !== undefined && inputLimit > context) {
          throw new ConfigCandidateValidationError({
            message: `${root}.provider.${providerID}.models.${modelID}.limit.input: input limit (${inputLimit}) cannot exceed context limit (${context}).`,
          })
        }
      }
    }
  }

  for (const [channelID, channelConfig] of Object.entries(input.channel ?? {})) {
    if (!channelConfig || typeof channelConfig !== "object") continue
    for (const [fieldKey, fieldValue] of Object.entries(channelConfig as Record<string, unknown>)) {
      if (typeof fieldValue !== "string") continue
      const lower = fieldKey.toLowerCase()
      const isWebhookUrlField =
        lower === "defaultwebhook" ||
        lower === "webhookurl" ||
        (lower.includes("webhook") && lower.includes("url"))
      if (!isWebhookUrlField) continue
      const trimmed = fieldValue.trim()
      if (!trimmed) continue
      const fieldPath = `${root}.channel.${channelID}.${fieldKey}`
      assertHttpEndpointUrl(trimmed, fieldPath)
      const parsed = new URL(trimmed)
      if (isLinkLocalMetadataHost(parsed.hostname)) {
        throw new ConfigCandidateValidationError({
          message: `${fieldPath}: Webhook URL host ${parsed.hostname} is not allowed.`,
        })
      }
    }
  }
}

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
  validateProviderAndChannelDeclarations(input, root)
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
