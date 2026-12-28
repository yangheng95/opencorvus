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
    const created = new Map<string, ProxyAgent>()
    const closes: string[] = []
    const gates = new Map<string, { promise: Promise<void>; resolve: () => void }>()

    const owner = new NetworkProxyTransportOwner((proxyUrl) => {
      let resolve!: () => void
      const promise = new Promise<void>((res) => {
        resolve = res
      })
      gates.set(proxyUrl, { promise, resolve })
      const dispatcher = {
        close: () => {
          closes.push(proxyUrl)
          return promise
        },
      } as unknown as ProxyAgent
      created.set(proxyUrl, dispatcher)
      return dispatcher
    })

    const first = "http://proxy-1.local:8080"
    const second = "http://proxy-2.local:8080"
    expect(owner.dispatcher("llmProvider", first)).toBe(created.get(first)!)
    const active = owner.dispatcher("llmProvider", second)
    expect(active).toBe(created.get(second)!)
    expect(owner.dispatcher("llmProvider", second)).toBe(active)

    // Both concurrent dispose calls join the single in-flight close per dispatcher.
    const dispose1 = owner.dispose()
    const dispose2 = owner.dispose()
    await Promise.resolve()

    expect(closes).toEqual([first, second])
    gates.get(first)!.resolve()
    gates.get(second)!.resolve()
    await Promise.all([dispose1, dispose2])

    await owner.dispose()
    expect(closes).toEqual([first, second])
  })

  test("synchronous close throw during rotation does not block replacement and retries cleanly on dispose", async () => {
    const failing = "http://proxy-sync-fail.local:8080"
    const healthy = "http://proxy-healthy.local:8080"
    const created = new Map<string, ProxyAgent>()
    const attempts: string[] = []
    const closed: string[] = []
    let firstCloseAttempts = 0
    const owner = new NetworkProxyTransportOwner((proxyUrl) => {
      const dispatcher = {
        proxyUrl,
        close: () => {
          attempts.push(proxyUrl)
          if (proxyUrl === failing) {
            firstCloseAttempts += 1
            if (firstCloseAttempts <= 2) throw new Error(`close failure #${firstCloseAttempts}`)
          }
          closed.push(proxyUrl)
          return Promise.resolve()
        },
      } as unknown as ProxyAgent
      created.set(proxyUrl, dispatcher)
      return dispatcher
    })

    expect(owner.dispatcher("webResearch", failing)).toBe(created.get(failing)!)
    const active = owner.dispatcher("webResearch", healthy)
    expect(active).toBe(created.get(healthy)!)
    expect(owner.dispatcher("webResearch", healthy)).toBe(active)

    // Allow the background retirement microtask to settle its first failure.
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(attempts).toEqual([failing])

    // First dispose retries the failed agent and surfaces AggregateError when it fails again.
    await expect(owner.dispose()).rejects.toThrow(AggregateError)
    expect(attempts).toEqual([failing, failing, healthy])

    // Second dispose retries and succeeds once close() stops throwing.
    await owner.dispose()
    expect(attempts).toEqual([failing, failing, healthy, failing])
    expect(closed).toEqual([healthy, failing])
  })

  test("keeps the active dispatcher open and cached when creating a replacement dispatcher throws", async () => {
    const events: string[] = []
    const created = new Map<string, ProxyAgent>()
    const owner = new NetworkProxyTransportOwner((proxyUrl) => {
      events.push(`create ${proxyUrl}`)
      if (proxyUrl.includes("broken")) throw new Error("invalid proxy dispatcher")
      const dispatcher = {
        proxyUrl,
        close: async () => {
          events.push(`close ${proxyUrl}`)
        },
      } as unknown as ProxyAgent
      created.set(proxyUrl, dispatcher)
      return dispatcher
    })

    const endpoint = "http://proxy-active.local:8080"
    const broken = "http://proxy-broken.local:8080"
    const active = owner.dispatcher("llmProvider", endpoint)
    expect(active).toBe(created.get(endpoint)!)
    expect(() => owner.dispatcher("llmProvider", broken)).toThrow("invalid proxy dispatcher")
    expect(owner.dispatcher("llmProvider", endpoint)).toBe(active)
    events.push("dispose")
    await owner.dispose()
    expect(events).toEqual([`create ${endpoint}`, `create ${broken}`, "dispose", `close ${endpoint}`])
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
