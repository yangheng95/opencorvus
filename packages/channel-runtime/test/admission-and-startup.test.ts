import { expect, test } from "bun:test"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { resolveChannel } from "@opencorvus-ai/channel-config"
import { Delivery } from "../src/delivery"
import { handleInbound } from "../src/inbound"
import { bootstrapChannelRuntime } from "../src/bootstrap"
import { SlackAdapter } from "../src/adapters/slack"
import { DiscordAdapter } from "../src/adapters/discord"
import { WeComAdapter } from "../src/adapters/wecom"

test.each([0, 240])("accepted processing retries acknowledge the same committed input at %i ms", async (delay) => {
  const message = { id: "evt", platform: "matrix", channel: "room", thread: "thread", text: "accepted", user: "alice" }
  const raw = Buffer.from(
    JSON.stringify({
      channel: message.channel,
      thread: message.thread,
      text: message.text,
      user_id: message.user,
      source: message.platform,
      allow_create: true,
      attachments: [],
      conversation_root: "thread",
    }),
  )
  const diagnostic = {
    platform: "matrix",
    requestID: message.id,
    owner: "current",
    acceptedID: "occurrence",
    body: {
      field: "input",
      encoding: "base64",
      data: raw.toString("base64"),
      byteOffset: 0,
      totalBytes: raw.length,
      nextByteOffset: null,
    },
  }
  const client = createOpenCorvusClient({
    baseUrl: "http://localhost:10001",
    directory: process.cwd(),
    fetch: Object.assign(
      async (inputRequest: RequestInfo | URL) => {
        const request = new Request(inputRequest)
        if (request.method === "GET") return Response.json(diagnostic)
        const input = (await request.json()) as { text: string }
        await Bun.sleep(delay)
        return Response.json(
          input.text === message.text
            ? { name: "ChannelIngressProcessingError", data: { code: "CHANNEL_INGRESS_PROCESSING", diagnostic } }
            : {
                name: "ChannelIngressPayloadConflictError",
                data: { code: "CHANNEL_INGRESS_PAYLOAD_CONFLICT", acceptedID: "occurrence" },
              },
          { status: 409 },
        )
      },
      { preconnect: fetch.preconnect },
    ),
  })
  const signal = AbortSignal.timeout(2000)
  const delivery = new Delivery(client, signal, () => {})
  const acknowledgements: string[] = []
  const send = (text: string) =>
    handleInbound(
      { client, signal, delivery, reconcile: async () => {} },
      { ...message, text },
      {
        platform: "matrix",
        durableIngress: true,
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
      },
      () => acknowledgements.push(text),
    )
  await send(message.text)
  await expect(send("changed")).rejects.toMatchObject({
    name: "ChannelIngressPayloadConflictError",
    data: { code: "CHANNEL_INGRESS_PAYLOAD_CONFLICT" },
  })
  expect(acknowledgements).toEqual(["accepted"])
})

test("mixed bootstrap retains exact WeCom configuration failure alongside a running registration", async () => {
  const env = {
    WECOM_AGENT_ID: "0",
    OPENCORVUS_PROJECT_DIR: process.cwd(),
    OPENCORVUS_CHANNEL_SERVER_URL: "http://127.0.0.1:9",
  }
  const detail = "WeCom agentId must be a positive integer"
  expect(resolveChannel("wecom", undefined, env)).toMatchObject({ status: "partial", diagnostic: { message: detail } })
  expect(
    () => new WeComAdapter({ agentId: "0", corpId: "corp", secret: "local", token: "token", encodingAesKey: "key" }),
  ).toThrow(detail)
  const { runtime } = await bootstrapChannelRuntime({ env })
  runtime.register({
    platform: "matrix",
    onMessage() {},
    async start() {},
    async stop() {},
    async sendMessage() {
      return { receipt: "accepted" }
    },
    media: {
      kind: "binary",
      async send() {
        return { receipt: "accepted" }
      },
    },
  })
  try {
    const receipt = await runtime.start()
    expect(receipt).toEqual({
      channels: ["matrix"],
      failedChannels: [{ channel: "wecom", code: "invalid_configuration", detail }],
    })
    expect(runtime.health).toMatchObject(receipt)
  } finally {
    await runtime.stop()
  }
})

test.each(["slack", "discord"])(
  "%s cancellation retires a stalled login before restart",
  async (platform) => {
    const entered = Promise.withResolvers<void>()
    const blocked = Promise.withResolvers<void>()
    const login = async () => {
      entered.resolve()
      await blocked.promise
      return { user_id: "bot" }
    }
    const retired: string[] = []
    const close = async () => {
      retired.push(platform)
    }
    const adapter =
      platform === "slack"
        ? new SlackAdapter({ token: "local", appToken: "local" })
        : new DiscordAdapter({ token: "local" })
    Object.assign(
      adapter,
      platform === "slack"
        ? { app: { client: { auth: { test: login } }, stop: close } }
        : { client: { login, destroy: close } },
    )
    const controller = new AbortController()
    const starting = adapter.start(controller.signal)
    await entered.promise
    controller.abort(new Error("generation retired"))
    await expect(starting).rejects.toThrow("generation retired")
    expect(retired).toEqual([platform])
    const started: string[] = []
    const connected = async () => {
      started.push(platform)
    }
    Object.assign(
      adapter,
      platform === "slack"
        ? {
            createApp: () => ({
              client: { auth: { test: async () => ({ user_id: "bot" }) } },
              message() {},
              start: connected,
              stop: close,
            }),
          }
        : { createClient: () => ({ login: connected, destroy: close }) },
    )
    await adapter.start(AbortSignal.timeout(500))
    blocked.resolve()
    expect(started).toEqual([platform])
    await adapter.stop()
  },
  3000,
)
