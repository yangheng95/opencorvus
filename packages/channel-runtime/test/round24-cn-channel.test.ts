import { expect, spyOn, test } from "bun:test"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import type { ChannelAdapter, MessageHandler } from "../src/adapter"
import { AdapterLifecycle } from "../src/adapter-lifecycle"
import { GoogleChatAdapter } from "../src/adapters/googlechat"
import type { Serve } from "../src/adapters/http"
import { Generation } from "../src/contracts"
import { registerAdapters } from "../src/registry"

function adapter(platform: string, startup: { id: string; thread: string }[] = []): ChannelAdapter {
  let receive: MessageHandler
  return {
    platform,
    onMessage(handler) {
      receive = handler
    },
    async start() {
      for (const { id, thread } of startup) {
        await receive({ id, platform, channel: "room", thread, user: "sender", text: id })
      }
    },
    async stop() {},
    async sendMessage() {
      return { receipt: "sent" }
    },
    media: {
      kind: "binary",
      async send() {
        return { receipt: "sent" }
      },
    },
  }
}

test("a failed startup message settles after later messages in its conversation get their turns", async () => {
  const lifecycle = new AdapterLifecycle(new Generation(1), [])
  const replies = Array.from({ length: 65 }, (_, i) => ({ id: String(i + 1), thread: "topic" }))
  const other = Promise.withResolvers<void>()
  const sequence: string[] = []
  try {
    await lifecycle.start(
      [adapter("signal", [...replies, { id: "other", thread: "parallel" }]), adapter("matrix")],
      async (message) => {
        if (message.thread === "parallel") other.resolve()
        else await other.promise
        sequence.push(message.id)
        if (message.id === "1") throw new Error("dispatch failed")
      },
      async () => {},
    )
    expect(sequence).toEqual(["other", ...replies.map(({ id }) => id)])
    expect(lifecycle.receipt()).toEqual({
      channels: ["matrix"],
      failedChannels: [{ channel: "signal", detail: "Startup message 1 failed" }],
    })
  } finally {
    await lifecycle.release()
  }
})

test("Google Chat validates both nested text fields before trimming the selected text", async () => {
  const audience = "https://example.org/googlechat"
  const { publicKey, privateKey } = await generateKeyPair("RS256")
  const key = { ...(await exportJWK(publicKey)), kid: "local", alg: "RS256" }
  const token = await new SignJWT({ email: "chat@system.gserviceaccount.com", email_verified: true })
    .setProtectedHeader({ alg: "RS256", kid: key.kid })
    .setAudience(audience)
    .setIssuer("https://accounts.google.com")
    .setExpirationTime("1h")
    .sign(privateKey)
  let route: Parameters<Serve>[0]["fetch"]
  const chat = new GoogleChatAdapter({
    serviceAccount: "{}",
    authAudience: audience,
    serve(options) {
      route = options.fetch
      return { hostname: options.hostname, port: options.port, async stop() {} }
    },
  })
  const messages: string[] = []
  chat.onMessage(async ({ text }) => {
    messages.push(text)
  })
  const post = (fields: Record<string, unknown>) =>
    route(
      new Request(audience, {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: JSON.stringify({
          type: "MESSAGE",
          space: { name: "spaces/room" },
          message: { name: "spaces/room/messages/one", sender: { name: "users/person" }, ...fields },
        }),
      }),
    )
  const keys = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ keys: [key] }))
  try {
    await chat.start()
    for (const fields of [{ text: 1 }, { argumentText: {}, text: "valid" }, { argumentText: "ok", text: [] }]) {
      const response = await post(fields)
      expect([response.status, await response.json()]).toEqual([400, { error: "invalid body" }])
    }
    expect((await post({ text: "fallback", argumentText: "  run  " })).status).toBe(200)
    expect(messages).toEqual(["run"])
  } finally {
    keys.mockRestore()
    await chat.stop()
  }
})

test("only a registered adapter owns the configured webhook port", () => {
  const registered: string[] = []
  const result = registerAdapters(
    { register: (item) => registered.push(item.platform) },
    {
      FEISHU_APP_ID: "app",
      FEISHU_APP_SECRET: "test",
      FEISHU_VERIFICATION_TOKEN: "verification",
      FEISHU_WEBHOOK_HOST: "127.0.0.1",
      FEISHU_WEBHOOK_PORT: "18999",
      WHATSAPP_ACCESS_TOKEN: "test",
      WHATSAPP_PHONE_NUMBER_ID: "12345",
      WHATSAPP_VERIFY_TOKEN: "verify",
      WHATSAPP_APP_SECRET: "app",
      WHATSAPP_WEBHOOK_HOST: "127.0.0.1",
      WHATSAPP_WEBHOOK_PORT: "18999",
    },
    {
      feishu() {
        throw new Error("construction failed")
      },
      whatsapp: () => adapter("whatsapp"),
    },
  )
  expect(registered).toEqual(["whatsapp"])
  expect(result.names).toEqual(registered)
  expect(result.diagnostics).toEqual([
    { channel: "feishu", code: "invalid_configuration", message: "Invalid feishu adapter configuration." },
  ])
})
