import {
  ChannelCatalog,
  channelState,
  feishuVerificationError,
  webhookDefaults,
  type ChannelField,
  type ChannelName,
} from "@opencorvus-ai/channel-config"
import { Provider } from "@/provider/provider"
import type { Config } from "./config"
import { ConfigCandidateValidationError } from "./candidate-error"
import { McpConfigSchema } from "./mcp-schema"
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

const CHANNEL_FIELD_INDEX = new Map<string, ReadonlyMap<string, ChannelField>>(
  ChannelCatalog.map((item) => [item.id, new Map(item.fields.map((field) => [field.key, field]))]),
)

const CHANNEL_WEBHOOK_HOST_WILDCARDS = new Set(["", "0.0.0.0", "::", "[::]"])

function isChannelHttpEndpointField(fieldKey: string, field?: ChannelField): boolean {
  const lower = fieldKey.toLowerCase()
  if (
    lower === "homeserver" ||
    lower === "url" ||
    lower === "baseurl" ||
    lower === "incomingurl" ||
    lower === "defaultwebhook" ||
    lower === "webhookurl" ||
    (lower.includes("webhook") && lower.includes("url"))
  ) {
    return true
  }
  if (field?.type === "text" && field.placeholder?.kind === "example") {
    return /^https?:\/\//i.test(field.placeholder.value.trim())
  }
  return false
}

function normalizeWebhookBindHost(raw: string | undefined, fallback: string): string {
  const value = (raw?.trim() || fallback.trim() || "0.0.0.0").toLowerCase()
  if (value === "localhost") return "127.0.0.1"
  return value
}

function webhookBindHostsOverlap(left: string, right: string): boolean {
  if (left === right) return true
  return CHANNEL_WEBHOOK_HOST_WILDCARDS.has(left) || CHANNEL_WEBHOOK_HOST_WILDCARDS.has(right)
}

function validateProviderAndChannelDeclarations(input: Config.Info, root: string): void {
  if (typeof input.server?.publicUrl === "string" && input.server.publicUrl.trim().length > 0) {
    assertHttpEndpointUrl(input.server.publicUrl, `${root}.server.publicUrl`)
  }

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

  const claimedWebhookListeners: Array<{ channelID: string; host: string; port: number }> = []

  for (const [channelID, channelConfig] of Object.entries(input.channel ?? {})) {
    if (!channelConfig || typeof channelConfig !== "object") continue
    const raw = channelConfig as Record<string, unknown>
    const catalogFields = CHANNEL_FIELD_INDEX.get(channelID)
    for (const [fieldKey, fieldValue] of Object.entries(raw)) {
      if (typeof fieldValue !== "string") continue
      const trimmed = fieldValue.trim()
      if (!trimmed) continue
      const lower = fieldKey.toLowerCase()
      const isWebhookUrlField =
        lower === "defaultwebhook" ||
        lower === "webhookurl" ||
        (lower.includes("webhook") && lower.includes("url"))
      if (!isWebhookUrlField && !isChannelHttpEndpointField(fieldKey, catalogFields?.get(fieldKey))) continue
      const fieldPath = `${root}.channel.${channelID}.${fieldKey}`
      assertHttpEndpointUrl(trimmed, fieldPath)
      if (isWebhookUrlField) {
        const parsed = new URL(trimmed)
        if (isLinkLocalMetadataHost(parsed.hostname)) {
          throw new ConfigCandidateValidationError({
            message: `${fieldPath}: Webhook URL host ${parsed.hostname} is not allowed.`,
          })
        }
      }
    }

    const catalogEntry = ChannelCatalog.find((entry) => entry.id === channelID)
    if (!catalogEntry) continue
    const resolved = channelState(catalogEntry.id as ChannelName, raw, {})
    if (resolved.diagnostic && resolved.diagnostic.message !== feishuVerificationError) {
      throw new ConfigCandidateValidationError({
        message: `${root}.channel.${channelID}: ${resolved.diagnostic.message}`,
      })
    }
    if (
      catalogEntry.implementation.kind !== "planned" &&
      resolved.enabled &&
      resolved.status === "configured" &&
      catalogEntry.id in webhookDefaults
    ) {
      const defaults = webhookDefaults[catalogEntry.id as keyof typeof webhookDefaults]
      const port = resolved.port ?? Number(defaults.port)
      const host = normalizeWebhookBindHost(resolved.values.webhookHost, defaults.host)
      if (port > 0) {
        const collision = claimedWebhookListeners.find(
          (existing) => existing.port === port && webhookBindHostsOverlap(existing.host, host),
        )
        if (collision) {
          throw new ConfigCandidateValidationError({
            message: `${root}.channel.${channelID}: webhook listener ${host}:${port} conflicts with enabled channel "${collision.channelID}" (${collision.host}:${collision.port}). Configure distinct webhookPort values.`,
          })
        }
        claimedWebhookListeners.push({ channelID, host, port })
      }
    }
  }

  for (const [mcpName, mcpConfig] of Object.entries(input.mcp ?? {})) {
    if (!mcpConfig || typeof mcpConfig !== "object" || !("type" in mcpConfig)) continue
    const issues = McpConfigSchema.validateMcpDefinitionIssues(mcpName, mcpConfig)
    if (issues.length > 0) {
      const first = issues[0]!
      const suffix = first.path[0] === "name" ? "" : `.${first.path.join(".")}`
      throw new ConfigCandidateValidationError({
        message: `${root}.mcp.${mcpName}${suffix}: ${first.message}`,
      })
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
