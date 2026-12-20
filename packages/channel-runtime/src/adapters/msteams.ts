import { webhookDefaults } from "@opencorvus-ai/channel-config"
import { ListenerOwner } from "./listener-owner"
import { ReplyPendingError, type ReplyDestination, type ChannelAdapter, type MessageHandler } from "../adapter"
import { base, createSingleFlightTokenCache, isRecord, path, setBoundedMapEntry, type Serve } from "./http"
import { MSTeamsActivityAuth } from "./msteams-auth"

type Activity = {
  type?: string
  channelId?: string
  id?: string
  text?: string
  serviceUrl?: string
  conversation?: {
    id?: string
  }
  from?: {
    id?: string
  }
  recipient?: {
    id?: string
  }
  replyToId?: string
}

type Session = {
  serviceUrl: string
  conversationId: string
}

export class MSTeamsAdapter implements ChannelAdapter {
  private static readonly MAX_SESSIONS = 2_000
  readonly platform = "msteams"
  private handler?: MessageHandler
  private appId: string
  private appSecret: string
  private host: string
  private port: number
  private hook: string
  readonly durableIngress = true
  private readonly listener: ListenerOwner
  private session = new Map<string, Session>()
  private activityAuth: MSTeamsActivityAuth
  private readonly auth: () => Promise<string>

  constructor(opts: { appId: string; appSecret: string; host?: string; port?: number; path?: string; serve?: Serve }) {
    this.appId = opts.appId
    this.appSecret = opts.appSecret
    this.host = opts.host ?? webhookDefaults.msteams.host
    this.port = opts.port ?? webhookDefaults.msteams.port
    this.hook = path(opts.path, webhookDefaults.msteams.path)
    this.listener = new ListenerOwner(opts.serve)
    this.activityAuth = new MSTeamsActivityAuth({ appId: this.appId })
    this.auth = createSingleFlightTokenCache(() => this.fetchToken(), 3600)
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
    console.log(`[MSTeams] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
    this.session.clear()
  }

  async sendMessage(channel: string, thread: string, text: string): Promise<void> {
    await this.send(channel, text, thread)
  }

  async startThread(channel: string, text: string): Promise<string> {
    const id = await this.send(channel, text)
    if (!id) throw new Error("msteams missing thread identity")
    return id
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
        ? `${title}\n(image upload not supported in MS Teams text MVP)`
        : `Image "${filename}" generated (upload is not supported in MS Teams text MVP).`
    await this.sendMessage(channel, thread, text)
  }

  async uploadImageUrl(channel: string, thread: string, url: string, filename: string, title?: string): Promise<void> {
    await this.post(channel, {
      type: "message",
      from: { id: this.appId },
      conversation: { id: this.session.get(channel)?.conversationId ?? channel },
      ...(thread ? { replyToId: thread } : {}),
      ...(title ? { text: title } : {}),
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.hero",
          content: {
            title: title ?? filename,
            images: [{ url }],
          },
        },
      ],
    })
  }

  private async send(channel: string, text: string, thread?: string) {
    return this.post(channel, {
      type: "message",
      from: { id: this.appId },
      conversation: { id: this.session.get(channel)?.conversationId ?? channel },
      text,
      ...(thread ? { replyToId: thread } : {}),
    })
  }

  replyDestination(channel: string): ReplyDestination {
    if (!this.session.has(channel)) return { status: "pending", reason: "missing", context: "serviceUrl" }
    return { status: "ready" }
  }

  private async post(channel: string, payload: Record<string, unknown>) {
    const session = this.session.get(channel)
    if (!session)
      throw new ReplyPendingError(this.platform, channel, {
        status: "pending",
        reason: "missing",
        context: "serviceUrl",
      })
    const token = await this.auth()
    const res = await fetch(
      `${base(session.serviceUrl)}/v3/conversations/${encodeURIComponent(session.conversationId)}/activities`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: this.listener.requestSignal(),
      },
    )
    if ([404, 410].includes(res.status)) {
      await res.body?.cancel()
      if (this.session.get(channel) === session) this.session.delete(channel)
      throw new ReplyPendingError(this.platform, channel, {
        status: "pending",
        reason: "expired",
        context: "serviceUrl",
      })
    }
    if (!res.ok) throw new Error(`MS Teams send failed: ${res.status} ${await res.text()}`)
    const data = (await res.json()) as { id?: string }
    return data.id
  }

  private async route(req: Request) {
    const url = new URL(req.url)
    if (url.pathname !== this.hook) return new Response("Not Found", { status: 404 })
    if (req.method === "GET") return new Response("ok")
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 })

    // Malformed JSON → 400 below
    const parsed: unknown = await req.json().catch(() => undefined)
    if (!isRecord(parsed)) return Response.json({ error: "invalid body" }, { status: 400 })
    const body = parsed as Activity
    if (!(await this.activityAuth.verify(req, body))) {
      return Response.json({ error: "invalid auth" }, { status: 401 })
    }
    if (body.type !== "message") return Response.json({ ok: true })

    const channel = body.conversation?.id
    const serviceUrl = body.serviceUrl
    const user = body.from?.id
    const thread = body.replyToId ?? body.id
    const text = (body.text ?? "").trim()
    if (!body.id || !channel || !serviceUrl || !user || !thread || !text) return Response.json({ ok: true })
    if (user === this.appId) return Response.json({ ok: true })

    setBoundedMapEntry(this.session, channel, { serviceUrl, conversationId: channel }, MSTeamsAdapter.MAX_SESSIONS)

    const failure = await this.listener.admit(this.handler, {
      id: body.id,
      platform: this.platform,
      channel,
      thread,
      user,
      text,
    })
    if (failure) return failure

    return Response.json({ ok: true })
  }

  private async fetchToken() {
    const body = new URLSearchParams()
    body.set("grant_type", "client_credentials")
    body.set("client_id", this.appId)
    body.set("client_secret", this.appSecret)
    body.set("scope", "https://api.botframework.com/.default")
    const res = await fetch("https://login.microsoftonline.com/botframework.com/oauth2/v2.0/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
      signal: this.listener.requestSignal(),
    })
    if (!res.ok) throw new Error(`MS Teams token failed: ${res.status} ${await res.text()}`)
    const data = (await res.json()) as {
      access_token?: string
      expires_in?: number
    }
    if (!data.access_token) throw new Error("MS Teams token failed: missing access token")
    return { token: data.access_token, ttlSeconds: data.expires_in }
  }
}
