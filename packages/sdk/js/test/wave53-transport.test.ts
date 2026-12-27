import { expect, test } from "bun:test"
import { createSseClient } from "../src/gen/core/serverSentEvents.gen.js"
import { createOpenCorvusClient } from "../src/client.js"

const url = "http://localhost/event"
const encode = (s: string) => new TextEncoder().encode(s)
const transport = (response: (input: RequestInfo | URL) => Response): typeof fetch =>
  Object.assign(async (input: RequestInfo | URL) => response(input), { preconnect: fetch.preconnect })

test("every byte split preserves multiline event data, UTF-8, event type, id and retry", async () => {
  const bytes = encode("event: part\r\nid: 27\r\nretry: 42\r\ndata: one\r\ndata: 二🎤\r\n\r\ndata: end\r\r")
  for (let cut = 0; cut <= bytes.length; cut++) {
    const events: unknown[] = []
    const { stream } = createSseClient({
      url,
      onSseEvent(event) {
        events.push(event)
      },
      fetch: transport(
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(bytes.slice(0, cut))
                controller.enqueue(bytes.slice(cut))
                controller.close()
              },
            }),
          ),
      ),
    })
    expect(await Array.fromAsync(stream)).toEqual(["one\n二🎤", "end"])
    expect(events).toEqual([
      { data: "one\n二🎤", event: "part", id: "27", retry: 42 },
      { data: "end", event: undefined, id: "27", retry: 42 },
    ])
  }
})

for (const mode of ["return", "abort", "validation"]) {
  test("SSE reader joins physical cancellation on " + mode, async () => {
    const abort = new AbortController()
    const cleanup: string[] = []
    const { stream } = createSseClient({
      url,
      signal: abort.signal,
      sseMaxRetryAttempts: 1,
      responseValidator: async () => {
        if (mode === "validation") throw new Error("invalid event")
      },
      fetch: transport(
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(encode("data: 1\n\n"))
              },
              async cancel() {
                await Bun.sleep(5)
                cleanup.push("settled")
              },
            }),
          ),
      ),
    })
    if (mode === "validation") {
      await expect(stream.next()).rejects.toThrow("invalid event")
      expect(cleanup).toEqual(["settled"])
      return
    }
    const first = await stream.next()
    if (mode === "return") await stream.return()
    if (mode === "abort") {
      const reading = stream.next()
      abort.abort()
      await reading
    }
    expect({ first: first.value, cleanup }).toEqual({ first: 1, cleanup: ["settled"] })
  })
}

test("abort settles a pending reconnect even with an unbounded custom sleep", async () => {
  const abort = new AbortController()
  const waiting = Promise.withResolvers<number>()
  const { stream } = createSseClient({
    url,
    signal: abort.signal,
    fetch: transport(() => new Response(null, { status: 503 })),
    sseSleepFn: (ms) => {
      waiting.resolve(ms)
      return new Promise<void>(() => {})
    },
  })
  const next = stream.next()
  expect(await waiting.promise).toBe(3000)
  abort.abort()
  expect((await next).done).toBe(true)
}, 1500)

test("abort during fetch terminates without waiting for the reconnect deadline", async () => {
  const abort = new AbortController()
  const { stream } = createSseClient({
    url,
    signal: abort.signal,
    fetch: transport(() => {
      abort.abort()
      throw new Error("cancelled")
    }),
  })
  expect((await stream.next()).done).toBe(true)
}, 1500)

for (const mime of ["text/plain", "application/json", "image/png", "application/octet-stream"]) {
  test("Task artifact client preserves partial bytes with media type " + mime, async () => {
    const bytes = new Uint8Array([123, 34, 97, 34, 58, 255])
    const client = createOpenCorvusClient({
      baseUrl: "http://localhost",
      directory: "C:/project",
      fetch: transport(
        () => new Response(bytes, { headers: { "Content-Type": mime, "Content-Range": "bytes 2-7/12" } }),
      ),
    })
    const result = await client.task.readConversationArtifact(
      {
        taskID: "task",
        byte_offset: 2,
        max_bytes: 6,
        locator: { source: "engine_artifact", artifact_id: "a", catalog_revision: 1, expected_sha256: "a".repeat(64) },
      },
      { throwOnError: true },
    )
    expect(result.data).toBeInstanceOf(Blob)
    expect(new Uint8Array(await result.data.arrayBuffer())).toEqual(bytes)
    expect(result.response.headers.get("Content-Range")).toBe("bytes 2-7/12")
    expect(result.response.headers.get("Content-Type")).toBe(mime)
    expect(result.data.type.split(";")[0]).toBe(mime)
  })
}

test("the installed fetch generator preserves SSE field whitespace and dispatches only data blocks", async () => {
  const { patchTransportTemplate } = await import("../script/build.js")
  const base = new URL("../node_modules/@hey-api/openapi-ts/dist/clients/", import.meta.url)
  const template = await Bun.file(new URL("core/serverSentEvents.ts", base)).text()
  const code = new Bun.Transpiler({ loader: "ts" }).transformSync(patchTransportTemplate("events", template))
  const generated: typeof import("../src/gen/core/serverSentEvents.gen.js") = await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  )
  const events: unknown[] = []
  const { stream } = generated.createSseClient({
    url,
    fetch: transport(
      () => new Response(": heartbeat\n\nid: 4\n\nevent: ignored\n\ndata:  a\ndata:\tb\ndata\n\ndata\n\n"),
    ),
    onSseEvent: (event) => events.push([event.id, event.data]),
  })
  expect(await Array.fromAsync(stream)).toEqual([" a\n\tb\n", ""])
  expect(events).toEqual([
    ["4", " a\n\tb\n"],
    ["4", ""],
  ])
})

for (const failure of ["validate", "transform", "deliver"]) {
  test("propagates the original consumer failure to " + failure + " after an accepted event", async () => {
    const error = new Error(failure)
    function check(stage: string, value: unknown) {
      if (stage === failure && value === 7) throw error
    }
    const { stream } = createSseClient({
      url,
      sseMaxRetryAttempts: 2,
      sseSleepFn: async () => {},
      fetch: transport(() => new Response("id: 6\ndata: 6\n\nid: 7\ndata: 7\n\n")),
      responseValidator: async (data) => {
        check("validate", data)
      },
      responseTransformer: async (data) => {
        check("transform", data)
        return data
      },
      onSseEvent: async (event) => {
        check("deliver", event.data)
      },
    })
    expect(await stream.next()).toEqual({ done: false, value: 6 })
    await expect(stream.next()).rejects.toBe(error)
  })
}

test("a transport read failure reconnects from the last accepted cursor", async () => {
  const cursors: Array<string | null> = []
  const { stream } = createSseClient({
    url,
    sseMaxRetryAttempts: 2,
    sseSleepFn: async () => {},
    fetch: transport((request) => {
      cursors.push(new Request(request).headers.get("Last-Event-ID"))
      if (cursors.length === 2) return new Response("id: 7\ndata: 7\n\n")
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encode("id: 6\ndata: 6\n\nid: 7\ndata: "))
          },
          pull(controller) {
            controller.error(new Error("connection interrupted"))
          },
        }),
      )
    }),
  })
  expect(await Array.fromAsync(stream)).toEqual([6, 7])
  expect(cursors).toEqual([null, "6"])
})

test("failed response cancellation settles before each reconnect", async () => {
  const order: string[] = []
  const { stream } = createSseClient({
    url,
    sseMaxRetryAttempts: 3,
    sseSleepFn: async () => {},
    fetch: transport(() => {
      order.push("fetch")
      if (order.length === 5) return new Response("data: ok")
      return new Response(
        new ReadableStream({
          async cancel() {
            await Bun.sleep(1)
            order.push("closed")
          },
        }),
        { status: 503 },
      )
    }),
  })
  expect(await Array.fromAsync(stream)).toEqual(["ok"])
  expect(order).toEqual(["fetch", "closed", "fetch", "closed", "fetch"])
})

test("HTTP stream preserves mixed delimiters and terminal data at every UTF-8 byte split", async () => {
  const bytes = encode("data: 你好\r\rdata: a\r\ndata: 🎤\r\n\r\ndata:\n\ndata: last")
  for (let cut = 0; cut <= bytes.length; cut++) {
    const chunks = [bytes.slice(0, cut), bytes.slice(cut)]
    const { stream } = createSseClient({
      url,
      fetch: transport(
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                for (const chunk of chunks) controller.enqueue(chunk)
                controller.close()
              },
            }),
          ),
      ),
    })
    expect(await Array.fromAsync(stream)).toEqual(["你好", "a\n🎤", "", "last"])
  }
})
