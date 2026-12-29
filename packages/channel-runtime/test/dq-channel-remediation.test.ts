import { describe, expect, test } from "bun:test"
import { Delivery } from "../src/delivery"
import { TelegramAdapter } from "../src/adapters/telegram"
import { FeishuAdapter } from "../src/adapters/feishu"
import { ChannelAddressError, validateChannelDestination } from "@opencorvus-ai/channel-config"

describe("Round 26 Channel Runtime Remediation (DQ-02 & DQ-10)", () => {
  test("DQ-02: shared validator rejects invalid Telegram/Discord/GoogleChat addresses and Delivery.reconcile retires poisoned pending heads via reject_local", async () => {
    expect(validateChannelDestination({ platform: "telegram", channel: "123", thread: "10", reply_to: "abc" })).toEqual({
      field: "reply_to",
      message: "Invalid Telegram reply message id",
    })
    expect(validateChannelDestination({ platform: "discord", channel: "100", thread: "200", reply_to: "abc" })).toEqual({
      field: "reply_to",
      message: "Invalid Discord reply message id",
    })
    expect(validateChannelDestination({ platform: "googlechat", channel: "bad", thread: "spaces/a/threads/b" })).toEqual({
      field: "channel",
      message: "Invalid Google Chat space name: bad",
    })

    const adapter = new TelegramAdapter({ token: "123456:TESTTOKEN" })
    await expect(adapter.prepareSend("123456", "abc", "hello")).rejects.toThrow(ChannelAddressError)

    const queue = [
      { id: 1, channel: "123456", thread: "10", reply_to: "abc", ordinal: 0, part: { kind: "text" as const, text: "bad" }, status: "pending" },
      { id: 2, channel: "123456", thread: "10", reply_to: "11", ordinal: 0, part: { kind: "text" as const, text: "good" }, status: "pending" },
    ]
    const commands: Array<Record<string, unknown>> = []
    const delivered: string[] = []
    const fakeClient = {
      channel: {
        delivery: async (req: { command: Record<string, unknown> }) => {
          commands.push(req.command)
          const cmd = req.command
          if (cmd.kind === "pending") {
            const head = queue.find((item) => item.status === "pending" && item.id > Number(cmd.after ?? 0))
            return { data: { status: "page", parts: head ? [head] : [] } }
          }
          if (cmd.kind === "reject_local") {
            const idx = queue.findIndex((item) => item.id === cmd.id && item.status === "pending")
            if (idx >= 0) queue.splice(idx, 1)
            return { data: { status: "rejected_local", parts: [] } }
          }
          if (cmd.kind === "begin") {
            const item = queue.find((row) => row.id === cmd.id)
            if (item) item.status = "ambiguous"
            return { data: { status: "claimed", attempt: "att-1", parts: [] } }
          }
          if (cmd.kind === "confirmed") {
            const item = queue.find((row) => row.id === cmd.id)
            if (item) item.status = "confirmed"
            return { data: { status: "confirmed", parts: [] } }
          }
          return { data: { status: "conflict", parts: [] } }
        },
      },
    }
    const reports: string[] = []
    const delivery = new Delivery(fakeClient as never, new AbortController().signal, (msg) => reports.push(msg))
    const fakeTelegram = {
      platform: "telegram",
      media: { kind: "binary" as const, send: async () => ({ receipt: "img" }) },
      async start() {},
      async stop() {},
      onMessage() {},
      async prepareSend(channel: string, replyTo: string, text: string) {
        const prepared = await adapter.prepareSend(channel, replyTo, text)
        expect(typeof prepared).toBe("function")
        return async () => {
          delivered.push(`${channel}:${replyTo}:${text}`)
          return { receipt: "ok-2", providerID: "202" }
        }
      },
      async sendMessage() {
        return { receipt: "unused" }
      },
    }
    await delivery.reconcile(fakeTelegram)
    expect(commands.some((cmd) => cmd.kind === "reject_local" && cmd.id === 1)).toBe(true)
    expect(delivered).toEqual(["123456:11:good"])
    expect(queue.map((item) => [item.id, item.status])).toEqual([[2, "confirmed"]])
  })

  test("DQ-10: FeishuAdapter rejects truncated JSON message content with HTTP 400 instead of admitting raw JSON text", async () => {
    const received: unknown[] = []
    let handler: ((req: Request) => Promise<Response>) | undefined
    const adapter = new FeishuAdapter({
      appId: "cli_test",
      appSecret: "sec_test",
      verificationToken: "tok_test",
      serve: ((opts: { fetch: (req: Request) => Promise<Response> }) => {
        handler = opts.fetch
        return { hostname: "127.0.0.1", port: 0, stop: async () => {} }
      }) as never,
    })
    adapter.onMessage(async (msg) => {
      received.push(msg)
    })
    await adapter.start()
    try {
      const badRes = await handler!(
        new Request("http://127.0.0.1/feishu", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            header: { event_id: "evt_bad", event_type: "im.message.receive_v1", token: "tok_test" },
            event: {
              sender: { sender_id: { open_id: "ou_1" }, sender_type: "user" },
              message: {
                chat_id: "oc_1",
                message_id: "om_bad",
                message_type: "text",
                content: '{"text":"unfinished',
              },
            },
          }),
        }),
      )
      expect(badRes.status).toBe(400)
      expect(received).toHaveLength(0)

      const goodRes = await handler!(
        new Request("http://127.0.0.1/feishu", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            header: { event_id: "evt_good", event_type: "im.message.receive_v1", token: "tok_test" },
            event: {
              sender: { sender_id: { open_id: "ou_1" }, sender_type: "user" },
              message: {
                chat_id: "oc_1",
                message_id: "om_good",
                message_type: "text",
                content: '{"text":"hello feishu"}',
              },
            },
          }),
        }),
      )
      expect(goodRes.status).toBe(200)
      expect(received).toHaveLength(1)
    } finally {
      await adapter.stop()
    }
  })
})
