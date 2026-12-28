import { STREAM_EVENT_MAX_BYTES, StreamEventOverflowError } from "@opencorvus-ai/transport-protocol"
import { namedErrorResponse } from "./error"
import type { Context } from "hono"
import { streamSSE as honoStreamSSE, type SSEStreamingApi } from "hono/streaming"
import { accepts } from "hono/accepts"
import { HTTPException } from "hono/http-exception"
import { AsyncLocalStorage } from "node:async_hooks"
import { Duplex } from "node:stream"
import { constants, createGzip } from "node:zlib"
import { Log } from "@/util/log"
import { runOutsideInstanceContext } from "@/project/instance"
import { runWithIndependentProjectIdentity } from "@/project/independent-project-owner"
import { Database } from "@/storage/db"

type StreamSSEBind = <Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
) => (...args: Args) => Result

export type SerializedSSEStream = Pick<SSEStreamingApi, "writeSSE" | "abort" | "aborted">

export const sseEncodingResponses = {
  406: namedErrorResponse("No acceptable gzip or identity encoding for Server-Sent Events", "UnknownError"),
}

const MAX_PENDING_FRAMES = 1024

// Hono prefixes every logical data line and normalizes its line ending to LF.
export function sseDataFrameBytes(data: string): number {
  let bytes = Buffer.byteLength(data) + "data: \n\n".length
  for (const match of data.matchAll(/\r\n?|\n/g)) bytes += "data: \n".length - match[0].length
  return bytes
}

export function createSerializedSSEWriter(stream: SerializedSSEStream, onFailure: (error: unknown) => void) {
  let pendingBytes = 0
  let pendingFrames = 0
  let failed = false
  let accepting = true
  let tail = Promise.resolve()

  const fail = (error: unknown) => {
    if (failed) return
    failed = true
    accepting = false
    try {
      onFailure(error)
    } catch (cleanupFailure) {
      log.warn("Server-Sent Events writer cleanup failed", {
        cause: error instanceof Error ? error.message : String(error),
        error: cleanupFailure instanceof Error ? cleanupFailure.message : String(cleanupFailure),
      })
    } finally {
      stream.abort()
    }
  }

  // Bound the whole backlog as well as each individual framed event.
  function withinCapacity(frames: number, bytes: number) {
    if (!accepting || stream.aborted) return false
    if (frames <= MAX_PENDING_FRAMES && bytes <= STREAM_EVENT_MAX_BYTES) return true
    fail(new Error("Server-Sent Events backlog exceeded connection capacity"))
    return false
  }

  return {
    withinCapacity,
    write(data: string) {
      if (!accepting || stream.aborted) return tail
      const bytes = sseDataFrameBytes(data)
      if (bytes > STREAM_EVENT_MAX_BYTES) {
        fail(new StreamEventOverflowError())
        return tail
      }
      if (!withinCapacity(pendingFrames + 1, pendingBytes + bytes)) return tail
      pendingBytes += bytes
      pendingFrames++
      // A normal stop drains accepted frames. A failed connection retires the whole queue.
      tail = tail.then(async () => {
        try {
          if (!stream.aborted) await stream.writeSSE({ data })
        } finally {
          pendingBytes -= bytes
          pendingFrames--
        }
      }).catch(fail)
      return tail
    },
    stop() {
      accepting = false
    },
    idle() {
      return tail
    },
  }
}

type StreamSSECallback = (stream: SSEStreamingApi, bind: StreamSSEBind) => Promise<void>
type StreamSSEErrorHandler = (error: Error, stream: SSEStreamingApi) => Promise<void>

const log = Log.create({ service: "server.sse" })

function responseEncoding(c: Context): string {
  return accepts(c, {
    header: "Accept-Encoding",
    supports: ["gzip", "identity"],
    default: "identity",
    match(values) {
      const quality = (name: string) => {
        const value = values.find((value) => value.type.toLowerCase() === name)
        if (!value) return undefined
        const weight = Object.entries(value.params).find(([key]) => key.toLowerCase() === "q")?.[1]
        if (weight === undefined) return value.q
        const parsed = Number(weight)
        return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0
      }
      const wildcard = quality("*")
      const gzip = quality("gzip") ?? wildcard ?? 0
      const identity = quality("identity")
      if (gzip > 0 && (identity === undefined || gzip >= identity)) return "gzip"
      if (identity !== undefined ? identity > 0 : wildcard !== 0) return "identity"
      throw new HTTPException(406, { message: "SSE requires an acceptable gzip or identity content encoding" })
    },
  })
}

// SSE means Server-Sent Events; this wrapper is the only server-side SSE primitive.
function attachRequestAbort(c: Context, stream: SSEStreamingApi) {
  const signal = AbortSignal.any([c.req.raw.signal])
  const originalOnAbort = stream.onAbort.bind(stream)
  stream.onAbort = (listener) => {
    if (!stream.aborted) return originalOnAbort(listener)
    // Hono already dispatches abort once. Only late subscribers need delivery here.
    void Promise.resolve()
      .then(listener)
      .catch((error) => {
        log.warn("SSE abort listener failed", { error: error instanceof Error ? error.message : String(error) })
      })
  }

  const abort = () => stream.abort()
  if (signal.aborted) {
    abort()
    return () => {}
  }

  signal.addEventListener("abort", abort, { once: true })
  return () => signal.removeEventListener("abort", abort)
}

// The response reader can cancel independently of the original HTTP request.
export function streamAbortSignal(stream: SSEStreamingApi, reason?: DOMException): AbortSignal {
  if (stream.aborted) return AbortSignal.abort(reason)
  const controller = new AbortController()
  stream.onAbort(() => controller.abort(reason))
  return controller.signal
}

function createSSEStream(
  c: Context,
  runInScope: (run: () => Promise<void>) => Promise<void>,
  cb: StreamSSECallback,
  onError?: StreamSSEErrorHandler,
): Response {
  // Negotiate before the callback can acquire subscriptions or other owners.
  const encoding = responseEncoding(c)
  const response = honoStreamSSE(
    c,
    async (stream) => {
      const run = async () => {
        const restoreStreamContext = AsyncLocalStorage.snapshot()
        const bind: StreamSSEBind = (callback) => {
          return (...args) => restoreStreamContext(() => Database.runOutsideContext(() => callback(...args)))
        }
        // Check the actual encoded block, including optional event/id/retry
        // fields, before compression. This also covers direct writeSSE users.
        const write = stream.write.bind(stream)
        stream.write = async (frame) => {
          if (Buffer.byteLength(frame) > STREAM_EVENT_MAX_BYTES) throw new StreamEventOverflowError()
          return write(frame)
        }
        const detach = attachRequestAbort(c, stream)
        try {
          await cb(stream, bind)
        } finally {
          detach()
        }
      }
      return runInScope(run)
    },
    onError,
  )
  const vary = response.headers.get("Vary")
  if (vary !== "*" && !vary?.split(",").some((value) => value.trim().toLowerCase() === "accept-encoding"))
    response.headers.set("Vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding")
  if (encoding === "identity" || !response.body) return response

  // Flush each original SSE frame while retaining the connection's dictionary.
  // Web-stream cancellation propagates through the codec to Hono's onAbort.
  const gzip = createGzip({ flush: constants.Z_SYNC_FLUSH })
  const codec = Duplex.toWeb(gzip) as unknown as ReadableWritablePair<Uint8Array, Uint8Array>
  const body = response.body.pipeThrough(codec)
  response.headers.delete("Content-Length")
  response.headers.set("Content-Encoding", "gzip")
  return new Response(body, response)
}

/** Flush HTTP response headers on an idle SSE stream without emitting a data event. */
export async function flushSSEHeaders(stream: SSEStreamingApi): Promise<void> {
  await stream.write(": connected\n\n")
}

export function streamGlobalSSE(c: Context, cb: StreamSSECallback, onError?: StreamSSEErrorHandler): Response {
  return createSSEStream(c, (run) => Database.runOutsideContext(() => runOutsideInstanceContext(run)), cb, onError)
}

export function streamProjectSSE(
  c: Context,
  directory: string,
  cb: StreamSSECallback,
  onError?: StreamSSEErrorHandler,
): Response {
  return createSSEStream(c, (run) => runWithIndependentProjectIdentity({ directory, fn: run }), cb, onError)
}
