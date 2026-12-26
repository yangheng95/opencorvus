import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createHmac, generateKeyPairSync } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ChannelAdapter, IncomingMessage, MessageHandler } from "../src/adapter"
import { callbackSignature, encryptCallbackEnvelope } from "../src/adapters/callback-crypto"
import { DingTalkAdapter } from "../src/adapters/dingtalk"
import { FeishuAdapter } from "../src/adapters/feishu"
import { GoogleChatAdapter } from "../src/adapters/googlechat"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { base, setBoundedMapEntry, type Serve, type Server } from "../src/adapters/http"
import { LineAdapter } from "../src/adapters/line"
import { MatrixAdapter } from "../src/adapters/matrix"
import { MattermostAdapter } from "../src/adapters/mattermost"
import { MSTeamsAdapter } from "../src/adapters/msteams"
import { SignalAdapter } from "../src/adapters/signal"
import { WeComAdapter } from "../src/adapters/wecom"
import { WhatsappAdapter } from "../src/adapters/whatsapp"
import { registerAdapters } from "../src/registry"

const AES_KEY = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"

function stubServe() {
  let route: ((req: Request) => Response | Promise<Response>) | undefined
  const serve: Serve = (opts) => {
    route = opts.fetch
    return { hostname: "127.0.0.1", port: 19998, async stop() {} } as Server
  }
  return {
    serve,
    route() {
      if (!route) throw new Error("route not ready")
      return route
    },
  }
}

describe("round 24 channel-runtime adapter resilience", () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe("shared HTTP adapter helpers", () => {
    test("base strips multiple trailing slashes, isRecord distinguishes plain objects, and setBoundedMapEntry evicts LRU", () => {
      expect(base("https://example.test/api///")).toBe("https://example.test/api")
      expect(base("https://example.test")).toBe("https://example.test")

      expect(isRecord({ ok: true })).toBe(true)
      expect(isRecord(null)).toBe(false)
      expect(isRecord([])).toBe(false)
      expect(isRecord("text")).toBe(false)

      const map = new Map<string, number>()
      setBoundedMapEntry(map, "a", 1, 2)
      setBoundedMapEntry(map, "b", 2, 2)
      setBoundedMapEntry(map, "a", 10, 2)
      setBoundedMapEntry(map, "c", 3, 2)
      expect(Array.from(map.entries())).toEqual([
        ["a", 10],
        ["c", 3],
      ])
    })
  })

  describe("MatrixAdapter resilience", () => {
    test("continues syncLoop across handler failures in the same batch and subsequent sync polls", async () => {
      const cursors: Array<string | null> = []
      let syncCount = 0
      let resolveSecondPollDelivered!: () => void
      const secondPollDelivered = new Promise<void>((resolve) => {
        resolveSecondPollDelivered = resolve
      })

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes("/account/whoami")) {
          return Response.json({ user_id: "@bot:example.org" })
        }
        cursors.push(new URL(url).searchParams.get("since"))
        syncCount += 1
        if (syncCount === 1) {
          return Response.json({
            next_batch: "b2",
            rooms: {
              join: {
                "!room:example.org": {
                  timeline: {
                    events: [
                      {
                        event_id: "$e1",
                        type: "m.room.message",
                        sender: "@u1:example.org",
                        content: { msgtype: "m.text", body: "fail-me" },
                      },
                      {
                        event_id: "$e2",
                        type: "m.room.message",
                        sender: "@u1:example.org",
                        content: { msgtype: "m.text", body: "same-batch-ok" },
                      },
                    ],
                  },
                },
              },
            },
          })
        }
        if (syncCount === 2) {
          return Response.json({
            next_batch: "b3",
            rooms: {
              join: {
                "!room:example.org": {
                  timeline: {
                    events: [
                      {
                        event_id: "$e3",
                        type: "m.room.message",
                        sender: "@u2:example.org",
                        content: { msgtype: "m.text", body: "next-poll-ok" },
                      },
                    ],
                  },
                },
              },
            },
          })
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), {
            once: true,
          })
        })
      }) as unknown as typeof fetch

      const adapter = new MatrixAdapter({ homeserver: "https://matrix.example.org", token: "tok" })
      const delivered: string[] = []
      adapter.onMessage(async (msg) => {
        if (msg.text === "fail-me") throw new Error("transient matrix handler error")
        delivered.push(msg.text)
        if (msg.text === "next-poll-ok") resolveSecondPollDelivered()
      })

      await adapter.start()
      await secondPollDelivered
      await adapter.stop()

      expect(delivered).toEqual(["same-batch-ok", "next-poll-ok"])
      expect(cursors.slice(0, 2)).toEqual([null, null])
    })

    test("stop() during in-flight whoami aborts startup cleanly and allows a subsequent start() to sync", async () => {
      let whoamiCalls = 0
      let syncCalls = 0
      let releaseWhoami!: () => void
      const whoamiGate = new Promise<void>((resolve) => {
        releaseWhoami = resolve
      })
      let whoamiStarted!: () => void
      const whoamiStartedPromise = new Promise<void>((resolve) => {
        whoamiStarted = resolve
      })
      let resolveDelivered!: () => void
      const deliveredPromise = new Promise<void>((resolve) => {
        resolveDelivered = resolve
      })

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes("/account/whoami")) {
          whoamiCalls += 1
          if (whoamiCalls === 1) {
            whoamiStarted()
            await whoamiGate
          }
          return Response.json({ user_id: "@bot:example.org" })
        }
        syncCalls += 1
        if (syncCalls === 1) {
          return Response.json({
            next_batch: "b2",
            rooms: {
              join: {
                "!room:example.org": {
                  timeline: {
                    events: [
                      {
                        event_id: "$restart-1",
                        type: "m.room.message",
                        sender: "@u1:example.org",
                        content: { msgtype: "m.text", body: "after-restart" },
                      },
                    ],
                  },
                },
              },
            },
          })
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), {
            once: true,
          })
        })
      }) as unknown as typeof fetch

      const adapter = new MatrixAdapter({ homeserver: "https://matrix.example.org", token: "tok" })
      const delivered: string[] = []
      adapter.onMessage(async (msg) => {
        delivered.push(msg.text)
        resolveDelivered()
      })
      const starting = adapter.start()
      await whoamiStartedPromise
      const stopping = adapter.stop()
      releaseWhoami()
      await Promise.all([starting, stopping])

      expect(whoamiCalls).toBe(1)
      expect(syncCalls).toBe(0)

      await adapter.start()
      await deliveredPromise
      await adapter.stop()
      expect(whoamiCalls).toBe(2)
      expect(delivered).toEqual(["after-restart"])
    })
  })

  describe("SignalAdapter resilience", () => {
    test("rejects a malformed initial response and dispatches after a clean retry", async () => {
      let pollCount = 0
      let resolveThirdDelivered!: () => void
      const thirdDelivered = new Promise<void>((resolve) => {
        resolveThirdDelivered = resolve
      })

      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        pollCount += 1
        if (pollCount === 1) {
          return Response.json({ unexpected: "object" })
        }
        if (pollCount === 2) {
          return Response.json([
            { envelope: { source: "+15550002", timestamp: 100, dataMessage: { message: "boom" } } },
            { envelope: { source: "+15550002", timestamp: 101, dataMessage: { message: "recovered-same-batch" } } },
          ])
        }
        if (pollCount === 3) {
          return Response.json([
            { envelope: { source: "+15550003", timestamp: 102, dataMessage: { message: "recovered-next-poll" } } },
          ])
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), {
            once: true,
          })
        })
      }) as unknown as typeof fetch

      const adapter = new SignalAdapter({ service: "http://127.0.0.1:8080", account: "+15550001" })
      const delivered: string[] = []
      adapter.onMessage(async (msg) => {
        if (msg.text === "boom") throw new Error("transient signal handler error")
        delivered.push(msg.text)
        if (msg.text === "recovered-next-poll") resolveThirdDelivered()
      })

      await expect(adapter.start()).rejects.toThrow("expected an array of envelopes")
      await adapter.start()
      await thirdDelivered
      await adapter.stop()

      expect(delivered).toEqual(["recovered-same-batch", "recovered-next-poll"])
    })
  })

  describe("WeComAdapter hardening", () => {
    test("validates agentId as a positive integer and preserves multi-line XML Content", async () => {
      expect(
        () =>
          new WeComAdapter({
            corpId: "corp",
            secret: "sec",
            agentId: "not-a-number",
            token: "tok",
            encodingAesKey: AES_KEY,
          }),
      ).toThrow("WeCom agentId must be a positive integer")

      const s = stubServe()
      const adapter = new WeComAdapter({
        corpId: "corp",
        secret: "sec",
        agentId: "1000007",
        token: "tok",
        encodingAesKey: AES_KEY,
        serve: s.serve,
      })
      const seen: IncomingMessage[] = []
      adapter.onMessage(async (msg) => {
        seen.push(msg)
      })
      await adapter.start()

      const innerXml = `<xml>
  <FromUserName><![CDATA[user_ml]]></FromUserName>
  <MsgType><![CDATA[text]]></MsgType>
  <Content><![CDATA[line one
line two]]></Content>
  <MsgId>msg_ml_1</MsgId>
</xml>`
      const encrypted = encryptCallbackEnvelope({
        encodingAesKey: AES_KEY,
        receiveId: "corp",
        message: innerXml,
        random: Buffer.alloc(16, 0x11),
      })
      const sig = callbackSignature("tok", "1710000000", "n1", encrypted)
      const res = await s.route()(
        new Request(`http://127.0.0.1:19998/wecom?timestamp=1710000000&nonce=n1&msg_signature=${sig}`, {
          method: "POST",
          body: `<xml><Encrypt><![CDATA[${encrypted}]]></Encrypt></xml>`,
        }),
      )

      expect(res.status).toBe(200)
      expect(seen).toHaveLength(1)
      expect(seen[0]?.text).toBe("line one\nline two")
    })
  })

  describe("FeishuAdapter API error contracts and mention cleanup", () => {
    test("surfaces HTTP 200 non-zero code errors on reply, token, and create endpoints", async () => {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes("tenant_access_token")) {
          return Response.json({ code: 0, tenant_access_token: "tok_ok", expire: 7200 })
        }
        return Response.json({ code: 230001, msg: "invalid message_id" })
      }) as unknown as typeof fetch

      const adapter = new FeishuAdapter({ verificationToken: "verify", appId: "cli_1", appSecret: "sec_1" })
      await expect(adapter.sendMessage("oc_1", "om_bad", "hi")).rejects.toThrow(
        "Feishu reply failed: 230001 invalid message_id",
      )
      await expect(adapter.startThread("oc_1", "hi")).rejects.toThrow(
        "Feishu create message failed: 230001 invalid message_id",
      )

      globalThis.fetch = (async () =>
        Response.json({ code: 99991663, msg: "app secret invalid" })) as unknown as typeof fetch
      const badTokenAdapter = new FeishuAdapter({ verificationToken: "verify", appId: "cli_1", appSecret: "bad" })
      await expect(badTokenAdapter.sendMessage("oc_1", "om_1", "hi")).rejects.toThrow(
        "Feishu tenant token failed: 99991663 app secret invalid",
      )
    })

    test("strips multiple leading mentions and rejects non-object JSON webhooks with HTTP 400", async () => {
      const s = stubServe()
      const adapter = new FeishuAdapter({ verificationToken: "verify", appId: "cli_1", appSecret: "sec_1", serve: s.serve })
      const seen: IncomingMessage[] = []
      adapter.onMessage(async (msg) => {
        seen.push(msg)
      })
      await adapter.start()

      const badRes = await s.route()(
        new Request("http://127.0.0.1:19998/feishu", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "[]",
        }),
      )
      expect(badRes.status).toBe(400)

      const goodRes = await s.route()(
        new Request("http://127.0.0.1:19998/feishu", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            header: { token: "verify", event_type: "im.message.receive_v1" },
            event: {
              sender: { sender_type: "user", sender_id: { open_id: "ou_1" } },
              message: {
                chat_id: "oc_1",
                message_id: "om_1",
                message_type: "text",
                content: JSON.stringify({ text: '@_user_1 @_user_2 <at user_id="u">bot</at> ship release' }),
              },
            },
          }),
        }),
      )
      expect(goodRes.status).toBe(200)
      expect(seen[0]?.text).toBe("ship release")
    })
  })

  describe("MSTeamsAdapter and GoogleChatAdapter URL & host-neutrality hardening", () => {
    test("MSTeamsAdapter normalizes trailing-slash serviceUrl without producing double slashes", async () => {
      const calls: string[] = []
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        calls.push(url)
        if (url.includes("oauth2/v2.0/token")) return Response.json({ access_token: "ms_tok", expires_in: 3600 })
        return Response.json({ id: "act_1" })
      }) as unknown as typeof fetch

      const adapter = new MSTeamsAdapter({ appId: "app_1", appSecret: "sec_1" })
      ;(adapter as unknown as { session: Map<string, { serviceUrl: string; conversationId: string }> }).session.set(
        "conv-1",
        {
          serviceUrl: "https://smba.trafficmanager.net/amer/",
          conversationId: "conv-1",
        },
      )

      await adapter.sendMessage("conv-1", "m-1", "hello")
      expect(calls.at(-1)).toBe("https://smba.trafficmanager.net/amer/v3/conversations/conv-1/activities")
    })

    test("GoogleChatAdapter reads serviceAccount from file via node:fs/promises and rejects unsafe space names", async () => {
      const tempDir = await mkdtemp(path.join(os.tmpdir(), "opencorvus-round24-gchat-"))
      try {
        const key = generateKeyPairSync("rsa", { modulusLength: 1024 })
          .privateKey.export({ type: "pkcs1", format: "pem" })
          .toString()
        const keyFile = path.join(tempDir, "service-account.json")
        await writeFile(
          keyFile,
          JSON.stringify({
            client_email: "bot@example.iam.gserviceaccount.com",
            private_key: key,
          }),
          "utf8",
        )

        const calls: string[] = []
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = String(input)
          calls.push(url)
          if (url.includes("oauth2.googleapis.com/token")) {
            return Response.json({ access_token: "g_tok", expires_in: 3600 })
          }
          return Response.json({ name: "spaces/AAA/messages/m1" })
        }) as unknown as typeof fetch

        const adapter = new GoogleChatAdapter({
          serviceAccount: keyFile,
          authAudience: "https://public.opencorvus.dev/googlechat",
        })

        await expect(adapter.sendMessage("spaces/AAA/../BBB", "", "bad")).rejects.toThrow(
          "Invalid Google Chat space name: spaces/AAA/../BBB",
        )
        await adapter.sendMessage("spaces/AAA", "", "good")
        expect(calls.at(-1)).toBe("https://chat.googleapis.com/v1/spaces/AAA/messages")
      } finally {
        await rm(tempDir, { recursive: true, force: true })
      }
    })
  })

  describe("Webhook JSON shape guards and batch error isolation", () => {
    test("WhatsApp and LINE reject non-object signed JSON with HTTP 400 and isolate per-item handler failures", async () => {
      const waStub = stubServe()
      const waSecret = "wa_sec"
      const wa = new WhatsappAdapter({
        token: "wa_tok",
        numberId: "num_1",
        appSecret: waSecret,
        verifyToken: "verify_1",
        serve: waStub.serve,
      })
      const waDelivered: string[] = []
      wa.onMessage(async (msg) => {
        if (msg.text === "fail-1") throw new Error("wa failure")
        waDelivered.push(msg.text)
      })
      await wa.start()

      const signWa = (raw: string) =>
        new Request("http://127.0.0.1:19998/whatsapp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${createHmac("sha256", waSecret).update(raw).digest("hex")}`,
          },
          body: raw,
        })

      expect((await waStub.route()(signWa("null"))).status).toBe(400)
      const waBatchRes = await waStub.route()(
        signWa(
          JSON.stringify({
            entry: [
              {
                changes: [
                  {
                    value: {
                      messages: [
                        { id: "m1", from: "15551", type: "text", text: { body: "fail-1" } },
                        { id: "m2", from: "15551", type: "text", text: { body: "ok-2" } },
                      ],
                    },
                  },
                ],
              },
            ],
          }),
        ),
      )
      expect(waBatchRes.status).toBe(503)
      expect(waDelivered).toEqual(["ok-2"])

      const lineStub = stubServe()
      const lineSecret = "line_sec"
      const line = new LineAdapter({ token: "line_tok", secret: lineSecret, serve: lineStub.serve })
      const lineDelivered: string[] = []
      line.onMessage(async (msg) => {
        if (msg.text === "fail-1") throw new Error("line failure")
        lineDelivered.push(msg.text)
      })
      await line.start()

      const signLine = (raw: string) =>
        new Request("http://127.0.0.1:19998/line", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-line-signature": createHmac("sha256", lineSecret).update(raw).digest("base64"),
          },
          body: raw,
        })

      expect((await lineStub.route()(signLine("null"))).status).toBe(400)
      const lineBatchRes = await lineStub.route()(
        signLine(
          JSON.stringify({
            events: [
              { type: "message", source: { userId: "u1" }, message: { id: "e1", type: "text", text: "fail-1" } },
              { type: "message", source: { userId: "u1" }, message: { id: "e2", type: "text", text: "ok-2" } },
            ],
          }),
        ),
      )
      expect(lineBatchRes.status).toBe(503)
      expect(lineDelivered).toEqual(["ok-2"])
    })

    test("Mattermost and DingTalk return HTTP 400 for non-object or non-string encrypted JSON bodies", async () => {
      const mmStub = stubServe()
      const mm = new MattermostAdapter({
        url: "https://mm.example.test",
        token: "tok",
        webhookToken: "hook",
        serve: mmStub.serve,
      })
      await mm.start()
      const mmRes = await mmStub.route()(
        new Request("http://127.0.0.1:19998/mattermost", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "123",
        }),
      )
      expect(mmRes.status).toBe(400)

      const dtStub = stubServe()
      const dt = new DingTalkAdapter({
        appKey: "key",
        callbackToken: "cb_tok",
        encodingAesKey: AES_KEY,
        serve: dtStub.serve,
      })
      await dt.start()
      const dtRes = await dtStub.route()(
        new Request("http://127.0.0.1:19998/dingtalk", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ encrypt: 42 }),
        }),
      )
      expect(dtRes.status).toBe(400)
    })
  })

  describe("registry parsePort bounds", () => {
    test("rejects whitespace-only, negative, fractional, and out-of-range webhook ports while accepting valid integers", () => {
      const makeRuntime = () => {
        const list: Array<{ platform: string; options: unknown }> = []
        return {
          list,
          register(adapter: ChannelAdapter) {
            list.push(adapter as unknown as { platform: string; options: unknown })
            return this
          },
        }
      }
      const makeFactory = () => ({
        feishu: (options: unknown) =>
          ({
            platform: "feishu",
            options,
            start: async () => {},
            stop: async () => {},
            sendMessage: async () => {},
            uploadImage: async () => {},
            onMessage: (_h: MessageHandler) => {},
          }) as unknown as ChannelAdapter,
      })

      for (const badPort of ["", "   ", "-1", "80.5", "65536", "abc"]) {
        expect(
          registerAdapters(
            makeRuntime(),
            { FEISHU_APP_ID: "cli_1", FEISHU_APP_SECRET: "sec_1", FEISHU_VERIFICATION_TOKEN: "verify", FEISHU_WEBHOOK_PORT: badPort },
            makeFactory(),
          ),
        ).toMatchObject({ diagnostics: [{ channel: "feishu", code: "invalid_webhook_port" }] })
      }

      const zeroApp = makeRuntime()
      registerAdapters(
        zeroApp,
        { FEISHU_APP_ID: "cli_1", FEISHU_APP_SECRET: "sec_1", FEISHU_VERIFICATION_TOKEN: "verify", FEISHU_WEBHOOK_PORT: "0" },
        makeFactory(),
      )
      expect((zeroApp.list[0]?.options as { port?: number }).port).toBe(0)

      const validApp = makeRuntime()
      registerAdapters(
        validApp,
        { FEISHU_APP_ID: "cli_1", FEISHU_APP_SECRET: "sec_1", FEISHU_VERIFICATION_TOKEN: "verify", FEISHU_WEBHOOK_PORT: " 16666 " },
        makeFactory(),
      )
      expect((validApp.list[0]?.options as { port?: number }).port).toBe(16666)
    })
  })
})
