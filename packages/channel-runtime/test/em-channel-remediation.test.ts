import { describe, expect, test } from "bun:test"
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto"
import { downloadAudioBuffer } from "../src/adapters/audio-download"
import { SlackAdapter } from "../src/adapters/slack"
import { MattermostAdapter } from "../src/adapters/mattermost"
import { LineAdapter } from "../src/adapters/line"
import { MSTeamsAdapter } from "../src/adapters/msteams"
import { WhatsappAdapter } from "../src/adapters/whatsapp"
import { FeishuAdapter } from "../src/adapters/feishu"
import { DingTalkAdapter } from "../src/adapters/dingtalk"
import { SignalAdapter } from "../src/adapters/signal"
import type { IncomingMessage } from "../src/adapter"

function encryptDingTalk(aesKey: string, token: string, appKey: string, plaintext: string, timestamp: string, nonce: string) {
  const key = Buffer.from(aesKey + "=", "base64")
  const iv = key.subarray(0, 16)
  const msg = Buffer.from(plaintext, "utf8")
  const len = Buffer.alloc(4)
  len.writeUInt32BE(msg.length, 0)
  const raw = Buffer.concat([randomBytes(16), len, msg, Buffer.from(appKey, "utf8")])
  const pad = 32 - (raw.length % 32)
  const padded = Buffer.concat([raw, Buffer.alloc(pad, pad)])
  const cipher = createCipheriv("aes-256-cbc", key, iv)
  cipher.setAutoPadding(false)
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()]).toString("base64")
  const signature = createHash("sha1")
    .update([token, timestamp, nonce, encrypted].sort().join(""))
    .digest("hex")
  return { encrypted, signature }
}

describe("Slice EM channel-runtime positive remediation contracts", () => {
  test("EM-02: downloadAudioBuffer disables redirects and SlackAdapter validates files, Slack HTTPS host, and thread_ts", async () => {
    const seenRedirectModes: Array<RequestRedirect | undefined> = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenRedirectModes.push(init?.redirect)
      if (init?.redirect === "error") {
        throw new TypeError("redirect is not allowed")
      }
      return new Response(Buffer.from("ok"), { status: 200 })
    }) as unknown as typeof fetch
    try {
      await expect(
        downloadAudioBuffer({
          url: "https://files.slack.com/files-pri/T1-F1/voice.ogg",
          headers: { Authorization: "Bearer test-token" }, // secret-scan: ignore
        }),
      ).rejects.toThrow("redirect is not allowed")
      expect(seenRedirectModes).toEqual(["error"])
    } finally {
      globalThis.fetch = originalFetch
    }

    const adapter = new SlackAdapter({
      token: "xoxb-test-token", // secret-scan: ignore
      appToken: "xapp-test-token", // secret-scan: ignore
    })
    let registeredMessageHandler: ((args: { message: Record<string, unknown> }) => Promise<void>) | undefined
    const fakeApp = {
      client: { auth: { test: async () => ({ user_id: "U_BOT" }) } },
      message: (fn: (args: { message: Record<string, unknown> }) => Promise<void>) => {
        registeredMessageHandler = fn
      },
      start: async () => {},
      stop: async () => {},
    }
    ;(adapter as unknown as { app: typeof fakeApp }).app = fakeApp

    const admitted: IncomingMessage[] = []
    adapter.onMessage(async (msg) => {
      admitted.push(msg)
    })
    await adapter.start()
    try {
      await registeredMessageHandler!({
        message: {
          user: "U_USER",
          channel: "C_TEST",
          ts: "1700000000.000100",
          thread_ts: "not-a-slack-ts",
          text: "hello",
          files: "not-an-array",
        },
      })
      await registeredMessageHandler!({
        message: {
          user: "U_USER",
          channel: "C_TEST",
          ts: "1700000000.000200",
          thread_ts: "1700000000.000100",
          subtype: "file_share",
          text: "",
          files: [
            null,
            {
              mimetype: "audio/ogg",
              url_private: "https://evil.example.com/steal.ogg",
              name: "evil.ogg",
            },
            {
              mimetype: "audio/ogg",
              url_private: "https://files.slack.com/files-pri/T1-F2/good.ogg",
              name: "good.ogg",
              size: 16,
            },
          ],
        },
      })

      expect(admitted).toHaveLength(2)
      expect(admitted[0]?.thread).toBe("1700000000.000100")
      expect(admitted[1]?.thread).toBe("1700000000.000100")
      expect(admitted[1]?.audio?.filename).toBe("good.ogg")
    } finally {
      await adapter.stop()
    }
  })

  test("EM-05: MattermostAdapter parses uppercase Content-Type, rejects multipart Blob fields, and rejects null JSON identifiers", async () => {
    let routeFetch: ((req: Request) => Response | Promise<Response>) | undefined
    const adapter = new MattermostAdapter({
      url: "https://mm.example.com",
      token: "mm-bot-token",
      webhookToken: "mm-hook-token",
      path: "/mm",
      serve: (opts) => {
        routeFetch = opts.fetch
        return { hostname: "127.0.0.1", port: 0, async stop() {} }
      },
    })
    const admitted: IncomingMessage[] = []
    adapter.onMessage(async (msg) => {
      admitted.push(msg)
    })
    await adapter.start()
    try {
      const upperJsonRes = await routeFetch!(
        new Request("http://127.0.0.1/mm", {
          method: "POST",
          headers: { "Content-Type": "APPLICATION/JSON; charset=utf-8" },
          body: JSON.stringify({
            token: "mm-hook-token",
            channel_id: "ch-1",
            user_id: "u-1",
            post_id: "p-1",
            text: "uppercase content type works",
          }),
        }),
      )
      expect(upperJsonRes.status).toBe(200)
      expect(admitted).toHaveLength(1)
      expect(admitted[0]?.text).toBe("uppercase content type works")

      const nullIdRes = await routeFetch!(
        new Request("http://127.0.0.1/mm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: "mm-hook-token",
            channel_id: "ch-1",
            user_id: "u-1",
            post_id: null,
            text: "null post id",
          }),
        }),
      )
      expect(nullIdRes.status).toBe(400)

      const multipart = new FormData()
      multipart.set("token", "mm-hook-token")
      multipart.set("channel_id", "ch-1")
      multipart.set("user_id", "u-1")
      multipart.set("post_id", new Blob(["bad-blob"]), "blob.txt")
      multipart.set("text", "blob field")
      const blobFieldRes = await routeFetch!(
        new Request("http://127.0.0.1/mm", {
          method: "POST",
          body: multipart,
        }),
      )
      expect(blobFieldRes.status).toBe(400)
    } finally {
      await adapter.stop()
    }
  })

  test("EM-06: LineAdapter rejects explicit whitespace-only secret in constructor while preserving valid trimmed secret signing", async () => {
    expect(() => new LineAdapter({ token: "line-token", secret: "   " })).toThrow("LINE channel secret")

    let routeFetch: ((req: Request) => Response | Promise<Response>) | undefined
    const adapter = new LineAdapter({
      token: "line-token",
      secret: "  line-secret  ",
      path: "/line",
      serve: (opts) => {
        routeFetch = opts.fetch
        return { hostname: "127.0.0.1", port: 0, async stop() {} }
      },
    })
    const admitted: IncomingMessage[] = []
    adapter.onMessage(async (msg) => {
      admitted.push(msg)
    })
    await adapter.start()
    try {
      const raw = JSON.stringify({
        events: [
          {
            type: "message",
            replyToken: "reply-1",
            source: { type: "user", userId: "U_LINE_1" },
            message: { id: "M_LINE_1", type: "text", text: "trimmed secret" },
          },
        ],
      })
      const sig = createHmac("sha256", "line-secret").update(raw).digest("base64")
      const res = await routeFetch!(
        new Request("http://127.0.0.1/line", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-line-signature": sig },
          body: raw,
        }),
      )
      expect(res.status).toBe(200)
      expect(admitted.map((m) => m.text)).toEqual(["trimmed secret"])
    } finally {
      await adapter.stop()
    }
  })

  test("EM-12: MSTeamsAdapter validates constructor credentials, verifies auth before JSON parsing, and rejects blank IDs", async () => {
    expect(() => new MSTeamsAdapter({ appId: "   ", appSecret: "sec" })).toThrow("appId")
    expect(() => new MSTeamsAdapter({ appId: "app", appSecret: "   " })).toThrow("appSecret")

    let routeFetch: ((req: Request) => Response | Promise<Response>) | undefined
    const adapter = new MSTeamsAdapter({
      appId: "app-id",
      appSecret: "app-secret",
      path: "/teams",
      serve: (opts) => {
        routeFetch = opts.fetch
        return { hostname: "127.0.0.1", port: 0, async stop() {} }
      },
    })
    let allowAuth = false
    ;(adapter as unknown as { activityAuth: { verify: () => Promise<boolean> } }).activityAuth = {
      verify: async () => allowAuth,
    }
    const admitted: IncomingMessage[] = []
    adapter.onMessage(async (msg) => {
      admitted.push(msg)
    })
    await adapter.start()
    try {
      const unauthBadJson = await routeFetch!(
        new Request("http://127.0.0.1/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{not-json",
        }),
      )
      expect(unauthBadJson.status).toBe(401)

      allowAuth = true
      const blankIdRes = await routeFetch!(
        new Request("http://127.0.0.1/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message",
            id: "   ",
            conversation: { id: "conv-1" },
            from: { id: "user-1" },
            serviceUrl: "https://smba.trafficmanager.net/teams",
            text: "blank id",
          }),
        }),
      )
      expect(blankIdRes.status).toBe(400)

      const validRes = await routeFetch!(
        new Request("http://127.0.0.1/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message",
            id: "act-1",
            conversation: { id: "conv-1" },
            from: { id: "user-1" },
            serviceUrl: "https://smba.trafficmanager.net/teams",
            text: "hello teams",
          }),
        }),
      )
      expect(validRes.status).toBe(200)
      expect(admitted.map((m) => m.id)).toEqual(["act-1"])
    } finally {
      await adapter.stop()
    }
  })

  test("EM-13: WhatsappAdapter validates graphVersion, trims IDs, and enforces subscribe verify_token without hub.challenge", async () => {
    expect(
      () =>
        new WhatsappAdapter({
          token: "wa-token",
          numberId: "12345",
          appSecret: "wa-secret",
          verifyToken: "wa-verify",
          graphVersion: "v20.0/../../evil",
        }),
    ).toThrow("graphVersion")

    let routeFetch: ((req: Request) => Response | Promise<Response>) | undefined
    const adapter = new WhatsappAdapter({
      token: "wa-token",
      numberId: "12345",
      appSecret: "wa-secret",
      verifyToken: "wa-verify",
      graphVersion: "v21.0",
      path: "/wa",
      serve: (opts) => {
        routeFetch = opts.fetch
        return { hostname: "127.0.0.1", port: 0, async stop() {} }
      },
    })
    const admitted: IncomingMessage[] = []
    adapter.onMessage(async (msg) => {
      admitted.push(msg)
    })
    await adapter.start()
    try {
      const badTokenNoChallenge = await routeFetch!(
        new Request("http://127.0.0.1/wa?hub.mode=subscribe&hub.verify_token=wrong"),
      )
      expect(badTokenNoChallenge.status).toBe(401)

      const goodTokenNoChallenge = await routeFetch!(
        new Request("http://127.0.0.1/wa?hub.mode=subscribe&hub.verify_token=wa-verify"),
      )
      expect(goodTokenNoChallenge.status).toBe(400)

      const goodChallenge = await routeFetch!(
        new Request("http://127.0.0.1/wa?hub.mode=subscribe&hub.verify_token=wa-verify&hub.challenge=chal-123"),
      )
      expect(goodChallenge.status).toBe(200)
      expect(await goodChallenge.text()).toBe("chal-123")

      const raw = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      type: "text",
                      id: "  wamid.1  ",
                      from: "  15551234567  ",
                      context: { id: "  wamid.root  " },
                      text: { body: "trimmed whatsapp" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      })
      const sig = `sha256=${createHmac("sha256", "wa-secret").update(raw).digest("hex")}`
      const msgRes = await routeFetch!(
        new Request("http://127.0.0.1/wa", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-hub-signature-256": sig },
          body: raw,
        }),
      )
      expect(msgRes.status).toBe(200)
      expect(admitted[0]).toMatchObject({
        id: "wamid.1",
        channel: "15551234567",
        thread: "wamid.root",
        replyTo: "wamid.1",
        user: "15551234567",
      })
    } finally {
      await adapter.stop()
    }
  })

  test("EM-14: FeishuAdapter, DingTalkAdapter, and SignalAdapter enforce strict inbound/constructor validation", async () => {
    expect(() => new SignalAdapter({ account: "   ", service: "http://127.0.0.1:8080" })).toThrow("account")
    expect(() => new SignalAdapter({ account: "+15550001111", service: "file:///etc/passwd" })).toThrow("http:// or https://")

    let feishuFetch: ((req: Request) => Response | Promise<Response>) | undefined
    const feishu = new FeishuAdapter({
      appId: "cli_app",
      appSecret: "cli_sec",
      verificationToken: "fs-token",
      path: "/fs",
      serve: (opts) => {
        feishuFetch = opts.fetch
        return { hostname: "127.0.0.1", port: 0, async stop() {} }
      },
    })
    feishu.onMessage(async () => {})
    await feishu.start()
    try {
      const badHeader = await feishuFetch!(
        new Request("http://127.0.0.1/fs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: "fs-token", header: "bad-header" }),
        }),
      )
      expect(badHeader.status).toBe(400)

      const blankChat = await feishuFetch!(
        new Request("http://127.0.0.1/fs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            header: { event_type: "im.message.receive_v1", token: "fs-token" },
            event: {
              sender: { sender_type: "user", sender_id: { open_id: "ou_1" } },
              message: { chat_id: "   ", message_id: "om_1", message_type: "text", content: '{"text":"hi"}' },
            },
          }),
        }),
      )
      expect(blankChat.status).toBe(400)
    } finally {
      await feishu.stop()
    }

    const aesKey = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG" // secret-scan: ignore
    let dingFetch: ((req: Request) => Response | Promise<Response>) | undefined
    const ding = new DingTalkAdapter({
      appKey: "ding-app",
      callbackToken: "tok",
      encodingAesKey: aesKey,
      path: "/ding",
      serve: (opts) => {
        dingFetch = opts.fetch
        return { hostname: "127.0.0.1", port: 0, async stop() {} }
      },
    })
    ding.onMessage(async () => {})
    await ding.start()
    try {
      const ts = "1700000001"
      const nonce = "n2"
      const blankPayload = JSON.stringify({
        conversationId: "   ",
        senderStaffId: "u_1",
        msgId: "m_1",
        text: { content: "hi" },
      })
      const enc = encryptDingTalk(aesKey, "tok", "ding-app", blankPayload, ts, nonce)
      const res = await dingFetch!(
        new Request(`http://127.0.0.1/ding?timestamp=${ts}&nonce=${nonce}&signature=${enc.signature}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ encrypt: enc.encrypted }),
        }),
      )
      expect(res.status).toBe(400)
    } finally {
      await ding.stop()
    }
  })
})
