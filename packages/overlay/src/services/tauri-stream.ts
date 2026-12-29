import {
  joinServerBaseUrl,
  STREAM_INSTANCE_QUERY_KEY,
  STREAM_SOCKET_PATH,
  STREAM_SOCKET_PROTOCOL,
  STREAM_SOCKET_TICKET_PREFIX,
  STREAM_SOCKET_TARGET_HEADER,
  STREAM_SOCKET_METHOD_HEADER,
  STREAM_SOCKET_OPEN_TIMEOUT_MS,
  createStreamSocketDecoder,
  decodeStreamSocketAdmission,
  STREAM_FAILURE_PROVENANCE,
  STREAM_LIFECYCLE_EVENT_NAME,
  STREAM_LIFECYCLE_PROTOCOL,
} from "@opencorvus-ai/transport-protocol"
import type { StreamCloseInitiator, StreamLifecycleEvent } from "@opencorvus-ai/transport-protocol"
import {
  apiHeaders as apiHeadersFromState,
  apiUrl as apiUrlFromState,
  getServerUrl,
  onAuthChange,
} from "./api-state"
import { StreamRejection, type RequestBody, type StreamHandle, type StreamHandlers, type StreamOpenRequest, type TransportRequest } from "./host-transport"
import { randomUUID } from "../utils/random-id"

export function buildUrl(
  path: string,
  query?: TransportRequest["query"],
  baseUrl?: string,
  method: NonNullable<TransportRequest["method"]> = "GET",
): URL {
  // apiUrl resolves serverUrl + method-aware ?directory= scope injection.
  const u = new URL(apiUrlFromState(path, baseUrl, method))
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue
      u.searchParams.set(k, String(v))
    }
  }
  return u
}

function withRequestBody(init: RequestInit, body: BodyInit, defaultMediaType?: string): RequestInit {
  if (!defaultMediaType) return { ...init, body }
  const headers = new Headers(init.headers)
  if (!headers.has("Content-Type")) headers.set("Content-Type", defaultMediaType)
  return { ...init, body, headers }
}

export function applyBody(init: RequestInit, body?: RequestBody): RequestInit {
  if (!body || body.kind === "none") return init
  switch (body.kind) {
    case "json":
      return withRequestBody(init, JSON.stringify(body.value), "application/json")
    case "text":
      return withRequestBody(init, body.value, "text/plain;charset=utf-8")
    case "form":
      // FormData sets its own multipart Content-Type with boundary.
      return { ...init, body: body.value }
    case "binary":
      return withRequestBody(init, body.value as unknown as BodyInit, body.contentType)
  }
}

/** UI GET and POST streams share one socket; business owners retain reconnect. */
export function openSocketStream(input: StreamOpenRequest, handlers: StreamHandlers): StreamHandle {
  const streamID = randomUUID()
  const serverUrl = getServerUrl()
  const admissionUrl = joinServerBaseUrl(serverUrl, STREAM_SOCKET_PATH)
  // The service dispatches this target internally, beneath its own origin.
  const target = buildUrl(input.path, input.query, admissionUrl.origin, input.method ?? "GET")
  target.searchParams.set(STREAM_INSTANCE_QUERY_KEY, streamID)
  const dispatchTarget = target.pathname + target.search
  const requestURL = joinServerBaseUrl(serverUrl, dispatchTarget).href
  const controller = new AbortController()
  let socket: WebSocket | undefined
  let closed = false
  let opened = false
  let rejected: { status: number; statusText: string } | undefined
  const decodeFrame = createStreamSocketDecoder((data, parsed) => {
    if (!closed) handlers.onEvent(data, parsed)
  })
  const lifecycle = (event: StreamLifecycleDetail) => {
    emitStreamLifecycle({
      ...event,
      protocol: STREAM_LIFECYCLE_PROTOCOL,
      streamID,
      timestampMilliseconds: performance.timeOrigin + performance.now(),
      requestURL,
    })
  }
  const close = (reason: string, initiator: StreamCloseInitiator | "transport" = "transport") => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    activeStreamForceClose.delete(forceClose)
    input.signal?.removeEventListener("abort", abort)
    controller.abort()
    socket?.close()
    lifecycle({ phase: "closing", initiator, reason })
    try {
      handlers.onClose?.(reason)
    } catch {}
  }
  const fail = (error: unknown) => {
    if (closed) return
    const failure = error instanceof Error ? error : new Error(String(error))
    const cause = rejected
      ? new StreamRejection("response", rejected.status, rejected.statusText, failure.message)
      : failure
    lifecycle({ phase: "failed", failureProvenance: STREAM_FAILURE_PROVENANCE, reason: cause.message })
    try {
      handlers.onError?.(cause)
    } catch {}
    close("stream-socket-error")
  }
  const forceClose = () => close("auth-changed")
  const abort = () => close("aborted")
  const timer = setTimeout(() => fail(new Error("stream socket open timeout")), STREAM_SOCKET_OPEN_TIMEOUT_MS)
  ;(timer as { unref?: () => void }).unref?.()
  activeStreamForceClose.add(forceClose)
  if (input.signal?.aborted) abort()
  else input.signal?.addEventListener("abort", abort, { once: true })
  if (!closed)
    void (async () => {
      const init = applyBody(
        {
          method: "POST",
          headers: {
            ...apiHeadersFromState(),
            ...(input.headers ?? {}),
            [STREAM_SOCKET_METHOD_HEADER]: input.method ?? "GET",
            [STREAM_SOCKET_TARGET_HEADER]: dispatchTarget,
          },
          signal: controller.signal,
        },
        input.body,
      )
      const response = await fetch(admissionUrl.href, init)
      if (closed) {
        await response.body?.cancel()
        return
      }
      if (!response.ok) throw new StreamRejection("admission", response.status, response.statusText, await response.text())
      const { ticket } = decodeStreamSocketAdmission(await response.json())
      if (closed) return
      const endpoint = new URL(admissionUrl)
      endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:"
      socket = new WebSocket(endpoint.toString(), [STREAM_SOCKET_PROTOCOL, STREAM_SOCKET_TICKET_PREFIX + ticket])
      socket.binaryType = "arraybuffer"
      socket.addEventListener("message", (event) => {
        if (closed) return
        try {
          const control = decodeFrame(event.data)
          if (control.type === "response") {
            if (!control.streaming) {
              rejected = control
              return
            }
            opened = true
            clearTimeout(timer)
            lifecycle({ phase: "opened" })
            try {
              handlers.onOpen?.()
            } catch {}
          } else if (control.type === "error") fail(new Error(control.message))
          else if (control.type === "end") {
            if (rejected) fail(new Error(rejected.statusText))
            else close("stream-done")
          }
        } catch (error) {
          fail(error)
        }
      })
      socket.addEventListener("error", () => fail(new Error("stream socket connection error")))
      socket.addEventListener("close", () => {
        if (!closed) fail(new Error(opened ? "stream socket disconnected" : "stream socket closed before response"))
      })
    })().catch(fail)
  return {
    close(initiator) {
      close(initiator, initiator)
    },
  }
}

/**
 * audit-2026-04-29 W2-V1 — module-level set of "force close on auth
 * change" thunks. Every stream opened via this transport registers a
 * thunk that closes itself with reason "auth-changed". When the user
 * rotates the sidecar password (configure({password})), api.ts fires
 * its auth-change event and we drain the set. Close delivers the retired
 * authority to the original owner; only a current business owner may reconnect.
 *
 * Each socket admission and canonical request belong to that captured
 * authority, so retired readers settle before business owners reconnect.
 */
const activeStreamForceClose = new Set<() => void>()
let streamLifecycleSequence = 0

type UnsequencedStreamLifecycleEvent = StreamLifecycleEvent extends infer Event
  ? Event extends StreamLifecycleEvent
    ? Omit<Event, "sequence">
    : never
  : never

type StreamLifecycleDetail = UnsequencedStreamLifecycleEvent extends infer Event
  ? Event extends UnsequencedStreamLifecycleEvent
    ? Omit<Event, "protocol" | "streamID" | "timestampMilliseconds" | "requestURL">
    : never
  : never

function emitStreamLifecycle(event: UnsequencedStreamLifecycleEvent): void {
  globalThis.dispatchEvent(
    new CustomEvent(STREAM_LIFECYCLE_EVENT_NAME, {
      detail: { ...event, sequence: ++streamLifecycleSequence },
    }),
  )
}

let authChangeUnsubscribe: (() => void) | undefined

export function ensureAuthChangeSubscribed(): void {
  if (authChangeUnsubscribe) return
  authChangeUnsubscribe = onAuthChange(() => {
    // Drain a snapshot so newly-opened streams (created during the
    // close cascade by the business reconnect) aren't immediately
    // re-closed.
    const snapshot = [...activeStreamForceClose]
    activeStreamForceClose.clear()
    for (const fn of snapshot) {
      try {
        fn()
      } catch {}
    }
  })
}
