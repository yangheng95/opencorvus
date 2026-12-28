import { describe, expect, test } from "bun:test"
import { polishText, resolveChannel } from "@opencorvus-ai/channel-config"
import { registerAdapters } from "../src/registry"
import { DingTalkAdapter } from "../src/adapters/dingtalk"
import { WeComAdapter } from "../src/adapters/wecom"
import { FeishuAdapter } from "../src/adapters/feishu"
import { callbackSignature, encryptCallbackEnvelope } from "../src/adapters/callback-crypto"
import type { IncomingMessage } from "../src/adapter"
import type { Serve } from "../src/adapters/http"

const VALID_AES_KEY = "A".repeat(43)

function makeFakeServe() {
  let fetchHandler: ((req: Request) => Response | Promise<Response>) | undefined
  const serve: Serve = (options) => {
    fetchHandler = options.fetch
    return {
      hostname: options.hostname,
      port: options.port,
      stop: async () => {},
    }
  }
  return {
    serve,
    request: (req: Request) => {
      if (!fetchHandler) throw new Error("server not started")
      return fetchHandler(req)
    },
  }
}

describe("Round 9 Astra Slice AF & V-05 channel positive contracts", () => {
  test("V-05: registerAdapters detects conflicting webhook listeners in standalone env bootstrap", () => {
    const registered: string[] = []
    const failures: Array<{ channel: string; code?: string; detail: string }> = []
    const res = registerAdapters(
      {
        register: (adapter) => {
          registered.push(adapter.platform)
        },
        setBootstrapFailures: (items) => {
          failures.push(...items)
        },
      },
      {
        FEISHU_APP_ID: "cli_test",
        FEISHU_APP_SECRET: "sec_test",
        FEISHU_VERIFICATION_TOKEN: "tok_test",
        FEISHU_WEBHOOK_HOST: "127.0.0.1",
        FEISHU_WEBHOOK_PORT: "18999",
        WHATSAPP_ACCESS_TOKEN: "wa_tok",
        WHATSAPP_PHONE_NUMBER_ID: "12345",
        WHATSAPP_VERIFY_TOKEN: "wa_verify",
        WHATSAPP_APP_SECRET: "wa_sec",
        WHATSAPP_WEBHOOK_HOST: "127.0.0.1",
        WHATSAPP_WEBHOOK_PORT: "18999",
      },
      {
        feishu: () => ({ platform: "feishu", media: { kind: "binary", send: async () => ({ receipt: "1" }) }, start: async () => {}, stop: async () => {}, sendMessage: async () => ({ receipt: "1" }), onMessage: () => {} }),
        whatsapp: () => ({ platform: "whatsapp", media: { kind: "binary", send: async () => ({ receipt: "1" }) }, start: async () => {}, stop: async () => {}, sendMessage: async () => ({ receipt: "1" }), onMessage: () => {} }),
      } as never,
    )
    expect(registered).toEqual(["feishu"])
    expect(res.diagnostics.some((d) => d.channel === "whatsapp" && d.code === "invalid_webhook_port")).toBe(true)
    expect(failures.some((f) => f.channel === "whatsapp" && f.detail.includes("Configure distinct webhookPort values"))).toBe(true)
  })

  test("AF-05: resolveChannel and adapter constructors reject invalid WeCom/DingTalk EncodingAESKey", () => {
    const wecomBad = resolveChannel("wecom", {
      corpId: "c",
      secret: "s",
      agentId: "1001",
      token: "t",
      encodingAesKey: "short",
    }, {})
    expect(wecomBad.status).toBe("partial")
    expect(wecomBad.diagnostic).toEqual({
      code: "invalid_configuration",
      channel: "wecom",
      message: "Channel wecom EncodingAESKey must be 43 base64 characters decoding to 32 bytes.",
    })

    const dingBad = resolveChannel("dingtalk", {
      appKey: "k",
      appSecret: "s",
      callbackToken: "t",
      encodingAesKey: "short",
    }, {})
    expect(dingBad.status).toBe("partial")
    expect(dingBad.diagnostic?.message).toContain("43 base64 characters")

    expect(() => new WeComAdapter({ corpId: "c", secret: "s", agentId: "1001", token: "t", encodingAesKey: "short" })).toThrow("43 base64")
    expect(() => new DingTalkAdapter({ appKey: "k", callbackToken: "t", encodingAesKey: "short" })).toThrow("43 base64")
  })

  test("AF-04 & AF-07 (DingTalk): rejected 409 or expired replay never overwrites valid replyDestination; non-string text.content returns 400", async () => {
    const fake = makeFakeServe()
    const adapter = new DingTalkAdapter({
      appKey: "ding_app",
      callbackToken: "tok",
      encodingAesKey: VALID_AES_KEY,
      serve: fake.serve,
    })
    let failNextConflict = false
    adapter.onMessage(async () => {
      if (failNextConflict) {
        const err = new Error("conflict")
        err.name = "ChannelIngressPayloadConflictError"
        throw err
      }
    })
    await adapter.start()

    const sendSigned = async (payload: unknown) => {
      const encrypt = encryptCallbackEnvelope({
        encodingAesKey: VALID_AES_KEY,
        receiveId: "ding_app",
        message: JSON.stringify(payload),
      })
      const ts = "1700000000"
      const nonce = "n1"
      const sig = callbackSignature("tok", ts, nonce, encrypt)
      return fake.request(
        new Request(`http://127.0.0.1:8083/dingtalk?timestamp=${ts}&nonce=${nonce}&signature=${sig}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ encrypt }),
        }),
      )
    }

    const future = Date.now() + 3_600_000
    const expired = Date.now() - 10_000

    const r1 = await sendSigned({
      conversationId: "conv1",
      senderStaffId: "u1",
      msgId: "m1",
      text: { content: "hello" },
      sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=fresh",
      sessionWebhookExpiredTime: future,
    })
    expect(r1.status).toBe(200)
    expect(adapter.replyDestination("conv1")).toEqual({ status: "ready" })

    failNextConflict = true
    const rConflict = await sendSigned({
      conversationId: "conv1",
      senderStaffId: "u1",
      msgId: "m1",
      text: { content: "mutated" },
      sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=stale",
      sessionWebhookExpiredTime: expired,
    })
    expect(rConflict.status).toBe(409)
    expect(adapter.replyDestination("conv1")).toEqual({ status: "ready" })

    failNextConflict = false
    const rReplayExpired = await sendSigned({
      conversationId: "conv1",
      senderStaffId: "u1",
      msgId: "m1",
      text: { content: "hello" },
      sessionWebhook: "https://oapi.dingtalk.com/robot/sendBySession?session=stale2",
      sessionWebhookExpiredTime: expired,
    })
    expect(rReplayExpired.status).toBe(200)
    expect(adapter.replyDestination("conv1")).toEqual({ status: "ready" })

    const rBadType = await sendSigned({
      conversationId: "conv1",
      senderStaffId: "u1",
      msgId: "m2",
      text: { content: 19 },
    })
    expect(rBadType.status).toBe(400)
    await adapter.stop()
  })

  test("AF-06: WeCom XML parser decodes entities and joins adjacent CDATA sections accurately", async () => {
    const fake = makeFakeServe()
    const adapter = new WeComAdapter({
      corpId: "corp1",
      secret: "sec",
      agentId: "1001",
      token: "tok",
      encodingAesKey: VALID_AES_KEY,
      serve: fake.serve,
    })
    const received: IncomingMessage[] = []
    adapter.onMessage(async (msg) => {
      received.push(msg)
    })
    await adapter.start()

    const sendXml = async (innerXml: string) => {
      const encrypt = encryptCallbackEnvelope({
        encodingAesKey: VALID_AES_KEY,
        receiveId: "corp1",
        message: innerXml,
      })
      const ts = "1700000001"
      const nonce = "n2"
      const sig = callbackSignature("tok", ts, nonce, encrypt)
      return fake.request(
        new Request(`http://127.0.0.1:8082/wecom?timestamp=${ts}&nonce=${nonce}&msg_signature=${sig}`, {
          method: "POST",
          body: `<xml><Encrypt><![CDATA[${encrypt}]]></Encrypt></xml>`,
        }),
      )
    }

    const r1 = await sendXml(
      "<xml><MsgType>text</MsgType><FromUserName>u1</FromUserName><MsgId>id1</MsgId><Content>A &amp; B &lt; C</Content></xml>",
    )
    const r2 = await sendXml(
      "<xml><MsgType><![CDATA[text]]></MsgType><FromUserName><![CDATA[u1]]></FromUserName><MsgId><![CDATA[id2]]></MsgId><Content><![CDATA[abc]]]]><![CDATA[>def]]></Content></xml>",
    )
    expect(r1.status).toBe(200)
    expect(r2.status).toBe(200)
    expect(received.map((m) => m.text)).toEqual(["A & B < C", "abc]]>def"])
    await adapter.stop()
  })

  test("AF-07 (Feishu): non-string message.content returns 400 and empty root_id falls back to parent_id", async () => {
    const fake = makeFakeServe()
    const adapter = new FeishuAdapter({
      appId: "a",
      appSecret: "s",
      verificationToken: "vtok",
      serve: fake.serve,
    })
    const received: IncomingMessage[] = []
    adapter.onMessage(async (msg) => {
      received.push(msg)
    })
    await adapter.start()

    const bad = await fake.request(
      new Request("http://127.0.0.1:8081/feishu", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          header: { token: "vtok", event_type: "im.message.receive_v1" },
          event: { message: { chat_id: "c1", message_id: "m1", message_type: "text", content: 13 } },
        }),
      }),
    )
    expect(bad.status).toBe(400)

    const emptyRoot = await fake.request(
      new Request("http://127.0.0.1:8081/feishu", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          header: { token: "vtok", event_type: "im.message.receive_v1" },
          event: {
            sender: { sender_id: { open_id: "ou_1" } },
            message: {
              chat_id: "c1",
              message_id: "m2",
              root_id: "",
              parent_id: "p_parent",
              message_type: "text",
              content: JSON.stringify({ text: "hello" }),
            },
          },
        }),
      }),
    )
    expect(emptyRoot.status).toBe(200)
    expect(received[0]?.thread).toBe("p_parent")
    await adapter.stop()
  })

  test("AF-09: polishText preserves Markdown indented code blocks and double-space hard line breaks", () => {
    const src = '    print("first")\n    print("second")\n\nline  \nnext'
    expect(polishText(src)).toBe(src)
    expect(polishText("   \n\u00a0\n  ")).toBe("")
  })
})
