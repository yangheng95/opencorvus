import { nonBlankExternalID, providerReceipt, providerFailure, requiredProviderID } from "../adapter"
import { webhookDefaults } from "@opencorvus-ai/channel-config"
import { ListenerOwner, type Admit } from "./listener-owner"
import { ReplyPendingError, type ReplyDestination, type ChannelAdapter, type MessageHandler } from "../adapter"
import { base, createSingleFlightTokenCache, httpWebhookUrl, path, setBoundedMapEntry, type Serve } from "./http"
import { isRecord } from "@opencorvus-ai/util/is-record"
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
  readonly media = { kind: "url", prepare: this.prepareImage.bind(this), send: this.uploadImageUrl.bind(this) } as const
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
    this.appId = opts.appId.trim()
    this.appSecret = opts.appSecret.trim()
    if (!this.appId) throw new Error("MS Teams appId is required")
    if (!this.appSecret) throw new Error("MS Teams appSecret is required")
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
        fetch: (req, admit) => this.route(req, admit),
      },
      signal,
      this.handler,
    )
    console.log(`[MSTeams] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    const closing = this.listener.stop()
    this.session.clear()
    await closing
  }

  async sendMessage(channel: string, thread: string, text: string) {
    return (await this.prepareSend(channel, thread, text))()
  }

  async prepareSend(channel: string, thread: string, text: string) {
    const send = await this.preparePost(channel, { text, ...(thread ? { replyToId: thread } : {}) })
    return async () => providerReceipt(await send())
  }

  async startThread(channel: string, text: string): Promise<string> {
    return requiredProviderID(await (await this.preparePost(channel, { text }))(), "msteams missing thread identity")
  }

  async uploadImageUrl(channel: string, thread: string, url: string, filename: string, title?: string) {
    return (await this.prepareImage(channel, thread, url, filename, title))()
  }

  private async prepareImage(channel: string, thread: string, url: string, filename: string, title?: string) {
    const send = await this.preparePost(channel, {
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
    return async () => providerReceipt(await send())
  }

  replyDestination(channel: string): ReplyDestination {
    if (!this.session.has(channel)) return { status: "pending", reason: "missing", context: "serviceUrl" }
    return { status: "ready" }
  }

  private async preparePost(channel: string, payload: Record<string, unknown>) {
    const session = this.session.get(channel)
    if (!session)
      throw new ReplyPendingError(this.platform, channel, {
        status: "pending",
        reason: "missing",
        context: "serviceUrl",
      })
    const token = await this.auth()
    const url = `${base(session.serviceUrl)}/v3/conversations/${encodeURIComponent(session.conversationId)}/activities`
    const body = JSON.stringify({
      type: "message",
      from: { id: this.appId },
      conversation: { id: session.conversationId },
      ...payload,
    })
    return async () => {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body,
        signal: this.listener.requestSignal(),
      })
      if ([404, 410].includes(res.status)) {
        await res.body?.cancel()
        if (this.session.get(channel) === session) this.session.delete(channel)
        throw new ReplyPendingError(this.platform, channel, {
          status: "pending",
          reason: "expired",
          context: "serviceUrl",
        })
      }
      if (!res.ok) throw await providerFailure(res, "MS Teams send")
      const data: unknown = await res.json()
      if (!isRecord(data)) throw new Error("MS Teams send returned a non-object acknowledgement body")
      return typeof data.id === "string" ? data.id : undefined
    }
  }

  private async route(req: Request, admit: Admit) {
    const url = new URL(req.url)
    if (url.pathname !== this.hook) return new Response("Not Found", { status: 404 })
    if (req.method === "GET") return new Response("ok")
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 })

    // Malformed JSON → verify auth first so unauthenticated requests return 401 rather than a 400 parse oracle.
    const parsed: unknown = await req.json().catch(() => undefined)
    if (!isRecord(parsed)) {
      if (!(await this.activityAuth.verify(req, {} as Activity))) {
        return Response.json({ error: "invalid auth" }, { status: 401 })
      }
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    const body = parsed as Activity
    if (!(await this.activityAuth.verify(req, body))) {
      return Response.json({ error: "invalid auth" }, { status: 401 })
    }
    if (body.type !== "message") return Response.json({ ok: true })

    if (
      (body.conversation !== undefined && !isRecord(body.conversation)) ||
      (body.from !== undefined && !isRecord(body.from)) ||
      (body.id !== undefined && (typeof body.id !== "string" || !nonBlankExternalID(body.id))) ||
      (body.conversation?.id !== undefined &&
        (typeof body.conversation.id !== "string" || !nonBlankExternalID(body.conversation.id))) ||
      (body.from?.id !== undefined && (typeof body.from.id !== "string" || !nonBlankExternalID(body.from.id))) ||
      (body.serviceUrl !== undefined && (typeof body.serviceUrl !== "string" || !nonBlankExternalID(body.serviceUrl))) ||
      (body.replyToId !== undefined && typeof body.replyToId !== "string")
    ) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }

    const id = nonBlankExternalID(body.id)
    const channel = nonBlankExternalID(body.conversation?.id)
    const rawServiceUrl = nonBlankExternalID(body.serviceUrl)
    const serviceUrl = rawServiceUrl ? httpWebhookUrl(rawServiceUrl) : undefined
    if (rawServiceUrl && !serviceUrl) return Response.json({ error: "invalid body" }, { status: 400 })
    const user = nonBlankExternalID(body.from?.id)
    const replyToId = body.replyToId !== undefined ? nonBlankExternalID(body.replyToId) : undefined
    if (body.replyToId !== undefined && !replyToId) return Response.json({ error: "invalid body" }, { status: 400 })
    const thread = replyToId ?? id
    const text = typeof body.text === "string" ? body.text.trim() : ""
    if (!id || !channel || !serviceUrl || !user || !thread || !text) return Response.json({ ok: true })
    if (user === this.appId) return Response.json({ ok: true })

    const failure = await admit(
      {
        id,
        platform: this.platform,
        channel,
        thread,
        replyTo: id,
        user,
        text,
      },
      () => {
        setBoundedMapEntry(this.session, channel, { serviceUrl, conversationId: channel }, MSTeamsAdapter.MAX_SESSIONS)
      },
    )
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
    if (!res.ok) throw await providerFailure(res, "MS Teams token", true)
    const data = (await res.json()) as {
      access_token?: string
      expires_in?: number
    }
    if (!data.access_token) throw new Error("MS Teams token failed: missing access token")
    return { token: data.access_token, ttlSeconds: data.expires_in }
  }
}
