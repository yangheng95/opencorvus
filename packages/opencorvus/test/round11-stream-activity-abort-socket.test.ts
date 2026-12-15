import { describe, expect, spyOn, test } from "bun:test"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  STREAM_SOCKET_METHOD_HEADER,
  STREAM_SOCKET_PATH,
  STREAM_SOCKET_PROTOCOL,
  STREAM_SOCKET_TARGET_HEADER,
  STREAM_SOCKET_TICKET_PREFIX,
} from "@opencorvus-ai/transport-protocol"
import { createStreamSocketTransport, type StreamSocketOwner } from "@/server/stream-socket"
import { abortAfterAny, awaitWithAbort } from "@/util/abort"
import { abortableIterable, withStreamActivity } from "@/util/stream-activity"
import { memoryDirectory } from "./fixture/memory"

test("a pre-cancelled file read settles the wait with the owner's exact reason", async () => {
  const reason = new Error("file owner released")
  const signal = AbortSignal.abort(reason)
  const read = readFile(import.meta.path, { signal })
  await expect(awaitWithAbort(read, signal)).rejects.toBe(reason)
})

test("cancelling one wait preserves the shared file read for its live owner", async () => {
  await using directory = await memoryDirectory()
  const file = path.join(directory.path, "shared.txt")
  await writeFile(file, "published result")
  const controller = new AbortController()
  const reason = new Error("reader released")
  const read = readFile(file, "utf8")
  const waiting = awaitWithAbort(read, controller.signal)
  const sibling = awaitWithAbort(read, AbortSignal.timeout(30_000))
  controller.abort(reason)
  await expect(waiting).rejects.toBe(reason)
  expect(await sibling).toBe("published result")
})

describe("Round 11 withStreamActivity and abortableIterable lifecycle contracts", () => {
  test("external and manual abort clear inactivity timers so timedOut stays false after idleMs", async () => {
    const external = new AbortController()
    const externalReason = new DOMException("cancelled by caller", "AbortError")
    const monitor = withStreamActivity({ idleMs: 30, signal: external.signal, label: "r11-external" })

    external.abort(externalReason)
    await Bun.sleep(60)
    expect({ aborted: monitor.signal.aborted, reason: monitor.signal.reason, timedOut: monitor.timedOut() }).toEqual({
      aborted: true,
      reason: externalReason,
      timedOut: false,
    })

    const preAborted = new AbortController()
    preAborted.abort(externalReason)
    const preMonitor = withStreamActivity({ idleMs: 25, signal: preAborted.signal, label: "r11-pre-aborted" })
    await Bun.sleep(50)
    expect({ aborted: preMonitor.signal.aborted, timedOut: preMonitor.timedOut() }).toEqual({
      aborted: true,
      timedOut: false,
    })

    const manualReason = new DOMException("manual stop", "AbortError")
    const manualMonitor = withStreamActivity({ idleMs: 30, maxPauseMs: 30, label: "r11-manual" })
    manualMonitor.pause()
    manualMonitor.abort(manualReason)
    await Bun.sleep(60)
    expect({
      aborted: manualMonitor.signal.aborted,
      reason: manualMonitor.signal.reason,
      timedOut: manualMonitor.timedOut(),
    }).toEqual({
      aborted: true,
      reason: manualReason,
      timedOut: false,
    })

    monitor.dispose()
    preMonitor.dispose()
    manualMonitor.dispose()
  })

  test("clamps idleMs above 32-bit setTimeout limit without immediate overflow abort", async () => {
    const monitor = withStreamActivity({ idleMs: 2_147_483_647 + 60_000, label: "r11-large-idle" })
    try {
      await Bun.sleep(40)
      expect({ aborted: monitor.signal.aborted, timedOut: monitor.timedOut() }).toEqual({
        aborted: false,
        timedOut: false,
      })
    } finally {
      monitor.dispose()
    }
  })

  test("abortableIterable settles cleanly when a parked upstream next() rejects after abort", async () => {
    const controller = new AbortController()
    const abortReason = new DOMException("consumer aborted", "AbortError")
    const parkedNext = Promise.withResolvers<IteratorResult<string>>()
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => parkedNext.promise,
          return: async () => ({ done: true as const, value: undefined }),
        }
      },
    }

    const iterator = abortableIterable(source, controller.signal)
    const reading = iterator.next()
    controller.abort(abortReason)
    await expect(reading).rejects.toBe(abortReason)

    parkedNext.reject(new Error("late socket reset after abort"))
    expect(await iterator.next()).toEqual({ done: true, value: undefined })
  })
})

describe("Round 11 abortAfterAny automatic timer cleanup contract", () => {
  test("clears internal timeout handle automatically when parent signal aborts", () => {
    const clearSpy = spyOn(globalThis, "clearTimeout")
    try {
      const preAborted = new AbortController()
      preAborted.abort(new Error("already aborted"))
      const beforePre = clearSpy.mock.calls.length
      const first = abortAfterAny(60_000, preAborted.signal)
      expect(first.signal.aborted).toBe(true)
      expect(clearSpy.mock.calls.length).toBeGreaterThan(beforePre)

      const parent = new AbortController()
      const second = abortAfterAny(60_000, parent.signal)
      const beforeAbort = clearSpy.mock.calls.length
      parent.abort(new Error("parent stopped"))
      expect(second.signal.aborted).toBe(true)
      expect(clearSpy.mock.calls.length).toBeGreaterThan(beforeAbort)
    } finally {
      clearSpy.mockRestore()
    }
  })
})

describe("Round 11 createStreamSocketTransport ticket hygiene contract", () => {
  test("enforces bounded pending ticket capacity and admits again after redemption", async () => {
    const bridge = createStreamSocketTransport(() => new Response("data: ok\n\n", { headers: { "content-type": "text/event-stream" } }))
    try {
      const prepareRequest = () =>
        new Request("http://127.0.0.1:7878/global/transport/stream-ticket", {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:7878",
            [STREAM_SOCKET_METHOD_HEADER]: "GET",
            [STREAM_SOCKET_TARGET_HEADER]: "/global/event",
          },
        })

      const tokens: string[] = []
      for (let index = 0; index < 256; index += 1) {
        const res = await bridge.prepare(prepareRequest())
        expect(res.status).toBe(200)
        const json = (await res.json()) as { ticket: string }
        tokens.push(json.ticket)
      }

      const overflow = await bridge.prepare(prepareRequest())
      expect(overflow.status).toBe(429)
      const overflowBody = (await overflow.json()) as { data: { code: string } }
      expect(overflowBody.data.code).toBe("too-many-tickets")

      // Redeeming one pending ticket frees a slot for a fresh ticket.
      const upgradeRes = bridge.upgrade(
        new Request("http://127.0.0.1:7878/global/transport/stream", {
          headers: {
            origin: "http://127.0.0.1:7878",
            host: "127.0.0.1:7878",
            "sec-websocket-protocol": `${STREAM_SOCKET_PROTOCOL}, ${STREAM_SOCKET_TICKET_PREFIX}${tokens[0]}`,
          },
        }),
        { upgrade: () => true },
      )
      expect(upgradeRes).toBeUndefined()

      const afterRedeem = await bridge.prepare(prepareRequest())
      expect(afterRedeem.status).toBe(200)
    } finally {
      bridge.dispose()
    }
  })

  test("rejects trailing-slash self-target and ignores zero-length chunks without falsely closing the stream", async () => {
    const encoder = new TextEncoder()
    const bridge = createStreamSocketTransport(() => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(0))
          controller.enqueue(encoder.encode("data: ok\n\n"))
          controller.close()
        },
      })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    })
    try {
      const selfTarget = await bridge.prepare(
        new Request("http://127.0.0.1:7878/global/transport/stream-ticket", {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:7878",
            [STREAM_SOCKET_METHOD_HEADER]: "GET",
            [STREAM_SOCKET_TARGET_HEADER]: `${STREAM_SOCKET_PATH}/`,
          },
        }),
      )
      expect(selfTarget.status).toBe(400)
      expect(((await selfTarget.json()) as { data: { code: string } }).data.code).toBe("invalid-target")

      const prepared = await bridge.prepare(
        new Request("http://127.0.0.1:7878/global/transport/stream-ticket", {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:7878",
            [STREAM_SOCKET_METHOD_HEADER]: "GET",
            [STREAM_SOCKET_TARGET_HEADER]: "/global/event",
          },
        }),
      )
      expect(prepared.status).toBe(200)
      const { ticket } = (await prepared.json()) as { ticket: string }

      let capturedOwner: StreamSocketOwner | undefined
      const upgradeRes = bridge.upgrade(
        new Request("http://127.0.0.1:7878/global/transport/stream", {
          headers: {
            origin: "http://127.0.0.1:7878",
            host: "127.0.0.1:7878",
            "sec-websocket-protocol": `${STREAM_SOCKET_PROTOCOL}, ${STREAM_SOCKET_TICKET_PREFIX}${ticket}`,
          },
        }),
        {
          upgrade: (_req, options) => {
            capturedOwner = options.data
            return true
          },
        },
      )
      expect(upgradeRes).toBeUndefined()
      expect(capturedOwner).toBeDefined()

      const frames: Array<string | Uint8Array> = []
      const closed = Promise.withResolvers<void>()
      capturedOwner!.open({
        send(data) {
          frames.push(data)
          return data.length
        },
        close() {
          closed.resolve()
        },
      })
      await closed.promise

      expect(frames.map((frame) => (typeof frame === "string" ? frame : new TextDecoder().decode(frame)))).toEqual([
        JSON.stringify({ type: "response", status: 200, statusText: "", streaming: true }),
        "data: ok\n\n",
        JSON.stringify({ type: "end" }),
      ])
    } finally {
      bridge.dispose()
    }
  })
})
