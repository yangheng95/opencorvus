import { afterEach, expect, test } from "bun:test"
import { DeliveryRejectedError, type IncomingMessage } from "../src/adapter"
import { callbackSignature, encryptCallbackEnvelope } from "../src/adapters/callback-crypto"
import { DingTalkAdapter } from "../src/adapters/dingtalk"
import { DiscordAdapter } from "../src/adapters/discord"
import { FeishuAdapter } from "../src/adapters/feishu"
import type { Serve } from "../src/adapters/http"
import { LineAdapter } from "../src/adapters/line"
import { MattermostAdapter } from "../src/adapters/mattermost"
import { MSTeamsAdapter } from "../src/adapters/msteams"
import { PollFailure, PollRetry } from "../src/adapters/poll-retry"
import { SignalAdapter } from "../src/adapters/signal"
import { SlackAdapter } from "../src/adapters/slack"
import { TelegramAdapter } from "../src/adapters/telegram"
import { WeComAdapter } from "../src/adapters/wecom"
import { WhatsappAdapter } from "../src/adapters/whatsapp"

const original = globalThis.fetch
afterEach(() => {
  globalThis.fetch = original
})

function respond(reply: (url: string) => Response) {
  globalThis.fetch = (async (input: RequestInfo | URL) => reply(String(input))) as typeof fetch
}

const wecom = { corpId: "corp", agentId: "42", secret: "test", token: "token", encodingAesKey: "A".repeat(43) }
const mattermost = () => new MattermostAdapter({ url: "http://127.0.0.1:8080", token: "test", webhookToken: "test" })

test("LINE and Mattermost distinguish uncertain outcomes from refusal", async () => {
  for (const adapter of [new LineAdapter({ token: "line" }), mattermost()]) {
    for (const body of ["", "<html>", "null", "[]", "1"]) {
      respond(() => new Response(body))
      await expect(adapter.sendMessage("ch", "", "message")).rejects.toMatchObject({ name: "Error" })
    }
    respond(() => Response.json({ status_code: 403, message: "refused", details: [] }))
    await expect(adapter.sendMessage("ch", "", "message")).rejects.toBeInstanceOf(DeliveryRejectedError)
  }
})

test("DingTalk refusal takes precedence and WeCom accepts both representations of success", async () => {
  const ding = new DingTalkAdapter({
    appKey: "app",
    callbackToken: "token",
    encodingAesKey: wecom.encodingAesKey,
    defaultWebhook: "http://127.0.0.1",
  })
  for (const body of [{ ok: false }, { ok: false, errcode: 0 }]) {
    respond(() => Response.json(body))
    await expect(ding.sendMessage("ch", "", "message")).rejects.toBeInstanceOf(DeliveryRejectedError)
  }
  const adapter = new WeComAdapter(wecom)
  for (const errcode of [0, "0", 40001, "40001"]) {
    respond((url) =>
      Response.json(url.includes("gettoken") ? { errcode: "0", access_token: "test" } : { errcode, msgid: "m" }),
    )
    const result = adapter.sendMessage("ch", "", "message")
    if (Number(errcode) === 0) expect(await result).toEqual({ receipt: "m", providerID: "m" })
    else await expect(result).rejects.toBeInstanceOf(DeliveryRejectedError)
  }
})

test("receipts require the requested Mattermost channel and a WhatsApp message string", async () => {
  respond(() => Response.json({ id: "post" }))
  expect(await mattermost().sendMessage("ch", "", "message")).toEqual({ receipt: "post", providerID: "post" })
  respond(() => Response.json({ id: "post", channel_id: "other" }))
  await expect(mattermost().sendMessage("ch", "", "message")).rejects.toThrow("Mattermost post channel mismatch")
  const wa = new WhatsappAdapter({ token: "test", numberId: "1", appSecret: "test", verifyToken: "test" })
  for (const id of [0, 42, "  ", {}, true]) {
    respond(() => Response.json({ messages: [{ id }] }))
    await expect(wa.sendMessage("ch", "", "message")).rejects.toThrow("omitted message identity")
  }
})

function webhook() {
  let origin: string
  const serve: Serve = ({ fetch }) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch })
    origin = server.url.origin
    return server
  }
  return {
    serve,
    post: (path: string, body: string, headers?: Record<string, string>) =>
      original(origin + path, { method: "POST", body, headers }),
  }
}

test("WeCom reads direct fields and joins text, character references and CDATA", async () => {
  const hook = webhook()
  const adapter = new WeComAdapter({ ...wecom, serve: hook.serve, path: "/wecom" })
  const messages: IncomingMessage[] = []
  adapter.onMessage(async (message) => {
    messages.push(message)
  })
  await adapter.start()
  const send = (xml: string) => {
    const cipher = encryptCallbackEnvelope({
      encodingAesKey: wecom.encodingAesKey,
      receiveId: wecom.corpId,
      message: xml,
    })
    const signature = callbackSignature(wecom.token, "123", "abc", cipher)
    return hook.post(
      "/wecom?timestamp=123&nonce=abc&msg_signature=" + signature,
      "<xml><!--<Encrypt>bad</Encrypt>--><Encrypt><![CDATA[" + cipher + "]]></Encrypt></xml>",
    )
  }
  try {
    const prefix =
      "<xml><!--<FromUserName>spoof</FromUserName>--><Extra><![CDATA[<MsgId>fake</MsgId><Content>fake</Content>]]></Extra>" +
      "<MsgType>text</MsgType><FromUserName>real</FromUserName><MsgId>123</MsgId>"
    expect(
      (await send(prefix + "<Content>A&amp;<![CDATA[B]]><!--comment--><![CDATA[C]]>&#x21;</Content></xml>")).status,
    ).toBe(200)
    expect(messages).toMatchObject([{ channel: "real", id: "123", text: "A&BC!" }])
    for (const bad of ["<Content><item/></Content></xml>", "<Content>text</MsgId></xml>", "<Content>text</Content>"]) {
      expect((await send(prefix + bad)).status).toBe(400)
    }
  } finally {
    await adapter.stop()
  }
})

test("Slack delivers out-of-order channels and preserves the exact request identity on retry", async () => {
  const adapter = new SlackAdapter({ token: "test", appToken: "test" })
  type Event = { message: { ts: string; user: string; channel: string; text: string } }
  let emit!: (event: Event) => Promise<void>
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
  const ids: Array<string | undefined> = []
  adapter.onMessage(async (message) => {
    ids.push(message.requestID)
  })
  await adapter.start()
  try {
    const later = "1700000001.000002"
    const earlier = "1700000000.000001"
    for (const [channel, ts] of [["a", later], ["b", earlier], ["b", earlier], ["a", earlier]] as const)
      await emit({ message: { ts, user: "u", channel, text: "hello" } })
    expect(ids).toEqual(["a:" + later, "b:" + earlier, "b:" + earlier, "a:" + earlier])
  } finally {
    await adapter.stop()
  }
})

test("Feishu validates embedded JSON text and Teams admits trimmed activity text", async () => {
  const hook = webhook()
  const feishu = new FeishuAdapter({
    appId: "app",
    appSecret: "test",
    verificationToken: "v",
    path: "/f",
    serve: hook.serve,
  })
  const teams = new MSTeamsAdapter({ appId: "app", appSecret: "test", path: "/t", serve: hook.serve })
  Object.assign(teams, { activityAuth: { verify: async () => true } })
  const messages: string[] = []
  for (const adapter of [feishu, teams])
    adapter.onMessage(async (message) => {
      messages.push(message.text)
    })
  await feishu.start()
  try {
    const send = (text: unknown) =>
      hook.post(
        "/f",
        JSON.stringify({
          header: { token: "v", event_type: "im.message.receive_v1" },
          event: {
            message: { chat_id: "c", message_id: "m", message_type: "text", content: JSON.stringify({ text }) },
          },
        }),
        { "Content-Type": "application/json" },
      )
    expect((await send(7)).status).toBe(400)
    expect((await send(" feishu ")).status).toBe(200)
  } finally {
    await feishu.stop()
  }
  await teams.start()
  try {
    for (const text of [7, "  ", " teams "]) {
      const response = await hook.post(
        "/t",
        JSON.stringify({
          type: "message",
          text,
          id: "m",
          from: { id: "u" },
          conversation: { id: "c" },
          serviceUrl: "https://example.com",
        }),
      )
      expect(await response.json()).toEqual({ ok: true })
    }
    expect(messages).toEqual(["feishu", "teams"])
  } finally {
    await teams.stop()
  }
})

test("text and image replies validate the canonical target before provider lookup", async () => {
  const telegram = new TelegramAdapter({ token: "test" })
  const discord = new DiscordAdapter({ token: "test" })
  for (const adapter of [telegram, discord]) {
    for (const invalid of ["0", "01", "-1", " 1", "1 ", "1.0", "bad", "18446744073709551616"]) {
      await expect(adapter.prepareSend("1", invalid, "text")).rejects.toThrow(TypeError)
      await expect(adapter.uploadImage("1", invalid, Buffer.from("image"), "image.png")).rejects.toThrow(TypeError)
    }
  }
  const payloads: unknown[] = []
  const channel = {
    isTextBased: () => true,
    send: async (payload: unknown) => {
      payloads.push(payload)
      return { id: "8" }
    },
  }
  Object.assign(discord, { client: { channels: { fetch: async () => channel } } })
  await discord.sendMessage("1", "123456789012345678", "text")
  expect(payloads[0]).toMatchObject({ reply: { messageReference: "123456789012345678", failIfNotExists: true } })
})

test("Signal skips malformed envelopes and dispatches siblings in order", async () => {
  const adapter = new SignalAdapter({ service: "http://127.0.0.1", account: "+100" })
  const controller = new AbortController()
  const delivered: string[] = []
  adapter.onMessage(async (message) => {
    delivered.push(message.text)
    if (delivered.length === 2) controller.abort()
  })
  const good = (timestamp: number) => ({ source: "+123", timestamp, dataMessage: { message: String(timestamp) } })
  respond(() => Response.json([good(1), null, 3, {}, { envelope: [] }, { envelope: good(2) }]))
  try {
    await adapter.start(controller.signal)
    expect(delivered).toEqual(["1", "2"])
  } finally {
    await adapter.stop()
  }
})

test("poll retry respects seconds and HTTP dates and bounds excessive 429 delays", async () => {
  const delays: number[] = []
  const retry = new PollRetry(
    new AbortController().signal,
    () => 0,
    async (ms) => {
      delays.push(ms)
    },
  )
  const date = new Date(Date.now() + 120_000).toUTCString()
  const start = Date.now()
  for (const hint of ["120", date, "999999999999"]) {
    await retry.wait(new PollFailure(new Response(null, { status: 429, headers: { "retry-after": hint } })))
  }
  expect(delays[0]).toBe(120_000)
  expect(delays[1]).toBeGreaterThanOrEqual(Date.parse(date) - Date.now())
  expect(delays[1]).toBeLessThanOrEqual(Date.parse(date) - start)
  expect(delays[2]).toBe(86_400_000)
})
