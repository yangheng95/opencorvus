import z from "zod"
import { feishuVerificationError, webhookDefaults, type ChannelName } from "./channel-contracts"
import { ChannelCatalog } from "./catalog"

export const weComAgentId = z.string().trim().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive())
export const weComAgentIdError = "WeCom agentId must be a positive integer"
export const callbackEncodingAesKeyError = "EncodingAESKey must be 43 base64 characters decoding to 32 bytes."

export function isValidCallbackEncodingAesKey(raw: string): boolean {
  const value = raw.trim()
  if (!/^[A-Za-z0-9+/]{43}$/.test(value)) return false
  return Buffer.from(`${value}=`, "base64").length === 32
}

const CHANNEL_WEBHOOK_HOST_WILDCARDS = new Set(["", "0.0.0.0", "::"])

function canonicalizeBindHost(raw: string): string | undefined {
  const value = raw.trim()
  if (!value) return ""
  if (/[\s/?#@\\\p{Cc}]/u.test(value)) return
  if (!/[:[\]%]/.test(value)) {
    const hostname = value.toLowerCase()
    return hostname === "localhost" ? "127.0.0.1" : hostname
  }

  const literal = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value
  const match = /^([a-f0-9:.]+)(%[a-z0-9_.~-]+)?$/i.exec(literal)
  if (!match) return
  try {
    // URL canonicalizes the address. Interface names are case-sensitive and outside URL syntax.
    const address = new URL(`http://[${match[1]}]/`).hostname
    return address.slice(1, -1) + (match[2] ?? "")
  } catch {
    return
  }
}

export function normalizeWebhookBindHost(raw: string | undefined, fallback: string): string | undefined {
  const selected = raw?.trim() || fallback.trim() || "0.0.0.0"
  return canonicalizeBindHost(selected)
}

export function webhookBindHostsOverlap(left: string, right: string): boolean {
  const a = canonicalizeBindHost(left)
  const b = canonicalizeBindHost(right)
  if (a === undefined || b === undefined) return false
  if (a === b) return true
  return CHANNEL_WEBHOOK_HOST_WILDCARDS.has(a) || CHANNEL_WEBHOOK_HOST_WILDCARDS.has(b)
}

export type ChannelWebhookListener = {
  channelID: ChannelName
  host: string
  port: number
}

function webhookPort(raw: unknown): number | undefined {
  if (typeof raw !== "number" && typeof raw !== "string") return
  if (typeof raw === "string" && !/^\d+$/.test(raw.trim())) return
  const port = Number(raw)
  if (Number.isInteger(port) && port >= 0 && port <= 65535) return port
}

export function resolveChannelWebhookListener(
  id: ChannelName,
  values: Record<string, string | undefined>,
  port?: number,
): ChannelWebhookListener | undefined {
  if (!(id in webhookDefaults)) return undefined
  const defaults = webhookDefaults[id as keyof typeof webhookDefaults]
  const resolvedPort = webhookPort(port ?? values.webhookPort ?? defaults.port)
  const host = normalizeWebhookBindHost(values.webhookHost, defaults.host)
  if (!host || resolvedPort === undefined) return undefined
  return { channelID: id, host, port: resolvedPort }
}

export function findChannelWebhookListenerConflict(
  claimed: readonly ChannelWebhookListener[],
  candidate: ChannelWebhookListener,
): ChannelWebhookListener | undefined {
  if (candidate.port === 0) return undefined // The kernel assigns each ephemeral port independently.
  return claimed.find(
    (existing) => existing.port === candidate.port && webhookBindHostsOverlap(existing.host, candidate.host),
  )
}

export function channelInfo(id: ChannelName) {
  const result = ChannelCatalog.find((item) => item.id === id)
  if (!result) throw new Error(`Unknown channel: ${id}`)
  return result
}

export function channelRequiredFields(id: ChannelName) {
  return channelInfo(id).fields.filter((field) => field.required && field.env)
}

export function buildChannelSchema(id: ChannelName, ref: string) {
  const shape = Object.fromEntries(
    channelInfo(id).fields.map((field) => [
      field.key,
      (field.key === "webhookPort"
        ? z.union([z.string(), z.number()]).refine((value) => webhookPort(value) !== undefined, "invalid_webhook_port")
        : field.type === "boolean"
          ? z.boolean()
          : z.string()
      ).optional().describe(field.description),
    ]),
  ) as Record<string, z.ZodTypeAny>
  return z.object(shape).strict().meta({ ref })
}

function text(...values: Array<unknown>) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

export const googleChatServiceAccountError =
  "GOOGLECHAT_SERVICE_ACCOUNT_JSON must be a JSON object with non-empty client_email and private_key."

export function parseGoogleChatServiceAccountJson(raw: string): { client_email: string; private_key: string; token_uri?: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error("GOOGLECHAT_SERVICE_ACCOUNT_JSON contains invalid JSON")
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof (parsed as { client_email?: unknown }).client_email !== "string" ||
    !(parsed as { client_email: string }).client_email.trim() ||
    typeof (parsed as { private_key?: unknown }).private_key !== "string" ||
    !(parsed as { private_key: string }).private_key.trim()
  ) {
    throw new Error("GOOGLECHAT_SERVICE_ACCOUNT_JSON is invalid")
  }
  if ("token_uri" in parsed) {
    const uri = parsed.token_uri
    if (typeof uri !== "string" || !/^https?:\/\/[^/\\]/i.test(uri) || /[\s\\\p{Cc}]/u.test(uri) || !httpEndpoint(uri)) {
      throw new Error("GOOGLECHAT_SERVICE_ACCOUNT_JSON token_uri must be an absolute HTTP or HTTPS URL.")
    }
  }
  return parsed as { client_email: string; private_key: string; token_uri?: string }
}

function googleChatServiceAccountDiagnostic(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed || !trimmed.startsWith("{")) return undefined
  try {
    parseGoogleChatServiceAccountJson(trimmed)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : googleChatServiceAccountError
  }
}

/** Use the same pathname representation that HTTP listeners compare on incoming requests. */
export function webhookPathname(raw: string): string | undefined {
  if (!raw || /[?#\\\s\p{Cc}]/u.test(raw) || /(?:^|\/)(?:\.|%2e){2}(?:\/|$)/i.test(raw)) return
  const url = new URL("https://webhook.invalid")
  url.pathname = raw
  return url.pathname.replace(/^\/+/, "/")
}

const HTTP_ENDPOINT_FIELDS: Partial<Record<ChannelName, readonly string[]>> = {
  matrix: ["homeserver"],
  mattermost: ["url"],
  signal: ["service"],
  dingtalk: ["defaultWebhook"],
}

function isLinkLocalMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  return host === "169.254.169.254" || host.startsWith("169.254.") || host.startsWith("fe80:")
}

function httpEndpoint(raw: string): URL | undefined {
  try {
    const url = new URL(raw)
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname && url.port !== "0") return url
  } catch {
    return undefined
  }
}

/** A service base must support appending API paths, including behind a reverse proxy. */
export function channelServiceBase(raw: string): string | undefined {
  const url = httpEndpoint(raw)
  if (!url || url.username || url.password || /[?#]/.test(raw)) return undefined
  return url.href.replace(/\/+$/, "")
}

function httpEndpointDiagnostic(id: ChannelName, values: Record<string, string | undefined>): string | undefined {
  const fields = HTTP_ENDPOINT_FIELDS[id]
  if (!fields) return undefined
  for (const key of fields) {
    const raw = values[key]?.trim()
    if (!raw) continue
    const parsed = id === "dingtalk" ? httpEndpoint(raw) : channelServiceBase(raw) ? httpEndpoint(raw) : undefined
    if (!parsed || (id === "dingtalk" && (parsed.username || parsed.password || parsed.hash))) {
      return `Channel ${id} ${key} must be a valid http:// or https:// URL.`
    }
    if (isLinkLocalMetadataHost(parsed.hostname)) {
      return `Channel ${id} ${key} host ${parsed.hostname} is not allowed.`
    }
  }
  return undefined
}

export function resolveChannel(
  id: ChannelName,
  raw: Record<string, unknown> | undefined,
  env: Record<string, string | undefined> = process.env,
) {
  const info = channelInfo(id)
  const values = info.fields.reduce<Record<string, string | undefined>>((acc, field) => {
    if (!field.env) return acc
    const configured = raw?.[field.key]
    // Preserve blank input and surrounding whitespace for listener validation,
    // rejecting non-scalar values (such as one-element arrays or objects).
    if (field.key === "webhookHost" || field.key === "webhookPort" || field.key === "webhookPath") {
      if (configured === undefined) acc[field.key] = env[field.env]
      else if (field.key === "webhookPath" || field.key === "webhookHost") {
        acc[field.key] = typeof configured === "string" ? configured : ""
      } else {
        acc[field.key] = typeof configured === "number" || typeof configured === "string" ? String(configured) : ""
      }
      return acc
    }
    acc[field.key] =
      field.type === "boolean" && typeof configured === "boolean"
        ? String(configured)
        : text(configured, env[field.env])
    return acc
  }, {})
  const enabled = raw?.enabled !== false
  const port = values.webhookPort === undefined ? undefined : webhookPort(values.webhookPort)
  const invalidPort = values.webhookPort !== undefined && port === undefined
  const pathname = values.webhookPath === undefined ? undefined : webhookPathname(values.webhookPath)
  const invalidPath = values.webhookPath !== undefined && pathname === undefined
  if (pathname !== undefined) values.webhookPath = pathname
  const required = channelRequiredFields(id)
  const complete = required.length > 0 && required.every((field) => values[field.key])
  const partial = Object.values(values).some((value) => value !== undefined)
  // Unspecified listeners use the same frozen defaults in the adapter and conflict check.
  const host = values.webhookHost === undefined ? undefined : canonicalizeBindHost(values.webhookHost)
  const invalidHost = id in webhookDefaults && (
    (values.webhookHost !== undefined && !host) ||
    (raw?.webhookHost !== undefined && typeof raw.webhookHost !== "string")
  )
  if (host) values.webhookHost = host
  const endpointError = enabled && invalidHost
    ? "webhookHost must be a hostname or IP address without a port."
    : enabled ? httpEndpointDiagnostic(id, values) : undefined
  const callbackKeyError =
    enabled &&
    (id === "wecom" || id === "dingtalk") &&
    values.encodingAesKey !== undefined &&
    !isValidCallbackEncodingAesKey(values.encodingAesKey)
      ? `Channel ${id} ${callbackEncodingAesKeyError}`
      : undefined
  const googleChatError =
    enabled && id === "googlechat" && complete ? googleChatServiceAccountDiagnostic(values.serviceAccount) : undefined
  const diagnostic =
    enabled && invalidPort
      ? {
          code: "invalid_webhook_port" as const,
          channel: id,
          message: `Channel ${id} webhookPort must be an integer from 0 to 65535.`,
        }
      : enabled && invalidPath
        ? {
            code: "invalid_configuration" as const,
            channel: id,
            message: "webhookPath must be a nonempty pathname without queries, fragments, whitespace, controls, backslashes or parent segments.",
          }
        : endpointError
          ? { code: "invalid_configuration" as const, channel: id, message: endpointError }
          : callbackKeyError
            ? { code: "invalid_configuration" as const, channel: id, message: callbackKeyError }
            : enabled && id === "wecom" && values.agentId !== undefined && !weComAgentId.safeParse(values.agentId).success
              ? { code: "invalid_configuration" as const, channel: id, message: weComAgentIdError }
              : enabled && id === "feishu" && partial && !values.verificationToken
                ? { code: "invalid_configuration" as const, channel: id, message: feishuVerificationError }
                : googleChatError
                  ? { code: "invalid_configuration" as const, channel: id, message: googleChatError }
                  : undefined
  const status = !enabled
    ? "disabled"
    : diagnostic
      ? "partial"
      : complete
        ? "configured"
        : partial
          ? "partial"
          : "missing"
  return {
    enabled,
    values,
    status,
    diagnostic,
    port,
  } as const
}

export const channelState = resolveChannel

export function channelEnv(
  id: ChannelName,
  raw: Record<string, unknown> | undefined,
  env: Record<string, string | undefined> = process.env,
) {
  const info = channelInfo(id)
  const resolved = channelState(id, raw, env)
  if (!resolved.enabled || (resolved.status !== "configured" && !resolved.diagnostic)) return
  return info.fields.reduce<Record<string, string>>((acc, field) => {
    if (!field.env) return acc
    const value = resolved.values[field.key]
    if (value === undefined) return acc
    acc[field.env] = value
    return acc
  }, {})
}
