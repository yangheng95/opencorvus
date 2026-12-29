import { providerFailure, providerError, DeliveryRejectedError } from "../adapter"
import {
  callbackEncodingAesKeyError,
  isValidCallbackEncodingAesKey,
  webhookDefaults,
} from "@opencorvus-ai/channel-config"
import { ListenerOwner, type Admit } from "./listener-owner"
import { randomBytes } from "node:crypto"
import { ReplyPendingError, type ReplyDestination, type ChannelAdapter, type MessageHandler } from "../adapter"
import { httpWebhookUrl, path, setBoundedMapEntry, type Serve } from "./http"
import { isRecord } from "@opencorvus-ai/util/is-record"
import {
  callbackSignature,
  decryptCallbackEnvelope,
  encryptCallbackEnvelope,
  verifyCallbackSignature,
} from "./callback-crypto"

type Body = {
  challenge?: string
  msgtype?: string
  text?: {
    content?: string
  }
  senderStaffId?: string
  conversationId?: string
  msgId?: string
  sessionWebhook?: string
  sessionWebhookExpiredTime?: number
}

export class DingTalkAdapter implements ChannelAdapter {
  private static readonly MAX_WEBHOOKS = 2_000
  readonly media = { kind: "url", send: this.uploadImageUrl.bind(this) } as const
  readonly platform = "dingtalk"
  private handler?: MessageHandler
  private appKey: string
  private callbackToken: string
  private encodingAesKey: string
  private host: string
  private port: number
  private hook: string
  private defaultWebhook?: string
  readonly durableIngress = true
  private readonly listener: ListenerOwner
  private webhooks = new Map<string, { url: string; expiresAt?: number }>()

  constructor(opts: {
    appKey: string
    callbackToken: string
    encodingAesKey: string
    host?: string
    port?: number
    path?: string
    defaultWebhook?: string
    serve?: Serve
  }) {
    this.appKey = opts.appKey
    this.callbackToken = opts.callbackToken
    this.encodingAesKey = opts.encodingAesKey
    if (!this.callbackToken.trim()) throw new Error("DingTalk callback token is required")
    if (!this.encodingAesKey.trim()) throw new Error("DingTalk EncodingAESKey is required")
    if (!isValidCallbackEncodingAesKey(this.encodingAesKey)) throw new Error(`DingTalk ${callbackEncodingAesKeyError}`)
    this.host = opts.host ?? webhookDefaults.dingtalk.host
    this.port = opts.port ?? webhookDefaults.dingtalk.port
    this.hook = path(opts.path, webhookDefaults.dingtalk.path)
    if (opts.defaultWebhook !== undefined) {
      const normalized = httpWebhookUrl(opts.defaultWebhook)
      if (!normalized) throw new Error("DingTalk defaultWebhook must be a valid http:// or https:// URL")
      this.defaultWebhook = normalized
    }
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
    console.log(`[DingTalk] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
    if (!this.defaultWebhook) {
      console.log("[DingTalk] defaultWebhook not set, replies depend on inbound sessionWebhook")
    }
  }

  async stop(): Promise<void> {
    await this.listener.stop()
    this.webhooks.clear()
  }

  async sendMessage(channel: string, thread: string, text: string) {
    return this.post(channel, thread, {
      msgtype: "text",
      text: { content: text },
    })
  }

  async uploadImageUrl(channel: string, thread: string, url: string, filename: string, title?: string) {
    const heading = title ?? filename
    return this.post(channel, thread, {
      msgtype: "markdown",
      markdown: {
        title: heading,
        text: `### ${heading}\n\n![](${url})`,
      },
    })
  }

  private resolveDestination(channel: string, thread?: string) {
    if (thread === "" && this.defaultWebhook) {
      return { status: "ready", webhook: this.defaultWebhook, entry: undefined } as const
    }
    const entry = this.webhooks.get(channel)
    if (!entry) return { status: "pending", reason: "missing", context: "sessionWebhook" } as const
    if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      return { status: "pending", reason: "expired", context: "sessionWebhook" } as const
    }
    return { status: "ready", webhook: entry.url, entry } as const
  }

  replyDestination(channel: string, thread?: string): ReplyDestination {
    const destination = this.resolveDestination(channel, thread)
    return destination.status === "pending" ? destination : { status: "ready" }
  }

  private async post(channel: string, thread: string, payload: Record<string, unknown>) {
    const destination = this.resolveDestination(channel, thread)
    if (destination.status === "pending") throw new ReplyPendingError(this.platform, channel, destination)
    const { webhook, entry } = destination
    const res = await fetch(webhook, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: this.listener.requestSignal(),
    })
    if (entry && [404, 410].includes(res.status)) {
      await res.body?.cancel()
      if (this.webhooks.get(channel) === entry) this.webhooks.delete(channel)
      throw new ReplyPendingError(this.platform, channel, {
        status: "pending",
        reason: "expired",
        context: "sessionWebhook",
      })
    }
    if (!res.ok) throw await providerFailure(res, "DingTalk send")
    const body = await res.text()
    // An empty, non-JSON, non-object, or errcode-less HTTP 200 body cannot prove
    // that DingTalk refused the message; keep the attempt ambiguous rather than
    // marking DeliveryRejectedError (which would resend and duplicate delivery).
    if (!body.trim()) {
      throw new Error("DingTalk response body was empty; delivery outcome is unknown")
    }
    let result: unknown
    try {
      result = JSON.parse(body)
    } catch {
      throw new Error("DingTalk returned a non-JSON acknowledgement body; delivery outcome is unknown")
    }
    if (!isRecord(result)) {
      throw new Error("DingTalk returned a non-object acknowledgement body; delivery outcome is unknown")
    }
    if (result.ok === false) {
      const detail = typeof result.error === "string" && result.error.trim() ? `: ${result.error.trim()}` : ""
      throw new DeliveryRejectedError(`DingTalk rejected delivery${detail}`)
    }
    if (typeof result.errcode === "number" && Number.isFinite(result.errcode)) {
      if (result.errcode !== 0) {
        throw providerError("DingTalk send", res.status, result.errcode, true)
      }
      return { receipt: res.headers.get("x-request-id") ?? String(res.status) }
    }
    throw new Error("DingTalk acknowledgement missing numeric errcode; delivery outcome is unknown")
  }

  private async route(req: Request, admit: Admit) {
    const url = new URL(req.url)
    if (url.pathname !== this.hook) return new Response("Not Found", { status: 404 })
    if (req.method === "GET") return new Response("ok")
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 })

    const outer: unknown = await req.json().catch(() => undefined)
    if (!isRecord(outer) || typeof outer.encrypt !== "string" || !outer.encrypt) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    if (
      !verifyCallbackSignature({
        token: this.callbackToken,
        timestamp: url.searchParams.get("timestamp"),
        nonce: url.searchParams.get("nonce"),
        encrypted: outer.encrypt,
        signature: url.searchParams.get("signature"),
      })
    ) {
      return Response.json({ error: "invalid signature" }, { status: 401 })
    }

    const decrypted = this.decrypt(outer.encrypt)
    if (!decrypted) return Response.json({ error: "invalid signature" }, { status: 401 })
    let parsed: unknown
    try {
      parsed = JSON.parse(decrypted)
    } catch {
      parsed = undefined
    }
    if (!isRecord(parsed)) return Response.json({ error: "invalid body" }, { status: 400 })
    if (parsed.challenge !== undefined && typeof parsed.challenge !== "string") {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    if (typeof parsed.challenge === "string" && parsed.challenge) {
      return this.encryptedResponse(parsed.challenge, url)
    }
    if (parsed.text !== undefined) {
      if (!isRecord(parsed.text) || (parsed.text.content !== undefined && typeof parsed.text.content !== "string")) {
        return Response.json({ error: "invalid body" }, { status: 400 })
      }
    }
    if (
      (parsed.conversationId !== undefined && (typeof parsed.conversationId !== "string" || !parsed.conversationId.trim())) ||
      (parsed.senderStaffId !== undefined && (typeof parsed.senderStaffId !== "string" || !parsed.senderStaffId.trim())) ||
      (parsed.msgId !== undefined && (typeof parsed.msgId !== "string" || !parsed.msgId.trim())) ||
      (parsed.sessionWebhook !== undefined && (typeof parsed.sessionWebhook !== "string" || !parsed.sessionWebhook.trim())) ||
      (parsed.sessionWebhookExpiredTime !== undefined &&
        (typeof parsed.sessionWebhookExpiredTime !== "number" || !Number.isFinite(parsed.sessionWebhookExpiredTime)))
    ) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    const body = parsed as Body

    const channel = body.conversationId?.trim()
    const user = body.senderStaffId?.trim()
    const thread = body.msgId?.trim()
    const text = (body.text?.content ?? "").trim()
    if (!channel || !user || !thread || !text) return this.encryptedResponse("success", url)
    let nextWebhook: string | undefined
    if (body.sessionWebhook !== undefined && body.sessionWebhook.trim().length > 0) {
      nextWebhook = httpWebhookUrl(body.sessionWebhook)
      if (!nextWebhook) return Response.json({ error: "invalid body" }, { status: 400 })
    }
    const nextExpiresAt = body.sessionWebhookExpiredTime
    const failure = await admit(
      {
        id: thread,
        platform: this.platform,
        channel,
        thread,
        user,
        text,
      },
      () => {
        if (!nextWebhook) return
        const now = Date.now()
        const existing = this.webhooks.get(channel)
        const existingValid = existing !== undefined && (existing.expiresAt === undefined || existing.expiresAt > now)
        const nextExpired = nextExpiresAt !== undefined && nextExpiresAt <= now
        if (existingValid && nextExpired) return
        if (
          existingValid &&
          existing.expiresAt !== undefined &&
          nextExpiresAt !== undefined &&
          nextExpiresAt < existing.expiresAt
        ) {
          return
        }
        setBoundedMapEntry(
          this.webhooks,
          channel,
          { url: nextWebhook, expiresAt: nextExpiresAt },
          DingTalkAdapter.MAX_WEBHOOKS,
        )
      },
    )
    if (failure) return failure

    return this.encryptedResponse("success", url)
  }

  private encryptedResponse(message: string, url: URL) {
    const timestamp = url.searchParams.get("timestamp") ?? `${Math.floor(Date.now() / 1000)}`
    const nonce = url.searchParams.get("nonce") ?? randomBytes(8).toString("hex")
    const encrypt = encryptCallbackEnvelope({
      encodingAesKey: this.encodingAesKey,
      receiveId: this.appKey,
      message,
    })
    return Response.json({
      msg_signature: callbackSignature(this.callbackToken, timestamp, nonce, encrypt),
      timeStamp: timestamp,
      nonce,
      encrypt,
    })
  }

  private decrypt(encrypted: string) {
    try {
      return decryptCallbackEnvelope({
        encodingAesKey: this.encodingAesKey,
        encrypted,
        receiveId: this.appKey,
      })
    } catch {
      return undefined
    }
  }
}
