import { DeliveryRejectedError, nonBlankExternalID, providerFailure } from "../adapter"
import { webhookDefaults } from "@opencorvus-ai/channel-config"
import { ListenerOwner, type Admit } from "./listener-owner"
import { createHmac } from "node:crypto"
import type { ChannelAdapter, MessageHandler } from "../adapter"
import { safeEqual } from "./callback-crypto"
import { path, type Serve } from "./http"
import { isRecord } from "@opencorvus-ai/util/is-record"

type Body = {
  events?: Array<{
    type?: string
    replyToken?: string
    timestamp?: number
    source?: {
      userId?: string
      groupId?: string
      roomId?: string
    }
    message?: {
      id?: string
      type?: string
      text?: string
    }
  }>
}

export class LineAdapter implements ChannelAdapter {
  readonly media = { kind: "url", send: this.uploadImageUrl.bind(this) } as const
  readonly platform = "line"
  private handler?: MessageHandler
  private token: string
  private host: string
  private port: number
  private hook: string
  private secret?: string
  readonly durableIngress = true
  private readonly listener: ListenerOwner

  constructor(opts: { token: string; host?: string; port?: number; path?: string; secret?: string; serve?: Serve }) {
    this.token = opts.token
    this.host = opts.host ?? webhookDefaults.line.host
    this.port = opts.port ?? webhookDefaults.line.port
    this.hook = path(opts.path, webhookDefaults.line.path)
    if (opts.secret !== undefined && !opts.secret.trim()) {
      throw new Error("LINE channel secret must not be blank")
    }
    this.secret = opts.secret?.trim() || undefined
    this.listener = new ListenerOwner(opts.serve)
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
    console.log(`[LINE] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
  }

  async sendMessage(channel: string, _thread: string, text: string) {
    return this.push(channel, [{ type: "text", text }])
  }

  async uploadImageUrl(channel: string, _thread: string, url: string, filename: string, title?: string) {
    const caption = title && title !== filename ? title : undefined
    return this.push(channel, [
      ...(caption ? [{ type: "text", text: caption }] : []),
      {
        type: "image",
        originalContentUrl: url,
        previewImageUrl: url,
      },
    ])
  }

  private async push(channel: string, messages: Array<Record<string, unknown>>) {
    const res = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: channel,
        messages,
      }),
      signal: this.listener.requestSignal(),
    })
    if (!res.ok) throw await providerFailure(res, "LINE send")
    const raw = await res.text()
    if (!raw.trim()) {
      throw new Error("LINE push acknowledgement body was empty")
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error("LINE push returned a non-JSON acknowledgement body")
    }
    if (!isRecord(parsed)) {
      throw new Error("LINE push returned a non-object acknowledgement body")
    }
    if (
      nonBlankExternalID(parsed.message) ||
      (Array.isArray(parsed.details) && parsed.details.some((entry) => isRecord(entry) && nonBlankExternalID(entry.message)))
    ) {
      throw new DeliveryRejectedError("LINE push rejected delivery")
    }
    const sentMessages = Array.isArray(parsed.sentMessages) ? parsed.sentMessages : undefined
    const rawFirstSent = sentMessages && isRecord(sentMessages[0]) ? sentMessages[0].id : undefined
    const firstSentID = typeof rawFirstSent === "string" && /\S/.test(rawFirstSent) ? rawFirstSent : undefined
    if (firstSentID) {
      return { receipt: firstSentID, providerID: firstSentID }
    }
    const rawRequestID = res.headers.get("x-line-request-id")
    const requestID = typeof rawRequestID === "string" && /\S/.test(rawRequestID) ? rawRequestID : undefined
    if (requestID) {
      return { receipt: requestID }
    }
    throw new Error("LINE push acknowledgement omitted delivery identity")
  }

  private async route(req: Request, admit: Admit) {
    const url = new URL(req.url)
    if (url.pathname !== this.hook) return new Response("Not Found", { status: 404 })
    if (req.method === "GET") return new Response("ok")
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 })

    const rawBytes = Buffer.from(await req.arrayBuffer())
    if (!this.secret) return Response.json({ error: "missing channel secret" }, { status: 401 })

    const digest = createHmac("sha256", this.secret).update(rawBytes).digest("base64")
    const sig = req.headers.get("x-line-signature")
    if (!sig || !safeEqual(sig, digest)) return Response.json({ error: "invalid signature" }, { status: 401 })

    let parsed: unknown
    try {
      parsed = JSON.parse(rawBytes.toString("utf8"))
    } catch {
      return Response.json({ error: "malformed JSON" }, { status: 400 })
    }
    if (!isRecord(parsed)) return Response.json({ error: "malformed JSON" }, { status: 400 })
    const rawEvents = parsed.events
    if (rawEvents !== undefined && !Array.isArray(rawEvents)) {
      return Response.json({ error: "LINE webhook events must be an array" }, { status: 400 })
    }
    const normalized: Array<{
      id: string
      platform: "line"
      channel: string
      thread: string
      user: string
      text: string
    }> = []
    for (const event of Array.isArray(rawEvents) ? rawEvents : []) {
      if (!isRecord(event)) return Response.json({ error: "LINE webhook event must be an object" }, { status: 400 })
      if (event.type !== "message") continue
      if (!isRecord(event.message)) return Response.json({ error: "LINE message event requires a message object" }, { status: 400 })
      if (event.message.type !== "text") continue
      if (event.message.text !== undefined && typeof event.message.text !== "string") {
        return Response.json({ error: "LINE text message field 'text' must be a string" }, { status: 400 })
      }
      if (event.message.id !== undefined && typeof event.message.id !== "string") {
        return Response.json({ error: "LINE text message field 'id' must be a string" }, { status: 400 })
      }
      if (event.source !== undefined && !isRecord(event.source)) {
        return Response.json({ error: "LINE event field 'source' must be an object" }, { status: 400 })
      }
      const source = isRecord(event.source) ? event.source : undefined
      if (
        (source?.groupId !== undefined && typeof source.groupId !== "string") ||
        (source?.roomId !== undefined && typeof source.roomId !== "string") ||
        (source?.userId !== undefined && typeof source.userId !== "string")
      ) {
        return Response.json({ error: "LINE event source identifiers must be strings" }, { status: 400 })
      }
      const rawGroupId = source?.groupId
      const rawRoomId = source?.roomId
      const rawUserId = source?.userId
      const rawChannel = rawGroupId ?? rawRoomId ?? rawUserId
      const rawThread = event.message.id
      const text = typeof event.message.text === "string" ? event.message.text.trim() : ""
      if (!text) continue
      if (
        (rawGroupId !== undefined && !nonBlankExternalID(rawGroupId)) ||
        (rawRoomId !== undefined && !nonBlankExternalID(rawRoomId)) ||
        (rawUserId !== undefined && !nonBlankExternalID(rawUserId)) ||
        (rawThread !== undefined && !nonBlankExternalID(rawThread))
      ) {
        return Response.json({ error: "LINE message identifiers must not be blank" }, { status: 400 })
      }
      const channel = nonBlankExternalID(rawChannel)
      const user = nonBlankExternalID(rawUserId) ?? "unknown"
      const thread = nonBlankExternalID(rawThread)
      if (!channel || !thread) continue
      normalized.push({
        id: thread,
        platform: this.platform,
        channel,
        thread,
        user,
        text,
      })
    }

    const admissions = normalized.map((message) => admit(message))
    return (await Promise.all(admissions)).find(Boolean) ?? Response.json({ ok: true })
  }
}
