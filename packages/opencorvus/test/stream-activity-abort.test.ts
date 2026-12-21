import { describe, expect, test } from "bun:test"
import {
  abortableIterable,
  activityTrackedReadableStream,
  withStreamActivity,
  type ReadableStreamActivitySettlement,
} from "../src/util/stream-activity"

test("activity owners receive the original cancellation and distinguish the idle deadline", async () => {
  const cause = new Error("operator cancelled")
  const observations: Array<[unknown, boolean]> = []
  const owner = withStreamActivity({ idleMs: 60_000, onAbort: (reason, idle) => observations.push([reason, idle]) })
  owner.abort(cause)
  owner.dispose()
  expect(observations).toEqual([[cause, false]])
  const expired = Promise.withResolvers<boolean>()
  const monitor = withStreamActivity({ idleMs: 10, onAbort: (_reason, idle) => expired.resolve(idle) })
  expect(await expired.promise).toBe(true)
  monitor.dispose()
})

describe("abortableIterable cancellation settlement", () => {
  test("returns the exact abort outcome after requesting cleanup from a parked provider iterator", async () => {
    const controller = new AbortController()
    controller.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), { once: true })
    const reason = new DOMException("operator stopped the provider stream", "AbortError")
    let cleanupRequests = 0
    const parked = new Promise<IteratorResult<string>>(() => undefined)
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => parked,
          return: () => {
            cleanupRequests += 1
            return parked
          },
        }
      },
    }

    const outcome = (async () => {
      try {
        for await (const _value of abortableIterable(source, controller.signal)) {
          // The provider is deliberately parked before its first value.
        }
      } catch (error) {
        return { kind: "aborted" as const, error }
      }
      return { kind: "completed" as const, error: undefined }
    })()

    controller.abort(reason)

    expect(await Promise.race([outcome, Bun.sleep(500)])).toEqual({ kind: "aborted", error: reason })
    expect(cleanupRequests).toBe(1)
  })

  test.each(["normal", "cancelled"] as const)("%s close while upstream cleanup is pending", async (mode) => {
    const controller = new AbortController()
    controller.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), { once: true })
    const started = Promise.withResolvers<void>()
    const cleanup = Promise.withResolvers<IteratorResult<string>>()
    const events: string[] = []
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next: async () => ({ done: false as const, value: "provider value" }),
          return() {
            events.push("cleanup started")
            started.resolve()
            return cleanup.promise.then(result => {
              events.push("upstream closed")
              return result
            })
          },
        }
      },
    }
    const iterator = abortableIterable(source, controller.signal)
    expect(await iterator.next()).toEqual({ done: false, value: "provider value" })
    const closed = iterator.return(undefined).then(result => {
      events.push("wrapper closed")
      return result
    })
    await started.promise
    if (mode === "cancelled") {
      const reason = new DOMException("cancel during cleanup", "AbortError")
      controller.abort(reason)
      await expect(Promise.race([closed, Bun.sleep(500)])).rejects.toBe(reason)
      cleanup.reject(new Error("socket closed after cancellation"))
      expect(await iterator.next()).toEqual({ done: true, value: undefined })
      return
    }
    cleanup.resolve({ done: true, value: undefined })
    expect(await closed).toEqual({ done: true, value: undefined })
    expect(events).toEqual(["cleanup started", "upstream closed", "wrapper closed"])
  })
})

describe("activity-tracked response stream settlement", () => {
  test("returns the exact activity abort and requests cancellation of a parked response reader", async () => {
    const external = new AbortController()
    const activity = withStreamActivity({ idleMs: 20, signal: external.signal, label: "provider-response-abort" })
    const reason = new DOMException("semantic activity replaced this provider attempt", "AbortError")
    activity.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), { once: true })
    const settlements: string[] = []
    const settlementReported = Promise.withResolvers<void>()
    let cancelledWith: unknown
    let reportCancellation!: () => void
    const cancellationRequested = new Promise<void>((resolve) => {
      reportCancellation = resolve
    })
    let completeCancellation!: () => void
    const parked = new Promise<void>(() => undefined)
    const source = new ReadableStream<string>({
      pull: () => parked,
      cancel(cancelReason) {
        cancelledWith = cancelReason
        settlements.push("upstream cancellation requested")
        reportCancellation()
        return new Promise<void>((resolve) => {
          completeCancellation = () => {
            settlements.push("upstream cancellation completed")
            resolve()
          }
        })
      },
    })
    const reader = activityTrackedReadableStream({
      source,
      activity,
      onSettlement: (settlement) => {
        settlements.push(settlement)
        settlementReported.resolve()
      },
    }).getReader()
    const outcome = reader.read().then(
      (value) => ({ kind: "value" as const, value }),
      (error) => ({ kind: "aborted" as const, error }),
    )

    external.abort(reason)
    await Promise.race([cancellationRequested, Bun.sleep(500)])
    expect(cancelledWith).toBe(reason)
    expect(await outcome).toEqual({ kind: "aborted", error: reason })
    completeCancellation()
    await settlementReported.promise
    expect(settlements).toEqual(["upstream cancellation requested", "upstream cancellation completed", "aborted"])
  })

  test("awaits ordinary consumer cancellation before reporting upstream response cleanup", async () => {
    const activity = withStreamActivity({ idleMs: 1_000, label: "provider-response-consumer-close" })
    const events: string[] = []
    let completeCleanup!: () => void
    const source = new ReadableStream<string>({
      start(controller) {
        controller.enqueue("provider byte")
      },
      cancel() {
        return new Promise<void>((resolve) => {
          completeCleanup = () => {
            events.push("upstream cleanup completed")
            resolve()
          }
        })
      },
    })
    const reader = activityTrackedReadableStream({
      source,
      activity,
      onSettlement: (settlement) => events.push(`settled:${settlement}`),
    }).getReader()

    expect(await reader.read()).toEqual({ done: false, value: "provider byte" })
    const closed = reader.cancel("consumer complete").then(() => events.push("consumer close completed"))
    await Promise.resolve()
    completeCleanup()
    await closed

    expect(events).toEqual(["upstream cleanup completed", "settled:cancelled", "consumer close completed"])
  })

  test("reports ordinary EOF and response read failure through the same settlement contract", async () => {
    const eofSettlements: ReadableStreamActivitySettlement[] = []
    const eofActivity = withStreamActivity({ idleMs: 1_000, label: "provider-response-eof" })
    const eofReader = activityTrackedReadableStream({
      source: new ReadableStream<string>({
        start(controller) {
          controller.enqueue("complete response")
          controller.close()
        },
      }),
      activity: eofActivity,
      onSettlement: (settlement) => eofSettlements.push(settlement),
    }).getReader()
    expect([await eofReader.read(), await eofReader.read(), eofSettlements]).toEqual([
      { done: false, value: "complete response" },
      { done: true, value: undefined },
      ["eof"],
    ])

    const failure = new Error("provider response body failed")
    const errorSettlements: ReadableStreamActivitySettlement[] = []
    const errorActivity = withStreamActivity({ idleMs: 1_000, label: "provider-response-error" })
    const errorReader = activityTrackedReadableStream({
      source: new ReadableStream<string>({
        start(controller) {
          controller.error(failure)
        },
      }),
      activity: errorActivity,
      onSettlement: (settlement) => errorSettlements.push(settlement),
    }).getReader()
    const errorOutcome = await errorReader.read().catch((error) => error)

    expect({ errorOutcome, errorSettlements }).toEqual({ errorOutcome: failure, errorSettlements: ["error"] })
  })
})
