import { providerFailure } from "../adapter"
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
    await res.body?.cancel?.().catch(() => undefined)
    return { receipt: res.headers.get("x-line-request-id") ?? String(res.status) }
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
        admit({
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
