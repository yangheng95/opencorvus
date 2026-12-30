import { isHttpUrl } from "../utils/external-url"

export function isNetworkProxyDraftDirty(
  draft: Readonly<{
    llmProvider: boolean
    webResearch: boolean
    url: string
    username: string
    password: string
  }>,
  saved: Readonly<{
    llmProvider: boolean
    webResearch: boolean
    url: string
    username: string
    password: string
  }>,
): boolean {
  return (
    draft.llmProvider !== saved.llmProvider ||
    draft.webResearch !== saved.webResearch ||
    draft.url.trim() !== saved.url.trim() ||
    draft.username !== saved.username ||
    draft.password !== saved.password
  )
}

type NetworkProxyUrlIssueKey = "channel.field_invalid_url" | "network.proxy.url_invalid"

function networkProxyUrlError(raw: string): NetworkProxyUrlIssueKey | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed)
      ? "network.proxy.url_invalid"
      : "channel.field_invalid_url"
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "network.proxy.url_invalid"
  }
  if (!parsed.hostname) {
    return "channel.field_invalid_url"
  }
  if (parsed.username || parsed.password) {
    return "network.proxy.url_invalid"
  }
  return null
}

export function isValidNetworkProxyUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  return networkProxyUrlError(trimmed) === null
}

export type NetworkProxyValidationError = {
  field: "url" | "username"
  key:
    | "channel.field_invalid_url"
    | "network.proxy.test_url_required"
    | "network.proxy.url_required"
    | "network.proxy.url_invalid"
    | "network.proxy.username_required"
}

export function validateNetworkProxyInput(
  input: Readonly<{
    url: string
    username: string
    password: string
    llmProvider: boolean
    webResearch: boolean
  }>,
  options: { requireUrl?: boolean | "save" } = {},
): NetworkProxyValidationError | null {
  const proxyUrl = input.url.trim()
  const proxyEnabled = input.llmProvider || input.webResearch
  if (options.requireUrl && !proxyUrl) {
    return {
      field: "url",
      key: options.requireUrl === "save" ? "network.proxy.url_required" : "network.proxy.test_url_required",
    }
  }
  if (proxyEnabled && !proxyUrl) {
    return { field: "url", key: "network.proxy.url_required" }
  }
  if (proxyUrl) {
    const urlIssue = networkProxyUrlError(proxyUrl)
    if (urlIssue) return { field: "url", key: urlIssue }
  }
  if (input.password && !input.username.trim()) {
    return { field: "username", key: "network.proxy.username_required" }
  }
  return null
}

export function isPublicUrlDraftDirty(draft: string, saved: string): boolean {
  return draft.trim() !== saved.trim()
}

export function isValidPublicUrl(value: string): boolean {
  const trimmed = value.trim()
  return !trimmed || isHttpUrl(trimmed)
}

export type ChannelFieldDraftDescriptor = Readonly<{
  key: string
  type: "boolean" | "text" | "secret"
  placeholder?: { kind: string; value?: string }
}>

export function isChannelUrlField(field: ChannelFieldDraftDescriptor): boolean {
  if (field.type !== "text") return false
  if (field.key === "homeserver" || field.key.toLowerCase().endsWith("url")) return true
  return field.placeholder?.kind === "example" && /^https?:\/\//i.test(field.placeholder.value ?? "")
}

function isValidWebhookPath(raw: string): boolean {
  if (!raw || /[?#\\\s\p{Cc}]/u.test(raw) || /(?:^|\/)(?:\.|%2e){2}(?:\/|$)/i.test(raw)) return false
  try {
    const url = new URL("https://webhook.invalid")
    url.pathname = raw
    return url.pathname.replace(/^\/+/, "/").length > 0
  } catch {
    return false
  }
}

function isValidCallbackAesKey(raw: string): boolean {
  if (!/^[A-Za-z0-9+/]{43}$/.test(raw)) return false
  try {
    return atob(`${raw}=`).length === 32
  } catch {
    return false
  }
}

export function validateChannelFieldValue(
  field: ChannelFieldDraftDescriptor,
  rawValue: unknown,
): string | undefined {
  if (field.type === "boolean") return undefined
  const raw = String(rawValue ?? "")
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (field.key === "webhookPort") {
    return /^\d+$/.test(trimmed) && Number(trimmed) <= 65535 ? undefined : "channel.field_invalid_port"
  }
  if (field.key === "port") {
    const port = Number(trimmed)
    return /^\d+$/.test(trimmed) && port >= 1 && port <= 65535 ? undefined : "channel.field_invalid_network_port"
  }
  if (field.key === "webhookPath") {
    return isValidWebhookPath(raw) ? undefined : "channel.field_invalid_webhook_path"
  }
  if (field.key === "agentId") {
    return /^\d+$/.test(trimmed) && Number(trimmed) > 0 ? undefined : "channel.field_invalid_positive_integer"
  }
  if (field.key === "encodingAesKey") {
    return isValidCallbackAesKey(trimmed) ? undefined : "channel.field_invalid_aes_key"
  }
  if (!isChannelUrlField(field)) return undefined
  return isHttpUrl(trimmed) ? undefined : "channel.field_invalid_url"
}

export function validateChannelRequiredFields(input: {
  requiredKeys: readonly string[]
  values: Readonly<Record<string, unknown>>
  storedSecretKeys: ReadonlySet<string>
  enabled: boolean
}): Record<string, string> {
  if (!input.enabled) return {}
  const errors: Record<string, string> = {}
  for (const key of input.requiredKeys) {
    if (input.storedSecretKeys.has(key)) continue
    const raw = input.values[key]
    if (typeof raw === "boolean") continue
    if (String(raw ?? "").trim() === "") {
      errors[key] = "dialog.input_required"
    }
  }
  return errors
}

export function isChannelFieldsDraftDirty(
  fields: readonly ChannelFieldDraftDescriptor[],
  draft: Readonly<Record<string, string | boolean | undefined>>,
  initial: Readonly<Record<string, string | boolean | undefined>>,
): boolean {
  for (const field of fields) {
    if (field.type === "boolean") {
      if ((draft[field.key] !== false) !== (initial[field.key] !== false)) return true
    } else {
      if (String(draft[field.key] ?? "").trim() !== String(initial[field.key] ?? "").trim()) return true
    }
  }
  return false
}
