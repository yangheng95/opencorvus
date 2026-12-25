// Use the installed dispatcher implementation. Bun’s built-in undici shim does not implement Agent.connect.
import { Agent, buildConnector, fetch as dispatchFetch, type RequestInit as DispatchInit } from "undici/index.js"
import type dns from "node:dns"
import { lookup as dnsLookup } from "node:dns/promises"
import http from "node:http"
import net from "node:net"
import type { AddressInfo } from "node:net"

type ResolvedHostAddress = Readonly<{ address: string; family: 4 | 6 }>

interface SandboxNetworkProxyOptions {
  /** Allowed hostnames: exact ('github.com') or wildcard subdomain ('*.github.com'). */
  allowedDomains: readonly string[]
  /** Optional override to permit loopback/private IP destinations (default false to prevent SSRF). */
  allowPrivateTargets?: boolean
  /** Upstream connection timeout in milliseconds (default 15_000). */
  connectTimeoutMs?: number
  /** Optional DNS lookup override (for deterministic testing without external DNS). */
  lookup?: (hostname: string) => Promise<readonly ResolvedHostAddress[]>
}

interface SandboxNetworkProxyStats {
  allowedRequests: number
  blockedRequests: number
  blockedHosts: string[]
}

export interface SandboxNetworkProxy extends AsyncDisposable {
  readonly port: number
  readonly url: string
  proxyEnv(): Record<string, string>
  stats(): SandboxNetworkProxyStats
  close(): Promise<void>
}

export function normalizeHostname(raw: string): string {
  const trimmed = raw.trim().toLowerCase()
  const unbracketed = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed
  return unbracketed.replace(/\.+$/, "")
}

function parseIpv4Octets(host: string): [number, number, number, number] | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return undefined
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])]
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return undefined
  return octets as [number, number, number, number]
}

function isIpv4Loopback(octets: readonly [number, number, number, number]): boolean {
  return octets[0] === 127
}

function isIpv4PrivateOrLoopback(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 192 && b === 168) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

function parseIpv6Groups(rawHost: string): number[] | undefined {
  const withoutZone = rawHost.split("%", 1)[0] ?? ""
  if (!withoutZone.includes(":")) return undefined
  let working = withoutZone
  let embeddedIpv4Groups: [number, number] | undefined
  if (working.includes(".")) {
    const lastColon = working.lastIndexOf(":")
    if (lastColon === -1) return undefined
    const octets = parseIpv4Octets(working.slice(lastColon + 1))
    if (!octets) return undefined
    embeddedIpv4Groups = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]]
    working = working.slice(0, lastColon)
    if (working.endsWith(":")) {
      // Preserve `::` compression when the embedded IPv4 follows `::`, e.g. `::127.0.0.1`
      working = working.endsWith("::") ? working : `${working}:`
    }
  }

  const targetCount = embeddedIpv4Groups ? 6 : 8
  const doubleColonParts = working.split("::")
  if (doubleColonParts.length > 2) return undefined

  const parseSegmentList = (part: string): number[] | undefined => {
    if (!part) return []
    const segments = part.split(":")
    const parsed: number[] = []
    for (const seg of segments) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return undefined
      parsed.push(Number.parseInt(seg, 16))
    }
    return parsed
  }

  let groups: number[]
  if (doubleColonParts.length === 2) {
    const left = parseSegmentList(doubleColonParts[0]!)
    const right = parseSegmentList(doubleColonParts[1]!)
    if (!left || !right) return undefined
    const missing = targetCount - (left.length + right.length)
    if (missing < 1) return undefined
    groups = [...left, ...Array<number>(missing).fill(0), ...right]
  } else {
    const parsed = parseSegmentList(doubleColonParts[0]!)
    if (!parsed || parsed.length !== targetCount) return undefined
    groups = parsed
  }

  if (embeddedIpv4Groups) groups.push(embeddedIpv4Groups[0], embeddedIpv4Groups[1])
  return groups.length === 8 ? groups : undefined
}

function extractEmbeddedIpv4FromIpv6(groups: readonly number[]): [number, number, number, number] | undefined {
  const toOctets = (hi: number, lo: number): [number, number, number, number] => [
    (hi >> 8) & 0xff,
    hi & 0xff,
    (lo >> 8) & 0xff,
    lo & 0xff,
  ]
  // IPv4-mapped IPv6 (::ffff:0:0/96)
  if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
    return toOctets(groups[6]!, groups[7]!)
  }
  // IPv4-translated SIIT (::ffff:0:0:0/96, RFC 2765)
  if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0xffff && groups[5] === 0) {
    return toOctets(groups[6]!, groups[7]!)
  }
  // NAT64 well-known prefix (64:ff9b::/96, RFC 6052)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
    return toOctets(groups[6]!, groups[7]!)
  }
  // Deprecated IPv4-compatible IPv6 (::/96, excluding :: and ::1)
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    (groups[6]! !== 0 || groups[7]! > 1)
  ) {
    return toOctets(groups[6]!, groups[7]!)
  }
  return undefined
}

export function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHostname(hostname)
  if (!host) return false
  if (host === "localhost" || host.endsWith(".localhost")) return true
  const ipv4 = parseIpv4Octets(host)
  if (ipv4) return isIpv4Loopback(ipv4)
  if (host.includes(":")) {
    const groups = parseIpv6Groups(host)
    if (!groups) return false
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true
    const embeddedIpv4 = extractEmbeddedIpv4FromIpv6(groups)
    if (embeddedIpv4) return isIpv4Loopback(embeddedIpv4)
  }
  return false
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = normalizeHostname(hostname)
  if (!host) return true
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
    const octets = parseIpv4Octets(host)
    return !octets || isIpv4PrivateOrLoopback(octets)
  }
  if (host.includes(":")) {
    const groups = parseIpv6Groups(host)
    if (!groups) return true
    const isUnspecified = groups.every((g) => g === 0)
    const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1
    if (isUnspecified || isLoopback) return true
    const embeddedIpv4 = extractEmbeddedIpv4FromIpv6(groups)
    if (embeddedIpv4) return isIpv4PrivateOrLoopback(embeddedIpv4)
    const first = groups[0]!
    // IPv6 link-local fe80::/10 (fe80..febf) and unique-local fc00::/7 (fc00..fdff)
    if ((first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00) {
      return true
    }
  }
  return false
}

export function isDomainAllowed(
  hostname: string,
  allowedDomains: readonly string[],
  options?: { allowPrivateTargets?: boolean },
): boolean {
  const host = normalizeHostname(hostname)
  if (!host) return false
  let matched = false
  for (const rawPattern of allowedDomains) {
    const pattern = normalizeHostname(rawPattern)
    if (!pattern) continue
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(2)
      if (suffix && host.length > suffix.length + 1 && host.endsWith(`.${suffix}`)) {
        matched = true
        break
      }
    } else if (host === pattern) {
      matched = true
      break
    }
  }
  if (!matched) return false
  if (isPrivateOrLoopbackHost(host) && !options?.allowPrivateTargets) {
    // Only allow a private/loopback target when explicitly opted in via allowPrivateTargets.
    return false
  }
  return true
}

function parseAuthority(authority: string, defaultPort: number): { host: string; port: number } | undefined {
  const trimmed = authority.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(`http://${trimmed}`)
    const port = parsed.port ? Number(parsed.port) : defaultPort
    if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
    return { host: normalizeHostname(parsed.hostname), port }
  } catch {
    return undefined
  }
}

// Keep the URL authority for HTTP Host and certificate verification. Only
// the socket destination changes. Each redirect owns an independent dispatcher.
export async function fetchPinned(url: string, init: RequestInit, address: string): Promise<Response> {
  const connect = buildConnector({})
  const dispatcher = new Agent({
    connect(options, callback) {
      connect({ ...options, hostname: address, servername: options.hostname }, callback)
    },
  })
  try {
    const response = await dispatchFetch(url, { ...init as DispatchInit, dispatcher, redirect: "manual" })
    return response as unknown as Response
  } finally {
    // Graceful close waits for consumption or cancellation of the live body.
    void dispatcher.close().catch(() => dispatcher.destroy())
  }
}

function createPinnedLookup(pinned: ResolvedHostAddress): net.LookupFunction {
  return ((
    _hostname: string,
    options: dns.LookupOptions | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void),
    callback?: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
  ) => {
    const cb = typeof options === "function" ? options : callback!
    if (typeof options === "object" && options !== null && options.all) {
      ;(cb as unknown as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(null, [
        { address: pinned.address, family: pinned.family },
      ])
      return
    }
    ;(cb as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
      null,
      pinned.address,
      pinned.family,
    )
  }) as net.LookupFunction
}

export async function startSandboxNetworkProxy(options: SandboxNetworkProxyOptions): Promise<SandboxNetworkProxy> {
  const allowedDomains = [...options.allowedDomains].map((item) => item.trim()).filter(Boolean)
  const connectTimeoutMs = options.connectTimeoutMs ?? 15_000
  const allowPrivateTargets = options.allowPrivateTargets === true
  const lookupFn =
    options.lookup ??
    (async (hostname: string): Promise<readonly ResolvedHostAddress[]> => {
      const results = await dnsLookup(hostname, { all: true })
      return results.map((entry) => ({ address: entry.address, family: entry.family === 6 ? 6 : 4 }))
    })
  const activeSockets = new Set<net.Socket>()
  let allowedRequests = 0
  let blockedRequests = 0
  const blockedHosts = new Set<string>()
  let closing: Promise<void> | undefined

  const trackSocket = (socket: net.Socket) => {
    activeSockets.add(socket)
    socket.once("close", () => activeSockets.delete(socket))
  }

  const recordBlocked = (host: string) => {
    blockedRequests += 1
    if (blockedHosts.size < 64) blockedHosts.add(host || "<invalid>")
  }

  const resolvePinnedTarget = async (
    rawHost: string,
  ): Promise<{ ok: true; pinned?: ResolvedHostAddress } | { ok: false; status: 403 | 502; message: string }> => {
    const host = normalizeHostname(rawHost)
    if (allowPrivateTargets || net.isIP(host) !== 0) {
      return { ok: true }
    }
    let resolved: readonly ResolvedHostAddress[]
    try {
      resolved = await lookupFn(host)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { ok: false, status: 502, message: `Sandbox proxy DNS lookup failed for ${host}: ${message}` }
    }
    if (resolved.length === 0) {
      return { ok: false, status: 502, message: `Sandbox proxy DNS lookup returned no addresses for ${host}` }
    }
    for (const candidate of resolved) {
      if (isPrivateOrLoopbackHost(candidate.address)) {
        recordBlocked(host)
        return {
          ok: false,
          status: 403,
          message: `Sandbox network policy denied host resolving to private address: ${host}`,
        }
      }
    }
    return { ok: true, pinned: resolved[0] }
  }

  const server = http.createServer((clientReq, clientRes) => {
    const rawUrl = clientReq.url ?? ""
    let target: URL
    try {
      target = new URL(rawUrl)
    } catch {
      recordBlocked(rawUrl)
      clientRes.writeHead(400, { "content-type": "text/plain" })
      clientRes.end("Sandbox proxy requires an absolute HTTP URL")
      return
    }
    if (target.protocol !== "http:") {
      recordBlocked(target.hostname)
      clientRes.writeHead(403, { "content-type": "text/plain" })
      clientRes.end(`Sandbox proxy denied protocol ${target.protocol}`)
      return
    }
    if (!isDomainAllowed(target.hostname, allowedDomains, { allowPrivateTargets })) {
      recordBlocked(target.hostname)
      clientRes.writeHead(403, { "content-type": "text/plain" })
      clientRes.end(`Sandbox network policy denied host: ${target.hostname}`)
      return
    }
    clientReq.pause()
    void resolvePinnedTarget(target.hostname).then((resolution) => {
      if (clientRes.destroyed || clientReq.destroyed) return
      if (!resolution.ok) {
        clientRes.writeHead(resolution.status, { "content-type": "text/plain" })
        clientRes.end(resolution.message)
        return
      }
      allowedRequests += 1
      const headers: http.OutgoingHttpHeaders = { ...clientReq.headers }
      delete headers["proxy-authorization"]
      delete headers["proxy-connection"]
      const upstream = http.request(
        {
          hostname: target.hostname,
          port: target.port ? Number(target.port) : 80,
          path: `${target.pathname}${target.search}`,
          method: clientReq.method,
          headers,
          timeout: connectTimeoutMs,
          ...(resolution.pinned ? { lookup: createPinnedLookup(resolution.pinned) } : {}),
        },
        (upstreamRes) => {
          clientRes.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
          upstreamRes.pipe(clientRes)
        },
      )
      upstream.on("timeout", () => {
        upstream.destroy(new Error("Upstream request timed out"))
      })
      upstream.on("error", (err) => {
        if (!clientRes.headersSent) {
          clientRes.writeHead(502, { "content-type": "text/plain" })
          clientRes.end(`Sandbox proxy upstream error: ${err.message}`)
          return
        }
        clientRes.destroy(err)
      })
      clientReq.on("error", () => {
        if (!upstream.destroyed) upstream.destroy()
      })
      clientReq.pipe(upstream)
      clientReq.resume()
    })
  })

  server.on("connection", trackSocket)

  server.on("connect", (req, clientSocket, head) => {
    trackSocket(clientSocket as net.Socket)
    const authority = parseAuthority(req.url ?? "", 443)
    if (!authority || !isDomainAllowed(authority.host, allowedDomains, { allowPrivateTargets })) {
      recordBlocked(authority?.host ?? req.url ?? "")
      clientSocket.write("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nSandbox network policy denied host\r\n")
      clientSocket.destroy()
      return
    }
    void resolvePinnedTarget(authority.host).then((resolution) => {
      if (clientSocket.destroyed) return
      if (!resolution.ok) {
        const statusLine = resolution.status === 403 ? "403 Forbidden" : "502 Bad Gateway"
        clientSocket.write(`HTTP/1.1 ${statusLine}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${resolution.message}\r\n`)
        clientSocket.destroy()
        return
      }
      allowedRequests += 1
      const upstream = net.connect(
        resolution.pinned
          ? {
              host: authority.host,
              port: authority.port,
              lookup: createPinnedLookup(resolution.pinned),
            }
          : {
              host: authority.host,
              port: authority.port,
            },
      )
      trackSocket(upstream)
      upstream.setTimeout(connectTimeoutMs)
      upstream.once("connect", () => {
        upstream.setTimeout(0)
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        if (head && head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      const fail = (message: string) => {
        if (!clientSocket.destroyed) {
          clientSocket.write(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${message}\r\n`)
          clientSocket.destroy()
        }
        if (!upstream.destroyed) upstream.destroy()
      }
      upstream.once("timeout", () => fail("Sandbox proxy CONNECT timed out"))
      upstream.once("error", (err) => fail(`Sandbox proxy CONNECT failed: ${err.message}`))
      clientSocket.once("error", () => {
        if (!upstream.destroyed) upstream.destroy()
      })
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo
  const port = address.port
  const url = `http://127.0.0.1:${port}`

  const close = () => closing ??= Promise.resolve().then(async () => {
    for (const socket of activeSockets) {
      socket.destroy()
    }
    activeSockets.clear()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  return {
    port,
    url,
    proxyEnv: () => ({
      HTTP_PROXY: url,
      HTTPS_PROXY: url,
      ALL_PROXY: url,
      http_proxy: url,
      https_proxy: url,
      all_proxy: url,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    }),
    stats: () => ({
      allowedRequests,
      blockedRequests,
      blockedHosts: [...blockedHosts].sort(),
    }),
    close,
    [Symbol.asyncDispose]: close,
  }
}
