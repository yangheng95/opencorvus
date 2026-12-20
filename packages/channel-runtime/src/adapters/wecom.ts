import { providerFailure, DeliveryRejectedError } from "../adapter"
import { webhookDefaults } from "@opencorvus-ai/channel-config"
import { ListenerOwner } from "./listener-owner"
import type { ChannelAdapter, MessageHandler } from "../adapter"
import { createSingleFlightTokenCache, path, type Serve } from "./http"
import { decryptCallbackEnvelope, encryptedXml, verifyCallbackSignature } from "./callback-crypto"

function pick(xml: string, tag: string) {
  const cdata = new RegExp(`<${tag}>\\s*<!\\[CDATA\\[(.*?)\\]\\]>\\s*<\\/${tag}>`, "s")
  const plain = new RegExp(`<${tag}>(.*?)<\\/${tag}>`, "s")
  const byCdata = xml.match(cdata)?.[1]
  if (byCdata !== undefined) return byCdata
  return xml.match(plain)?.[1]
}

function parseAgentId(raw: string): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) throw new Error("WeCom agentId must be a positive integer")
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error("WeCom agentId must be a positive integer")
  return parsed
}

export class WeComAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", send: this.uploadImage.bind(this) } as const
  readonly platform = "wecom"
  private handler?: MessageHandler
  private corpId: string
  private secret: string
  private numericAgentId: number
  private callbackToken: string
  private encodingAesKey: string
  private host: string
  private port: number
  private hook: string
  readonly durableIngress = true
  private readonly listener: ListenerOwner
  private readonly auth: () => Promise<string>

  constructor(opts: {
    corpId: string
    secret: string
    agentId: string
    token: string
    encodingAesKey: string
    host?: string
    port?: number
    path?: string
    serve?: Serve
  }) {
    this.corpId = opts.corpId
    this.secret = opts.secret
    this.numericAgentId = parseAgentId(opts.agentId)
    this.callbackToken = opts.token
    this.encodingAesKey = opts.encodingAesKey
    if (!this.callbackToken.trim()) throw new Error("WeCom callback token is required")
    if (!this.encodingAesKey.trim()) throw new Error("WeCom EncodingAESKey is required")
    this.host = opts.host ?? webhookDefaults.wecom.host
    this.port = opts.port ?? webhookDefaults.wecom.port
    this.hook = path(opts.path, webhookDefaults.wecom.path)
    this.listener = new ListenerOwner(opts.serve)
    this.auth = createSingleFlightTokenCache(() => this.fetchToken(), 7200)
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }

  async start(signal?: AbortSignal): Promise<void> {
    const server = this.listener.start(
      {
        hostname: this.host,
        port: this.port,
        fetch: (req) => this.route(req),
      },
      signal,
    )
    console.log(`[WeCom] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
  }

  async sendMessage(channel: string, _thread: string, text: string) {
    const token = await this.auth()
    const res = await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          touser: channel,
          msgtype: "text",
          agentid: this.numericAgentId,
          text: { content: text },
        }),
        signal: this.listener.requestSignal(),
      },
    )
    if (!res.ok) throw await providerFailure(res, "WeCom send")
    const data = (await res.json()) as { errcode?: number; errmsg?: string; msgid?: string }
    if (data.errcode && data.errcode !== 0)
      throw new DeliveryRejectedError(`WeCom send failed: ${data.errcode} ${data.errmsg ?? ""}`)
    if (data.errcode !== 0) throw new Error("Missing WeCom send acknowledgement")
    return { receipt: data.msgid ?? "errcode=0", providerID: data.msgid }
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    const token = await this.auth()
    const form = new FormData()
    form.set("media", new Blob([Uint8Array.from(imageBuffer)]), filename)
    const uploaded = await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/media/upload?access_token=${encodeURIComponent(token)}&type=image`,
      {
        method: "POST",
        body: form,
        signal: this.listener.requestSignal(),
      },
    )
    if (!uploaded.ok)
      throw new DeliveryRejectedError(`WeCom upload failed: ${uploaded.status} ${await uploaded.text()}`)
    const media = (await uploaded.json()) as {
      errcode?: number
      errmsg?: string
      media_id?: string
    }
    if (media.errcode && media.errcode !== 0)
      throw new DeliveryRejectedError(`WeCom upload failed: ${media.errcode} ${media.errmsg ?? ""}`)
    if (!media.media_id) throw new Error("WeCom upload failed: missing media_id")

    const sent = await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          touser: channel,
          msgtype: "image",
          agentid: this.numericAgentId,
          image: { media_id: media.media_id },
        }),
        signal: this.listener.requestSignal(),
      },
    )
    if (!sent.ok) throw await providerFailure(sent, "WeCom send image")
    const sentData = (await sent.json().catch(() => ({}))) as { errcode?: number; errmsg?: string; msgid?: string }
    if (sentData.errcode && sentData.errcode !== 0) {
      throw new DeliveryRejectedError(`WeCom send image failed: ${sentData.errcode} ${sentData.errmsg ?? ""}`)
    }
    if (sentData.errcode !== 0) throw new Error("Missing WeCom image acknowledgement")
    if (title && title !== filename) await this.sendMessage(channel, thread, title)
    return { receipt: sentData.msgid ?? "errcode=0", providerID: sentData.msgid }
  }

  private async route(req: Request) {
    const url = new URL(req.url)
    if (url.pathname !== this.hook) return new Response("Not Found", { status: 404 })
    if (req.method === "GET") {
      const echostr = url.searchParams.get("echostr")
      if (!echostr) return new Response("ok")
      if (!this.valid(url, echostr)) return new Response("forbidden", { status: 401 })
      const plain = this.decrypt(echostr)
      if (!plain) return new Response("forbidden", { status: 401 })
      return new Response(plain)
    }
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 })

    const raw = await req.text()
    const encrypted = encryptedXml(raw)
    if (!encrypted) return new Response("invalid body", { status: 400 })
    if (!this.valid(url, encrypted)) return new Response("forbidden", { status: 401 })
    const xml = this.decrypt(encrypted)
    if (!xml) return new Response("forbidden", { status: 401 })
    const type = pick(xml, "MsgType")
    if (type !== "text") return new Response("success")
    const channel = pick(xml, "FromUserName")
    const user = pick(xml, "FromUserName")
    const thread = pick(xml, "MsgId")
    const text = (pick(xml, "Content") ?? "").trim()
    if (!channel || !user || !thread || !text) return new Response("success")

    const failure = await this.listener.admit(this.handler, {
      id: thread,
      platform: this.platform,
      channel,
      thread,
      user,
      text,
    })
    if (failure) return failure
    return new Response("success")
  }

  private valid(url: URL, encrypted: string) {
    return verifyCallbackSignature({
      token: this.callbackToken,
      timestamp: url.searchParams.get("timestamp"),
      nonce: url.searchParams.get("nonce"),
      encrypted,
      signature: url.searchParams.get("msg_signature"),
    })
  }

  private decrypt(encrypted: string) {
    try {
      return decryptCallbackEnvelope({
        encodingAesKey: this.encodingAesKey,
        encrypted,
        receiveId: this.corpId,
      })
    } catch {
      return undefined
    }
  }

  private async fetchToken() {
    const res = await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(this.corpId)}&corpsecret=${encodeURIComponent(this.secret)}`,
      {
        signal: this.listener.requestSignal(),
      },
    )
    if (!res.ok) throw new Error(`WeCom token failed: ${res.status} ${await res.text()}`)
    const data = (await res.json()) as {
      errcode?: number
      errmsg?: string
      access_token?: string
      expires_in?: number
    }
    if (data.errcode && data.errcode !== 0) throw new Error(`WeCom token failed: ${data.errcode} ${data.errmsg ?? ""}`)
    if (!data.access_token) throw new Error("WeCom token failed: missing access_token")
    return { token: data.access_token, ttlSeconds: data.expires_in }
  }
}
