import { describe, expect, test } from "bun:test"
import { abortableIterable, settlementTrackedReadableStream, withStreamActivity } from "../src/util/stream-activity"

describe("Round 21: stream-activity watchdog isolation and abortableIterable sync failure contract", () => {
  test("abortableIterable propagates synchronous iter.next() throws and leaves AbortSignal clean", async () => {
    const controller = new AbortController()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on("unhandledRejection", onUnhandled)
    try {
      const broken: AsyncIterable<string> = {
        [Symbol.asyncIterator]() {
          return {
            next() {
              throw new Error("sync iterator boom")
            },
          }
        },
      }
      const consume = async () => {
        for await (const _chunk of abortableIterable(broken, controller.signal)) {
          // unreachable
        }
      }
      await expect(consume()).rejects.toThrow("sync iterator boom")

      // Aborting the controller afterwards must settle cleanly with zero unhandled rejections.
      let observedReason: unknown
      controller.signal.addEventListener("abort", () => {
        observedReason = controller.signal.reason
      })
      const abortReason = new DOMException("after sync error", "AbortError")
      controller.abort(abortReason)
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(observedReason).toBe(abortReason)
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("withStreamActivity fires pause AbortError and reports diagnostics when describePause throws", async () => {
    const monitor = withStreamActivity({
      idleMs: 10_000,
      maxPauseMs: 40,
      label: "throwing-describe",
      describePause: () => {
        throw new Error("diagnostic callback boom")
      },
    })
    try {
      monitor.pause()
      expect(monitor.diagnostics()).toMatchObject({
        paused: true,
        pauseDepth: 1,
        pauseOwners: [],
        timedOut: false,
      })

      const reason = await new Promise<unknown>((resolve) => {
        if (monitor.signal.aborted) {
          resolve(monitor.signal.reason)
          return
        }
        monitor.signal.addEventListener("abort", () => resolve(monitor.signal.reason), { once: true })
      })
      expect(reason).toMatchObject({
        name: "AbortError",
        message: "stream paused > 40ms without resume (throwing-describe)",
      })
      expect(monitor.diagnostics()).toMatchObject({
        paused: true,
        pauseDepth: 1,
        pauseOwners: [],
        timedOut: true,
      })
    } finally {
      monitor.dispose()
    }
  })

  test("settlementTrackedReadableStream cancels upstream reader when onChunk throws", async () => {
    const cancelReasons: unknown[] = []
    const settlements: Array<{ settlement: string; origin?: string; type?: string }> = []
    const source = new ReadableStream<string>({
      pull(controller) {
        controller.enqueue("chunk-1")
      },
      cancel(reason) {
        cancelReasons.push(reason)
      },
    })
    const tracked = settlementTrackedReadableStream({
      source,
      onChunk() {
        throw new Error("chunk consumer boom")
      },
      onSettlement(settlement, error) {
        settlements.push({ settlement, origin: error?.origin, type: error?.type })
      },
    })
    const reader = tracked.getReader()
    const readError = await reader.read().then(
      () => "unexpected-resolve",
      (error) => (error instanceof Error ? error.message : String(error)),
    )
    expect({
      readError,
      settlements,
      cancelReasonMessage: cancelReasons[0] instanceof Error ? cancelReasons[0].message : String(cancelReasons[0]),
    }).toEqual({
      readError: "chunk consumer boom",
      settlements: [{ settlement: "error", origin: "on_chunk", type: "Error" }],
      cancelReasonMessage: "chunk consumer boom",
    })
  })

  test("abortableIterable exits immediately when iter.next() synchronously aborts the signal", async () => {
    const controller = new AbortController()
    const abortReason = new DOMException("sync abort inside next", "AbortError")
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            controller.abort(abortReason)
            return new Promise<IteratorResult<string>>(() => {})
          },
        }
      },
    }
    const caught = await (async () => {
      for await (const _item of abortableIterable(source, controller.signal)) {
        return "unexpected-chunk"
      }
      return "unexpected-eof"
    })().catch((error) => error)

    expect(caught).toBe(abortReason)
  })
})
