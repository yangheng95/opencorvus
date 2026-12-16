import { expect, test } from "bun:test"
import { createDocumentReads, shareResourceRead } from "../src/services/shared-resource-read"

test("a scoped refresh shares paths and retains completed files only in their own document", async () => {
  const calls: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      calls.push(path)
      return new Response(path + "-" + calls.length)
    },
  })
  try {
    const files = createDocumentReads<string>()
    const next = (project: string, resources = files) => resources.begin(new AbortController().signal,
      async (path, signal) => (await fetch(new URL(project + "/" + path, server.url), { signal })).text())
    const initial = next("first")
    expect(await initial.read("route.js")).toBe("/first/route.js-1")
    expect(await Promise.all([initial.read("a.jpg", 0), initial.read("a.jpg", 1)])).toEqual([
      "/first/a.jpg-2", "/first/a.jpg-2",
    ])
    expect(await initial.read("b.jpg")).toBe("/first/b.jpg-3")
    files.invalidate(["a.jpg"])
    const scoped = next("first")
    expect(await scoped.read("route.js")).toBe("/first/route.js-1")
    expect(await scoped.read("a.jpg", 0)).toBe("/first/a.jpg-4")
    expect(await scoped.read("b.jpg")).toBe("/first/b.jpg-3")
    expect(await next("second", createDocumentReads<string>()).read("a.jpg", 0)).toBe("/second/a.jpg-5")
    files.invalidate()
    const full = next("first")
    expect(await full.read("route.js")).toBe("/first/route.js-6")
    expect(await full.read("a.jpg", 0)).toBe("/first/a.jpg-7")
    expect(await full.read("b.jpg")).toBe("/first/b.jpg-8")
    expect(calls).toEqual([
      "/first/route.js", "/first/a.jpg", "/first/b.jpg", "/first/a.jpg",
      "/second/a.jpg", "/first/route.js", "/first/a.jpg", "/first/b.jpg",
    ])
  } finally {
    await server.stop(true)
  }
})

test("static and selected resources live until their final reference leaves the current graph", async () => {
  let calls = 0
  const files = createDocumentReads<number>()
  const load = async () => ++calls
  const first = files.begin(new AbortController().signal, load)
  await first.read("old.css")
  await first.read("icon.svg")
  await first.read("frame.png", 0)
  const current = files.begin(new AbortController().signal, load)
  expect(await current.read("icon.svg")).toBe(2)
  expect(await current.read("icon.svg", 2)).toBe(2)
  expect(await current.read("frame.png", 1)).toBe(3)
  expect(await current.read("frame.png", "0:frame")).toBe(3)
  current.prune()
  files.release("icon.svg", 2)
  files.release("frame.png", 1)
  expect([...files.keys()]).toEqual(["icon.svg", "frame.png"])
  files.release("frame.png", "0:frame")
  expect([...files.keys()]).toEqual(["icon.svg"])
  expect(await current.read("frame.png", 1)).toBe(4)
  expect(await current.read("old.css")).toBe(5)
})

test("a superseded or released read settles separately from a retry at the same path", async () => {
  const files = createDocumentReads<string>()
  const controller = new AbortController()
  const slow = Promise.withResolvers<string>()
  const previous = files.begin(controller.signal, () => slow.promise)
  const old = previous.read("photo.jpg", 0)
  controller.abort(new Error("pass replaced"))
  const late = Promise.withResolvers<string>()
  let count = 0
  const active = files.begin(new AbortController().signal, async () => ++count === 1 ? late.promise : "new photo")
  const released = active.read("photo.jpg", 0)
  files.release("photo.jpg", 0)
  expect(await active.read("photo.jpg", 0)).toBe("new photo")
  previous.prune()
  slow.resolve("old photo")
  await expect(old).rejects.toThrow("pass replaced")
  late.resolve("released photo")
  await expect(released).rejects.toMatchObject({ name: "AbortError" })
  const next = files.begin(new AbortController().signal, async () => "fourth photo")
  expect(await next.read("photo.jpg", 0)).toBe("new photo")
})

test("a failed resource stays discoverable and a new pass reads the repaired file", async () => {
  const files = createDocumentReads<string>()
  const failed = files.begin(new AbortController().signal, async () => { throw new Error("missing image") })
  await expect(failed.read("upload.jpg", 1)).rejects.toThrow("missing image")
  expect([...files.keys()]).toEqual(["upload.jpg"])
  const repaired = files.begin(new AbortController().signal, async () => "replacement")
  expect(await repaired.read("upload.jpg", 1)).toBe("replacement")
})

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
