import { expect, test } from "bun:test"
import Ajv2020 from "ajv/dist/2020.js"
import { Hono } from "hono"
import http from "node:http"
import { createGunzip, gunzipSync } from "node:zlib"
import { PanelMessageStreamEvent } from "@/control/message-schema"
import { publicUnknownStreamError } from "@/server/error-handler"
import { createSerializedSSEWriter, sseCompletion, streamGlobalSSE } from "@/server/sse"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

function within<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not settle`)), 3_000)
    }),
  ]).finally(() => clearTimeout(timer))
}

function rawResponse(url: URL, encoding?: string): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers: encoding === undefined ? {} : { "accept-encoding": encoding } }, resolve)
    request.on("error", reject)
    request.setTimeout(3_000, () => request.destroy(new Error("Owned SSE HTTP inactivity")))
  })
}

async function bytes(response: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of response) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

for (const [header, expected] of [
  [undefined, "identity"],
  ["", "identity"],
  ["gzip", "gzip"],
  ["GZIP", "gzip"],
  ["GZIP;Q=0", "identity"],
  ["gzip;q=0", "identity"],
  ["*;q=0.5", "gzip"],
  ["gzip;q=0, *;q=1", "identity"],
  ["gzip;q=0.4, identity;q=0.8", "identity"],
  ["identity;q=0, gzip;q=0.3", "gzip"],
  ["gzip;q=abc", "identity"],
  ["gzip;q=-1", "identity"],
  ["gzip;q=1.5", "identity"],
  ["br", "identity"],
] as const) {
  test(`SSE negotiates ${JSON.stringify(header)} as ${expected} over actual HTTP`, async () => {
    const app = new Hono().get("/events", (c) => {
      c.header("Vary", "Origin")
      return streamGlobalSSE(c, async (stream) => {
        await stream.writeSSE({ id: "1", data: "中文 🌐\nnext" })
        await stream.writeSSE({ data: "" })
      })
    })
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch })
    try {
      const response = await rawResponse(new URL("/events", server.url), header)
      const wire = await bytes(response)
      expect(response.statusCode).toBe(200)
      expect(response.headers["content-encoding"] ?? "identity").toBe(expected)
      expect(response.headers.vary).toBe("Origin, Accept-Encoding")
      expect((expected === "gzip" ? gunzipSync(wire) : wire).toString()).toBe(
        "data: 中文 🌐\ndata: next\nid: 1\n\ndata: \n\n",
      )
    } finally {
      await server.stop(true)
    }
  })
}

test("an excluded identity and gzip or malformed quality weight has the explicit HTTP 406 contract", async () => {
  const app = new Hono().get("/events", (c) =>
    streamGlobalSSE(c, async (stream) => {
      await stream.writeSSE({ data: "accepted" })
    }),
  )
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch })
  try {
    for (const encoding of ["gzip;q=0, identity;q=0, *;q=0", "gzip;q=abc, identity;q=0"]) {
      const response = await rawResponse(new URL("/events", server.url), encoding)
      expect({ status: response.statusCode, body: (await bytes(response)).toString() }).toEqual({
        status: 406,
        body: "SSE requires an acceptable gzip or identity content encoding",
      })
    }
  } finally {
    await server.stop(true)
  }
})

test("serialized output delivers the accepted prefix on failure and drains a fresh connection through exit", async () => {
  const failures: string[] = []
  const app = new Hono().get("/:mode", (c) => streamGlobalSSE(c, async (stream) => {
    const write = stream.writeSSE.bind(stream)
    if (c.req.param("mode") === "interrupt") {
      stream.writeSSE = frame => write(frame.data === "progress" ? { ...frame, id: "bad\nid" } : frame)
    }
    const writer = createSerializedSSEWriter(stream, error => failures.push((error as Error).message))
    void writer.write("start")
    void writer.write("progress")
    void writer.write("exit")
    writer.stop()
    await writer.idle()
  }))
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch })
  try {
    const interrupted = await rawResponse(new URL("/interrupt", server.url), "identity")
    expect((await bytes(interrupted)).toString()).toBe("data: start\n\n")
    expect(failures).toEqual(['id must not contain "\\r" or "\\n"'])
    const retry = await rawResponse(new URL("/retry", server.url), "identity")
    expect((await bytes(retry)).toString()).toBe("data: start\n\ndata: progress\n\ndata: exit\n\n")
  } finally {
    await server.stop(true)
  }
})

test("a handled failure drains a single typed error through gzip and settles the encoded response as failed", async () => {
  const app = new Hono().get("/events", c => streamGlobalSSE(c, async stream => {
    const writer = createSerializedSSEWriter(stream, stream.markFailed)
    void writer.write(JSON.stringify(PanelMessageStreamEvent.parse({ type: "start" })))
    stream.markFailed()
    void writer.write(JSON.stringify(PanelMessageStreamEvent.parse(publicUnknownStreamError())))
    await writer.idle()
  }))
  const response = await app.request("/events", { headers: { "accept-encoding": "gzip" } })
  expect(response.headers.get("content-encoding")).toBe("gzip")
  expect(gunzipSync(await response.arrayBuffer()).toString()).toBe(
    'data: {"type":"start"}\n\ndata: {"type":"error","message":"Internal server error. See x-opencorvus-request-id for diagnostics."}\n\n',
  )
  expect(await sseCompletion(response)).toBe("failed")
})

test("a producer failure keeps the exact SSE error frame and closes a complete gzip response", async () => {
  const failures: string[] = []
  let completion: ReturnType<typeof sseCompletion>
  const app = new Hono().get("/events", (c) =>
    streamGlobalSSE(
      c,
      async (stream) => {
        await stream.writeSSE({ data: "accepted prefix" })
        throw new Error("owned producer failure")
      },
      async (error) => {
        failures.push(error.message)
      },
    ),
  )
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const response = await app.fetch(request)
      completion = sseCompletion(response)
      return response
    },
  })
  try {
    const response = await rawResponse(new URL("/events", server.url), "gzip")
    expect(gunzipSync(await bytes(response)).toString()).toBe(
      "data: accepted prefix\n\nevent: error\ndata: owned producer failure\n\n",
    )
    expect(failures).toEqual(["owned producer failure"])
    expect(await completion).toBe("failed")
  } finally {
    await server.stop(true)
  }
})

test("gzip delivers a complete first frame before the producer releases its next frame", async () => {
  const release = Promise.withResolvers<void>()
  const first = Promise.withResolvers<string>()
  const app = new Hono().get("/events", (c) =>
    streamGlobalSSE(c, async (stream) => {
      await stream.writeSSE({ data: "first 中文 🌐" })
      await release.promise
      await stream.writeSSE({ data: "last" })
    }),
  )
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch })
  let response: http.IncomingMessage | undefined
  const decoder = createGunzip()
  let decoded = ""
  decoder.on("data", (chunk) => {
    decoded += chunk.toString()
    if (decoded.endsWith("\n\n")) first.resolve(decoded)
  })
  const ended = new Promise<void>((resolve, reject) => {
    decoder.on("end", resolve)
    decoder.on("error", reject)
  })
  try {
    response = await rawResponse(new URL("/events", server.url), "gzip")
    response.pipe(decoder)
    expect(await within(first.promise, "First decoded SSE frame")).toBe("data: first 中文 🌐\n\n")
    release.resolve()
    await within(ended, "Natural gzip trailer")
    expect(decoded).toBe("data: first 中文 🌐\n\ndata: last\n\n")
  } finally {
    release.resolve()
    response?.destroy()
    decoder.destroy()
    await server.stop(true)
  }
})

test("concurrent compressed streams retain independent complete events and reduce repeated field bytes", async () => {
  const body = "独立项目的完整流式字段 🌐 ".repeat(100)
  const app = new Hono().get("/:project/events", (c) =>
    streamGlobalSSE(c, async (stream) => {
      for (let i = 1; i <= 100; i++)
        await stream.writeSSE({ data: JSON.stringify({ project: c.req.param("project"), value: body + i }) })
    }),
  )
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch })
  try {
    const observed = await Promise.all(
      ["alpha", "beta"].map(async (project) => {
        const response = await rawResponse(new URL(`/${project}/events`, server.url), "gzip")
        const wire = await bytes(response)
        const plain = gunzipSync(wire).toString()
        const expected = Array.from(
          { length: 100 },
          (_, index) => `data: ${JSON.stringify({ project, value: body + (index + 1) })}\n\n`,
        ).join("")
        expect(plain).toBe(expected)
        expect(wire.length / Buffer.byteLength(expected)).toBeLessThan(0.1)
        return { project, frames: plain.split("\n\n").length - 1 }
      }),
    )
    expect(observed).toEqual([
      { project: "alpha", frames: 100 },
      { project: "beta", frames: 100 },
    ])
  } finally {
    await server.stop(true)
  }
})

test("consumer cancellation retires the exact compressed owner and a reconnect opens a fresh stream", async () => {
  const cancelled = [Promise.withResolvers<number>(), Promise.withResolvers<number>()]
  let occurrence = 0
  const app = new Hono().get("/events", (c) =>
    streamGlobalSSE(c, async (stream) => {
      const current = occurrence++
      const closed = Promise.withResolvers<void>()
      stream.onAbort(() => {
        cancelled[current]!.resolve(current)
        closed.resolve()
      })
      await stream.writeSSE({ data: `occurrence ${current}` })
      await closed.promise
    }),
  )
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch })
  try {
    for (const current of [0, 1]) {
      const abort = new AbortController()
      const timer = setTimeout(() => abort.abort(), 3_000)
      try {
        const response = await fetch(new URL("/events", server.url), {
          headers: { "accept-encoding": "gzip" },
          signal: abort.signal,
        })
        const reader = response.body!.getReader()
        expect(new TextDecoder().decode((await reader.read()).value)).toBe(`data: occurrence ${current}\n\n`)
        await reader.cancel()
        reader.releaseLock()
        expect(await within(cancelled[current]!.promise, "Exact compressed stream cancellation")).toBe(current)
      } finally {
        clearTimeout(timer)
        abort.abort()
      }
    }
  } finally {
    await server.stop(true)
  }
})

test("public Session gzip streams hydrate exact project history and reconnect through the real server", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  const owners: Array<{ sessionID: string; directory: string; text: string }> = []
  for (const [index, project] of [first, second].entries()) {
    const sessionID = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: `Compressed history ${index}` })
        const message = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "chat",
          model: { providerID: "test", modelID: "test" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: message.id,
          type: "text",
          text: `Project ${index} 中文 🌐`,
        })
        return session.id
      },
    })
    owners.push({ sessionID, directory: project.path, text: `Project ${index} 中文 🌐` })
  }
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: Server.App().fetch })
  const read = async (owner: (typeof owners)[number]) => {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), 3_000)
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    try {
      const response = await fetch(new URL(`/session/${owner.sessionID}/events`, server.url), {
        headers: { "accept-encoding": "gzip", "x-opencorvus-directory": owner.directory },
        signal: abort.signal,
      })
      expect(response.headers.get("content-encoding")).toBe("gzip")
      reader = response.body!.getReader()
      const decoder = new TextDecoder()
      let pending = ""
      while (!pending.includes("\n\n")) {
        const chunk = await reader.read()
        if (chunk.done) throw new Error("Public Session stream ended before its connection snapshot")
        pending += decoder.decode(chunk.value, { stream: true }).replaceAll("\r\n", "\n")
      }
      const event = JSON.parse(
        pending
          .split("\n\n")[0]!
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n"),
      )
      expect(event.type).toBe("session.connected")
      const message: { info: { sessionID: string }; parts: Array<{ type: string; text?: string }> } =
        event.payload.conversationSnapshot.transcript[0]
      const part = message.parts.find((part) => part.type === "text")
      if (typeof part?.text !== "string") throw new Error("Expected a text part in the connection snapshot")
      return { sessionID: message.info.sessionID, text: part.text }
    } finally {
      clearTimeout(timer)
      try {
        await reader?.cancel()
      } finally {
        reader?.releaseLock()
        abort.abort()
      }
    }
  }
  try {
    for (const path of ["events", "native-control-events"]) {
      const invalid = await fetch(new URL(`/session/malformed/${path}`, server.url), {
        headers: { "x-opencorvus-directory": first.path },
      })
      expect([invalid.status, await invalid.json()]).toMatchObject([400, { success: false, error: [{ path: ["sessionID"] }] }])
      for (const sessionID of [owners[1]!.sessionID, Identifier.ascending("session")]) {
        const response = await fetch(new URL(`/session/${sessionID}/${path}`, server.url), {
          headers: { "x-opencorvus-directory": first.path },
        })
        expect([response.status, await response.json()]).toEqual([
          404, { name: "NotFoundError", data: { message: "Session not found: " + sessionID } },
        ])
      }
    }
    expect(await Promise.all(owners.map(read))).toEqual(owners.map(({ sessionID, text }) => ({ sessionID, text })))
    expect(await read(owners[0]!)).toEqual({ sessionID: owners[0]!.sessionID, text: owners[0]!.text })
  } finally {
    await server.stop(true)
    Server.resetProjectRoutesAppForTest()
    await Instance.disposeAll()
    await resetMemoryDatabase()
  }
}, 30_000)

test("runtime OpenAPI describes automation validation, pre-stream Session errors and panel terminal errors", async () => {
  const spec = JSON.parse(JSON.stringify(await Server.openapi()))
  type JsonResponse = {
    content: { "application/json": { schema: {
      $ref: string
      properties: { name: { const: string } }
      anyOf: Array<{ $ref: string }>
    } } }
  }
  const schema = (response: JsonResponse) => response.content["application/json"].schema
  for (const route of [spec.paths["/global/automations"].post, spec.paths["/global/automations/{id}"].patch]) {
    expect(schema(route.responses[400]).anyOf.map((branch) => branch.$ref)).toEqual([
      "#/components/schemas/BadRequestError",
      "#/components/schemas/InvalidAutomationRecurrenceError",
      "#/components/schemas/ProviderModelNotFoundError",
    ])
  }
  for (const stream of ["events", "native-control-events"]) {
    const responses = spec.paths[`/session/{sessionID}/${stream}`].get.responses
    expect(Object.keys(responses)).toEqual(["200", "400", "401", "404", "406"])
    expect(schema(responses[400]).anyOf.map(branch => branch.$ref)).toEqual([
      "#/components/schemas/BadRequestError",
      "#/components/schemas/DirectoryRequiredError",
      "#/components/schemas/ProjectDirectoryIntegrityError",
      "#/components/schemas/ProjectGitDiscoveryError",
    ])
    expect(schema(responses[401]).$ref).toBe("#/components/schemas/UnauthorizedError")
    expect(schema(responses[404]).properties.name.const).toBe("NotFoundError")
    expect(responses[200].content["text/event-stream"].schema).toBeObject()
  }
  const panel = spec.paths["/panel/message/stream"].post.responses[200].content["text/event-stream"].schema
  const validate = new Ajv2020({ strict: false, validateFormats: false }).compile({ ...panel, components: spec.components })
  expect({ valid: validate(publicUnknownStreamError()), errors: validate.errors }).toEqual({ valid: true, errors: null })
})
