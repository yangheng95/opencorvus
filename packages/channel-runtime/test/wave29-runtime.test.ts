import { SignalAdapter } from "../src/adapters/signal"
import { expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { ChannelRuntime } from "../src/core"
import { LineAdapter } from "../src/adapters/line"
import { ListenerOwner } from "../src/adapters/listener-owner"
import { SharedSession, canonicalDirectory } from "../src/shared-session"
import { type ChannelAdapter, type MessageHandler } from "../src/adapter"
import { GoogleGeminiProvider } from "../src/stt/providers/google-gemini"
import { VisionPipeline } from "../src/vision"

function peer(fetch: (request: Request) => Response | Promise<Response>) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/channel/delivery") return Response.json({ status: "page", parts: [] })
      return fetch(request)
    },
  })
}

test("listener stop joins physical close, retains the failed owner and retries it once", async () => {
  const gate = Promise.withResolvers<void>()
  const sequence: string[] = []
  const listener = new ListenerOwner(() => ({
    hostname: "localhost",
    port: 1,
    async stop(force) {
      sequence.push("stop " + force)
      if (sequence.length === 1) throw new Error("socket busy")
      await gate.promise
      sequence.push("closed")
    },
  }))
  const options = { fetch: () => new Response("ok") }
  listener.start(options)
  await expect(listener.stop()).rejects.toThrow("socket busy")
  expect(() => listener.start(options)).toThrow("cleanup pending")
  const first = listener.stop().then(() => sequence.push("joined"))
  const second = listener.stop()
  await Bun.sleep(5)
  gate.resolve()
  await Promise.all([first, second])
  expect(sequence).toEqual(["stop true", "stop true", "closed", "joined"])
})

test("a signed webhook retries the same group occurrence after failed admission and the port can be rebound", async () => {
  let url!: URL
  const secret = "local-test"
  const line = new LineAdapter({
    token: "local",
    secret,
    host: "127.0.0.1",
    port: 0,
    serve: (options) => {
      const server = Bun.serve(options)
      url = new URL("/line", server.url)
      return server
    },
  })
  const attempts: string[] = []
  line.onMessage(async (msg) => {
    attempts.push([msg.channel, msg.thread, msg.user, msg.id].join("/"))
    if (attempts.length === 1) throw new Error("database busy")
  })
  const body = JSON.stringify({
    events: [
      {
        type: "message",
        source: { userId: "sender", groupId: "group" },
        message: { id: "m", type: "text", text: "hello" },
      },
    ],
  })
  const post = () =>
    fetch(url, {
      method: "POST",
      headers: { "x-line-signature": createHmac("sha256", secret).update(body).digest("base64") },
      body,
    })
  await line.start()
  try {
    expect((await post()).status).toBe(503)
    expect((await post()).status).toBe(200)
    expect(attempts).toEqual(["group/m/sender/m", "group/m/sender/m"])
  } finally {
    await line.stop()
  }
  const rebound = Bun.serve({ hostname: "127.0.0.1", port: Number(url.port), fetch: () => new Response("rebound") })
  try {
    expect(await (await fetch(url)).text()).toBe("rebound")
  } finally {
    await rebound.stop(true)
  }
})

test("stop retires a delayed startup and rejects its callback after a new generation starts", async () => {
  const gate = Promise.withResolvers<void>()
  const starting = Promise.withResolvers<void>()
  const sequence: string[] = []
  const handlers: MessageHandler[] = []
  const server = peer(() => new Response("data: {}\n\n"))
  const runtime = new ChannelRuntime({ directory: process.cwd(), baseUrl: server.url.origin })
  runtime.register({
    platform: "slack",
    onMessage(handler) {
      handlers.push(handler)
    },
    async start() {
      starting.resolve()
      await gate.promise
      sequence.push("ready")
    },
    async stop() {
      sequence.push("released")
    },
    async sendMessage() { return { receipt: "accepted" } },
    media: { kind: "binary", async send() { return { receipt: "accepted" } } },
  })
  try {
    const opening = runtime.start()
    await starting.promise
    const stop = runtime.stop().then(() => sequence.push("joined"))
    const duplicate = runtime.stop()
    gate.resolve()
    await expect(opening).rejects.toThrow("stopped")
    await Promise.all([stop, duplicate])
    expect(sequence).toEqual(["ready", "released", "joined"])
    expect((await runtime.start()).channels).toEqual(["slack"])
    await expect(
      handlers[0]!({ id: "old", platform: "slack", channel: "c", thread: "t", user: "u", text: "old" }),
    ).rejects.toThrow("stopped")
  } finally {
    await runtime.stop()
    await server.stop(true)
  }
})

test("live polling failure retires the receipt and a fresh start acquires another owner", async () => {
  const server = peer(() => new Response("data: {}\n\n"))
  const runtime = new ChannelRuntime({ directory: process.cwd(), baseUrl: server.url.origin })
  let fail!: (error: unknown) => void
  let starts = 0
  const adapter: ChannelAdapter = {
    platform: "telegram",
    onFailure(handler) {
      fail = handler
    },
    onMessage() {},
    async start() {
      starts++
    },
    async stop() {},
    async sendMessage() { return { receipt: "accepted" } },
    media: { kind: "binary", async send() { return { receipt: "accepted" } } },
  }
  runtime.register(adapter)
  try {
    await runtime.start()
    fail(new Error("terminal polling failure"))
    expect(runtime.health).toMatchObject({
      terminal: true,
      channels: [],
      failedChannels: [{ channel: "telegram", detail: "terminal polling failure" }],
    })
    await runtime.start()
    expect({ starts, channels: runtime.health.channels }).toEqual({ starts: 2, channels: ["telegram"] })
  } finally {
    await runtime.stop()
    await server.stop(true)
  }
})

test("a project-local v1 file migrates atomically with its original metadata and exact owner", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave29-shared-"))
  try {
    const sharedFile = path.join(directory, ".opencorvus", "shared-session.json")
    await mkdir(path.dirname(sharedFile))
    await writeFile(sharedFile, JSON.stringify({ session_id: "kept", updated_at: 17 }))
    const signal = new AbortController().signal
    const baseUrl = "http://localhost:8800"
    expect(await new SharedSession({ directory, baseUrl }, signal).load()).toBe("kept")
    expect(JSON.parse(await readFile(sharedFile, "utf8"))).toEqual({
      version: 2,
      session_id: "kept",
      updated_at: 17,
      server: baseUrl,
      project: canonicalDirectory(directory),
    })
    await expect(new SharedSession({ directory, baseUrl: baseUrl + "/other" }, signal).load()).rejects.toThrow(
      "different project or server",
    )
    await expect(new SharedSession({ directory: tmpdir(), baseUrl, sharedFile }, signal).load()).rejects.toThrow(
      "different project or server",
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("Vision and Gemini decode streamed UTF-8 deltas, multiple parts, usage and explicit stream failures", async () => {
  const requests: Array<{ path: string; stream?: boolean }> = []
  const server = peer(async (request) => {
    const url = new URL(request.url)
    const { stream } = (await request.json()) as { stream?: boolean }
    requests.push({ path: url.pathname + url.search, stream })
    const events =
      requests.length === 1
        ? [
            { choices: [{ delta: { content: "屏" } }] },
            { choices: [{ delta: { content: "幕" }, finish_reason: "stop" }] },
            { usage: { prompt_tokens: 4, completion_tokens: 2 }, choices: [] },
            "[DONE]",
          ]
        : requests.length === 2
          ? [
              { candidates: [{ content: { parts: [{ text: "语" }, { text: "音" }] } }] },
              { candidates: [{ content: { parts: [{ text: " 🎤" }] }, finishReason: "STOP" }] },
            ]
          : [{ choices: [{ delta: { content: "partial" } }] }, { error: { message: "failed" } }]
    const bytes = new TextEncoder().encode(
      events.map((e) => "data: " + (typeof e === "string" ? e : JSON.stringify(e)) + "\r\n\r\n").join(""),
    )
    let i = 0
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (i === bytes.length) return controller.close()
          controller.enqueue(bytes.slice(i, ++i))
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    )
  })
  const options = { apiKey: "local", model: "test", baseURL: server.url.origin }
  const vision = new VisionPipeline(options)
  try {
    expect(await vision.analyze("YQ==")).toEqual({
      model: "test",
      description: "屏幕",
      tokens: { prompt: 4, completion: 2 },
    })
    const result = await new GoogleGeminiProvider(options).transcribe({
      data: Buffer.from("abc"),
      mime: "audio/ogg",
      size: 3,
    })
    expect(result.text).toBe("语音 🎤")
    expect(requests).toEqual([
      { path: "/chat/completions", stream: true },
      { path: "/models/test:streamGenerateContent?alt=sse", stream: undefined },
    ])
    await expect(vision.analyze("YQ==")).rejects.toThrow("stream error")
  } finally {
    await server.stop(true)
  }
})

test("stopping a generation aborts and joins protocol and event reads before releasing the adapter", async () => {
  const log: string[] = []
  const release = Promise.withResolvers<void>()
  const incoming = Promise.withResolvers<void>()
  const lookup = Promise.withResolvers<void>()
  const event = Promise.withResolvers<void>()
  let receive!: MessageHandler
  const server = peer(() => new Response("data: {}\n\n"))
  const runtime = new ChannelRuntime({ baseUrl: server.url.origin, directory: process.cwd() })
  runtime.register({
    platform: "slack",
    async start() {},
    async stop() {
      log.push("released")
    },
    onMessage(handler) {
      receive = handler
    },
    async sendMessage() { return { receipt: "accepted" } },
    media: { kind: "binary", async send() { return { receipt: "accepted" } } },
  })
  try {
    await runtime.start()
    const internal = runtime as unknown as {
      client: {
        channel: {
          delivery: (input: unknown, options: { signal: AbortSignal }) => Promise<unknown>
          message: (input: unknown, options: { signal: AbortSignal }) => Promise<unknown>
        }
      }
      handleEvent(event: unknown): Promise<void>
    }
    internal.client.channel.message = async (_input, { signal }) => {
      signal.addEventListener("abort", () => log.push("protocol aborted"))
      incoming.resolve()
      await release.promise
      log.push("protocol settled")
      return { data: { kind: "interaction", message: "ok" } }
    }
    internal.client.channel.delivery = async (_input, { signal }) => {
      signal.addEventListener("abort", () => log.push("event aborted"))
      lookup.resolve()
      await event.promise
      log.push("event settled")
      return { data: { status: "page", parts: [] } }
    }
    const message = receive({ id: "one", platform: "slack", channel: "a", thread: "t", text: "hello", user: "sender" })
    await incoming.promise
    const handling = internal.handleEvent({ type: "task.settled", properties: { taskID: "t" } })
    await lookup.promise
    const stopped = runtime.stop()
    release.resolve()
    await expect(message).rejects.toThrow("stopped")
    event.resolve()
    await expect(handling).rejects.toThrow("stopped")
    await stopped
    expect(log).toEqual(["protocol aborted", "event aborted", "protocol settled", "event settled", "released"])
  } finally {
    release.resolve()
    event.resolve()
    await runtime.stop()
    await server.stop(true)
  }
})

test("both model readers cancel an open body at their caller deadline", async () => {
  const previous = globalThis.fetch
  const cancellations: string[] = []
  globalThis.fetch = (async (url: string) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(": waiting\n\n"))
        },
        cancel() {
          cancellations.push(new URL(url).pathname)
        },
      }),
    )) as typeof fetch
  try {
    const opts = { apiKey: "local", baseURL: "http://localhost", model: "test" }
    await expect(new VisionPipeline(opts).analyze("YQ==", undefined, AbortSignal.timeout(30))).rejects.toThrow(
      "aborted",
    )
    await expect(
      new GoogleGeminiProvider(opts).transcribe(
        { data: Buffer.from("a"), mime: "audio/ogg", size: 1 },
        { signal: AbortSignal.timeout(30) },
      ),
    ).rejects.toMatchObject({ name: "TimeoutError" })
    expect(cancellations).toEqual(["/chat/completions", "/models/test:streamGenerateContent"])
  } finally {
    globalThis.fetch = previous
  }
})

test("shared overlay mirroring selects Slack by name and delivers every text segment", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "wave29-mirror-"))
  const lines: string[] = []
  const starts: string[] = []
  const sharedFile = path.join(dir, "session.json")
  const pending: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/session/shared/message") return Response.json([])
      if (new URL(request.url).pathname !== "/channel/delivery") return new Response(new ReadableStream())
      const { platform, command } = await request.json()
      if (command.kind === "mirror") {
        pending.push("abcd", "🎤ef")
        return Response.json({ status: "queued", parts: [] })
      }
      if (command.kind === "begin") return Response.json({ status: "claimed", attempt: "one", parts: [] })
      if (command.kind === "confirmed") return Response.json({ status: "confirmed", parts: [] })
      const text = platform === "slack" && command.kind === "pending" ? pending.shift() : undefined
      return Response.json({ status: "page", parts: text ? [{
        id: command.after + 1, channel: "mirror", reply_to: "thread-1", part: { kind: "text", text },
      }] : [] })
    },
  })
  const runtime = new ChannelRuntime({
    directory: dir,
    baseUrl: server.url.origin,
    sharedFile,
    sharedMode: true,
    mirrorChannel: "mirror",
  })
  for (const platform of ["matrix", "slack"])
    runtime.register({
      platform,
      onMessage() {},
      async start() {},
      async stop() {},
      media: { kind: "binary", async send() { return { receipt: "accepted" } } },
      async startThread(channel) {
        starts.push(platform + "/" + channel)
        return "thread-1"
      },
      async sendMessage(_channel, thread, text) {
        lines.push(thread + "/" + text)
        return { receipt: "accepted" }
      },
    })
  try {
    await writeFile(sharedFile, JSON.stringify({ session_id: "shared" }))
    await runtime.start()
    const events = runtime as unknown as { handleEvent(event: unknown): Promise<void> }
    await events.handleEvent({
      type: "message.part.updated",
      properties: { part: { id: "part1", sessionID: "shared", messageID: "m", type: "text", text: "abcd🎤ef" } },
    })
    await events.handleEvent({
      type: "message.updated",
      properties: { info: { role: "assistant", sessionID: "shared", id: "m", time: { completed: 1 } } },
    })
    expect({ starts, lines }).toEqual({ starts: ["slack/mirror"], lines: ["thread-1/abcd", "thread-1/🎤ef"] })
  } finally {
    await runtime.stop()
    await server.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
})

test("delivery saturation is bounded per conversation while another thread can finish", async () => {
  const gate = Promise.withResolvers<void>()
  const server = peer(() => new Response("data: {}\n\n"))
  let handler!: MessageHandler
  const runtime = new ChannelRuntime({ directory: process.cwd(), baseUrl: server.url.origin })
  runtime.register({
    platform: "slack",
    onMessage(next) {
      handler = next
    },
    async start() {},
    async stop() {},
    async sendMessage() { return { receipt: "accepted" } },
    media: { kind: "binary", async send() { return { receipt: "accepted" } } },
  })
  const finished: string[] = []
  try {
    await runtime.start()
    runtime.handleMessage = async (message) => {
      if (message.thread === "first") await gate.promise
      finished.push(message.id)
    }
    const send = (thread: string, id: string) =>
      handler({ id, thread, channel: "chat", platform: "slack", text: "hello", user: "sender" })
    const queued = Array.from({ length: 64 }, (_, i) => send("first", String(i)))
    await expect(send("first", "65")).rejects.toThrow("Conversation delivery capacity exceeded")
    await send("second", "other")
    gate.resolve()
    await Promise.all(queued)
    expect(finished).toEqual(["other", ...queued.map((_, i) => String(i))])
  } finally {
    gate.resolve()
    await runtime.stop()
    await server.stop(true)
  }
})

test("a stop during terminal owner retirement also retires the requested restart", async () => {
  const server = peer(() => new Response("data: {}\n\n"))
  const runtime = new ChannelRuntime({ directory: process.cwd(), baseUrl: server.url.origin })
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  let fail!: (error: unknown) => void
  let starts = 0
  runtime.register({
    platform: "telegram",
    onFailure(handler) {
      fail = handler
    },
    onMessage() {},
    async start() {
      starts++
    },
    async stop() {
      entered.resolve()
      await gate.promise
    },
    async sendMessage() { return { receipt: "accepted" } },
    media: { kind: "binary", async send() { return { receipt: "accepted" } } },
  })
  try {
    await runtime.start()
    fail(new Error("polling ended"))
    const replacement = runtime.start().catch((error) => error)
    await entered.promise
    const stopped = runtime.stop()
    gate.resolve()
    expect(await replacement).toMatchObject({ message: "Channel runtime stopped" })
    await stopped
    expect({ starts, count: runtime.adapterCount }).toEqual({ starts: 1, count: 0 })
  } finally {
    gate.resolve()
    await runtime.stop()
    await server.stop(true)
  }
})

test("Signal drains 65 startup replies in order while another conversation completes", async () => {
  const gate = Promise.withResolvers<void>()
  const items = Array.from({ length: 66 }, (_, i) => ({
    source: "alice",
    timestamp: i,
    dataMessage: { message: String(i), quote: { id: i === 65 ? 2 : 1 } },
  }))
  let first = true
  const server = peer((request) => {
    if (first && new URL(request.url).pathname.startsWith("/v1/receive/")) {
      first = false
      return Response.json(items)
    }
    return new Response(new ReadableStream())
  })
  const runtime = new ChannelRuntime({ directory: process.cwd(), baseUrl: server.url.origin })
  const seen: string[] = []
  runtime.register(new SignalAdapter({ service: server.url.origin, account: "local" }))
  runtime.handleMessage = async (message) => {
    if (message.thread === "1") await gate.promise
    else gate.resolve()
    seen.push(message.text)
  }
  try {
    expect(await runtime.start()).toEqual({ channels: ["signal"], failedChannels: [] })
    expect(seen).toEqual(["65", ...Array.from({ length: 65 }, (_, i) => String(i))])
  } finally {
    gate.resolve()
    await runtime.stop()
    await server.stop(true)
  }
})

test("startup and live shared messages converge in persisted order on the same mirror thread", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "channel-replay-"))
  const sharedFile = path.join(dir, "session.json")
  const info = (id: string) => ({ role: "assistant", sessionID: "shared", id, time: { completed: 1 } })
  const queued: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const route = new URL(request.url).pathname
      if (route === "/session/shared/message")
        return Response.json(["historical", "first", "early"].map((id) => ({ info: info(id), parts: [] })))
      if (route !== "/channel/delivery") return new Response(new ReadableStream())
      const { command } = await request.json()
      if (command.kind === "mirror") queued.push(command.thread + "/" + command.messageID)
      return Response.json({ status: command.kind === "mirror" ? "queued" : "page", parts: [] })
    },
  })
  const runtime = new ChannelRuntime({
    directory: dir,
    baseUrl: server.url.origin,
    sharedFile,
    sharedMode: true,
    mirrorChannel: "mirror",
  })
  const events = runtime as unknown as { handleEvent(event: unknown): Promise<void> }
  const emit = (id: string) => events.handleEvent({ type: "message.updated", properties: { info: info(id) } })
  runtime.register({
    platform: "slack",
    onMessage() {},
    async start() {
      await emit("early")
      await emit("first")
      await emit("early")
    },
    async stop() {},
    async startThread() {
      return "target"
    },
    media: {
      kind: "binary",
      async send() {
        return { receipt: "ok" }
      },
    },
    async sendMessage() {
      return { receipt: "ok" }
    },
  })
  try {
    await writeFile(sharedFile, JSON.stringify({ session_id: "shared" }))
    await runtime.start()
    await emit("late")
    expect(queued).toEqual(["target/first", "target/early", "target/late"])
  } finally {
    await runtime.stop()
    await server.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
})
