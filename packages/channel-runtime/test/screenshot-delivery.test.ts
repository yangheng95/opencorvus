import { expect, test } from "bun:test"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import type { ChannelAdapter } from "../src/adapter"
import type { SessionEntry } from "../src/contracts"
import { Delivery } from "../src/delivery"
import { EventConsumer } from "../src/event-consumer"
import { SessionCoordinator } from "../src/session-coordinator"
import { VisionPipeline } from "../src/vision"

test("streamed screenshot analysis follows the originating thread and threshold", async () => {
  const url = "/attachment/project/" + "a".repeat(64) + ".png"
  let fail = false
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === url) return new Response("pixels")
      if (fail) return new Response(null, { status: 503 })
      const data = [{ delta: { content: "A " } }, { delta: { content: "window 😀" }, finish_reason: "stop" }]
      return new Response(data.map(choice => "data: " + JSON.stringify({ choices: [choice] }) + "\n\n").join("") + "data: [DONE]\n\n")
    },
  })
  const client = createOpenCorvusClient({ baseUrl: server.url.origin, directory: "/project" })
  const signal = new AbortController().signal
  const sent: string[] = []
  const diagnostics: string[] = []
  const adapter: ChannelAdapter = {
    platform: "slack", async start() {}, async stop() {}, onMessage() {},
    async sendMessage(channel, thread, text) {
      sent.push([channel, thread, text].join("/"))
      return { receipt: "ok" }
    },
    media: { kind: "binary", async send() { return { receipt: "uploaded" } } },
  }
  const session = new SessionCoordinator<SessionEntry>()
  for (const id of ["origin", "other"]) session.bind(id, { sessionId: id, adapter, channel: id, thread: "reply" })
  const vision = new VisionPipeline({ apiKey: "test", baseURL: server.url.origin, model: "vision" })
  const ids = { sessionID: "origin", messageID: "message" }
  const attachments = [{ ...ids, id: "file", type: "file" as const, mime: "image/png", filename: "view.png", url }]
  async function send(threshold: number, metadata: Record<string, number>) {
    const consumer = new EventConsumer({
      client, signal, session, adapters: () => [adapter], wake: async () => {}, vision: () => vision,
      delivery: new Delivery(client, signal, () => {}),
      options: { visionDiffThreshold: threshold, onDiagnostic: message => diagnostics.push(message) },
    })
    await consumer.handleEvent({
      type: "message.part.updated",
      properties: { orderKey: "1", part: {
        ...ids, id: "part", callID: "call", orderKey: "1", type: "tool", tool: "computer_observe",
        state: { status: "completed", title: "View", input: { mode: "window" }, metadata, attachments,
          time: { start: 1, end: 2 }, output: "" },
      } },
    })
    return sent.splice(0)
  }
  const status = "origin/reply/`computer_observe.window`"
  const analysis = "origin/reply/A window 😀"
  expect(await send(0, { diffPercent: 0 })).toEqual([analysis, status])
  expect(await send(2, { diffPercent: 1 })).toEqual([status])
  expect(await send(2, {})).toEqual([analysis, status])
  fail = true
  expect(await send(0, {})).toEqual([status])
  expect(JSON.parse(diagnostics[0]!)).toEqual({ source: "vision", code: "provider_http", status: 503 })
})
