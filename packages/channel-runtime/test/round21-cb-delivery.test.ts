import { expect, test } from "bun:test"
import path from "node:path"
import type { OpenCorvusClient, VisibleMessage } from "@opencorvus-ai/sdk"
import { providerError, providerFailure, type ChannelAdapter, type IncomingMessage } from "../src/adapter"
import { AdapterLifecycle } from "../src/adapter-lifecycle"
import { MatrixAdapter } from "../src/adapters/matrix"
import { SlackAdapter } from "../src/adapters/slack"
import { Generation, type SessionEntry } from "../src/contracts"
import { Delivery } from "../src/delivery"
import { EventConsumer } from "../src/event-consumer"
import { handleInbound } from "../src/inbound"
import { SessionCoordinator } from "../src/session-coordinator"
import { SharedSession } from "../src/shared-session"
import { STTPipeline } from "../src/stt/pipeline"

test("preparation stays pending, and restart resumes a persisted user mirror at its next ordinal", async () => {
  // Use the backend's own module resolution and an isolated database. No
  // provider credentials, running desktop instance or external network needed.
  const backend = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
    import { bootstrapIsolatedTestRuntime, removeIsolatedTestRuntime } from "@opencorvus-ai/util/test-runtime-environment"
    const runtime = await bootstrapIsolatedTestRuntime("test")
    const { Instance } = await import("./src/project/instance")
    const { Database } = await import("./src/storage/db")
    const { Session } = await import("./src/session")
    const { Identifier } = await import("./src/id/id")
    const { operateDelivery } = await import("./src/channel/ingress/delivery")
    const { ChannelDeliveryTable } = await import("./src/channel/channel.sql")
    const { Delivery } = await import("../channel-runtime/src/delivery")
    const { createOpenCorvusClient } = await import("@opencorvus-ai/sdk")
    const { Server } = await import("./src/server/server")
    const { DeliveryRejectedError } = await import("../channel-runtime/src/adapter")
    const { declareNativeTaskProcessDeployment } = await import("./src/runtime/task-process-deployment")
    declareNativeTaskProcessDeployment()
    try {
      await Instance.provide({ directory: runtime.temporaryRoot, fn: async () => {
        const session = await Session.create({kind: "assistant", title: "Mirror"})
        const sessionID = session.id
        const id = Identifier.ascending("message")
        const now = Date.now()
        const model = {providerID: "local", modelID: "demo"}
        await Session.persistMessage({
          info: {id, sessionID, role: "user", author: "user", agent: "control", model, time: {created: now}},
          parts: [{type: "text", id: Identifier.ascending("part"), sessionID, messageID: id, text: "a".repeat(3898) + "tail"}],
        })
        const mirror = messageID => operateDelivery({platform: "slack", command: {
          kind: "mirror", sessionID, messageID, channel: "room", thread: "root",
        }})
        const rows = () => Database.use(db => db.select().from(ChannelDeliveryTable).orderBy(ChannelDeliveryTable.id).all())
          .map(row => [row.ordinal, row.status])
        const app = Server.App()
        using server = Bun.serve({hostname: "127.0.0.1", port: 0, fetch: request => app.fetch(request)})
        const client = createOpenCorvusClient({baseUrl: server.url.origin, directory: runtime.temporaryRoot})
        let phase = "offline"
        const sent = []
        const adapter = {
          platform: "slack",
          async prepareSend(channel, thread, text) {
            if (phase === "offline") throw new Error("cannot resolve destination")
            return async () => {
              if (phase === "partial" && text === "tail") throw new DeliveryRejectedError("rate limited")
              if (phase === "interrupted") throw new Error("outcome unknown")
              sent.push([text.slice(0, 4), text.length])
              return {receipt: "accepted-" + sent.length}
            }
          }
        }
        const drain = () => new Delivery(client, new AbortController().signal, () => {}).reconcile(adapter)
        const queued = mirror(id).status
        await drain()
        const offline = rows()
        phase = "partial"
        await drain()
        const partial = rows()
        const replay = mirror(id).status
        phase = "online"
        await drain()
        const settled = rows()
        const assistant = Identifier.ascending("message")
        await Session.persistMessage({info: {
          id: assistant, sessionID, parentID: id, role: "assistant", author: "coding", agent: "coding",
          ...model, path: {cwd: runtime.temporaryRoot, root: runtime.temporaryRoot},
          time: {created: now + 1, completed: now + 2}, cost: 0, finish: "error",
          tokens: {input: 0, output: 0, total: 0, reasoning: 0, cache: {read: 0, write: 0}},
          error: {name: "APIError", data: {
            message: "private", isRetryable: false, responseBody: "private".repeat(5000),
            responseHeaders: {"x-debug":"private"}, metadata: {trace: "private"},
          }},
        }, parts: []})
        const publicText = mirror(assistant).mirrored
        phase = "interrupted"
        await drain()
        console.log(JSON.stringify({queued, offline, partial, replay, settled, sent, publicText, last: rows().at(-1)}))
      }})
    } finally {
      await Instance.disposeAll()
      Database.close()
      await removeIsolatedTestRuntime(runtime)
    }
  `,
    ],
    { cwd: path.resolve(import.meta.dir, "../../opencorvus"), stdout: "pipe", stderr: "pipe" },
  )
  const [exit, stdout, stderr] = await Promise.all([
    backend.exited,
    new Response(backend.stdout).text(),
    new Response(backend.stderr).text(),
  ])
  expect(exit, stderr).toBe(0)
  expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({
    queued: "queued",
    offline: [
      [0, "pending"],
      [1, "pending"],
    ],
    partial: [
      [0, "confirmed"],
      [1, "pending"],
    ],
    replay: "duplicate",
    settled: [
      [0, "confirmed"],
      [1, "confirmed"],
    ],
    sent: [
      ["> aa", 3900],
      ["tail", 4],
    ],
    publicText: "Error: APIError",
    last: [0, "ambiguous"],
  })
}, 120_000)

test("Matrix commits a large batch only after bounded, ordered durable admissions", async () => {
  const completed = Promise.withResolvers<{ since: string | null; count: number }>()
  const admitted = new Map<string, string[]>()
  let active = 0
  let peak = 0
  let count = 0
  const events = (room: number) =>
    Array.from({ length: 70 }, (_, index) => ({
      event_id: "$" + room + "-" + index,
      sender: "@user",
      type: "m.room.message",
      content: {
        msgtype: "m.text",
        body: String(index),
        "m.relates_to": { rel_type: "m.thread", event_id: "$thread" },
      },
    }))
  const rooms = Array.from({ length: 20 }, (_, room) => ["!" + room, { timeline: { events: events(room) } }])
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      if (url.pathname.endsWith("/whoami")) return Response.json({ user_id: "@bot" })
      const since = url.searchParams.get("since")
      if (since === "start") return Response.json({ next_batch: "done", rooms: { join: Object.fromEntries(rooms) } })
      completed.resolve({ since, count })
      return new Response(new ReadableStream())
    },
  })
  const generation = new Generation(1)
  const lifecycle = new AdapterLifecycle(generation, [])
  const adapter = new MatrixAdapter({ homeserver: server.url.origin, token: "local", since: "start" })
  try {
    await lifecycle.start(
      [adapter],
      async (message, accepted) => {
        peak = Math.max(peak, ++active)
        await Bun.sleep(1)
        const group = admitted.get(message.channel) ?? []
        group.push(message.text)
        admitted.set(message.channel, group)
        count++
        active--
        accepted!()
      },
      async () => {},
    )
    expect(await completed.promise).toEqual({ since: "done", count: 1400 })
    expect(peak).toBe(16)
    expect(admitted.size).toBe(20)
    for (const sequence of admitted.values()) expect(sequence).toEqual(Array.from({ length: 70 }, (_, i) => String(i)))
  } finally {
    generation.controller.abort()
    await lifecycle.release()
    await generation.join()
  }
}, 30_000)

test("Slack admissions submit channel-scoped request identities", async () => {
  const requests: string[] = []
  const client = {
    channel: {
      async message(input: Parameters<OpenCorvusClient["channel"]["message"]>[0]) {
        requests.push(input.request_id)
        return { data: { session_id: "shared" } }
      },
    },
  } as unknown as OpenCorvusClient
  const signal = new AbortController().signal
  const delivery = new Delivery(client, signal, console.warn)
  type Envelope = { message: { ts: string; channel: string; text: string; user: string } }
  let emit!: (input: Envelope) => Promise<void>
  const adapter = new SlackAdapter({ token: "local", appToken: "local" })
  Object.assign(adapter, {
    app: {
      client: { auth: { test: async () => ({ user_id: "bot" }) } },
      message: (handler: typeof emit) => {
        emit = handler
      },
      start: async () => {},
      stop: async () => {},
    },
  })
  adapter.onMessage((message: IncomingMessage) =>
    handleInbound(
      {
        signal,
        client,
        delivery,
        reconcile: async () => {},
      },
      message,
      adapter,
    ),
  )
  await adapter.start()
  try {
    const ts = String(Math.floor(Date.now() / 1000) + 10)
    for (const channel of ["C1", "C2"]) await emit({ message: { channel, ts, user: "U1", text: "hello" } })
    expect(requests).toEqual(["C1:" + ts, "C2:" + ts])
  } finally {
    await adapter.stop()
  }
})

test("provider errors expose bounded diagnostics and distinguish safe retry from uncertainty", async () => {
  let disposition = "open"
  const body = new ReadableStream({
    cancel() {
      disposition = "cancelled"
    },
  })
  const rejected = await providerFailure(new Response(body, { status: 429 }), "Matrix send")
  expect([disposition, rejected.message, rejected.retryable]).toEqual(["cancelled", "Matrix send failed: 429", true])
  const uncertain = await providerFailure(new Response("private".repeat(5000), { status: 503 }), "WeCom send")
  expect(uncertain).toMatchObject({ status: 503, retryable: false, message: "WeCom send failed: 503" })
  expect(providerError("Feishu reply", 200, 42)).toMatchObject({
    operation: "Feishu reply",
    status: 200,
    providerCode: 42,
    retryable: true,
    message: "Feishu reply failed: 42",
  })
})

test("speech admission trims meaningful text and classifies silent transcriptions", async () => {
  let text = " \n\t"
  const pipeline = new STTPipeline({ provider: "voice" }).register({
    name: "voice",
    isAvailable: async () => true,
    transcribe: async () => ({ text, provider: "voice", durationMs: 1 }),
  })
  const audio = { mime: "audio/ogg", read: async () => Buffer.from("audio") }
  await pipeline.init()
  await expect(pipeline.transcribe(audio)).rejects.toMatchObject({
    name: "SttTranscriptionError",
    reason: "provider_failed",
    detail: "Empty transcription",
  })
  text = "  hello\n"
  expect((await pipeline.transcribe(audio)).text).toBe("hello")
})

test("bounded startup gaps drain in persisted order and retire with the Slack destination", async () => {
  const messages = Array.from({ length: 300 }, (_, i) => ({
    info: {
      id: "message-" + i,
      orderKey: String(i),
      sessionID: "shared",
      role: "user",
      author: "user",
      agent: "control",
      model: { providerID: "local", modelID: "demo" },
      time: { created: i },
    } satisfies VisibleMessage,
    parts: [{ type: "text", text: "hello" }],
  }))
  const queued: string[] = []
  const options = { directory: process.cwd(), mirrorChannel: "room" }
  const client = {
    session: { messages: async () => ({ data: messages }) },
    channel: {
      async delivery({ command }: Parameters<OpenCorvusClient["channel"]["delivery"]>[0]) {
        if (command.kind !== "mirror") throw new Error("Expected a mirror enqueue")
        queued.push(command.messageID)
        return { data: { status: "queued", parts: [] } }
      },
    },
  } as unknown as OpenCorvusClient
  const signal = new AbortController().signal
  const shared = new SharedSession(options, signal)
  shared.id = "shared"
  const adapters: ChannelAdapter[] = []
  const consumer = new EventConsumer({
    client,
    signal,
    shared,
    options,
    session: new SessionCoordinator<SessionEntry>(),
    adapters: () => adapters,
    vision: () => undefined,
    wake: async () => {},
    delivery: new Delivery(client, signal, console.warn),
  })
  const emit = (info: VisibleMessage) => consumer.handleEvent({ type: "message.updated", properties: { info } })
  for (const { info } of messages) await emit(info)
  const pending = Reflect.get(consumer, "pendingMirrors") as Map<string, unknown>
  expect(pending.size).toBe(256)
  adapters.push({
    platform: "slack",
    onMessage() {},
    start: async () => {},
    stop: async () => {},
    startThread: async () => "thread",
    media: { kind: "binary", send: async () => ({ receipt: "image" }) },
    sendMessage: async () => ({ receipt: "text" }),
  })
  await consumer.reconcileShared(true)
  expect(queued).toEqual(messages.map(({ info }) => info.id))
  consumer.retireMirror()
  await emit(messages[0]!.info)
  expect({ pending: pending.size, delivered: queued.length }).toEqual({ pending: 0, delivered: 300 })
}, 30_000)
