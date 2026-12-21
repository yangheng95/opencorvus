import { armDeadlineTimer } from "@/util/deadline-timer"
import { awaitWithAbort } from "@/util/abort"
import { effectiveTimeout, type RemoteMcpConfig } from "./contracts"
import type { McpOAuthProvider } from "./oauth-provider"
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

export function mcpFetchRequestInit(timeout: number): RequestInit {
  return { signal: AbortSignal.timeout(timeout) }
}

// SDK request timeouts start after transport.start(). Cover both opening
// the event stream and the initialize exchange, then disarm the deadline.
export function remoteEstablishment(timeout: number, owner?: AbortSignal) {
  const controller = new AbortController()
  const signal = controller.signal
  return {
    signal,
    async run<T>(start: () => Promise<T>): Promise<T> {
      owner?.throwIfAborted()
      // A retained connection outlives the first caller.
      const abort = () => controller.abort(owner?.reason)
      owner?.addEventListener("abort", abort, { once: true })
      const cancel = armDeadlineTimer(Date.now() + timeout, () =>
        controller.abort(new DOMException("MCP connection establishment timed out", "TimeoutError")),
      )
      try {
        return await awaitWithAbort(start(), signal)
      } catch (error) {
        controller.abort(error)
        throw error
      } finally {
        cancel()
        owner?.removeEventListener("abort", abort)
      }
    },
  }
}

function unsupportedRemoteTransport(transport: never): never {
  throw new Error(`Unsupported remote MCP transport: ${String(transport)}`)
}

export function materializeRemoteRequest(mcp: RemoteMcpConfig, requestInit?: RequestInit, credentialSecret?: string) {
  const headers = new Headers(requestInit?.headers)
  let hasHeaders = requestInit?.headers !== undefined
  for (const [name, value] of Object.entries(mcp.headers ?? {})) {
    headers.set(name, value)
    hasHeaders = true
  }
  const url = new URL(mcp.url)
  if (mcp.credential) {
    if (!credentialSecret) throw new Error("MCP static credential is not configured")
    switch (mcp.credential.type) {
      case "query":
        url.searchParams.set(mcp.credential.name, credentialSecret)
        break
      case "bearer":
        headers.set("Authorization", `Bearer ${credentialSecret}`)
        hasHeaders = true
        break
      case "header":
        headers.set(mcp.credential.name, credentialSecret)
        hasHeaders = true
        break
    }
  }
  const materializedRequestInit =
    requestInit || hasHeaders ? { ...requestInit, ...(hasHeaders ? { headers } : {}) } : undefined
  return { url, requestInit: materializedRequestInit }
}

export function createRemoteTransport(
  mcp: RemoteMcpConfig,
  authProvider?: McpOAuthProvider,
  requestInit?: RequestInit,
  credentialSecret?: string,
  timeout = effectiveTimeout(mcp),
) {
  const materialized = materializeRemoteRequest(mcp, requestInit, credentialSecret)
  const options = {
    authProvider,
    requestInit: materialized.requestInit,
    fetch: (url: string | URL, init?: RequestInit) => {
      const signal = requestInit?.signal
      const send = () => fetch(
        url,
        signal
          ? {
              ...init,
              signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
            }
          : init,
      )
      if (authProvider && init?.body instanceof URLSearchParams && init.body.get("grant_type") === "refresh_token") {
        return authProvider.exchangeRefresh(init.body, send, timeout, signal ?? undefined)
      }
      return send()
    },
  }
  switch (mcp.transport) {
    case "sse":
      return {
        name: "SSE",
        transport: new SSEClientTransport(materialized.url, options),
      }
    case "streamable-http":
      return {
        name: "StreamableHTTP",
        transport: new StreamableHTTPClientTransport(materialized.url, options),
      }
  }
  return unsupportedRemoteTransport(mcp.transport)
}
