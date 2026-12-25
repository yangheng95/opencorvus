import type { Config } from "../config/config"
import { gzipSync } from "node:zlib"
import { mergeDeep } from "remeda"
import { transportTimeouts, type ProviderTransportOptions } from "./protocol"
import { isResponses, ProviderProtocolError } from "./protocol-resolver"
import { resolveGoogleVertex } from "./vendor"
import { proxiedFetchInit, resolveNetworkProxy } from "../util/network-proxy"
import { bindProviderRequestContext, type PhysicalRequestContext } from "@/util/provider-response-observation"
import type { Model, Info } from "./provider-declarations"

export function resolveFetchInactivityMs(providerID: string, configuredTimeout: unknown): number {
  return transportTimeouts(providerID, {
    timeout: typeof configuredTimeout === "number" || configuredTimeout === false ? configuredTimeout : undefined,
  }).headerMs
}

export function resolveFetchProxy(config: Config.Info): string | undefined {
  return resolveNetworkProxy(config, "llmProvider")
}

// Ordinary replay items carry optional upstream IDs. Native context and
// reference items use IDs as part of their continuation contract.
const replayItemTypes = new Set([
  "message",
  "reasoning",
  "function_call",
  "local_shell_call",
  "custom_tool_call",
  "web_search_call",
])

export function normalizeOpenAIReplayBody(encoded: string, providerID: string): string {
  const body = JSON.parse(encoded)
  if (!Array.isArray(body.input) || (providerID.includes("azure") && body.store === true)) return encoded
  let changed = false
  for (const item of body.input) {
    // Stateless computer calls require both the response item and invocation IDs.
    if (item.type === "computer_call" && item.call_id != null && body.store === false &&
        (typeof item.id !== "string" || !item.id || typeof item.call_id !== "string" || !item.call_id)) {
      throw new Error("Missing stateless computer_call identity")
    }
    if (!replayItemTypes.has(item.type) || !Object.hasOwn(item, "id")) continue
    delete item.id
    changed = true
  }
  // Large inline images are already encoded by the SDK.
  return changed ? JSON.stringify(body) : encoded
}

export function providerFetchInit(
  opts: BunFetchRequestInit,
  proxyUrl?: string,
  context?: PhysicalRequestContext,
): BunFetchRequestInit {
  const init: BunFetchRequestInit & { timeout: false } = {
    ...proxiedFetchInit(opts, proxyUrl, "llmProvider"),
    timeout: false,
  }
  if (context) bindProviderRequestContext(init, context)
  return init
}

export function loadBaseURL(raw: unknown, options: Record<string, unknown>, env: Record<string, string | undefined>) {
  if (typeof raw !== "string") return undefined
  const { project, location } = resolveGoogleVertex(options, "global", undefined, env)
  const vars: Record<string, string | undefined> = {
    GOOGLE_VERTEX_PROJECT: project,
    GOOGLE_VERTEX_LOCATION: location,
    GOOGLE_VERTEX_ENDPOINT:
      location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`,
  }
  return raw.replace(/\$\{([^}]+)\}/g, (match, key) => vars[key] ?? env[key] ?? match)
}

const protectedHeaders = new Set([
  "authorization",
  "proxy-authorization",
  "api-key",
  "x-api-key",
  "x-goog-api-key",
  "cf-aig-authorization",
  "cookie",
  "x-codex-turn-state",
  "content-length",
  "content-encoding",
  "host",
])
export function mergeProviderHeaders(...sources: (Record<string, string> | undefined)[]) {
  const headers = new Headers()
  for (const source of sources) {
    for (const [name, value] of Object.entries(source ?? {})) {
      if (!protectedHeaders.has(name.trim().toLowerCase())) headers.set(name, value)
    }
  }
  return Object.fromEntries(headers)
}

const protectedFields = new Set([
  "model",
  "modelId",
  "max_tokens",
  "max_output_tokens",
  "max_completion_tokens",
  "maxOutputTokens",
  "maxTokens",
  "messages",
  "input",
  "contents",
  "instructions",
  "system",
  "systemInstruction",
  "system_instruction",
  "previous_response_id",
  "conversation",
  "store",
  "stream",
  "tools",
  "tool_choice",
  "toolConfig",
  "stream_options",
  "__proto__",
  "constructor",
  "prototype",
])

export function prepareProviderRequest(model: Model, init: BunFetchRequestInit, options: ProviderTransportOptions) {
  if (init.method !== "POST" || typeof init.body !== "string") return
  let encoded = init.body
  if (isResponses(model.api.protocol) && model.api.npm !== "@ai-sdk/xai")
    encoded = normalizeOpenAIReplayBody(encoded, model.providerID)
  if (options.body || model.api.protocol === "open-responses" || model.providerID === "snowflake-cortex") {
    let body = JSON.parse(encoded)
    if (options.body) {
      const overlay = Object.fromEntries(Object.entries(options.body).filter(([key]) => !protectedFields.has(key)))
      for (const [key, field] of [["generationConfig", "maxOutputTokens"], ["inferenceConfig", "maxTokens"]] as const) {
        const nested = overlay[key]
        if (!Object.hasOwn(overlay, key)) continue
        if (!nested || typeof nested !== "object" || Array.isArray(nested)) delete overlay[key]
        else overlay[key] = Object.fromEntries(Object.entries(nested).filter(([name]) => name !== field))
      }
      body = mergeDeep(body, overlay)
    }
    if (model.api.protocol === "open-responses") {
      body.store = false
      body.include = [...new Set([...(Array.isArray(body.include) ? body.include : []), "reasoning.encrypted_content"])]
    }
    if (model.providerID === "snowflake-cortex" && "max_tokens" in body) {
      body.max_completion_tokens = body.max_tokens
      delete body.max_tokens
    }
    encoded = JSON.stringify(body)
  }
  const encoding = options.encoding ?? "none"
  if (encoding === "none") {
    init.body = encoded
    return
  }
  if (encoding === "gzip") init.body = gzipSync(encoded)
  else if (encoding === "zstd" && typeof Bun.zstdCompressSync === "function") init.body = Bun.zstdCompressSync(encoded)
  else throw Object.assign(new Error("unsupported_request_encoding"), { code: "unsupported_request_encoding" })
  const headers = new Headers(init.headers)
  headers.delete("content-length")
  headers.set("content-encoding", encoding)
  init.headers = headers
}

export function customOpenAIEndpoint(route: Pick<Model["api"], "protocol" | "url">) {
  return (
    route.protocol === "open-responses" ||
    (route.url !== undefined && (!URL.canParse(route.url) || new URL(route.url).origin !== "https://api.openai.com"))
  )
}

/** Discovery and inference select the same configured credential. */
export function providerCredential(
  provider?: Pick<Info, "options" | "key">,
  explicitKey?: string,
  source?: { kind: string; envVar?: string },
  route?: Pick<Model["api"], "protocol" | "url">,
) {
  if (explicitKey) return { apiKey: explicitKey }
  const token = provider?.options.authToken
  if (typeof token === "string" && token) {
    if (provider?.options.apiKey)
      throw new ProviderProtocolError("PROVIDER_PROTOCOL_AUTH_CONFLICT", "Select one authentication method")
    return { authToken: token }
  }
  const anonymous =
    route && customOpenAIEndpoint(route) && source?.kind === "process_env" && source.envVar === "OPENAI_API_KEY"
  const key = provider?.options.apiKey ?? (anonymous ? undefined : provider?.key)
  return typeof key === "string" ? { apiKey: key } : {}
}
