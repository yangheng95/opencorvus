import {
  callbackEncodingAesKeyError,
  isValidCallbackEncodingAesKey,
  weComAgentId,
  weComAgentIdError,
  webhookDefaults,
} from "@opencorvus-ai/channel-config"
import { nonBlankExternalID, optionalProviderReceipt, oversizedChannelText, providerFailure, providerError } from "../adapter"
import { ListenerOwner, type Admit } from "./listener-owner"
import type { ChannelAdapter, MessageHandler } from "../adapter"
import { createSingleFlightTokenCache, path, type Serve } from "./http"
import { decryptCallbackEnvelope, verifyCallbackSignature } from "./callback-crypto"

const entities = new Map([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"]])

function decodeXmlEntities(raw: string): string | undefined {
  if (raw.includes("]]>") || /&(?!(?:#x[\da-fA-F]+|#\d+|amp|lt|gt|quot|apos);)/.test(raw)) return
  let valid = true
  const text = raw.replace(/&([^;]+);/g, (_, entity: string) => {
    const named = entities.get(entity)
    if (named !== undefined) return named
    const code = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    if ((code < 32 && ![9, 10, 13].includes(code)) || code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) {
      valid = false
      return ""
    }
    return String.fromCodePoint(code)
  })
  if (valid) return text
}

/** WeCom envelopes contain one xml root and flat, uniquely named text fields. */
function readEnvelope(xml: string): Map<string, string> | undefined {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\ud800-\udfff]/u.test(xml)) return
  const fields = new Map<string, string>()
  const element = /<(\/?)([A-Za-z_][\w.-]*)\s*(\/?)>/y
  const declaration = /^\uFEFF?<\?xml\s+[^<>?]*\?>/
  let cursor = declaration.exec(xml)?.[0].length ?? 0
  let root: "before" | "inside" | "after" = "before"
  let field: string | undefined
  let value = ""
  while (cursor < xml.length) {
    if (xml.startsWith("<!--", cursor)) {
      const end = xml.indexOf("--", cursor + 4)
      if (end < 0 || xml[end + 2] !== ">") return
      cursor = end + 3
    } else if (xml.startsWith("<![CDATA[", cursor)) {
      const end = xml.indexOf("]]>", cursor + 9)
      if (end < 0 || root !== "inside") return
      if (field) value += xml.slice(cursor + 9, end)
      cursor = end + 3
    } else if (xml[cursor] !== "<") {
      const next = xml.indexOf("<", cursor)
      const end = next < 0 ? xml.length : next
      const text = decodeXmlEntities(xml.slice(cursor, end))
      if (text === undefined || (!field && text.trim())) return
      if (field) value += text
      cursor = end
    } else {
      element.lastIndex = cursor
      const tag = element.exec(xml)
      if (!tag) return
      cursor = element.lastIndex
      const [, closing, name, empty] = tag
      if (!name || (closing && empty)) return
      if (root === "before") {
        if (name !== "xml" || closing || empty) return
        root = "inside"
      } else if (root === "after") {
        return
      } else if (field) {
        if (!closing || name !== field) return
        fields.set(field, value)
        field = undefined
        value = ""
      } else if (closing) {
        if (name !== "xml") return
        root = "after"
      } else {
        if (fields.has(name) || name === "xml") return
        if (empty) fields.set(name, "")
        else field = name
      }
    }
  }
  if (root === "after") return fields
}

function checkWeComCode(code: unknown, action: string, status: number, required = false) {
  if (code === 0 || code === "0" || (code === undefined && !required)) return
  if ((typeof code === "number" && Number.isFinite(code)) ||
      (typeof code === "string" && /^-?[1-9]\d*$/.test(code))) {
    throw providerError(action, status, Number(code))
  }
  throw new Error("Missing " + action + " acknowledgement")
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
    const bytes = new TextEncoder().encode(text).byteLength
    const limit = 2048
    if (bytes > limit) throw oversizedChannelText("WeCom", bytes, limit)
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
      const data = (await res.json()) as { errcode?: unknown; errmsg?: string; msgid?: string }
      checkWeComCode(data.errcode, "WeCom send", res.status, true)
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
      errcode?: unknown
      errmsg?: string
      media_id?: string
    }
    checkWeComCode(media.errcode, "WeCom upload", uploaded.status)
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
      const sentData = (await sent.json().catch(() => ({}))) as { errcode?: unknown; errmsg?: string; msgid?: string }
      checkWeComCode(sentData.errcode, "WeCom send image", sent.status, true)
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
    const encrypted = readEnvelope(raw)?.get("Encrypt")?.trim()
    if (!encrypted) return new Response("invalid body", { status: 400 })
    if (!this.valid(url, encrypted)) return new Response("forbidden", { status: 401 })
    const xml = this.decrypt(encrypted)
    if (!xml) return new Response("forbidden", { status: 401 })
    const fields = readEnvelope(xml)
    if (!fields) return new Response("invalid body", { status: 400 })
    const type = fields.get("MsgType")
    if (type !== "text") return new Response("success")
    const rawChannel = fields.get("FromUserName")
    const rawThread = fields.get("MsgId")
    const text = (fields.get("Content") ?? "").trim()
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
      errcode?: unknown
      errmsg?: string
      access_token?: string
      expires_in?: number
    }
    checkWeComCode(data.errcode, "WeCom token", res.status)
    if (!data.access_token) throw new Error("WeCom token failed: missing access_token")
    return { token: data.access_token, ttlSeconds: data.expires_in }
  }
}
