import { splitText } from "../message-formatter"
import { webhookDefaults } from "@opencorvus-ai/channel-config"
import { ListenerOwner } from "./listener-owner"
import { createHmac } from "node:crypto"
import type { ChannelAdapter, MessageHandler } from "../adapter"
import { safeEqual } from "./callback-crypto"
import { isRecord, path, type Serve } from "./http"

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
  readonly platform = "line"
  readonly textLimit = 5000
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
    this.secret = opts.secret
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
        fetch: (req) => this.route(req),
      },
      signal,
    )
    console.log(`[LINE] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
  }

  async sendMessage(channel: string, _thread: string, text: string): Promise<void> {
    for (const part of splitText(text, this.textLimit)) await this.push(channel, [{ type: "text", text: part }])
  }

  async uploadImage(
    channel: string,
    thread: string,
    _imageBuffer: Buffer,
    filename: string,
    title?: string,
  ): Promise<void> {
    const text =
      title && title !== filename
        ? `${title}\n(image upload not supported in LINE text MVP)`
        : `Image "${filename}" generated (upload is not supported in LINE text MVP).`
    await this.sendMessage(channel, thread, text)
  }

  async uploadImageUrl(channel: string, _thread: string, url: string, filename: string, title?: string): Promise<void> {
    const parts = title && title !== filename ? splitText(title, this.textLimit) : []
    const caption = parts.pop()
    for (const part of parts) await this.sendMessage(channel, _thread, part)
    await this.push(channel, [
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
    if (!res.ok) throw new Error(`LINE send failed: ${res.status} ${await res.text()}`)
    await res.body?.cancel?.().catch(() => undefined)
  }

  private async route(req: Request) {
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
    const body = parsed as Body
    const admissions: Promise<Response | undefined>[] = []
    for (const event of Array.isArray(body.events) ? body.events : []) {
      if (!isRecord(event)) continue
      if (event.type !== "message") continue
      if (event.message?.type !== "text") continue
      const channel = event.source?.groupId ?? event.source?.roomId ?? event.source?.userId
      const user = event.source?.userId ?? "unknown"
      const thread = event.message?.id
      const text = (event.message?.text ?? "").trim()
      if (!channel || !user || !thread || !text) continue
      admissions.push(
        this.listener.admit(this.handler, {
          id: thread,
          platform: this.platform,
          channel,
          thread,
          user,
          text,
        }),
      )
    }

    return (await Promise.all(admissions)).find(Boolean) ?? Response.json({ ok: true })
  }
}
