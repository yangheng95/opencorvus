import { DeliveryRejectedError, nonBlankExternalID, providerReceipt, providerFailure, requiredProviderID } from "../adapter"
import { webhookDefaults } from "@opencorvus-ai/channel-config"
import { ListenerOwner, type Admit } from "./listener-owner"
import { createHmac } from "node:crypto"
import type { ChannelAdapter, IncomingMessage, MessageHandler } from "../adapter"
import { safeEqual } from "./callback-crypto"
import { path, type Serve } from "./http"
import { isRecord } from "@opencorvus-ai/util/is-record"

function normalizeBatch(body: unknown): IncomingMessage[] | undefined {
  if (!isRecord(body) || (body.entry !== undefined && !Array.isArray(body.entry))) return
  const batch: IncomingMessage[] = []
  for (const entry of body.entry ?? []) {
    if (!isRecord(entry) || (entry.changes !== undefined && !Array.isArray(entry.changes))) return
    for (const change of entry.changes ?? []) {
      if (!isRecord(change)) return
      if (change.value === undefined) continue
      if (!isRecord(change.value)) return
      const messages = change.value.messages
      if (messages === undefined) continue // Delivery status updates carry no messages.
      if (!Array.isArray(messages)) return
      for (const item of messages) {
        if (!isRecord(item) || typeof item.type !== "string") return
        if (item.type !== "text") continue
        const { id, from, context, text } = item
        if (
          typeof id !== "string" ||
          !id.trim() ||
          typeof from !== "string" ||
          !from.trim() ||
          (context !== undefined && !isRecord(context)) ||
          (context?.id !== undefined && (typeof context.id !== "string" || !context.id.trim())) ||
          !isRecord(text) ||
          typeof text.body !== "string"
        )
          return
        const content = text.body.trim()
        if (!content) continue
        const trimmedID = id.trim()
        const trimmedFrom = from.trim()
        const trimmedContextID = context?.id?.trim()
        batch.push({
          id: trimmedID,
          platform: "whatsapp",
          channel: trimmedFrom,
          thread: trimmedContextID ?? trimmedID,
          replyTo: trimmedID,
          user: trimmedFrom,
          text: content,
        })
      }
    }
  }
  return batch
}

export class WhatsappAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", prepare: this.prepareImage.bind(this), send: this.uploadImage.bind(this) } as const
  readonly platform = "whatsapp"
  private handler?: MessageHandler
  private token: string
  private numberId: string
  private appSecret: string
  private host: string
  private port: number
  private hook: string
  private verifyToken: string
  private api: string
  readonly durableIngress = true
  private readonly listener: ListenerOwner

  constructor(opts: {
    token: string
    numberId: string
    appSecret: string
    host?: string
    port?: number
    path?: string
    verifyToken: string
    graphVersion?: string
    serve?: Serve
  }) {
    this.token = opts.token
    this.numberId = opts.numberId
    this.appSecret = opts.appSecret
    this.verifyToken = opts.verifyToken
    if (!this.appSecret.trim()) throw new Error("WhatsApp app secret is required")
    if (!this.verifyToken.trim()) throw new Error("WhatsApp verify token is required")
    this.host = opts.host ?? webhookDefaults.whatsapp.host
    this.port = opts.port ?? webhookDefaults.whatsapp.port
    this.hook = path(opts.path, webhookDefaults.whatsapp.path)
    const graphVersion = (opts.graphVersion ?? "v21.0").trim()
    if (!/^v\d+\.\d+$/.test(graphVersion)) {
      throw new Error(`Invalid WhatsApp graphVersion: ${opts.graphVersion}`)
    }
    this.api = `https://graph.facebook.com/${graphVersion}`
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
    console.log(`[WhatsApp] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
  }

  async sendMessage(channel: string, thread: string, text: string) {
    return providerReceipt(await this.send(channel, text, thread))
  }

  async startThread(channel: string, text: string): Promise<string> {
    return requiredProviderID(await this.send(channel, text), "whatsapp missing thread identity")
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    return (await this.prepareImage(channel, thread, imageBuffer, filename, title))()
  }

  private async prepareImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    const form = new FormData()
    form.set("messaging_product", "whatsapp")
    form.set("file", new Blob([Uint8Array.from(imageBuffer)]), filename)

    const uploaded = await fetch(`${this.api}/${encodeURIComponent(this.numberId)}/media`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
      body: form,
      signal: this.listener.requestSignal(),
    })
    if (!uploaded.ok) throw await providerFailure(uploaded, "WhatsApp upload image", true)

    const data = (await uploaded.json()) as { id?: string }
    if (!data.id) throw new Error("WhatsApp upload image failed: missing media id")
    return async () => {
      const res = await fetch(`${this.api}/${encodeURIComponent(this.numberId)}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: channel,
          context: thread ? { message_id: thread } : undefined,
          type: "image",
          image: {
            id: data.id,
            caption: title ?? filename,
          },
        }),
        signal: this.listener.requestSignal(),
      })
      if (!res.ok) throw await providerFailure(res, "WhatsApp send image")
      return providerReceipt(this.parseMessageID(await res.json()))
    }
  }

  private parseMessageID(parsed: unknown): string | undefined {
    if (!isRecord(parsed)) throw new Error("WhatsApp send returned non-object response")
    if (parsed.error !== undefined && parsed.error !== null) {
      throw new DeliveryRejectedError("WhatsApp response included provider error")
    }
    const first: unknown = Array.isArray(parsed.messages) ? parsed.messages[0] : undefined
    return isRecord(first) ? nonBlankExternalID(first.id) : undefined
  }

  private async send(channel: string, text: string, thread?: string) {
    const res = await fetch(`${this.api}/${encodeURIComponent(this.numberId)}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: channel,
        context: thread ? { message_id: thread } : undefined,
        type: "text",
        text: {
          body: text,
          preview_url: false,
        },
      }),
      signal: this.listener.requestSignal(),
    })
    if (!res.ok) throw await providerFailure(res, "WhatsApp send message")
    return this.parseMessageID(await res.json())
  }

  private async route(req: Request, admit: Admit) {
    const url = new URL(req.url)
    if (url.pathname !== this.hook) return new Response("Not Found", { status: 404 })
    if (req.method === "GET") return this.challenge(url)
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 })

    const rawBytes = Buffer.from(await req.arrayBuffer())
    if (!this.valid(req, rawBytes)) return Response.json({ error: "invalid signature" }, { status: 401 })

    let parsed: unknown
    try {
      parsed = JSON.parse(rawBytes.toString("utf8"))
    } catch {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    const batch = normalizeBatch(parsed)
    if (!batch) return Response.json({ error: "invalid body" }, { status: 400 })
    const admissions = batch.map((message) => admit(message))
    return (await Promise.all(admissions)).find(Boolean) ?? Response.json({ ok: true })
  }

  private challenge(url: URL) {
    const mode = url.searchParams.get("hub.mode")
    const token = url.searchParams.get("hub.verify_token")
    const challenge = url.searchParams.get("hub.challenge")
    if (mode !== "subscribe") return new Response("ok")
    if (!token || !safeEqual(token, this.verifyToken)) return new Response("forbidden", { status: 401 })
    if (!challenge) return Response.json({ error: "missing hub.challenge" }, { status: 400 })
    return new Response(challenge)
  }

  private valid(req: Request, raw: Buffer) {
    const signature = req.headers.get("x-hub-signature-256")
    if (!signature) return false
    const expected = `sha256=${createHmac("sha256", this.appSecret).update(raw).digest("hex")}`
    return safeEqual(signature.toLowerCase(), expected)
  }
}
