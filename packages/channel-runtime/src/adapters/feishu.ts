import { optionalProviderReceipt, providerFailure, providerError, requiredProviderID } from "../adapter"
import { feishuVerificationError, webhookDefaults } from "@opencorvus-ai/channel-config"
import { ListenerOwner, type Admit } from "./listener-owner"
import type { ChannelAdapter, MessageHandler } from "../adapter"
import { safeEqual } from "./callback-crypto"
import { createSingleFlightTokenCache, path, type Serve } from "./http"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { readStrictJsonRequest } from "@opencorvus-ai/util/strict-json"

type Payload = {
  msg_type: "text" | "image"
  content: string
}

type Body = {
  challenge?: string
  type?: string
  token?: string
  header?: {
    event_type?: string
    token?: string
  }
  event?: {
    sender?: {
      sender_id?: {
        open_id?: string
        user_id?: string
      }
      sender_type?: string
    }
    message?: {
      chat_id?: string
      message_id?: string
      root_id?: string
      parent_id?: string
      message_type?: string
      content?: string
    }
  }
}

function parse(raw: string) {
  const text = raw.trim()
  if (!text) return ""
  if (!text.startsWith("{")) return text
  try {
    const data: unknown = JSON.parse(text)
    return isRecord(data) && typeof data.text === "string" ? data.text : undefined
  } catch {
    return undefined
  }
}

function clean(text: string) {
  return text.replace(/^(?:@_user_\d+\s*|<at\b[^>]*>.*?<\/at>\s*)+/is, "").trim()
}

function assertFeishuOk(data: { code?: number }, action: string, status: number) {
  if (typeof data.code === "number" && data.code !== 0) {
    throw providerError(`Feishu ${action}`, status, data.code)
  }
}

export class FeishuAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", prepare: this.prepareImage.bind(this), send: this.uploadImage.bind(this) } as const
  readonly platform = "feishu"

  private handler?: MessageHandler
  private appId: string
  private appSecret: string
  private host: string
  private port: number
  private path: string
  private verificationToken: string
  readonly durableIngress = true
  private readonly listener: ListenerOwner
  private readonly tenant: () => Promise<string>

  constructor(opts: {
    appId: string
    appSecret: string
    host?: string
    port?: number
    path?: string
    verificationToken: string
    serve?: Serve
  }) {
    this.appId = opts.appId
    this.appSecret = opts.appSecret
    this.host = opts.host ?? webhookDefaults.feishu.host
    this.port = opts.port ?? webhookDefaults.feishu.port
    this.path = path(opts.path, webhookDefaults.feishu.path)
    this.verificationToken = opts.verificationToken
    this.listener = new ListenerOwner(opts.serve)
    this.tenant = createSingleFlightTokenCache(() => this.fetchTenantToken(), 7200)
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }

  async start(signal?: AbortSignal): Promise<void> {
    if (!this.verificationToken?.trim()) throw new Error(feishuVerificationError)
    const server = this.listener.start(
      {
        hostname: this.host,
        port: this.port,
        fetch: (req, admit) => this.route(req, admit),
      },
      signal,
      this.handler,
    )
    console.log(`[Feishu] Webhook listening at http://${server.hostname}:${server.port}${this.path}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
  }

  async sendMessage(channel: string, thread: string, text: string) {
    return (await this.prepareSend(channel, thread, text))()
  }

  async prepareSend(_channel: string, thread: string, text: string) {
    if (!thread) throw new Error("Feishu reply failed: missing thread")
    const token = await this.tenant()
    const payload: Payload = {
      msg_type: "text",
      content: JSON.stringify({ text }),
    }
    return () => this.reply(token, thread, payload)
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    return (await this.prepareImage(channel, thread, imageBuffer, filename, title))()
  }

  private async prepareImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    if (!thread) throw new Error("Feishu reply failed: missing thread")
    const token = await this.tenant()
    const form = new FormData()
    form.set("image_type", "message")
    form.set("image", new Blob([Uint8Array.from(imageBuffer)]), filename)

    const imageRes = await fetch("https://open.feishu.cn/open-apis/im/v1/images", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: form,
      signal: this.listener.requestSignal(),
    })
    if (!imageRes.ok) {
      throw await providerFailure(imageRes, "Feishu upload image", true)
    }
    const imageData = (await imageRes.json()) as {
      code?: number
      msg?: string
      data?: {
        image_key?: string
      }
    }
    assertFeishuOk(imageData, "upload image", imageRes.status)
    const imageKey = imageData.data?.image_key
    if (!imageKey) throw new Error("Feishu upload image failed: missing image_key")

    const payload: Payload = {
      msg_type: "image",
      content: JSON.stringify({ image_key: imageKey }),
    }
    return async () => {
      const receipt = await this.reply(token, thread, payload)
      if (title && title !== filename) {
        try {
          await this.sendMessage(channel, thread, title)
        } catch (error) {
          console.warn("[Feishu] image delivered but optional title follow-up failed:", error)
        }
      }
      return receipt
    }
  }

  async startThread(channel: string, text: string): Promise<string> {
    const token = await this.tenant()
    const id = await this.create(token, channel, {
      msg_type: "text",
      content: JSON.stringify({ text }),
    })
    return id
  }

  private async route(req: Request, admit: Admit) {
    const url = new URL(req.url)
    if (url.pathname !== this.path) return new Response("Not Found", { status: 404 })
    if (req.method === "GET") return new Response("ok")
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 })

    const decoded = await readStrictJsonRequest(req)
    if (!decoded.ok) {
      return Response.json(
        { error: decoded.code === "invalid_json" || decoded.code === "invalid_utf8" ? "invalid body" : decoded.message },
        { status: 400 },
      )
    }
    const parsed: unknown = decoded.value
    if (!isRecord(parsed)) return Response.json({ error: "invalid body" }, { status: 400 })
    const body = parsed as Body

    if (body.header !== undefined && !isRecord(body.header)) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    if (body.header?.token !== undefined && typeof body.header.token !== "string") {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    const token =
      body.header?.token !== undefined
        ? body.header.token
        : typeof body.token === "string"
          ? body.token
          : undefined
    if (!token || !safeEqual(token, this.verificationToken)) {
      return Response.json({ error: "invalid token" }, { status: 401 })
    }

    const challenge = typeof body.challenge === "string" ? body.challenge : undefined
    if (body.type === "url_verification" && challenge) return Response.json({ challenge })
    if (challenge) return Response.json({ challenge })

    const eventType = body.header?.event_type
    if (eventType !== "im.message.receive_v1") return Response.json({ ok: true })

    if (body.event !== undefined && !isRecord(body.event)) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    if (body.event?.sender !== undefined && !isRecord(body.event.sender)) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    const rawMsg = body.event?.message
    if (rawMsg !== undefined && !isRecord(rawMsg)) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    if (!rawMsg) return Response.json({ ok: true })
    if (
      (rawMsg.chat_id !== undefined && (typeof rawMsg.chat_id !== "string" || !rawMsg.chat_id.trim())) ||
      (rawMsg.message_id !== undefined && (typeof rawMsg.message_id !== "string" || !rawMsg.message_id.trim())) ||
      (rawMsg.root_id !== undefined && (typeof rawMsg.root_id !== "string" || !rawMsg.root_id.trim())) ||
      (rawMsg.parent_id !== undefined && (typeof rawMsg.parent_id !== "string" || !rawMsg.parent_id.trim())) ||
      (rawMsg.message_type !== undefined && typeof rawMsg.message_type !== "string") ||
      (rawMsg.content !== undefined && typeof rawMsg.content !== "string")
    ) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    const msg = rawMsg as NonNullable<NonNullable<Body["event"]>["message"]>
    const chatID = msg.chat_id?.trim()
    const messageID = msg.message_id?.trim()
    if (!chatID || !messageID) return Response.json({ ok: true })
    if (msg.message_type && msg.message_type !== "text") return Response.json({ ok: true })
    if (body.event?.sender?.sender_type === "app") return Response.json({ ok: true })

    const content = parse(msg.content ?? "")
    if (content === undefined) return Response.json({ error: "invalid body" }, { status: 400 })
    const text = clean(content)
    if (!text) return Response.json({ ok: true })

    const nonEmpty = (value: unknown): string | undefined =>
      typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
    const user =
      nonEmpty(body.event?.sender?.sender_id?.open_id) ??
      nonEmpty(body.event?.sender?.sender_id?.user_id) ??
      "unknown"
    const thread = nonEmpty(msg.root_id) ?? nonEmpty(msg.parent_id) ?? messageID

    const failure = await admit({
      id: messageID,
      platform: this.platform,
      channel: chatID,
      thread,
      user,
      text,
    })
    if (failure) return failure

    return Response.json({ ok: true })
  }

  private async fetchTenantToken() {
    const res = await fetch("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app_id: this.appId,
        app_secret: this.appSecret,
      }),
      signal: this.listener.requestSignal(),
    })
    if (!res.ok) throw await providerFailure(res, "Feishu tenant token", true)

    const data = (await res.json()) as {
      code?: number
      msg?: string
      tenant_access_token?: string
      expire?: number
    }
    assertFeishuOk(data, "tenant token", res.status)
    if (!data.tenant_access_token) throw new Error("Feishu tenant token failed: missing tenant_access_token")
    return { token: data.tenant_access_token, ttlSeconds: data.expire }
  }

  private async reply(token: string, thread: string, payload: Payload) {
    const res = await fetch(`https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(thread)}/reply`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
      signal: this.listener.requestSignal(),
    })
    if (!res.ok) {
      throw await providerFailure(res, "Feishu reply")
    }
    const raw = await res.text()
    if (!raw.trim()) throw new Error("Missing Feishu reply acknowledgement")
    let data: { code?: number; msg?: string; data?: { message_id?: string } }
    try {
      data = JSON.parse(raw) as { code?: number; msg?: string }
    } catch {
      throw new Error("Feishu reply failed: invalid JSON response")
    }
    assertFeishuOk(data, "reply", res.status)
    if (data.code !== 0) throw new Error("Missing Feishu reply acknowledgement")
    return optionalProviderReceipt(data.data?.message_id, "code=0")
  }

  private async create(token: string, channel: string, payload: Payload) {
    const res = await fetch("https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        receive_id: channel,
        ...payload,
      }),
      signal: this.listener.requestSignal(),
    })
    if (!res.ok) throw await providerFailure(res, "Feishu create message")

    const data = (await res.json()) as {
      code?: number
      msg?: string
      data?: {
        message_id?: string
      }
    }
    assertFeishuOk(data, "create message", res.status)
    return requiredProviderID(data.data?.message_id, "Feishu create message failed: missing message_id")
  }
}
