import { nonBlankExternalID, providerReceipt, providerFailure } from "../adapter"
import {
  classifyGoogleChatReplyTarget,
  parseGoogleChatServiceAccountJson,
  validateGoogleChatSpace,
  webhookDefaults,
} from "@opencorvus-ai/channel-config"
import { ListenerOwner, type Admit } from "./listener-owner"
import { createSign } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createRemoteJWKSet, jwtVerify } from "jose"
import type { ChannelAdapter, MessageHandler } from "../adapter"
import { createSingleFlightTokenCache, path, type Serve } from "./http"
import { isRecord } from "@opencorvus-ai/util/is-record"

const GOOGLE_CHAT_SENDER = "chat@system.gserviceaccount.com"
const GOOGLE_OIDC_KEYS = new URL("https://www.googleapis.com/oauth2/v3/certs")

type Body = {
  type?: string
  message?: {
    name?: string
    text?: unknown
    argumentText?: unknown
    thread?: {
      name?: string
    }
    sender?: {
      name?: string
    }
  }
  space?: {
    name?: string
  }
}

type Account = {
  client_email: string
  private_key: string
  token_uri?: string
}

function b64(raw: string) {
  return Buffer.from(raw).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

export class GoogleChatAdapter implements ChannelAdapter {
  readonly media = { kind: "url", prepare: this.prepareImage.bind(this), send: this.uploadImageUrl.bind(this) } as const
  readonly platform = "googlechat"
  private handler?: MessageHandler
  private raw: string
  private authAudience: string
  private host: string
  private port: number
  private hook: string
  readonly durableIngress = true
  private readonly listener: ListenerOwner
  private cached?: Account
  private readonly auth: () => Promise<string>
  private keys = createRemoteJWKSet(GOOGLE_OIDC_KEYS)

  constructor(opts: {
    serviceAccount: string
    authAudience: string
    host?: string
    port?: number
    path?: string
    serve?: Serve
  }) {
    this.raw = opts.serviceAccount
    this.authAudience = opts.authAudience
    if (!this.authAudience.trim()) throw new Error("Google Chat auth audience is required")
    this.host = opts.host ?? webhookDefaults.googlechat.host
    this.port = opts.port ?? webhookDefaults.googlechat.port
    this.hook = path(opts.path, webhookDefaults.googlechat.path)
    this.listener = new ListenerOwner(opts.serve)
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
    console.log(`[GoogleChat] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
  }

  async sendMessage(channel: string, thread: string, text: string) {
    return (await this.prepareSend(channel, thread, text))()
  }

  async prepareSend(channel: string, thread: string, text: string) {
    const send = await this.preparePost(channel, { text }, thread)
    return async () => providerReceipt((await send()).name)
  }

  async startThread(channel: string, text: string): Promise<string> {
    const data = await (await this.preparePost(channel, { text }))()
    const id = data.thread?.name
    if (!id) throw new Error("googlechat missing thread identity")
    return String(id)
  }

  async uploadImageUrl(channel: string, thread: string, url: string, filename: string, title?: string) {
    return (await this.prepareImage(channel, thread, url, filename, title))()
  }

  private async prepareImage(channel: string, thread: string, url: string, filename: string, title?: string) {
    const send = await this.preparePost(channel, {
      text: title ?? filename,
      cardsV2: [
        {
          cardId: "screenshot",
          card: {
            sections: [
              {
                widgets: [
                  ...(title ? [{ textParagraph: { text: title } }] : []),
                  {
                    image: {
                      imageUrl: url,
                      altText: filename,
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    }, thread)
    return async () => providerReceipt((await send()).name)
  }

  private async preparePost(channel: string, payload: Record<string, unknown>, thread = "") {
    validateGoogleChatSpace(channel)
    const replyKind = classifyGoogleChatReplyTarget(channel, thread)
    const token = await this.auth()
    // A non-threaded inbound event uses its message resource as local identity.
    const reply = replyKind === "thread"
    const query = reply ? "?messageReplyOption=REPLY_MESSAGE_OR_FAIL" : ""
    const body = JSON.stringify(reply ? { ...payload, thread: { name: thread } } : payload)
    return async () => {
      const res = await fetch(`https://chat.googleapis.com/v1/${channel}/messages${query}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body,
        signal: this.listener.requestSignal(),
      })
      if (!res.ok) throw await providerFailure(res, "Google Chat send")
      return (await res.json()) as {
        name?: string
        thread?: {
          name?: string
        }
      }
    }
  }

  private async route(req: Request, admit: Admit) {
    const url = new URL(req.url)
    if (url.pathname !== this.hook) return new Response("Not Found", { status: 404 })
    if (req.method === "GET") return new Response("ok")
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 })

    if (!(await this.valid(req))) return Response.json({ error: "invalid auth" }, { status: 401 })

    // Malformed JSON → 400 below
    const parsed: unknown = await req.json().catch(() => undefined)
    if (!isRecord(parsed)) return Response.json({ error: "invalid body" }, { status: 400 })
    const body = parsed as Body
    if (body.type !== "MESSAGE") return Response.json({ ok: true })

    if (
      (body.space !== undefined && !isRecord(body.space)) ||
      (body.message !== undefined && !isRecord(body.message)) ||
      (body.message?.sender !== undefined && !isRecord(body.message.sender)) ||
      (body.message?.thread !== undefined && !isRecord(body.message.thread)) ||
      (body.space?.name !== undefined && typeof body.space.name !== "string") ||
      (body.message?.name !== undefined && typeof body.message.name !== "string") ||
      (body.message?.sender?.name !== undefined && typeof body.message.sender.name !== "string") ||
      (body.message?.thread?.name !== undefined && typeof body.message.thread.name !== "string")
    ) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }

    const channel = nonBlankExternalID(body.space?.name)
    const message = nonBlankExternalID(body.message?.name)
    const user = nonBlankExternalID(body.message?.sender?.name)
    const explicitThread =
      body.message?.thread?.name !== undefined ? nonBlankExternalID(body.message.thread.name) : undefined
    if (body.message?.thread?.name !== undefined && !explicitThread) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    const thread = explicitThread ?? message
    const { argumentText, text: messageText } = body.message ?? {}
    if (
      (argumentText !== undefined && typeof argumentText !== "string") ||
      (messageText !== undefined && typeof messageText !== "string")
    ) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    const text = argumentText?.trim() || messageText?.trim() || ""
    if (!channel || !message || !thread || !user || !text) return Response.json({ ok: true })

    const failure = await admit({
      id: message,
      platform: this.platform,
      channel,
      thread,
      user,
      text,
    })
    if (failure) return failure

    return Response.json({ ok: true })
  }

  private async valid(req: Request) {
    const token = req.headers
      .get("authorization")
      ?.match(/^Bearer\s+(.+)$/i)?.[1]
      ?.trim()
    if (!token) return false
    try {
      const verified = await jwtVerify(token, this.keys, {
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: this.authAudience,
        algorithms: ["RS256"],
        clockTolerance: 300,
      })
      return verified.payload.email === GOOGLE_CHAT_SENDER && verified.payload.email_verified === true
    } catch {
      return false
    }
  }

  private async fetchToken() {
    const account = await this.account()
    const now = Math.floor(Date.now() / 1000)
    const uri = account.token_uri ?? "https://oauth2.googleapis.com/token"
    const header = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }))
    const payload = b64(
      JSON.stringify({
        iss: account.client_email,
        scope: "https://www.googleapis.com/auth/chat.bot",
        aud: uri,
        iat: now,
        exp: now + 3600,
      }),
    )
    const sign = createSign("RSA-SHA256")
    sign.update(`${header}.${payload}`)
    sign.end()
    const signature = sign
      .sign(account.private_key)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "")
    const assertion = `${header}.${payload}.${signature}`

    const body = new URLSearchParams()
    body.set("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer")
    body.set("assertion", assertion)
    const res = await fetch(uri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: this.listener.requestSignal(),
    })
    if (!res.ok) throw await providerFailure(res, "Google Chat token", true)

    const data = (await res.json()) as {
      access_token?: string
      expires_in?: number
    }
    if (!data.access_token) throw new Error("Google Chat token failed: missing access token")
    return { token: data.access_token, ttlSeconds: data.expires_in }
  }

  private async account() {
    if (this.cached) return this.cached
    const raw = this.raw.trim().startsWith("{") ? this.raw : await readFile(this.raw, "utf8")
    const account = parseGoogleChatServiceAccountJson(raw)
    this.cached = account
    return account
  }
}
