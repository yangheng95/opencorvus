import { expect, test } from "bun:test"
import { createSseClient } from "../src/gen/core/serverSentEvents.gen"
import { createOpenCorvusClient } from "../src/client"

const url = "http://localhost/event"
const encode = (s: string) => new TextEncoder().encode(s)
const transport = (response: () => Response) => (async () => response()) as typeof fetch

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
    const first = await stream.next()
    if (mode === "return") await stream.return()
    if (mode === "abort") {
      const reading = stream.next()
      abort.abort()
      await reading
    }
    expect({ first: first.done, cleanup }).toEqual({ first: mode === "validation", cleanup: ["settled"] })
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
  const { patchTransportTemplate } = await import("../script/build")
  const base = new URL("../node_modules/@hey-api/openapi-ts/dist/clients/", import.meta.url)
  const template = await Bun.file(new URL("core/serverSentEvents.ts", base)).text()
  const code = new Bun.Transpiler({ loader: "ts" }).transformSync(patchTransportTemplate("events", template))
  const generated: typeof import("../src/gen/core/serverSentEvents.gen") = await import(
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
