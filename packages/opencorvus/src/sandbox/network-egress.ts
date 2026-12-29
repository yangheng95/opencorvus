import { awaitWithAbort } from "@/util/abort"
import { type SandboxMode } from "./mode"
import { lookup as dnsLookup } from "node:dns/promises"
import net from "node:net"
import z from "zod"
import { disposeHttpResponseBody, fetchHttpResponseOwner, type HttpResponseOwner } from "@/util/http-response-body"
import { isHttpWebpageUrl } from "@/util/web-url"
import { fetchPinned, isDomainAllowed, isLoopbackHost, isPrivateOrLoopbackHost, normalizeHostname } from "./network-proxy"
import { SandboxPolicySchema } from "./policy-schema"
import { tryServerUrl } from "@/server/runtime-url"

function effectivePort(url: URL): string {
  if (url.port) return url.port
  return url.protocol === "https:" ? "443" : "80"
}

function isSelfControlPlaneUrl(parsed: URL, resolvedAddress?: string): boolean {
  const self = tryServerUrl()
  if (!self) return false
  if (effectivePort(parsed) !== effectivePort(self)) return false
  if (resolvedAddress) {
    return isLoopbackHost(resolvedAddress) || normalizeHostname(resolvedAddress) === normalizeHostname(self.hostname)
  }
  const host = normalizeHostname(parsed.hostname)
  return isLoopbackHost(host) || host === "0.0.0.0" || host === "::" || host === normalizeHostname(self.hostname)
}
export class SandboxNetworkDeniedError extends Error {
  readonly code = "SANDBOX_NETWORK_DENIED" as const
  constructor(
    public readonly mode: SandboxMode,
    public readonly targetUrl: string,
    public readonly hostname: string,
    detail: string,
  ) {
    super(detail)
    this.name = "SandboxNetworkDeniedError"
  }
}

/**
 * Enforce the resolved sandbox network egress policy for host-resident
 * network tools (`webfetch`, `websearch`, `external_code_search`) so they
 * cannot bypass explicit `sandbox.mode`, `sandbox.allow_network`,
 * `sandbox.allowed_domains`, `security_preset`, or `OPENCORVUS_SANDBOX_*`
 * egress rules.
 */
export function assertNetworkUrlAllowed(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  targetUrl: string,
  options?: { enforceDefaultMode?: boolean },
): void {
  const policy = SandboxPolicySchema.parse(rawPolicy)
  let parsedSelfCheck: URL | undefined
  try {
    parsedSelfCheck = new URL(targetUrl)
  } catch {
    parsedSelfCheck = undefined
  }
  if (parsedSelfCheck && isSelfControlPlaneUrl(parsedSelfCheck)) {
    const hostname = normalizeHostname(parsedSelfCheck.hostname)
    throw new SandboxNetworkDeniedError(
      policy.mode,
      targetUrl,
      hostname,
      `Sandbox network policy denies outbound requests to the local OpenCorvus control server (${parsedSelfCheck.origin}).`,
    )
  }
  if (policy.allowNetwork) return
  if (
    !options?.enforceDefaultMode &&
    policy.modeSource === "default" &&
    policy.networkSource === "default" &&
    policy.allowedDomains.length === 0
  ) {
    return
  }

  let parsed: URL
  try {
    parsed = new URL(targetUrl)
  } catch {
    throw new SandboxNetworkDeniedError(
      policy.mode,
      targetUrl,
      "",
      `Sandbox network policy '${policy.mode}' denies invalid target URL: ${targetUrl}`,
    )
  }
  const hostname = normalizeHostname(parsed.hostname)
  if (!hostname) {
    throw new SandboxNetworkDeniedError(
      policy.mode,
      targetUrl,
      "",
      `Sandbox network policy '${policy.mode}' denies URL without a hostname: ${targetUrl}`,
    )
  }

  if (policy.allowedDomains.length > 0) {
    const exactMatch = policy.allowedDomains.some((entry) => {
      const normalized = normalizeHostname(entry)
      return normalized.length > 0 && !normalized.startsWith("*.") && normalized === hostname
    })
    if (exactMatch || isDomainAllowed(hostname, policy.allowedDomains)) return
    throw new SandboxNetworkDeniedError(
      policy.mode,
      targetUrl,
      hostname,
      `Sandbox network policy '${policy.mode}' denies outbound request to '${hostname}' (not in allowed_domains: ${policy.allowedDomains.join(", ")})`,
    )
  }

  throw new SandboxNetworkDeniedError(
    policy.mode,
    targetUrl,
    hostname,
    `Sandbox network policy '${policy.mode}' denies outbound network request to '${hostname}' (allow_network=false)`,
  )
}

/**
 * Enforce DNS-level private/loopback target protection alongside lexical URL
 * allowlist checks when sandbox domain filtering is active, blocking DNS
 * rebinding to internal/loopback addresses before host fetch connects.
 */
async function resolveNetworkDestination(
  rawPolicy: z.input<typeof SandboxPolicySchema>,
  targetUrl: string,
  options?: {
    enforceDefaultMode?: boolean
    signal?: AbortSignal
    lookup?: (hostname: string) => Promise<readonly { address: string; family: number }[]>
  },
): Promise<string | undefined> {
  options?.signal?.throwIfAborted()
  assertNetworkUrlAllowed(rawPolicy, targetUrl, options)
  const policy = SandboxPolicySchema.parse(rawPolicy)
  const self = tryServerUrl()
  const parsed = new URL(targetUrl)
  const hostname = normalizeHostname(parsed.hostname)
  const needsSelfControlPortDnsCheck = Boolean(self && effectivePort(parsed) === effectivePort(self) && hostname && net.isIP(hostname) === 0)
  if ((policy.allowNetwork || policy.allowedDomains.length === 0) && !needsSelfControlPortDnsCheck) return

  if (!hostname || net.isIP(hostname) !== 0) return

  const explicitPrivateMatch = policy.allowedDomains.some((entry) => {
    const normalized = normalizeHostname(entry)
    return (
      normalized.length > 0 &&
      !normalized.startsWith("*.") &&
      normalized === hostname &&
      isPrivateOrLoopbackHost(normalized)
    )
  })

  let addresses: readonly { address: string; family: number }[]
  try {
    addresses = await awaitWithAbort(
      options?.lookup ? options.lookup(hostname) : dnsLookup(hostname, { all: true }),
      options?.signal,
    )
  } catch (cause) {
    options?.signal?.throwIfAborted()
    if (policy.allowNetwork || policy.allowedDomains.length === 0) return
    throw new SandboxNetworkDeniedError(
      policy.mode,
      targetUrl,
      hostname,
      `Sandbox DNS resolution failed for '${hostname}': ${String(cause)}`,
    )
  }
  if (
    !addresses.length ||
    addresses.some(({ address, family }) => !net.isIP(address) || net.isIP(address) !== family)
  ) {
    if (policy.allowNetwork || policy.allowedDomains.length === 0) return
    throw new SandboxNetworkDeniedError(
      policy.mode,
      targetUrl,
      hostname,
      `Sandbox DNS resolution returned invalid addresses for '${hostname}'`,
    )
  }
  for (const entry of addresses) {
    if (isSelfControlPlaneUrl(parsed, entry.address)) {
      throw new SandboxNetworkDeniedError(
        policy.mode,
        targetUrl,
        hostname,
        `Sandbox network policy denies outbound request to '${hostname}' resolving to the local OpenCorvus control server ('${entry.address}').`,
      )
    }
    if (!policy.allowNetwork && policy.allowedDomains.length > 0 && !explicitPrivateMatch && isPrivateOrLoopbackHost(entry.address)) {
      throw new SandboxNetworkDeniedError(
        policy.mode,
        targetUrl,
        hostname,
        `Sandbox network policy '${policy.mode}' denies outbound request to '${hostname}' resolving to private address '${entry.address}'`,
      )
    }
  }
  if (policy.allowNetwork || policy.allowedDomains.length === 0) return
  return addresses[0]!.address
}

export async function assertNetworkHostResolvedAllowed(
  ...args: Parameters<typeof resolveNetworkDestination>
): Promise<void> {
  await resolveNetworkDestination(...args)
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const DEFAULT_MAX_REDIRECT_HOPS = 10

/**
 * Single authoritative sandbox-guarded HTTP fetch that validates every URL hop
 * (initial URL + every manual redirect Location target) against lexical domain
 * policy and DNS private/loopback SSRF rules before opening the socket.
 */
export async function fetchWithRedirectGuard(input: {
  policy: z.input<typeof SandboxPolicySchema>
  url: string
  signal: AbortSignal
  headers?: Record<string, string>
  maxRedirectHops?: number
  skipDnsResolution?: boolean
  enforceDefaultMode?: boolean
  buildInit?: (requestSignal: AbortSignal) => RequestInit
}): Promise<{ owner: HttpResponseOwner; finalUrl: string }> {
  const maxHops = input.maxRedirectHops ?? DEFAULT_MAX_REDIRECT_HOPS
  let currentUrl = input.url
  // A redirect continues this request. Rebuilding it would restore dropped bodies
  // and credentials from the caller, including after a second redirect.
  let request: RequestInit | undefined
  for (let hop = 0; hop <= maxHops; hop += 1) {
    if (!isHttpWebpageUrl(currentUrl)) {
      throw new Error(
        hop === 0
          ? `URL must start with http:// or https://: ${currentUrl}`
          : `Redirect target must start with http:// or https://: ${currentUrl}`,
      )
    }
    const options = { enforceDefaultMode: input.enforceDefaultMode, signal: input.signal }
    const address = input.skipDnsResolution
      ? assertNetworkUrlAllowed(input.policy, currentUrl, options)
      : await resolveNetworkDestination(input.policy, currentUrl, options)
    input.signal.throwIfAborted()
    request ??= input.buildInit?.(input.signal) ?? { headers: input.headers }
    const init = request
    const owner = await fetchHttpResponseOwner((signal) => {
      const hopInit = { ...init, signal, redirect: "manual" as const }
      return address ? fetchPinned(currentUrl, hopInit, address) : fetch(currentUrl, hopInit)
    }, input.signal)
    const { response } = owner
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location")?.trim()
      if (!location) {
        return { owner, finalUrl: response.url || currentUrl }
      }
      let nextUrl: string
      try {
        nextUrl = new URL(location, currentUrl).toString()
      } catch {
        const invalid = new Error(`Invalid redirect location header: ${location}`)
        await disposeHttpResponseBody(owner, invalid)
        throw invalid
      }
      await disposeHttpResponseBody(owner)
      if (hop === maxHops) {
        throw new Error(`Too many redirects (exceeded ${maxHops} hops)`)
      }
      const destination = new URL(nextUrl)
      const source = new URL(currentUrl)
      const headers = new Headers(init.headers)
      if (destination.origin !== source.origin) {
        const authenticated =
          init.credentials === "include" ||
          init.credentials === "same-origin" ||
          Boolean(source.username || source.password) ||
          ["authorization", "proxy-authorization", "cookie", "cookie2", "x-api-key"].some((name) => headers.has(name))
        if (authenticated || destination.username || destination.password) {
          throw new SandboxNetworkDeniedError(
            input.policy.mode,
            destination.origin,
            destination.hostname,
            "Authenticated requests cannot redirect across origins",
          )
        }
        headers.delete("host")
      }
      const method = (init.method ?? "GET").toUpperCase()
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
        for (const name of [
          "content-encoding",
          "content-language",
          "content-location",
          "content-type",
          "content-length",
          "transfer-encoding",
        ])
          headers.delete(name)
        request = { ...init, method: "GET", body: undefined, headers }
      } else {
        if (init.body instanceof ReadableStream) throw new TypeError("Cannot replay a streaming redirect body")
        request = { ...init, headers }
      }
      currentUrl = nextUrl
      continue
    }
    return { owner, finalUrl: response.url || currentUrl }
  }
  throw new Error(`Too many redirects (exceeded ${maxHops} hops)`)
}
