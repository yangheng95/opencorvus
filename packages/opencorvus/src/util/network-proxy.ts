import type { Config } from "../config/config"
import { NETWORK_PROXY_CONTROL_CHAR_RE } from "../config/environment-schema"
import { createInstanceState } from "../project/instance-state"
import type { Dispatcher } from "undici"
import {
  NetworkProxyTransportOwner,
  proxiedNodeFetchInit,
  type NetworkProxyTransportScope,
} from "./network-proxy-transport"

export type NetworkProxyScope = "llmProvider" | "webResearch"
export { NetworkProxyTransportOwner, type NetworkProxyTransportScope } from "./network-proxy-transport"

export type ProxyFetchInit = RequestInit & {
  proxy?: string | URL | { url: string | URL; headers?: Bun.HeadersInit }
  dispatcher?: Dispatcher
}

const networkProxyTransports = createInstanceState(
  () => new NetworkProxyTransportOwner(),
  (owner) => owner.dispose(),
  "network-proxy-transports",
)

function isBunRuntime(): boolean {
  return typeof Bun !== "undefined" && typeof Bun.version === "string"
}

export function resolveNetworkProxy(config: Config.Info, scope: NetworkProxyScope): string | undefined {
  const proxy = config.network?.proxy
  if (!proxy || proxy[scope] !== true) return undefined

  const url = proxy.url?.trim()
  if (!url) {
    throw new Error(`network.proxy.url is required when network.proxy.${scope} is true.`)
  }

  return authenticatedProxyUrl(url, proxy.username, proxy.password)
}

export function proxiedFetchInit<T extends ProxyFetchInit>(
  init: T,
  proxyUrl?: string,
  scope?: NetworkProxyTransportScope,
  owner?: NetworkProxyTransportOwner,
): T & { proxy?: ProxyFetchInit["proxy"]; dispatcher?: Dispatcher } {
  if (!proxyUrl) return init

  if (isBunRuntime()) {
    return {
      ...init,
      proxy: proxyUrl,
    }
  }
  if (!scope) throw new Error("proxiedFetchInit requires a network proxy scope in the Node runtime")

  return {
    ...init,
    proxy: proxyUrl,
    ...proxiedNodeFetchInit(init, proxyUrl, scope, owner ?? networkProxyTransports()),
  }
}

export function authenticatedProxyUrl(rawUrl: string, username?: string, password?: string): string {
  if (NETWORK_PROXY_CONTROL_CHAR_RE.test(rawUrl)) {
    throw new Error("Network proxy URL cannot contain control characters")
  }
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported network proxy URL scheme: ${parsed.protocol}`)
  }
  if (parsed.port === "0") {
    throw new Error("Network proxy URL port must be between 1 and 65535")
  }
  // URL setters preserve percent escapes; these fields are raw identities,
  // so encode them once before transports decode URL userinfo.
  if (username) parsed.username = encodeURIComponent(username)
  if (password) parsed.password = encodeURIComponent(password)

  return parsed.toString()
}
