import {
  STREAM_SOCKET_METHOD_HEADER,
  STREAM_SOCKET_OPEN_TIMEOUT_MS,
  STREAM_SOCKET_PATH,
  STREAM_SOCKET_PROTOCOL,
  STREAM_SOCKET_TARGET_HEADER,
  STREAM_SOCKET_TICKET_PREFIX,
  type StreamSocketControl,
} from "@opencorvus-ai/transport-protocol"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { abortAfterAny } from "@/util/abort"
import { isAllowedRequestOrigin } from "./cors"

function isEventStreamContentType(value: string | null): boolean {
  if (!value) return false
  try {
    return baseMediaType(value) === "text/event-stream"
  } catch {
    return false
  }
}

interface SocketChannel {
  send(data: string | Uint8Array): number
  close(code?: number, reason?: string): void
}

interface Ticket {
  request: Request
  bytes: number
  origin: string | null
  controller: AbortController
  timer: ReturnType<typeof setTimeout>
  expiresAt: number
}

export interface StreamSocketOwner {
  open(socket: SocketChannel): void
  close(): void
  drain(): void
}

function failure(status: number, code: string, message: string) {
  return Response.json({ name: "StreamTransportError", data: { code, message } }, { status })
}

const MAX_PENDING_TICKETS = 256
const MAX_TICKET_BYTES = 1024 * 1024
const MAX_PENDING_BYTES = 8 * 1024 * 1024
const MAX_ERROR_BYTES = 64 * 1024

async function readTicketBody(request: Request, limit: number, signal: AbortSignal) {
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    signal.throwIfAborted()
    const bytes = new Uint8Array(limit)
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return bytes.subarray(0, size)
      if (size + value.byteLength > limit) {
        cancel()
        return
      }
      bytes.set(value, size)
      size += value.byteLength
    }
  } finally {
    signal.removeEventListener("abort", cancel)
    reader.releaseLock()
  }
}

async function readErrorText(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder()
  let remaining = MAX_ERROR_BYTES
  let message = ""
  while (remaining > 0) {
    const { done, value } = await reader.read()
    if (done) break
    const chunk = value.subarray(0, remaining)
    message += decoder.decode(chunk, { stream: true })
    remaining -= chunk.byteLength
  }
  return message + decoder.decode()
}

/** One listener's temporary admissions and response readers, never a business event source. */
export function createStreamSocketTransport(dispatch: (request: Request) => Promise<Response> | Response) {
  let disposed = false
  const unavailable = () => failure(503, "listener-required", "A WebSocket listener is required")
  const tickets = new Map<string, Ticket>()
  const preparing = new Set<AbortController>()
  let pendingBytes = 0
  const owners = new Set<StreamSocketOwner>()

  function releaseTicket(token: string, ticket: Ticket) {
    if (!tickets.delete(token)) return
    pendingBytes -= ticket.bytes
    clearTimeout(ticket.timer)
  }

  function retireTicket(token: string, ticket: Ticket) {
    releaseTicket(token, ticket)
    ticket.controller.abort()
  }

  function evictExpiredTickets(now = Date.now()) {
    for (const [token, ticket] of [...tickets]) {
      if (now >= ticket.expiresAt) retireTicket(token, ticket)
    }
  }

  async function prepare(request: Request): Promise<Response> {
    if (disposed) return unavailable()
    if (!isAllowedRequestOrigin(request))
      return failure(403, "origin-forbidden", "The WebSocket Origin is not allowed")
    const method = request.headers.get(STREAM_SOCKET_METHOD_HEADER)
    const path = request.headers.get(STREAM_SOCKET_TARGET_HEADER)
    const base = new URL(request.url)
    if (!path?.startsWith("/") || path.startsWith("//") || (method !== "GET" && method !== "POST"))
      return failure(400, "invalid-target", "A relative stream target and GET or POST method are required")
    let target: URL
    try {
      target = new URL(path, base)
    } catch {
      return failure(400, "invalid-target", "The stream target must belong to this server")
    }
    let decodedPathname: string
    try {
      decodedPathname = decodeURIComponent(target.pathname)
    } catch {
      return failure(400, "invalid-target", "The stream target must belong to this server")
    }
    const canonicalPathname = decodedPathname.replace(/\/+/g, "/").replace(/\/+$/, "") || "/"
    if (
      target.origin !== base.origin ||
      target.hash ||
      canonicalPathname === STREAM_SOCKET_PATH
    )
      return failure(400, "invalid-target", "The stream target must belong to this server")
    const length = request.headers.get("content-length")
    if (length !== null && !/^\d+$/.test(length))
      return failure(400, "invalid-body", "Invalid stream request length")
    const declared = length === null ? undefined : Number(length)
    if (declared !== undefined && declared > MAX_TICKET_BYTES)
      return failure(413, "body-too-large", "Stream request exceeds the ticket byte limit")
    // Unknown-length uploads reserve their full allowance before the first read.
    const reserved = declared ?? (request.body ? MAX_TICKET_BYTES : 0)
    evictExpiredTickets()
    if (tickets.size + preparing.size >= MAX_PENDING_TICKETS || pendingBytes + reserved > MAX_PENDING_BYTES)
      return failure(429, "too-many-tickets", "Too many pending stream tickets; retry shortly")
    const controller = new AbortController()
    const upload = abortAfterAny(STREAM_SOCKET_OPEN_TIMEOUT_MS, controller.signal, request.signal)
    preparing.add(controller)
    pendingBytes += reserved
    try {
      const body = await readTicketBody(request, reserved, upload.signal)
      if (disposed) return unavailable()
      upload.signal.throwIfAborted()
      if (!body) return failure(413, "body-too-large", "Stream request exceeds its reserved byte limit")
      if (declared !== undefined && body.byteLength !== declared)
        return failure(400, "invalid-body", "Stream request length mismatch")
      if (method === "GET" && body.byteLength)
        return failure(400, "invalid-body", "GET streams require an empty request body")
      const headers = new Headers(request.headers)
      for (const name of [STREAM_SOCKET_METHOD_HEADER, STREAM_SOCKET_TARGET_HEADER, "content-length", "connection"])
        headers.delete(name)
      headers.set("accept-encoding", "identity")
      headers.set("accept", "text/event-stream")
      const token = crypto.randomUUID()
      const response = Response.json({ ticket: token }, { headers: { "Cache-Control": "no-store" } })
      const forwarded = new Request(target, {
        method, headers, body: method === "POST" ? body.slice() : undefined, signal: controller.signal,
      })
      const timer = setTimeout(() => {
        const current = tickets.get(token)
        if (current) retireTicket(token, current)
      }, STREAM_SOCKET_OPEN_TIMEOUT_MS)
      timer.unref?.()
      tickets.set(token, {
        request: forwarded, bytes: body.byteLength, origin: request.headers.get("origin"),
        controller, timer, expiresAt: Date.now() + STREAM_SOCKET_OPEN_TIMEOUT_MS,
      })
      pendingBytes += body.byteLength
      return response
    } catch {
      if (disposed) return unavailable()
      return failure(400, "invalid-body", "Could not read the stream request body")
    } finally {
      upload.clearTimeout()
      preparing.delete(controller)
      pendingBytes -= reserved
    }
  }

  function upgrade(
    request: Request,
    server: {
      upgrade(request: Request, options: { data: StreamSocketOwner; headers: Record<string, string> }): boolean
    },
  ): Response | undefined {
    if (disposed) return unavailable()
    if (!isAllowedRequestOrigin(request))
      return failure(403, "origin-forbidden", "The WebSocket Origin is not allowed")
    const origin = request.headers.get("origin")
    const protocols =
      request.headers
        .get("sec-websocket-protocol")
        ?.split(",")
        .map((item) => item.trim()) ?? []
    const token = protocols
      .find((item) => item.startsWith(STREAM_SOCKET_TICKET_PREFIX))
      ?.slice(STREAM_SOCKET_TICKET_PREFIX.length)
    const ticket = token ? tickets.get(token) : undefined
    const expired = ticket !== undefined && Date.now() >= ticket.expiresAt
    if (expired) retireTicket(token!, ticket)
    if (!protocols.includes(STREAM_SOCKET_PROTOCOL) || !ticket || expired || ticket.origin !== origin)
      return failure(401, "ticket-required", "A current stream ticket from the same Origin is required")
    releaseTicket(token!, ticket)
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    let cancelPromise: Promise<void> | undefined
    let socket: SocketChannel | undefined
    let closed = false
    let drained: (() => void) | undefined
    const cancelReader = () => {
      if (!reader) return Promise.resolve()
      cancelPromise ??= reader.cancel().catch(() => undefined)
      return cancelPromise
    }
    const close = () => {
      if (closed) return
      closed = true
      owners.delete(owner)
      ticket.controller.abort()
      void cancelReader()
      drained?.()
      drained = undefined
      try {
        socket?.close(1000, "stream-done")
      } catch {}
    }
    const send = async (data: string | Uint8Array) => {
      if (closed || data.length === 0) return
      const count = socket!.send(data)
      if (count === 0) throw new Error("Stream socket closed while sending")
      if (count === -1)
        await new Promise<void>((resolve) => {
          drained = resolve
        })
    }
    const control = (value: StreamSocketControl) => send(JSON.stringify(value))
    const owner: StreamSocketOwner = {
      open(channel) {
        socket = channel
        if (closed) {
          channel.close(1001, "Listener stopped")
          return
        }
        void (async () => {
          try {
            const response = await dispatch(ticket.request)
            if (closed) {
              await response.body?.cancel()
              return
            }
            const streaming =
              response.ok && !!response.body && isEventStreamContentType(response.headers.get("content-type"))
            reader = response.body?.getReader()
            await control({ type: "response", status: response.status, statusText: response.statusText, streaming })
            if (!streaming) {
              const message = reader ? await readErrorText(reader) : ""
              await control({ type: "error", message: message || `Stream response ${response.status}` })
              return
            }
            while (reader && !closed) {
              const { done, value } = await reader.read()
              if (done) break
              await send(value)
            }
            if (!closed) await control({ type: "end" })
          } catch (error) {
            if (!closed) {
              try {
                await control({ type: "error", message: error instanceof Error ? error.message : String(error) })
              } catch {}
            }
          } finally {
            close()
            await cancelReader()
            try {
              reader?.releaseLock()
            } catch {}
          }
        })()
      },
      close,
      drain() {
        drained?.()
        drained = undefined
      },
    }
    owners.add(owner)
    try {
      if (server.upgrade(request, { data: owner, headers: { "Sec-WebSocket-Protocol": STREAM_SOCKET_PROTOCOL } }))
        return
    } catch {
      close()
      return failure(400, "upgrade-required", "The WebSocket upgrade could not be established")
    }
    close()
    return failure(400, "upgrade-required", "A WebSocket upgrade request is required")
  }

  return {
    prepare,
    upgrade,
    dispose() {
      disposed = true
      for (const controller of preparing) controller.abort()
      for (const [token, ticket] of tickets) retireTicket(token, ticket)
      for (const owner of [...owners]) owner.close()
    },
  }
}

export type StreamSocketTransport = ReturnType<typeof createStreamSocketTransport>

/** Native listener glue; all request, response and reader ownership lives above. */
export const streamSocketWebSocketHandler = {
  open(socket) {
    socket.data.open(socket)
  },
  message(socket) {
    socket.close(1008, "Response-only stream")
  },
  close(socket) {
    socket.data.close()
  },
  drain(socket) {
    socket.data.drain()
  },
} satisfies Bun.WebSocketHandler<StreamSocketOwner>
