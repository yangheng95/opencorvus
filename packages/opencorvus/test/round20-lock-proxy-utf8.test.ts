import { describe, expect, test } from "bun:test"
import type { ProxyAgent } from "undici"
import { Lock, withKeyedLock } from "../src/util/lock"
import { NetworkProxyTransportOwner } from "../src/util/network-proxy-transport"
import { decodeUtf8Prefix } from "../src/util/utf8"

describe("Round 20: Lock wakeup scheduling and withKeyedLock timeout contract", () => {
  test("cancelling a queued writer wakes queued readers while another reader still holds the lock", async () => {
    const key = `round20-rwlock-cancel-${Date.now()}-${Math.random()}`
    const order: string[] = []

    const reader1 = await Lock.read(key)
    order.push("R1-acquired")

    const writer1 = Lock.reserveWrite(key)
    const reader2 = Lock.reserveRead(key, () => {
      order.push("R2-onAcquire")
    })

    // While writer1 is queued, reader2 stays queued behind it.
    let reader2Acquired = false
    const reader2Done = reader2.acquired.then((lease) => {
      reader2Acquired = true
      order.push("R2-resolved")
      return lease
    })
    await Promise.resolve()
    expect(reader2Acquired).toBe(false)

    // Cancelling writer1 must immediately wake reader2 even while reader1 still holds its lease.
    writer1.cancel()
    const reader2Lease = await Promise.race([
      reader2Done,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("reader2 deadlocked after writer cancel")), 500)),
    ])
    expect(reader2Acquired).toBe(true)
    expect(order).toEqual(["R1-acquired", "R2-onAcquire", "R2-resolved"])

    // After both readers release, a subsequent writer acquires cleanly.
    const writer2 = Lock.write(key)
    reader1[Symbol.dispose]()
    reader2Lease[Symbol.dispose]()
    const writer2Lease = await writer2
    writer2Lease[Symbol.dispose]()
  })

  test("waking queued readers stops if onAcquire synchronously enqueues a writer", async () => {
    const key = `round20-rwlock-onacquire-writer-${Date.now()}-${Math.random()}`
    const order: string[] = []
    let writer2Reservation: ReturnType<typeof Lock.reserveWrite> | undefined

    const reader1 = await Lock.read(key)
    const writer1 = Lock.reserveWrite(key)
    const reader2 = Lock.reserveRead(key, () => {
      order.push("R2")
      writer2Reservation = Lock.reserveWrite(key)
    })
    const reader3 = Lock.reserveRead(key, () => {
      order.push("R3")
    })

    writer1.cancel()
    const reader2Lease = await reader2.acquired
    expect(writer2Reservation).toBeDefined()

    const writer2Done = writer2Reservation!.acquired.then((lease) => {
      order.push("W2")
      lease[Symbol.dispose]()
    })
    const reader3Done = reader3.acquired.then((lease) => {
      lease[Symbol.dispose]()
    })

    reader1[Symbol.dispose]()
    reader2Lease[Symbol.dispose]()
    await Promise.all([writer2Done, reader3Done])
    expect(order).toEqual(["R2", "W2", "R3"])
  })

  test("withKeyedLock rejects NaN, negative, and infinite timeouts with RangeError", async () => {
    const locks = new Map<string, Promise<unknown>>()
    for (const invalid of [Number.NaN, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      await expect(withKeyedLock(locks, "k", async () => "ok", invalid)).rejects.toThrow(RangeError)
    }

    expect(await withKeyedLock(locks, "k-zero-free", async () => "acquired", 0)).toBe("acquired")

    let release!: () => void
    const holder = withKeyedLock(
      locks,
      "k-zero-held",
      () => new Promise<string>((resolve) => {
        release = () => resolve("done")
      }),
    )
    await expect(withKeyedLock(locks, "k-zero-held", async () => "second", 0)).rejects.toThrow(
      'withKeyedLock timeout: key="k-zero-held" waited 0ms',
    )
    release()
    expect(await holder).toBe("done")
  })
})

describe("Round 20: NetworkProxyTransportOwner single-flight retirement and disposal", () => {
  test("concurrent dispose calls and in-flight background retire share one close invocation", async () => {
    const closeCounts = new Map<string, number>()
    const gates = new Map<string, { promise: Promise<void>; resolve: () => void }>()

    const owner = new NetworkProxyTransportOwner((proxyUrl) => {
      let resolve!: () => void
      const promise = new Promise<void>((res) => {
        resolve = res
      })
      gates.set(proxyUrl, { promise, resolve })
      return {
        close: () => {
          closeCounts.set(proxyUrl, (closeCounts.get(proxyUrl) ?? 0) + 1)
          return promise
        },
      } as unknown as ProxyAgent
    })

    const first = owner.dispatcher("llmProvider", "http://proxy-1.local:8080")
    const second = owner.dispatcher("llmProvider", "http://proxy-2.local:8080")
    expect(first).not.toBe(second)

    // Both concurrent dispose calls join the single in-flight close per dispatcher.
    const dispose1 = owner.dispose()
    const dispose2 = owner.dispose()
    await Promise.resolve()

    expect(closeCounts.get("http://proxy-1.local:8080")).toBe(1)
    expect(closeCounts.get("http://proxy-2.local:8080")).toBe(1)

    gates.get("http://proxy-1.local:8080")!.resolve()
    gates.get("http://proxy-2.local:8080")!.resolve()
    await Promise.all([dispose1, dispose2])

    // Subsequent dispose sees no remaining agents.
    await owner.dispose()
    expect(closeCounts.get("http://proxy-1.local:8080")).toBe(1)
    expect(closeCounts.get("http://proxy-2.local:8080")).toBe(1)
  })

  test("synchronous close throw during rotation does not block replacement and retries cleanly on dispose", async () => {
    let firstCloseAttempts = 0
    const owner = new NetworkProxyTransportOwner((proxyUrl) => {
      return {
        proxyUrl,
        close: () => {
          if (proxyUrl === "http://proxy-sync-fail.local:8080") {
            firstCloseAttempts += 1
            if (firstCloseAttempts <= 2) throw new Error(`close failure #${firstCloseAttempts}`)
          }
          return Promise.resolve()
        },
      } as unknown as ProxyAgent
    })

    const oldAgent = owner.dispatcher("webResearch", "http://proxy-sync-fail.local:8080")
    const newAgent = owner.dispatcher("webResearch", "http://proxy-healthy.local:8080")
    expect(newAgent).not.toBe(oldAgent)

    // Allow the background retirement microtask to settle its first failure.
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(firstCloseAttempts).toBe(1)

    // First dispose retries the failed agent and surfaces AggregateError when it fails again.
    await expect(owner.dispose()).rejects.toThrow(AggregateError)
    expect(firstCloseAttempts).toBe(2)

    // Second dispose retries and succeeds once close() stops throwing.
    await owner.dispose()
    expect(firstCloseAttempts).toBe(3)
  })

  test("keeps the active dispatcher open and cached when creating a replacement dispatcher throws", async () => {
    let closeCalls = 0
    const owner = new NetworkProxyTransportOwner((proxyUrl) => {
      if (proxyUrl.includes("broken")) throw new Error("invalid proxy dispatcher")
      return {
        proxyUrl,
        close: async () => {
          closeCalls += 1
        },
      } as unknown as ProxyAgent
    })

    const active = owner.dispatcher("llmProvider", "http://proxy-active.local:8080")
    expect(() => owner.dispatcher("llmProvider", "http://proxy-broken.local:8080")).toThrow("invalid proxy dispatcher")
    expect(closeCalls).toBe(0)
    expect(owner.dispatcher("llmProvider", "http://proxy-active.local:8080")).toBe(active)

    await owner.dispose()
    expect(closeCalls).toBe(1)
  })
})

describe("Round 20: decodeUtf8Prefix negative, NaN, fractional, and Infinity budgets", () => {
  test("returns empty string for non-positive or NaN budgets and decodes bounded prefixes accurately", () => {
    const bytes = new TextEncoder().encode("A中文B")
    expect(decodeUtf8Prefix(bytes, 0)).toBe("")
    expect(decodeUtf8Prefix(bytes, -1)).toBe("")
    expect(decodeUtf8Prefix(bytes, -100)).toBe("")
    expect(decodeUtf8Prefix(bytes, Number.NaN)).toBe("")
    expect(decodeUtf8Prefix(bytes, 2.9)).toBe("A")
    expect(decodeUtf8Prefix(bytes, 4.7)).toBe("A中")
    expect(decodeUtf8Prefix(bytes, Number.POSITIVE_INFINITY)).toBe("A中文B")
  })
})
