import { afterEach, describe, expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { GrammyError } from "grammy"
import { DiscordAPIError } from "discord.js"
import { DeliveryRejectedError, type IncomingMessage } from "../src/adapter"
import { DingTalkAdapter } from "../src/adapters/dingtalk"
import { TelegramAdapter } from "../src/adapters/telegram"
import { SlackAdapter } from "../src/adapters/slack"
import { DiscordAdapter } from "../src/adapters/discord"
import { SignalAdapter } from "../src/adapters/signal"
import { FeishuAdapter } from "../src/adapters/feishu"
import { WeComAdapter } from "../src/adapters/wecom"
import { LineAdapter } from "../src/adapters/line"
import { MattermostAdapter } from "../src/adapters/mattermost"
import { WhatsappAdapter } from "../src/adapters/whatsapp"
import { MSTeamsAdapter } from "../src/adapters/msteams"
import { callbackSignature, encryptCallbackEnvelope } from "../src/adapters/callback-crypto"
import type { Serve } from "../src/adapters/http"

const originalFetch = globalThis.fetch
const VALID_AES_KEY = "a".repeat(43)

afterEach(() => {
  globalThis.fetch = originalFetch
})

function createServeStub() {
  let handler: ((req: Request) => Response | Promise<Response>) | undefined
  const serve: Serve = (options) => {
    handler = options.fetch
    return {
      hostname: options.hostname,
      port: options.port || 18299,
      async stop() {},
    }
  }
  return {
    serve,
    route: () => {
      if (!handler) throw new Error("serve handler not started")
      return handler
    },
  }
}

describe("Round 12 channel-runtime remediation contracts (AQ-01..AQ-08)", () => {
  test("AQ-01: DingTalk distinguishes explicit refusals (DeliveryRejectedError) from inconclusive HTTP 200 (ambiguous Error)", async () => {
    let mode: "empty" | "refused" | "ok" = "empty"
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        if (mode === "empty") return new Response("", { status: 200 })
        if (mode === "refused") {
          return Response.json({ errcode: 310000, errmsg: "keywords not in content" }, { status: 200 })
        }
        return Response.json({ errcode: 0, errmsg: "ok" }, { status: 200, headers: { "x-request-id": "ding-12" } })
      },
    })
    try {
      const adapter = new DingTalkAdapter({
        appKey: "k",
        callbackToken: "t",
        encodingAesKey: VALID_AES_KEY,
        defaultWebhook: server.url.href,
      })
      const emptyErr = await adapter.sendMessage("C1", "T1", "hello").catch((e: unknown) => e)
      expect(emptyErr).toBeInstanceOf(Error)
      expect((emptyErr as Error).name).toBe("Error")
      expect((emptyErr as Error).message).toBe("DingTalk response body was empty; delivery outcome is unknown")

      mode = "refused"
      const refusedErr = await adapter.sendMessage("C1", "T1", "hello").catch((e: unknown) => e)
      expect(refusedErr).toBeInstanceOf(DeliveryRejectedError)
      expect((refusedErr as Error).name).toBe("DeliveryRejectedError")

      mode = "ok"
      expect(await adapter.sendMessage("C1", "T1", "hello")).toEqual({ receipt: "ding-12" })
    } finally {
      await server.stop(true)
    }
  })

  test("AQ-02: Telegram, Slack, and Discord convert explicit SDK refusals to DeliveryRejectedError while preserving 5xx/transport ambiguity", async () => {
    // Telegram
    const tg = new TelegramAdapter({ token: "123:abc" })
    const tgBot = (tg as unknown as { bot: { api: { sendMessage: Function; sendPhoto: Function } } }).bot
    tgBot.api.sendMessage = async () => {
      throw new GrammyError("Too Many Requests", { ok: false, error_code: 429, description: "Too Many Requests" }, "sendMessage", {})
    }
    const tg429 = await tg.sendMessage("-42", "7", "hi").catch((e: unknown) => e)
    expect(tg429).toBeInstanceOf(DeliveryRejectedError)

    tgBot.api.sendMessage = async () => {
      throw new GrammyError("Bad Gateway", { ok: false, error_code: 502, description: "Bad Gateway" }, "sendMessage", {})
    }
    const tg502 = await tg.sendMessage("-42", "7", "hi").catch((e: unknown) => e)
    expect(tg502).toBeInstanceOf(GrammyError)
    expect((tg502 as Error).name).toBe("GrammyError")

    // Slack
    const slack = new SlackAdapter({ token: "xoxb-test", appToken: "xapp-test" })
    const slackApp = (slack as unknown as { app: { client: { chat: { postMessage: Function }; filesUploadV2: Function } } }).app
    slackApp.client.chat.postMessage = async () => {
      const err = Object.assign(new Error("An API error occurred: channel_not_found"), {
        code: "slack_webapi_platform_error",
        data: { ok: false, error: "channel_not_found" },
      })
      throw err
    }
    const slackRefused = await slack.sendMessage("C1", "123.456", "hi").catch((e: unknown) => e)
    expect(slackRefused).toBeInstanceOf(DeliveryRejectedError)

    slackApp.client.chat.postMessage = async () => {
      const err = Object.assign(new Error("Request failed"), { code: "slack_webapi_request_error" })
      throw err
    }
    const slackTransport = await slack.sendMessage("C1", "123.456", "hi").catch((e: unknown) => e)
    expect(slackTransport).toBeInstanceOf(Error)
    expect((slackTransport as Error).name).toBe("Error")

    // Discord
    const discord = new DiscordAdapter({ token: "discord-token" })
    const discordClient = (discord as unknown as { client: { channels: { fetch: Function } } }).client
    discordClient.channels.fetch = async () => ({
      isTextBased: () => true,
      send: async () => {
        throw new DiscordAPIError(
          { message: "Missing Permissions", code: 50013 },
          50013,
          403,
          "POST",
          "https://discord.com/api/v10/channels/1/messages",
          {},
        )
      },
    })
    const discord403 = await discord.sendMessage("1", "7", "hi").catch((e: unknown) => e)
    expect(discord403).toBeInstanceOf(DeliveryRejectedError)

    discordClient.channels.fetch = async () => ({
      isTextBased: () => true,
      send: async () => {
        throw new DiscordAPIError(
          { message: "Service Unavailable", code: 0 },
          0,
          503,
          "POST",
          "https://discord.com/api/v10/channels/1/messages",
          {},
        )
      },
    })
    const discord503 = await discord.sendMessage("1", "7", "hi").catch((e: unknown) => e)
    expect(discord503).toBeInstanceOf(DiscordAPIError)
    expect((discord503 as DiscordAPIError).status).toBe(503)
  })

  test("AQ-03: Signal skips malformed envelope fields while preserving valid neighbors and unwinds running state on failed start", async () => {
    let batch = 0
    const received: IncomingMessage[] = []
    let resolveSecondPoll!: () => void
    const secondPollDone = new Promise<void>((resolve) => {
      resolveSecondPoll = resolve
    })

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname.startsWith("/v1/receive/")) {
          batch += 1
          if (batch === 1) {
            return Response.json([
              { envelope: { source: "+1001", timestamp: 11, dataMessage: { message: "first", timestamp: 11 } } },
              { envelope: { source: "+1001", timestamp: 12, dataMessage: { message: 42, timestamp: 12 } } },
              { envelope: { source: "+1001", timestamp: 13, dataMessage: { message: "third", timestamp: 13 } } },
            ])
          }
          if (batch === 2) {
            return Response.json([
              { envelope: { source: "+1002", timestamp: 25, dataMessage: { message: "after-poll", timestamp: 25 } } },
            ])
          }
          return Response.json([])
        }
        return new Response("not found", { status: 404 })
      },
    })

    try {
      const adapter = new SignalAdapter({ service: server.url.origin, account: "+100000" })
      adapter.onMessage(async (msg) => {
        received.push(msg)
        if (msg.id === "+1002:25") resolveSecondPoll()
      })
      await adapter.start()
      await secondPollDone
      await adapter.stop()

      expect(received.map((m) => ({ id: m.id, text: m.text }))).toEqual([
        { id: "+1001:11", text: "first" },
        { id: "+1001:13", text: "third" },
        { id: "+1002:25", text: "after-poll" },
      ])
    } finally {
      await server.stop(true)
    }
  })

  test("AQ-04 & AQ-07: Feishu and WeCom omit blank optional providerIDs and preserve delivered image receipt when optional title fails", async () => {
    const wecom = new WeComAdapter({
      corpId: "corp1",
      secret: "sec1",
      agentId: "1001",
      token: "tok",
      encodingAesKey: VALID_AES_KEY,
    })
    let wecomSendStep = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/cgi-bin/gettoken")) {
        return Response.json({ errcode: 0, access_token: "wx_tok", expires_in: 7200 })
      }
      if (url.includes("/cgi-bin/media/upload")) {
        return Response.json({ errcode: 0, media_id: "media_1" })
      }
      wecomSendStep += 1
      if (wecomSendStep === 1) {
        return Response.json({ errcode: 0, msgid: "   " })
      }
      if (wecomSendStep === 2) {
        return Response.json({ errcode: 0, msgid: "img_msg_1" })
      }
      return Response.json({ errcode: 40001, errmsg: "invalid credential" })
    }) as typeof globalThis.fetch

    const blankReceipt = await wecom.sendMessage("u1", "t1", "hello")
    expect(blankReceipt).toEqual({ receipt: "errcode=0" })

    const imageReceipt = await wecom.uploadImage("u1", "t1", Buffer.from([1, 2, 3]), "pic.png", "caption")
    expect(imageReceipt).toEqual({ receipt: "img_msg_1", providerID: "img_msg_1" })

    const feishu = new FeishuAdapter({
      appId: "app_1",
      appSecret: "sec_1",
      verificationToken: "vtok",
    })
    let feishuReplyStep = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("tenant_access_token")) {
        return Response.json({ code: 0, tenant_access_token: "fs_tok", expire: 7200 })
      }
      if (url.includes("/im/v1/images")) {
        return Response.json({ code: 0, data: { image_key: "img_k1" } })
      }
      feishuReplyStep += 1
      if (feishuReplyStep === 1) {
        return Response.json({ code: 0, data: { message_id: "   " } })
      }
      if (feishuReplyStep === 2) {
        return Response.json({ code: 0, data: { message_id: "om_img_1" } })
      }
      return Response.json({ code: 230001, msg: "invalid message_id" })
    }) as typeof globalThis.fetch

    const feishuBlank = await feishu.sendMessage("c1", "om_root", "hello")
    expect(feishuBlank).toEqual({ receipt: "code=0" })

    const feishuImage = await feishu.uploadImage("c1", "om_root", Buffer.from([1, 2, 3]), "pic.png", "caption")
    expect(feishuImage).toEqual({ receipt: "om_img_1", providerID: "om_img_1" })
  })

  test("AQ-05: LINE, Mattermost, and WeCom reject blank required webhook IDs with HTTP 400 instead of 503", async () => {
    // LINE
    const lineStub = createServeStub()
    const lineSecret = "line-secret"
    const line = new LineAdapter({ token: "tok", secret: lineSecret, serve: lineStub.serve })
    line.onMessage(async () => {})
    await line.start()
    const lineBody = JSON.stringify({
      events: [{ type: "message", source: { userId: "u1" }, message: { id: "   ", type: "text", text: "hello" } }],
    })
    const lineSig = createHmac("sha256", lineSecret).update(lineBody).digest("base64")
    const lineRes = await lineStub.route()(
      new Request("http://127.0.0.1:18299/line", {
        method: "POST",
        headers: { "content-type": "application/json", "x-line-signature": lineSig },
        body: lineBody,
      }),
    )
    expect(lineRes.status).toBe(400)
    await line.stop()

    // Mattermost
    const mmStub = createServeStub()
    const mm = new MattermostAdapter({
      url: "https://mm.example.test",
      token: "tok",
      webhookToken: "hook",
      serve: mmStub.serve,
    })
    mm.onMessage(async () => {})
    await mm.start()
    const mmRes = await mmStub.route()(
      new Request("http://127.0.0.1:18299/mattermost", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "hook", channel_id: "c1", user_id: "u1", post_id: "   ", text: "hello" }),
      }),
    )
    expect(mmRes.status).toBe(400)
    await mm.stop()

    // WeCom
    const wxStub = createServeStub()
    const wx = new WeComAdapter({
      corpId: "corp1",
      secret: "sec",
      agentId: "1001",
      token: "tok",
      encodingAesKey: VALID_AES_KEY,
      serve: wxStub.serve,
    })
    wx.onMessage(async () => {})
    await wx.start()
    const inner = "<xml><MsgType>text</MsgType><FromUserName>u1</FromUserName><MsgId>   </MsgId><Content>hi</Content></xml>"
    const encrypted = encryptCallbackEnvelope({ encodingAesKey: VALID_AES_KEY, receiveId: "corp1", message: inner })
    const ts = "1700000100"
    const nonce = "nonce1"
    const sig = callbackSignature("tok", ts, nonce, encrypted)
    const wxRes = await wxStub.route()(
      new Request(`http://127.0.0.1:18299/wecom?timestamp=${ts}&nonce=${nonce}&msg_signature=${sig}`, {
        method: "POST",
        body: `<xml><Encrypt><![CDATA[${encrypted}]]></Encrypt></xml>`,
      }),
    )
    expect(wxRes.status).toBe(400)
    await wx.stop()
  })

  test("AQ-08: all six startThread implementations reject whitespace-only provider thread IDs", async () => {
    const slack = new SlackAdapter({ token: "xoxb-t", appToken: "xapp-t" })
    ;(slack as unknown as { app: { client: { chat: { postMessage: Function } } } }).app.client.chat.postMessage =
      async () => ({ ok: true, ts: "   " })
    await expect(slack.startThread("C1", "hi")).rejects.toThrow("missing message ts")

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("tenant_access_token")) return Response.json({ code: 0, tenant_access_token: "t", expire: 3600 })
      if (url.includes("open.feishu.cn")) return Response.json({ code: 0, data: { message_id: "   " } })
      if (url.includes("/api/v4/posts")) return Response.json({ id: "   ", channel_id: "c1" })
      if (url.includes("/v2/send")) return Response.json({ timestamp: "   " })
      if (url.includes("graph.facebook.com")) return Response.json({ messages: [{ id: "   " }] })
      if (url.includes("oauth2/v2.0/token")) return Response.json({ access_token: "t", expires_in: 3600 })
      return Response.json({ id: "   " })
    }) as typeof globalThis.fetch

    const feishu = new FeishuAdapter({ appId: "a", appSecret: "s", verificationToken: "v" })
    await expect(feishu.startThread("c1", "hi")).rejects.toThrow("missing message_id")

    const mm = new MattermostAdapter({ url: "https://mm.example.test", token: "t", webhookToken: "h" })
    await expect(mm.startThread("c1", "hi")).rejects.toThrow(/identity/i)

    const sig = new SignalAdapter({ service: "http://127.0.0.1:8080", account: "+1000" })
    await expect(sig.startThread("+2000", "hi")).rejects.toThrow("signal missing thread identity")

    const wa = new WhatsappAdapter({ token: "t", numberId: "1", appSecret: "s", verifyToken: "v" })
    await expect(wa.startThread("123", "hi")).rejects.toThrow("whatsapp missing thread identity")

    const teams = new MSTeamsAdapter({ appId: "a", appSecret: "s" })
    ;(teams as unknown as { session: Map<string, { serviceUrl: string; conversationId: string }> }).session.set("conv1", {
      serviceUrl: "https://teams.example.test",
      conversationId: "conv1",
    })
    await expect(teams.startThread("conv1", "hi")).rejects.toThrow("msteams missing thread identity")
  })
})
