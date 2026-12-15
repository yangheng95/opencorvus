import { expect, test } from "bun:test"
import { shareResourceRead } from "../src/services/shared-resource-read"

test("concurrent and later consumers receive the same resource after one reader leaves", async () => {
  let requests = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(`receipt-${++requests}`),
  })
  try {
    const resource = shareResourceRead(async (signal) => {
      const response = await fetch(server.url, { signal })
      return response.text()
    })
    const first = new AbortController()
    const leaving = resource.read(first.signal)
    const remaining = resource.read(new AbortController().signal)
    first.abort(new Error("reader closed"))
    await expect(leaving).rejects.toThrow("reader closed")
    expect(await remaining).toBe("receipt-1")
    expect(await resource.read()).toBe("receipt-1")
    expect(requests).toBe(1)
  } finally {
    await server.stop(true)
  }
})

test("the last departing reader cancels the underlying request with its own abort reason", async () => {
  const resource = shareResourceRead((signal) => new Promise<string>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
  }))
  const reader = new AbortController()
  const result = resource.read(reader.signal)
  reader.abort(new Error("document replaced"))
  await expect(result).rejects.toThrow("document replaced")
  await expect(resource.promise).rejects.toMatchObject({
    name: "AbortError",
    message: "Resource request has no active consumers",
  })
})
