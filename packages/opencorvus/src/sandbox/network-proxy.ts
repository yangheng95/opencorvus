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

function decodeIpv6MappedIpv4(lowerIpv6: string): string | undefined {
  const prefix = "::ffff:"
  if (!lowerIpv6.startsWith(prefix)) return undefined
  const tail = lowerIpv6.slice(prefix.length)
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(tail)) return tail
  const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail)
  if (!hexPair) return undefined
  const hi = Number.parseInt(hexPair[1]!, 16)
  const lo = Number.parseInt(hexPair[2]!, 16)
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = normalizeHostname(hostname)
  if (!host) return true
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0") return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (ipv4) {
    const octets = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])]
    if (octets.some((n) => n > 255)) return true
    const [a, b] = octets as [number, number, number, number]
    if (a === 10 || a === 127 || a === 0) return true
    if (a === 169 && b === 254) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }
  if (host.includes(":")) {
    const lower = host.toLowerCase()
    const mappedIpv4 = decodeIpv6MappedIpv4(lower)
    if (mappedIpv4) return isPrivateOrLoopbackHost(mappedIpv4)
    if (
      lower === "::" ||
      lower === "::1" ||
      /^fe[89ab][0-9a-f]:/.test(lower) ||
      lower.startsWith("fc") ||
      lower.startsWith("fd")
    ) {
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
