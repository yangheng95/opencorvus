import { describe, expect, spyOn, test } from "bun:test"
import { createMDNSPublisher, type MDNSBackend } from "../src/server/mdns"
import { AwaitTimeoutError, withTimeout } from "../src/util/await-with-timeout"
import { AsyncLruCache, LruCache } from "../src/util/lru-cache"
import { createPreparedImageCache } from "../src/util/prepared-image-cache"
import { isHttpWebpageUrl } from "../src/util/web-url"

const silentLogger = {
  info() {},
  error() {},
}

describe("Round 13: server/mdns publication lifecycle contract", () => {
  test("rolls back publication if listener registration throws so the next publish succeeds", () => {
    const events: string[] = []
    let attempt = 0
    const publisher = createMDNSPublisher(() => {
      attempt += 1
      const id = attempt
      const backend: MDNSBackend = {
        publish(options) {
          events.push(`publish#${id}:${options.host}:${options.port}`)
          return {
            on(event) {
              if (id === 1 && event === "up") {
                throw new Error("listener registration boom")
              }
              events.push(`on#${id}:${event}`)
            },
          }
        },
        unpublishAll() {
          events.push(`unpublishAll#${id}`)
        },
        destroy() {
          events.push(`destroy#${id}`)
        },
      }
      return backend
    }, silentLogger)

    const first = publisher.publish(7878, "first.local")
    const second = publisher.publish(7878, "first.local")
    const unpublished = publisher.unpublish()

    expect({ first, second, unpublished, events }).toEqual({
      first: false,
      second: true,
      unpublished: true,
      events: [
        "publish#1:first.local:7878",
        "destroy#1",
        "publish#2:first.local:7878",
        "on#2:up",
        "on#2:error",
        "unpublishAll#2",
        "destroy#2",
      ],
    })
  })

  test("retains unhealthy handle when destroy fails during rollback and recovers on later unpublish", () => {
    let destroyAttempts = 0
    const publisher = createMDNSPublisher(
      () => ({
        publish() {
          return {
            on() {
              throw new Error("listener failure")
            },
          }
        },
        unpublishAll() {},
        destroy() {
          destroyAttempts += 1
          if (destroyAttempts === 1) throw new Error("destroy busy")
        },
      }),
      silentLogger,
    )

    expect(publisher.publish(7878, "retry.local")).toBe(false)
    expect(publisher.unpublish()).toBe(true)
    expect(destroyAttempts).toBe(2)
  })

  test("republishes when domain changes on the same port while staying idempotent for identical host and port", () => {
    const published: Array<{ host: string; port: number }> = []
    let unpublishes = 0
    const publisher = createMDNSPublisher(
      () => ({
        publish(options) {
          published.push({ host: options.host, port: options.port })
          return { on() {} }
        },
        unpublishAll() {
          unpublishes += 1
        },
        destroy() {},
      }),
      silentLogger,
    )

    expect(publisher.publish(7878, "alpha.local")).toBe(true)
    expect(publisher.publish(7878, "alpha.local")).toBe(true)
    expect(publisher.publish(7878, "beta.local")).toBe(true)
    expect(publisher.unpublish()).toBe(true)

    expect({ published, unpublishes }).toEqual({
      published: [
        { host: "alpha.local", port: 7878 },
        { host: "beta.local", port: 7878 },
      ],
      unpublishes: 2,
    })
  })

  test("rejects out-of-range ports without disrupting an active publication and normalizes blank domain to default", () => {
    const published: Array<{ host: string; port: number }> = []
    let unpublishes = 0
    const publisher = createMDNSPublisher(
      () => ({
        publish(options) {
          published.push({ host: options.host, port: options.port })
          return { on() {} }
        },
        unpublishAll() {
          unpublishes += 1
        },
        destroy() {},
      }),
      silentLogger,
    )

    const initial = publisher.publish(7878, "   ")
    const idempotent = publisher.publish(7878, undefined)
    const invalidResults = [0, -1, 65536, Number.NaN, 1.5].map((port) => publisher.publish(port, "valid.local"))
    const unpublished = publisher.unpublish()

    expect({ initial, idempotent, invalidResults, unpublished, published, unpublishes }).toEqual({
      initial: true,
      idempotent: true,
      invalidResults: [false, false, false, false, false],
      unpublished: true,
      published: [{ host: "opencorvus.local", port: 7878 }],
      unpublishes: 1,
    })
  })
})

describe("Round 13: util/await-with-timeout bounded timeout contract", () => {
  test("resolves before deadline and rejects with AwaitTimeoutError when deadline expires", async () => {
    const ok = await withTimeout(Promise.resolve("settled"), 50, "fast-op")
    expect(ok).toBe("settled")

    const never = new Promise<string>(() => {})
    let caught: unknown
    try {
      await withTimeout(never, 15, "slow-op")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AwaitTimeoutError)
    expect((caught as AwaitTimeoutError).label).toBe("slow-op")
    expect((caught as AwaitTimeoutError).ms).toBe(15)
  })

  test("rejects non-finite and negative timeout durations with RangeError", async () => {
    const cases: Array<number> = [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
    const errors: string[] = []
    for (const ms of cases) {
      const rejected = Promise.reject(new Error("wrapped failure"))
      try {
        await withTimeout(rejected, ms, "invalid-timeout")
      } catch (error) {
        errors.push(error instanceof RangeError ? "RangeError" : String(error))
      }
    }
    expect(errors).toEqual(["RangeError", "RangeError", "RangeError", "RangeError"])
  })

  test("clamps timeout durations above 32-bit signed max instead of overflowing to immediate timeout", async () => {
    const setTimeoutSpy = spyOn(globalThis, "setTimeout")
    try {
      const result = await withTimeout(
        new Promise<string>((resolve) => setTimeout(() => resolve("completed-without-overflow"), 15)),
        3_000_000_000,
        "very-long-timeout",
      )
      const armedDelays = setTimeoutSpy.mock.calls.map((call) => call[1])
      expect(result).toBe("completed-without-overflow")
      expect(armedDelays).toContain(2_147_483_647)
    } finally {
      setTimeoutSpy.mockRestore()
    }
  })
})

describe("Round 13: util/web-url strict HTTP(S) validation contract", () => {
  test("accepts valid HTTP(S) URLs and rejects malformed, untrimmed, control-char, and non-HTTP(S) strings", () => {
    const cases = {
      httpsStandard: isHttpWebpageUrl("https://example.com/docs?q=1#top"),
      httpLocalhost: isHttpWebpageUrl("http://localhost:3000/app"),
      httpsIpv4: isHttpWebpageUrl("https://127.0.0.1:8443"),
      httpIpv6: isHttpWebpageUrl("http://[::1]:8080/health"),
      uppercaseScheme: isHttpWebpageUrl("HTTPS://EXAMPLE.COM/path"),
      bareHttp: isHttpWebpageUrl("http://"),
      bareHttpsSpaces: isHttpWebpageUrl("https://   "),
      unparseableHost: isHttpWebpageUrl("http://not a valid host"),
      missingHostWithPort: isHttpWebpageUrl("http://:8080"),
      leadingSpace: isHttpWebpageUrl(" https://example.com"),
      trailingSpace: isHttpWebpageUrl("https://example.com "),
      newlineSmuggling: isHttpWebpageUrl("https://example.com/\nfoo"),
      ftpScheme: isHttpWebpageUrl("ftp://example.com/file"),
      fileScheme: isHttpWebpageUrl("file:///etc/passwd"),
      javascriptScheme: isHttpWebpageUrl("javascript:alert(1)"),
      dataScheme: isHttpWebpageUrl("data:text/html,<h1>x</h1>"),
    }

    expect(cases).toEqual({
      httpsStandard: true,
      httpLocalhost: true,
      httpsIpv4: true,
      httpIpv6: true,
      uppercaseScheme: true,
      bareHttp: false,
      bareHttpsSpaces: false,
      unparseableHost: false,
      missingHostWithPort: false,
      leadingSpace: false,
      trailingSpace: false,
      newlineSmuggling: false,
      ftpScheme: false,
      fileScheme: false,
      javascriptScheme: false,
      dataScheme: false,
    })
  })
})

test("one image reader can withdraw while the other receives the shared value", async () => {
  const load = createPreparedImageCache<Blob>("tool", image => image.size)
  const first = new AbortController(), second = new AbortController()
  const started = Promise.withResolvers<AbortSignal>()
  const finish = Promise.withResolvers<Blob>()
  const stopped = new Error("withdraw first reader")
  const a = load("image", async owner => {
    started.resolve(owner)
    return finish.promise
  }, first.signal)
  const owner = await started.promise
  const b = load("image", async () => new Blob(["different"]), second.signal)
  const original = new Blob(["shared"])
  try {
    first.abort(stopped)
    await expect(withTimeout(a, 2000, "withdraw one reader")).rejects.toBe(stopped)
    owner.throwIfAborted()
  } finally {
    finish.resolve(original)
  }
  expect(await b).toBe(original)
  expect(await load("image", async () => new Blob(["retry"]))).toBe(original)
})

test("the last reader joins physical cleanup while a same-turn retry owns its own result", async () => {
  const cache = new AsyncLruCache<string, string>(2)
  const reader = new AbortController()
  const started = Promise.withResolvers<AbortSignal>()
  const finish = Promise.withResolvers<void>()
  const events: string[] = []
  const stopped = new Error("withdraw last reader")
  const old = cache.load("image", async owner => {
    started.resolve(owner)
    await finish.promise
    events.push("original released")
    return "original"
  }, reader.signal).catch(reason => {
    events.push("caller settled")
    return reason
  })
  const owner = await started.promise
  reader.abort(stopped)
  const next = cache.load("image", async () => "new")
  try {
    expect(owner.reason).toBe(stopped)
    expect(await withTimeout(next, 2000, "new generation")).toBe("new")
    events.push("retry completed")
  } finally {
    finish.resolve()
  }
  expect(await old).toBe(stopped)
  expect(events).toEqual(["retry completed", "original released", "caller settled"])
  expect(cache.get("image")).toBe("new")
})

test("a pending cache read holds its own result through invalidation and replacement", async () => {
  const cache = new AsyncLruCache<string, string>(1)
  const finish = Promise.withResolvers<string>()
  const reader = new AbortController()
  const stopped = new Error("withdraw only this caller")
  const owner = cache.load("asset", () => finish.promise, reader.signal)
  const pending = cache.get("asset")
  cache.delete("asset")
  try {
    reader.abort(stopped)
    await expect(withTimeout(owner, 2000, "leave shared asset")).rejects.toBe(stopped)
    expect(await cache.load("asset", async () => "replacement")).toBe("replacement")
  } finally {
    finish.resolve("first")
  }
  expect(await pending).toBe("first")
  expect(cache.get("asset")).toBe("replacement")
})

test("image preparation stays shared while other images fill the completed cache", async () => {
  const cache = createPreparedImageCache<Blob>("preview", image => image.size)
  const work = Promise.withResolvers<Blob>()
  const first = cache("active", () => work.promise)
  for (let i = 0; i < 16; i++) await cache(String(i), async () => new Blob(["ready"]))
  const joined = cache("active", async () => new Blob(["second rendition"]))
  const image = new Blob(["first rendition"])
  work.resolve(image)
  expect(await first).toBe(image)
  expect(await joined).toBe(image)
})

test.each([["tool", 64], ["preview", 16]] as const)("%s keeps a full window of small images and promotes reused keys", async (scope, limit) => {
  const cache = createPreparedImageCache<Blob>(scope, image => image.size)
  const images = Array.from({ length: limit }, (_, index) => new Blob([String(index)]))
  for (const [index, image] of images.entries()) await cache(String(index), async () => image)
  const fresh = new Blob(["new"])
  expect(await cache("0", async () => fresh)).toBe(images[0]!)
  await cache("next", async () => fresh)
  expect(await cache("0", async () => fresh)).toBe(images[0]!)
  expect(await cache("1", async () => fresh)).toBe(fresh)
})

test("a replay admits new results against both budgets while keeping its upcoming entries", async () => {
  const load = createPreparedImageCache<{ name: string; mb: number }>("preview", item => item.mb * 1024 * 1024)
  const upcoming = { name: "later", mb: 30 }
  const old = { name: "idle", mb: 2 }
  const fresh = { name: "new", mb: 1 }
  const keep = (value: typeof old) => value.name === "later"
  await load("later", async () => upcoming)
  await load("idle", async () => old)
  const large = { name: "transient", mb: 4 }
  expect(await load("transient", async () => large, undefined, keep)).toBe(large)
  expect(await load("idle", async () => fresh)).toBe(old)
  expect(await load("new", async () => fresh, undefined, keep)).toBe(fresh)
  expect(await load("later", async () => fresh)).toBe(upcoming)
  expect(await load("idle", async () => fresh)).toBe(fresh)
  expect(await load("transient", async () => fresh)).toBe(fresh)
})

test("prepared images share active work, evict by byte cost and retry a failed preparation", async () => {
  const cache = createPreparedImageCache<{ bytes: number }>("tool", (image) => image.bytes)
  const pending = Promise.withResolvers<{ bytes: number }>()
  const first = cache("image", () => pending.promise)
  const shared = cache("image", async () => ({ bytes: 20 }))
  const image = { bytes: 16 * 1024 * 1024 }
  pending.resolve(image)
  expect(await first).toBe(image)
  expect(await shared).toBe(image)
  const replacement = { bytes: 17 * 1024 * 1024 }
  expect(await cache("new", async () => replacement)).toBe(replacement)
  const refreshed = { bytes: 100 }
  expect(await cache("image", async () => refreshed)).toBe(refreshed)
  const oversized = { bytes: 32 * 1024 * 1024 + 1 }
  expect(await cache("large", async () => oversized)).toBe(oversized)
  expect(await cache("large", async () => refreshed)).toBe(refreshed)
  expect(await cache("new", async () => refreshed)).toBe(replacement)
  await expect(cache("retry", async () => { throw new Error("decode failed") })).rejects.toThrow("decode failed")
  expect(await cache("retry", async () => refreshed)).toBe(refreshed)
})

describe("Round 13: util/lru-cache eviction contract", () => {
  test("trimming to a shared weight budget retains recent values and in-flight work", () => {
    const cache = new LruCache<string, number>(6)
    cache.set("pending", 0)
    cache.set("hot", 3)
    cache.set("first", 1)
    cache.set("second", 2)
    expect(cache.get("hot")).toBe(3)
    cache.set("new", 5)
    cache.trimToWeight(8, (weight) => weight)
    expect([cache.size, cache.peek("pending"), cache.peek("hot"), cache.peek("new")]).toEqual([3, 0, 3, 5])

    cache.set("pending", 3)
    cache.trimToWeight(8, (weight) => weight)
    expect([cache.size, cache.peek("pending"), cache.peek("new")]).toEqual([2, 3, 5])
  })

  test("evicts oldest entry cleanly even when the oldest key is undefined", () => {
    const cache = new LruCache<string | undefined, number>(2)
    cache.set(undefined, 1)
    cache.set("a", 2)
    cache.set("b", 3)

    expect({
      size: cache.size,
      hasUndefined: cache.peek(undefined),
      a: cache.peek("a"),
      b: cache.peek("b"),
    }).toEqual({
      size: 2,
      hasUndefined: undefined,
      a: 2,
      b: 3,
    })
  })
})
