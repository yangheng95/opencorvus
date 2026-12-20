import { webhookDefaults } from "@opencorvus-ai/channel-config"
import { ListenerOwner } from "./listener-owner"
import { createSign } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createRemoteJWKSet, jwtVerify } from "jose"
import type { ChannelAdapter, MessageHandler } from "../adapter"
import { createSingleFlightTokenCache, isRecord, path, type Serve } from "./http"

const GOOGLE_CHAT_SENDER = "chat@system.gserviceaccount.com"
const GOOGLE_OIDC_KEYS = new URL("https://www.googleapis.com/oauth2/v3/certs")
const GOOGLE_CHAT_SPACE_RE = /^spaces\/[A-Za-z0-9._-]+$/

type Body = {
  type?: string
  message?: {
    name?: string
    text?: string
    argumentText?: string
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
        fetch: (req) => this.route(req),
      },
      signal,
    )
    console.log(`[GoogleChat] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
  }

  async sendMessage(channel: string, thread: string, text: string): Promise<void> {
    await this.send(channel, { text, thread: thread ? { name: thread } : undefined })
  }

  async startThread(channel: string, text: string): Promise<string> {
    const data = await this.send(channel, { text })
    const id = data.thread?.name
    if (!id) throw new Error("googlechat missing thread identity")
    return String(id)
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
        ? `${title}\n(image upload not supported in Google Chat text MVP)`
        : `Image "${filename}" generated (upload is not supported in Google Chat text MVP).`
    await this.sendMessage(channel, thread, text)
  }

  async uploadImageUrl(channel: string, thread: string, url: string, filename: string, title?: string): Promise<void> {
    await this.send(channel, {
      text: title ?? filename,
      thread: thread ? { name: thread } : undefined,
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
    })
  }

  private async send(channel: string, payload: Record<string, unknown>) {
    if (!GOOGLE_CHAT_SPACE_RE.test(channel)) {
      throw new Error(`Invalid Google Chat space name: ${channel}`)
    }
    const token = await this.auth()
    const res = await fetch(`https://chat.googleapis.com/v1/${channel}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: this.listener.requestSignal(),
    })
    if (!res.ok) throw new Error(`Google Chat send failed: ${res.status} ${await res.text()}`)
    return (await res.json()) as {
      name?: string
      thread?: {
        name?: string
      }
    }
  }

  private async route(req: Request) {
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

    const channel = body.space?.name
    const message = body.message?.name
    const user = body.message?.sender?.name
    const thread = body.message?.thread?.name ?? message
    const text = (body.message?.argumentText ?? body.message?.text ?? "").trim()
    if (!channel || !message || !thread || !user || !text) return Response.json({ ok: true })

    const failure = await this.listener.admit(this.handler, {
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
    if (!res.ok) throw new Error(`Google Chat token failed: ${res.status} ${await res.text()}`)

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
    let account: Account
    try {
      account = JSON.parse(raw) as Account
    } catch {
      throw new Error("GOOGLECHAT_SERVICE_ACCOUNT_JSON contains invalid JSON")
    }
    if (!account.client_email || !account.private_key) {
      throw new Error("GOOGLECHAT_SERVICE_ACCOUNT_JSON is invalid")
    }
    this.cached = account
    return account
  }
}
