import { awaitWithAbort, abortAfterAny } from "@/util/abort"
import { normalizeHostname, isPrivateOrLoopbackHost } from "../browser/network-policy"
export { normalizeHostname, isLoopbackHost, isPrivateOrLoopbackHost } from "../browser/network-policy"
// Use the installed dispatcher implementation. Bun’s built-in undici shim does not implement Agent.connect.
import { Agent, buildConnector, fetch as dispatchFetch, type RequestInit as DispatchInit } from "undici/index.js"
import type dns from "node:dns"
import { lookup as dnsLookup } from "node:dns/promises"
import http from "node:http"
import net from "node:net"
import type { AddressInfo } from "node:net"

type ResolvedHostAddress = Readonly<{ address: string; family: 4 | 6 }>

interface SandboxNetworkProxyOptions {
  signal?: AbortSignal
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
  const lifetime = new AbortController()
  const activeSockets = new Set<net.Socket>()
  const requests = new Map<http.ClientRequest, Promise<void>>()
  let allowedRequests = 0
  let blockedRequests = 0
  const blockedHosts = new Set<string>()
  let closing: Promise<void> | undefined

  const trackSocket = (socket: net.Socket) => {
    if (lifetime.signal.aborted) return void socket.destroy()
    if (activeSockets.has(socket)) return
    activeSockets.add(socket)
    socket.once("close", () => activeSockets.delete(socket))
  }

  const recordBlocked = (host: string) => {
    blockedRequests += 1
    if (blockedHosts.size < 64) blockedHosts.add(host || "<invalid>")
  }

  const resolvePinnedTarget = async (
    rawHost: string,
    client: Pick<net.Socket, "once" | "removeListener">,
  ): Promise<{ ok: true; pinned?: ResolvedHostAddress } | { ok: false; status: 403 | 502; message: string }> => {
    const host = normalizeHostname(rawHost)
    if (allowPrivateTargets || net.isIP(host) !== 0) {
      return { ok: true }
    }
    let resolved: readonly ResolvedHostAddress[]
    const disconnected = new AbortController()
    const cancel = () => disconnected.abort()
    client.once("close", cancel)
    const deadline = abortAfterAny(connectTimeoutMs, disconnected.signal, ...(options.signal ? [options.signal] : []))
    try {
      deadline.signal.throwIfAborted()
      resolved = await awaitWithAbort(lookupFn(host), deadline.signal)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { ok: false, status: 502, message: `Sandbox proxy DNS lookup failed for ${host}: ${message}` }
    } finally {
      client.removeListener("close", cancel)
      deadline.clearTimeout()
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
    void resolvePinnedTarget(target.hostname, clientReq.socket).then((resolution) => {
      if (lifetime.signal.aborted || clientRes.destroyed || clientReq.socket.destroyed) return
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
          agent: false,
          signal: lifetime.signal,
          ...(resolution.pinned ? { lookup: createPinnedLookup(resolution.pinned) } : {}),
        },
        (upstreamRes) => {
          if (clientRes.destroyed || lifetime.signal.aborted) return void upstreamRes.destroy()
          upstreamRes.once("error", error => clientRes.destroy(error))
          clientRes.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
          upstreamRes.pipe(clientRes)
        },
      )
      const disconnect = () => { upstream.destroy() }
      clientRes.once("close", disconnect)
      requests.set(upstream, new Promise<void>(resolve => {
        upstream.once("close", () => {
          clientRes.removeListener("close", disconnect)
          requests.delete(upstream)
          resolve()
        })
      }))
      upstream.on("timeout", () => {
        upstream.destroy(new Error("Upstream request timed out"))
      })
      upstream.on("error", (err) => {
        if (clientRes.destroyed || lifetime.signal.aborted) return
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
    void resolvePinnedTarget(authority.host, req.socket).then((resolution) => {
      if (lifetime.signal.aborted || clientSocket.destroyed) return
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
      clientSocket.once("close", () => upstream.destroy())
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
    const settled = [...requests.values()]
    lifetime.abort()
    for (const request of requests.keys()) request.destroy()
    for (const socket of activeSockets) {
      settled.push(new Promise<void>(resolve => socket.once("close", () => resolve())))
      socket.destroy()
    }
    await Promise.all([...settled, new Promise<void>(resolve => server.close(() => resolve()))])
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
