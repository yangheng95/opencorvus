import type { ChannelDeliveryData, ChannelMessageData } from "@opencorvus-ai/sdk"
import { describe, expect, test } from "bun:test"
import type { ChannelAdapter, IncomingMessage } from "../src/adapter"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import path from "node:path"
import { bootstrapChannelRuntime } from "../src/bootstrap"
import { ChannelRuntime } from "../src/core"

function adapter(
  platform: "slack" | "telegram" | "discord" | "feishu" | "googlechat",
  sent: string[],
  uploads: Array<{ channel: string; thread: string; filename: string; title?: string }>,
  urlUploads?: Array<{ channel: string; thread: string; url: string; filename: string; title?: string }>,
): ChannelAdapter {
  return {
    platform,
    start: async () => {},
    stop: async () => {},
    sendMessage: async (channel, thread, text) => {
      sent.push(`${channel}:${thread}:${text}`)
      return { receipt: "posted" }
    },
    media: urlUploads
      ? {
          kind: "url",
          async send(channel, thread, url, filename, title) {
            urlUploads.push({ channel, thread, url, filename, title })
            return { receipt: "posted" }
          },
        }
      : {
          kind: "binary",
          async send(channel, thread, _bytes, filename, title) {
            uploads.push({ channel, thread, filename, title })
            return { receipt: "accepted" }
          },
        },
    onMessage: () => {},
  }
}

function incoming(platform: "slack" | "telegram" | "discord" | "googlechat", text: string): IncomingMessage {
  return {
    id: `${platform}-event-${text}`,
    platform,
    channel: platform === "telegram" ? "chat-1" : platform === "googlechat" ? "spaces/AAA" : "ch-1",
    thread: platform === "telegram" ? "101" : platform === "googlechat" ? "spaces/AAA/threads/t-1" : "root-1",
    user: "u-1",
    text,
  }
}

describe("channel runtime channel protocol", () => {
  test("authenticated channel results deliver stored bytes and publish temporary URLs through the same client", async () => {
    const directory = "D:/repo/runtime"
    const username = "channel-test"
    const password = randomUUID()
    const authorization = "Basic " + Buffer.from(`${username}:${password}`).toString("base64")
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1cAAAAASUVORK5CYII=",
      "base64",
    )
    const item = { url: "/attachment/project_1/capture.png", mime: "image/png", filename: "overlay.png" }
    const signed = "https://public.example/channel/attachment/att_test?e=1&s=1"
    const queued = new Map<
      string,
      Array<{ id: number; thread: string; reply_to: string; channel: string; ordinal: number; part: unknown }>
    >()
    const operations: string[] = []
    const publications: unknown[] = []
    const messages: unknown[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (req.headers.get("authorization") !== authorization) return new Response("Unauthorized", { status: 401 })
        if (url.pathname === "/global/event") {
          return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === "/channel/delivery") {
          const { platform, command } = (await req.json()) as ChannelDeliveryData["body"]
          const pending = queued.get(platform) ?? []
          if (command.kind === "pending") return Response.json({ status: "page", parts: pending.slice(0, 1) })
          if (command.kind === "begin") return Response.json({ status: "claimed", attempt: "attempt", parts: [] })
          pending.shift()
          return Response.json({ status: "confirmed", parts: [] })
        }
        operations.push(req.method + " " + url.pathname)
        if (url.pathname === item.url) return new Response(png, { headers: { "content-type": item.mime } })
        if (url.searchParams.get("directory") !== directory) return new Response("Missing directory", { status: 400 })
        if (url.pathname === "/channel/message") {
          const input = (await req.json()) as ChannelMessageData["body"]
          messages.push(input)
          queued.set(
            input.platform,
            [
              { kind: "text", text: "Capture ready" },
              { kind: "image", ...item },
            ].map((part, ordinal) => ({
              part,
              ordinal,
              id: ordinal + 1,
              channel: input.channel,
              thread: input.thread,
              reply_to: input.thread,
            })),
          )
          return Response.json({
            kind: "panel_response",
            message_id: "msg_control_final",
            control_session_id: "ses_control",
            tool_result_refs: [],
            attachments: [item],
          })
        }
        if (url.pathname === "/channel/attachment") {
          publications.push(await req.json())
          return Response.json({ id: "att_test", url: signed, mime: item.mime, filename: item.filename, expires_at: 1 })
        }
        return new Response("Unexpected request", { status: 404 })
      },
    })
    const previousRoot = process.env.OPENCORVUS_RUNTIME_ROOT
    process.env.OPENCORVUS_RUNTIME_ROOT = path.join(tmpdir(), randomUUID())
    let runtime: ChannelRuntime | undefined
    try {
      const bootstrap = await bootstrapChannelRuntime({
        env: {
          OPENCORVUS_CHANNEL_SERVER_URL: server.url.origin,
          OPENCORVUS_PROJECT_DIR: directory,
          OPENCORVUS_SERVER_USERNAME: username,
          OPENCORVUS_SERVER_PASSWORD: password,
        },
      })
      runtime = bootstrap.runtime
      const sent: string[] = []
      const uploaded: unknown[] = []
      const urls: Parameters<typeof adapter>[3] = []
      runtime.register({
        ...adapter("telegram", sent, []),
        media: {
          kind: "binary",
          async send(channel, thread, buffer, filename, title) {
            uploaded.push({ channel, thread, buffer, filename, title })
            return { receipt: "posted" }
          },
        },
      })
      runtime.register(adapter("googlechat", sent, [], urls))
      await runtime.start()
      await runtime.handleMessage(incoming("telegram", "send gui"))
      await runtime.handleMessage(incoming("googlechat", "send gui"))
      expect(messages[0]).toMatchObject({
        platform: "telegram",
        channel: "chat-1",
        thread: "101",
        text: "send gui",
        user_id: "u-1",
        request_id: "telegram-event-send gui",
        source: "telegram",
        allow_create: true,
      })
      expect(sent).toEqual(["chat-1:101:Capture ready", "spaces/AAA:spaces/AAA/threads/t-1:Capture ready"])
      expect(uploaded).toEqual([
        { channel: "chat-1", thread: "101", buffer: png, filename: item.filename, title: undefined },
      ])
      expect(urls).toEqual([
        {
          channel: "spaces/AAA",
          thread: "spaces/AAA/threads/t-1",
          url: signed,
          filename: item.filename,
          title: undefined,
        },
      ])
      expect(publications).toEqual([{ mime: item.mime, filename: item.filename, data: png.toString("base64") }])
      const reads = ["POST /channel/message", "GET " + item.url]
      expect(operations).toEqual([...reads, ...reads, "POST /channel/attachment"])
    } finally {
      if (previousRoot === undefined) delete process.env.OPENCORVUS_RUNTIME_ROOT
      else process.env.OPENCORVUS_RUNTIME_ROOT = previousRoot
      await runtime?.stop()
      await server.stop(true)
    }
  })

  test("tool events deliver stored screenshots and the full protocol failure cause to the session thread", async () => {
    const sent: string[] = []
    const uploads: Parameters<typeof adapter>[2] = []
    const channel = adapter("slack", sent, uploads)
    const core = new ChannelRuntime() as unknown as {
      session: { bind(key: string, entry: unknown): void }
      client: unknown
      handleEvent(event: unknown): Promise<void>
    }
    core.session.bind("slack:ch:thread", { sessionId: "ses_screen", adapter: channel, channel: "ch", thread: "thread" })
    const bytes = new Uint8Array([1, 2, 3])
    core.client = { attachment: { get: async () => ({ data: bytes.buffer }) } }
    const event = (state: unknown, tool = "computer_observe") =>
      core.handleEvent({
        type: "message.part.updated",
        properties: {
          part: {
            type: "tool",
            sessionID: "ses_screen",
            messageID: "msg_screen",
            id: "part_screen",
            tool,
            state,
          },
        },
      })
    await event({
      status: "completed",
      title: "Screenshot",
      attachments: [{ type: "file", mime: "image/png", url: "/attachment/proj/screen.png" }],
    })
    await event(
      {
        status: "completed",
        title: "Browser",
        metadata: { browser: { sessionId: "bs_1" } },
        attachments: [{ type: "file", mime: "image/png", url: "/attachment/proj/catalog.png" }],
      },
      "browser_observe",
    )
    expect(uploads).toEqual([
      { channel: "ch", thread: "thread", filename: "screen.png", title: "Screenshot" },
      { channel: "ch", thread: "thread", filename: "catalog.png", title: "Browser" },
    ])
    await event({
      status: "error",
      failure: {
        kind: "capture",
        name: "CaptureError",
        originSite: "computer_observe",
        message: "Capture failed",
        classification: "tool-execution",
        data: { display: 2 },
      },
    })
    expect(sent.at(-1)).toContain(
      'failed: capture/CaptureError at computer_observe: Capture failed; data={"display":2}',
    )
  })

  test("surfaces channel ingress failure after sending a visible failure notice", async () => {
    const sent: string[] = []
    const a = adapter("slack", sent, [])
    const core = new ChannelRuntime({}) as unknown as {
      adapters: ChannelAdapter[]
      client: {
        channel: {
          message(input: unknown): Promise<{ error: { message: string } }>
        }
      }
      handleMessage(msg: IncomingMessage): Promise<void>
    }

    core.adapters = [a]
    core.client = {
      channel: {
        message: async () => ({ error: { message: "temporary database failure" } }),
      },
    }

    await expect(core.handleMessage({ ...incoming("slack", "retry on failure"), id: "slack-event-1" })).rejects.toThrow(
      "temporary database failure",
    )
    expect(sent).toEqual(["ch-1:root-1:Failed to handle message."])
  })
})
