import { Config } from "../config/config"
import { Env } from "../env"
import { resolveGoogleVertex } from "./vendor"
import { proxiedFetchInit, resolveNetworkProxy } from "../util/network-proxy"
import { bindProviderRequestContext, type PhysicalRequestContext } from "@/util/provider-response-observation"
import type { Model } from "./provider-declarations"

const PROVIDER_INACTIVITY_TIMEOUT_MS: Record<string, number> = {
  "alibaba-coding-plan-cn": 60_000,
}

export function resolveFetchInactivityMs(providerID: string, configuredTimeout: unknown): number {
  const providerTimeout = PROVIDER_INACTIVITY_TIMEOUT_MS[providerID]
  const selectedTimeout =
    configuredTimeout !== undefined && configuredTimeout !== null
      ? configuredTimeout
      : (providerTimeout ?? Config.MIN_PROVIDER_TIMEOUT_MS)

  if (selectedTimeout === false || typeof selectedTimeout !== "number" || selectedTimeout <= 0) return 0
  const timeout = Math.max(selectedTimeout, Config.MIN_PROVIDER_TIMEOUT_MS)
  return providerTimeout === undefined ? timeout : Math.min(timeout, providerTimeout)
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

function googleVertexVars(options: Record<string, unknown>) {
  const { project, location } = resolveGoogleVertex(options, "us-central1")
  const endpoint = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`

  return {
    GOOGLE_VERTEX_PROJECT: project,
    GOOGLE_VERTEX_LOCATION: location,
    GOOGLE_VERTEX_ENDPOINT: endpoint,
  }
}

export function loadBaseURL(model: Model, options: Record<string, unknown>) {
  const raw = options["baseURL"] ?? model.api.url
  if (typeof raw !== "string") return raw
  const vars = model.providerID === "google-vertex" ? googleVertexVars(options) : undefined
  return raw.replace(/\$\{([^}]+)\}/g, (match, key) => {
    const val = vars?.[String(key) as keyof typeof vars] ?? Env.get(String(key))
    return val ?? match
  })
}
