import { describe, expect, test } from "bun:test"
import { createCipheriv, createHash, randomBytes } from "node:crypto"
import { DingTalkAdapter } from "../src/adapters/dingtalk"
import { MSTeamsAdapter } from "../src/adapters/msteams"
import { GoogleChatAdapter } from "../src/adapters/googlechat"
import { httpWebhookUrl } from "../src/adapters/http"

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

describe("Slice DU channel remediation positive contracts", () => {
  test("DU-02: httpWebhookUrl and DingTalkAdapter accept valid HTTP(S) webhooks and reject non-HTTP(S) schemes", async () => {
    expect(httpWebhookUrl("https://oapi.dingtalk.com/robot/send?access_token=abc")).toBe(
      "https://oapi.dingtalk.com/robot/send?access_token=abc",
    )
    expect(httpWebhookUrl("file:///etc/passwd")).toBeUndefined()
    expect(httpWebhookUrl("ftp://example.com/hook")).toBeUndefined()

    const aesKey = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG"
    expect(
      () =>
        new DingTalkAdapter({
          appKey: "ding-app",
          callbackToken: "tok",
          encodingAesKey: aesKey,
          defaultWebhook: "file:///etc/passwd",
        }),
    ).toThrow("http:// or https://")

    let routeFetch: ((req: Request) => Response | Promise<Response>) | undefined
    const adapter = new DingTalkAdapter({
      appKey: "ding-app",
      callbackToken: "tok",
      encodingAesKey: aesKey,
      path: "/ding",
      serve: (opts) => {
        routeFetch = opts.fetch
        return { hostname: "127.0.0.1", port: 0, async stop() {} }
      },
    })
    const admitted: Array<{ id: string; text: string }> = []
    adapter.onMessage(async (msg) => {
      admitted.push({ id: msg.id, text: msg.text })
    })
    await adapter.start()
    try {
      const ts = "1700000000"
      const nonce = "n1"
      const badPayload = JSON.stringify({
        conversationId: "cid_1",
        senderStaffId: "u_1",
        msgId: "m_bad",
        text: { content: "hello" },
        sessionWebhook: "file:///etc/passwd",
      })
      const bad = encryptDingTalk(aesKey, "tok", "ding-app", badPayload, ts, nonce)
      const badRes = await routeFetch!(
        new Request(`http://127.0.0.1/ding?timestamp=${ts}&nonce=${nonce}&signature=${bad.signature}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ encrypt: bad.encrypted }),
        }),
      )
      expect(badRes.status).toBe(400)

      const goodPayload = JSON.stringify({
        conversationId: "cid_1",
        senderStaffId: "u_1",
        msgId: "m_ok",
        text: { content: "valid webhook" },
        sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=ok",
      })
      const good = encryptDingTalk(aesKey, "tok", "ding-app", goodPayload, ts, nonce)
      const goodRes = await routeFetch!(
        new Request(`http://127.0.0.1/ding?timestamp=${ts}&nonce=${nonce}&signature=${good.signature}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ encrypt: good.encrypted }),
        }),
      )
      expect(goodRes.status).toBe(200)
      expect(admitted).toEqual([{ id: "m_ok", text: "valid webhook" }])
    } finally {
      await adapter.stop()
    }
  })

  test("DU-03: MSTeamsAdapter and GoogleChatAdapter enforce string non-blank IDs, object acks, and argumentText fallback", async () => {
    let teamsFetch: ((req: Request) => Response | Promise<Response>) | undefined
    const teams = new MSTeamsAdapter({
      appId: "bot-app",
      appSecret: "bot-secret",
      path: "/teams",
      serve: (opts) => {
        teamsFetch = opts.fetch
        return { hostname: "127.0.0.1", port: 0, async stop() {} }
      },
    })
    ;(teams as unknown as { activityAuth: { verify: () => Promise<boolean> } }).activityAuth = {
      verify: async () => true,
    }
    const teamsAdmitted: Array<{ id: string; channel: string; thread: string }> = []
    teams.onMessage(async (msg) => {
      teamsAdmitted.push({ id: msg.id, channel: msg.channel, thread: msg.thread })
    })
    await teams.start()
    try {
      const numericIdRes = await teamsFetch!(
        new Request("http://127.0.0.1/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message",
            id: 12345,
            conversation: { id: "conv-1" },
            from: { id: "user-1" },
            serviceUrl: "https://smba.trafficmanager.net/amer/",
            text: "hi",
          }),
        }),
      )
      expect(numericIdRes.status).toBe(400)

      const blankReplyToRes = await teamsFetch!(
        new Request("http://127.0.0.1/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message",
            id: "act-1",
            replyToId: "   ",
            conversation: { id: "conv-1" },
            from: { id: "user-1" },
            serviceUrl: "https://smba.trafficmanager.net/amer/",
            text: "hi",
          }),
        }),
      )
      expect(blankReplyToRes.status).toBe(400)

      const badServiceUrlRes = await teamsFetch!(
        new Request("http://127.0.0.1/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message",
            id: "act-2",
            conversation: { id: "conv-1" },
            from: { id: "user-1" },
            serviceUrl: "file:///etc/passwd",
            text: "hi",
          }),
        }),
      )
      expect(badServiceUrlRes.status).toBe(400)

      const validTeamsRes = await teamsFetch!(
        new Request("http://127.0.0.1/teams", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message",
            id: "act-valid",
            conversation: { id: "conv-1" },
            from: { id: "user-1" },
            serviceUrl: "https://smba.trafficmanager.net/amer/",
            text: "hello teams",
          }),
        }),
      )
      expect(validTeamsRes.status).toBe(200)
      expect(teamsAdmitted).toEqual([{ id: "act-valid", channel: "conv-1", thread: "act-valid" }])

      const originalFetch = globalThis.fetch
      ;(teams as unknown as { auth: () => Promise<string> }).auth = async () => "tok"
      globalThis.fetch = (async () => new Response("null", { status: 200 })) as unknown as typeof fetch
      try {
        await expect(teams.sendMessage("conv-1", "act-valid", "reply")).rejects.toThrow(
          "MS Teams send returned a non-object acknowledgement body",
        )
      } finally {
        globalThis.fetch = originalFetch
      }
    } finally {
      await teams.stop()
    }

    let gchatFetch: ((req: Request) => Response | Promise<Response>) | undefined
    const gchat = new GoogleChatAdapter({
      serviceAccount: JSON.stringify({
        client_email: "bot@example.iam.gserviceaccount.com",
        private_key: "unused",
      }),
      authAudience: "https://example.com/gchat",
      path: "/gchat",
      serve: (opts) => {
        gchatFetch = opts.fetch
        return { hostname: "127.0.0.1", port: 0, async stop() {} }
      },
    })
    ;(gchat as unknown as { valid: () => Promise<boolean> }).valid = async () => true
    const gchatAdmitted: Array<{ id: string; text: string }> = []
    gchat.onMessage(async (msg) => {
      gchatAdmitted.push({ id: msg.id, text: msg.text })
    })
    await gchat.start()
    try {
      const numericSpaceRes = await gchatFetch!(
        new Request("http://127.0.0.1/gchat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "MESSAGE",
            space: { name: 99 },
            message: { name: "spaces/a/messages/1", sender: { name: "users/1" }, text: "hello" },
          }),
        }),
      )
      expect(numericSpaceRes.status).toBe(400)

      const fallbackRes = await gchatFetch!(
        new Request("http://127.0.0.1/gchat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "MESSAGE",
            space: { name: "spaces/AAA" },
            message: {
              name: "spaces/AAA/messages/m1",
              sender: { name: "users/u1" },
              argumentText: "   ",
              text: "fallback message text",
            },
          }),
        }),
      )
      expect(fallbackRes.status).toBe(200)
      expect(gchatAdmitted).toEqual([{ id: "spaces/AAA/messages/m1", text: "fallback message text" }])
    } finally {
      await gchat.stop()
    }
  })
})
