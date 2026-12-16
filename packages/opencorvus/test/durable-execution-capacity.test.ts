import { describe, expect, test } from "bun:test"
import { Instance } from "@/project/instance"
import { DurableExecutionCapacity } from "@/runtime/durable-execution-capacity"
import { sha256Text } from "@/util/canonical-digest"
import { settlementTrackedReadableStream } from "@/util/stream-activity"
import { memoryProject } from "./fixture/memory"

describe.serial("durable physical execution capacity", () => {
  test("honors a reduced limit before admitting the next exact slot owner", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const resourceKey = sha256Text("opencorvus.test.execution-capacity.v1", "capacity-shrink-fixture")
        const first = await DurableExecutionCapacity.acquire({ resourceKey, limit: 2 })
        const second = await DurableExecutionCapacity.acquire({ resourceKey, limit: 2 })
        const next = DurableExecutionCapacity.acquire({ resourceKey, limit: 1 })
        const holders = () => DurableExecutionCapacity.TestHooks.snapshot(resourceKey)
          .filter((row) => row.expires_at > Date.now()).map((row) => row.lease_id)
        first.release()
        await Bun.sleep(50)
        expect(holders()).toEqual([second.leaseID])
        second.release()
        const third = await next
        expect({ slot: third.slot, holders: holders() }).toEqual({ slot: 0, holders: [third.leaseID] })
        third.release()
      },
    })
  })

  test.each(["resolved", "rejected"] as const)("a chunk failure holds the actual lease through %s upstream cleanup", async (cleanup) => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const resourceKey = sha256Text("opencorvus.test.execution-capacity.v1", "reader-" + cleanup)
      const owner = await DurableExecutionCapacity.acquire({ resourceKey, limit: 1 })
      const failure = new RangeError("Chunk handler failed")
      const closing = Promise.withResolvers<void>()
      const settled = Promise.withResolvers<void>()
      const events: string[] = []
      const reader = settlementTrackedReadableStream({
        source: new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(new Uint8Array([42])) },
          cancel(reason) {
            if (reason === failure) events.push("closing")
            return closing.promise
          },
        }),
        onChunk() { throw failure },
        onSettlement(outcome, detail) {
          events.push(`${outcome}:${detail?.origin}:${detail?.type}`)
          owner.release()
          settled.resolve()
        },
      }).getReader()
      try {
        expect(await reader.read().catch((error) => error)).toBe(failure)
        const held = DurableExecutionCapacity.TestHooks.snapshot(resourceKey)
          .filter((row) => row.expires_at > Date.now()).map((row) => row.lease_id)
        expect(held).toEqual([owner.leaseID])
        events.push(cleanup)
        if (cleanup === "resolved") closing.resolve()
        else closing.reject(new Error("Transport closed during cleanup"))
        await settled.promise
        expect(events).toEqual(["closing", cleanup, "error:on_chunk:RangeError"])
        const next = await DurableExecutionCapacity.acquire({ resourceKey, limit: 1 })
        try {
          expect(next.slot).toBe(owner.slot)
          expect(DurableExecutionCapacity.TestHooks.snapshot(resourceKey)[0]!.lease_id).toBe(next.leaseID)
        } finally {
          next.release()
        }
      } finally {
        closing.resolve()
        owner.release()
      }
    } })
  })

  test("settles an aborted saturated waiter with the caller's exact reason", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const resourceKey = sha256Text("opencorvus.test.execution-capacity.v1", "capacity-abort-fixture")
        const owner = await DurableExecutionCapacity.acquire({ resourceKey, limit: 1 })
        const controller = new AbortController()
        controller.signal.addEventListener("abort", (event) => event.stopImmediatePropagation(), { once: true })
        const reason = new DOMException("capacity caller stopped", "AbortError")
        const waiting = DurableExecutionCapacity.acquire({ resourceKey, limit: 1, signal: controller.signal })
        controller.abort(reason)
        expect(await waiting.catch((error) => error)).toBe(reason)
        owner.release()
      },
    })
  })
})
