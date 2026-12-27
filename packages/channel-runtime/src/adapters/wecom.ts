import {
  callbackEncodingAesKeyError,
  isValidCallbackEncodingAesKey,
  weComAgentId,
  weComAgentIdError,
  webhookDefaults,
} from "@opencorvus-ai/channel-config"
import { nonBlankExternalID, optionalProviderReceipt, providerFailure, providerError } from "../adapter"
import { ListenerOwner, type Admit } from "./listener-owner"
import type { ChannelAdapter, MessageHandler } from "../adapter"
import { createSingleFlightTokenCache, path, type Serve } from "./http"
import { decryptCallbackEnvelope, encryptedXml, verifyCallbackSignature } from "./callback-crypto"

function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
    switch (entity) {
      case "amp":
        return "&"
      case "lt":
        return "<"
      case "gt":
        return ">"
      case "quot":
        return '"'
      case "apos":
        return "'"
      default: {
        const code = entity.startsWith("#x")
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10)
        if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          return match
        }
        return String.fromCodePoint(code)
      }
    }
  })
}

/** Restricted XML element text reader: joins adjacent text and CDATA nodes and decodes standard/numeric entities. */
function pick(xml: string, tag: string): string | undefined {
  const openRe = new RegExp(`<${tag}(?:\\s[^>]*)?>`)
  const openMatch = openRe.exec(xml)
  if (!openMatch) return undefined
  const bodyStart = openMatch.index + openMatch[0].length
  const closeTag = `</${tag}>`
  let cursor = bodyStart
  let out = ""
  while (cursor < xml.length) {
    if (xml.startsWith("<![CDATA[", cursor)) {
      const cdataEnd = xml.indexOf("]]>", cursor + 9)
      if (cdataEnd === -1) return undefined
      out += xml.slice(cursor + 9, cdataEnd)
      cursor = cdataEnd + 3
      continue
    }
    if (xml.startsWith(closeTag, cursor)) {
      return out
    }
    const nextLt = xml.indexOf("<", cursor)
    if (nextLt === -1) return undefined
    if (nextLt > cursor) {
      out += decodeXmlEntities(xml.slice(cursor, nextLt))
      cursor = nextLt
      continue
    }
    // Skip XML comments inside the element; reject unexpected nested elements.
    if (xml.startsWith("<!--", cursor)) {
      const commentEnd = xml.indexOf("-->", cursor + 4)
      if (commentEnd === -1) return undefined
      cursor = commentEnd + 3
      continue
    }
    return undefined
  }
  return undefined
}

export class WeComAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", prepare: this.prepareImage.bind(this), send: this.uploadImage.bind(this) } as const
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
    const agent = weComAgentId.safeParse(opts.agentId)
    if (!agent.success) throw new Error(weComAgentIdError)
    this.numericAgentId = agent.data
    this.callbackToken = opts.token
    this.encodingAesKey = opts.encodingAesKey
    if (!this.callbackToken.trim()) throw new Error("WeCom callback token is required")
    if (!this.encodingAesKey.trim()) throw new Error("WeCom EncodingAESKey is required")
    if (!isValidCallbackEncodingAesKey(this.encodingAesKey)) throw new Error(`WeCom ${callbackEncodingAesKeyError}`)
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
        fetch: (req, admit) => this.route(req, admit),
      },
      signal,
      this.handler,
    )
    console.log(`[WeCom] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
  }

  async sendMessage(channel: string, thread: string, text: string) {
    return (await this.prepareSend(channel, thread, text))()
  }

  async prepareSend(channel: string, _thread: string, text: string) {
    const token = await this.auth()
    return async () => {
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
      if (data.errcode && data.errcode !== 0) throw providerError("WeCom send", res.status, data.errcode)
      if (data.errcode !== 0) throw new Error("Missing WeCom send acknowledgement")
      return optionalProviderReceipt(data.msgid, "errcode=0")
    }
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    return (await this.prepareImage(channel, thread, imageBuffer, filename, title))()
  }

  private async prepareImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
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
    if (!uploaded.ok) throw await providerFailure(uploaded, "WeCom upload", true)
    const media = (await uploaded.json()) as {
      errcode?: number
      errmsg?: string
      media_id?: string
    }
    if (media.errcode && media.errcode !== 0) throw providerError("WeCom upload", uploaded.status, media.errcode)
    if (!media.media_id) throw new Error("WeCom upload failed: missing media_id")

    return async () => {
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
        throw providerError("WeCom send image", sent.status, sentData.errcode)
      }
      if (sentData.errcode !== 0) throw new Error("Missing WeCom image acknowledgement")
      const receipt = optionalProviderReceipt(sentData.msgid, "errcode=0")
      if (title && title !== filename) {
        try {
          await this.sendMessage(channel, thread, title)
        } catch (error) {
          console.warn("[WeCom] image delivered but optional title follow-up failed:", error)
        }
      }
      return receipt
    }
  }

  private async route(req: Request, admit: Admit) {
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
    const rawChannel = pick(xml, "FromUserName")
    const rawThread = pick(xml, "MsgId")
    const text = (pick(xml, "Content") ?? "").trim()
    if (!text) return new Response("success")
    if (rawChannel === undefined || rawThread === undefined) return new Response("success")
    const channel = nonBlankExternalID(rawChannel)
    const thread = nonBlankExternalID(rawThread)
    if (!channel || !thread) return new Response("invalid body", { status: 400 })
    const user = channel

    const failure = await admit({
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
    if (!res.ok) throw await providerFailure(res, "WeCom token", true)
    const data = (await res.json()) as {
      errcode?: number
      errmsg?: string
      access_token?: string
      expires_in?: number
    }
    if (data.errcode && data.errcode !== 0) throw providerError("WeCom token", res.status, data.errcode)
    if (!data.access_token) throw new Error("WeCom token failed: missing access_token")
    return { token: data.access_token, ttlSeconds: data.expires_in }
  }
}
