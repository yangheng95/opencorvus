import { expect, test } from "bun:test"
import { createOpenCorvusClient, type VisibleMessage } from "@opencorvus-ai/sdk"
import type { ChannelAdapter } from "../src/adapter"
import { SignalAdapter } from "../src/adapters/signal"
import type { SessionEntry } from "../src/contracts"
import { Delivery } from "../src/delivery"
import { EventConsumer } from "../src/event-consumer"
import { handleInbound } from "../src/inbound"
import { SessionCoordinator } from "../src/session-coordinator"
import { SharedSession } from "../src/shared-session"

test("Signal quotes retain the provider reference for conversation and interaction resolution", async () => {
  const posted: unknown[] = []
  const stop = new AbortController()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/channel/message") {
        posted.push(await request.json())
        return Response.json({ session_id: "original" })
      }
      return Response.json([
        {
          envelope: { source: "sender", dataMessage: { message: "approve", timestamp: 456, quote: { id: 123 } } },
        },
      ])
    },
  })
  const adapter = new SignalAdapter({ service: server.url.origin, account: "owner" })
  const client = createOpenCorvusClient({ baseUrl: server.url.origin, directory: process.cwd() })
  const delivery = new Delivery(client, stop.signal, console.warn)
  adapter.onMessage(async (message) => {
    try {
      await handleInbound({ client, signal: stop.signal, delivery, reconcile: async () => {} }, message, adapter)
    } finally {
      stop.abort()
    }
  })
  try {
    await adapter.start(stop.signal)
    expect(posted).toEqual([
      {
        platform: "signal",
        channel: "sender",
        thread: "123",
        reply_to: "123",
        text: "approve",
        user_id: "sender",
        request_id: "sender:456",
        source: "signal",
        allow_create: true,
      },
    ])
  } finally {
    await adapter.stop()
    server.stop(true)
  }
})

test("Signal maps exact quote timestamps through ingress and both reply transports", async () => {
  const last = String(Number.MAX_SAFE_INTEGER)
  const invalid = ["9007199254740993", "1.5", "01", " 1", "1e3", "0", "-1"]
  const replies: unknown[] = []
  const stop = new AbortController()
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method === "POST") {
        replies.push(await request.json())
        return Response.json({ timestamp: 123 })
      }
      return Response.json([...invalid, 1.25, Number.MAX_SAFE_INTEGER + 1, last].map((id) => ({
        source: "sender", dataMessage: { message: "test", timestamp: 456, quote: { id } },
      })))
    },
  })
  const adapter = new SignalAdapter({ service: server.url.origin, account: "owner" })
  const threads: string[] = []
  adapter.onMessage(async (message) => {
    threads.push(message.thread)
    if (message.thread === last) stop.abort()
  })
  try {
    for (const thread of invalid) {
      for (const delivery of [
        () => adapter.sendMessage("sender", thread, "reply"),
        () => adapter.uploadImage("sender", thread, Buffer.from("a"), "file"),
      ]) {
        await expect(delivery()).rejects.toMatchObject({ name: "DeliveryRejectedError" })
      }
    }
    await adapter.sendMessage("sender", last, "reply")
    await adapter.uploadImage("sender", last, Buffer.from("a"), "file")
    await adapter.start(stop.signal)
    expect(threads).toEqual([last])
    expect(replies).toEqual([
      expect.objectContaining({ quote_timestamp: Number.MAX_SAFE_INTEGER, message: "reply" }),
      expect.objectContaining({ quote_timestamp: Number.MAX_SAFE_INTEGER, base64_attachments: ["YQ=="] }),
    ])
  } finally {
    await adapter.stop()
    await server.stop(true)
  }
})

function completed(id: string): VisibleMessage {
  return {
    id,
    orderKey: id,
    role: "assistant",
    sessionID: "shared",
    agent: "coding",
    author: "coding",
    parentID: "parent",
    providerID: "local",
    modelID: "model",
    cost: 0,
    path: { cwd: "/", root: "/" },
    time: { created: 1, completed: 2 },
    tokens: { input: 0, output: 0, total: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }
}

test("ready Slack mirrors recover failed thread creation and uncertain enqueue at the original destination", async () => {
  const attempts: unknown[] = []
  const wakes: number[] = []
  const persisted = ["historical", "first", "second"].map((id) => ({ info: completed(id), parts: [] }))
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/session/shared/message") return Response.json(persisted)
      const { command } = await request.json()
      attempts.push(command)
      if (attempts.length === 2) return new Response("lost acknowledgement", { status: 503 })
      return Response.json({ status: attempts.length === 1 ? "queued" : "duplicate", parts: [] })
    },
  })
  const options = { baseUrl: server.url.origin, directory: process.cwd(), mirrorChannel: "mirror" }
  const stop = new AbortController()
  const shared = new SharedSession(options, stop.signal)
  shared.id = "shared"
  const client = createOpenCorvusClient(options)
  const session = new SessionCoordinator<SessionEntry>()
  let starts = 0
  const adapter: ChannelAdapter = {
    platform: "slack",
    onMessage() {},
    async start() {},
    async stop() {},
    media: {
      kind: "binary",
      async send() {
        return { receipt: "accepted" }
      },
    },
    async sendMessage() {
      return { receipt: "accepted" }
    },
    async startThread() {
      if (++starts === 1) throw new Error("thread temporarily unavailable")
      return "thread"
    },
  }
  const consumer = new EventConsumer({
    client,
    session,
    shared,
    options,
    signal: stop.signal,
    delivery: new Delivery(client, stop.signal, console.warn),
    adapters: () => [adapter],
    vision: () => undefined,
    wake: async () => {
      wakes.push(attempts.length)
    },
  })
  const emit = (id: string) => consumer.handleEvent({ type: "message.updated", properties: { info: completed(id) } })
  try {
    await consumer.reconcileShared(true)
    await emit("first")
    await Promise.all([consumer.reconcileShared(), consumer.reconcileShared()])
    await expect(emit("second")).rejects.toThrow("Channel delivery operation failed: mirror")
    session.bind("overlay-mirror:shared", { sessionId: "shared", adapter, channel: "mirror", thread: "replacement" })
    await consumer.reconcileShared()
    await consumer.reconcileShared()
    expect({ starts, wakes }).toEqual({ starts: 2, wakes: [1, 3] })
    expect(attempts).toEqual(
      ["first", "second", "second"].map((messageID) => ({
        kind: "mirror",
        sessionID: "shared",
        messageID,
        channel: "mirror",
        thread: "thread",
      })),
    )
  } finally {
    stop.abort()
    server.stop(true)
  }
})
