import { DeliveryRejectedError, nonBlankExternalID, providerReceipt, providerFailure, requiredProviderID } from "../adapter"
import { channelServiceBase, webhookDefaults } from "@opencorvus-ai/channel-config"
import { ListenerOwner, type Admit } from "./listener-owner"
import type { ChannelAdapter, MessageHandler } from "../adapter"
import { safeEqual } from "./callback-crypto"
import { path, type Serve } from "./http"
import { isRecord } from "@opencorvus-ai/util/is-record"

type HookBody = {
  token?: string
  channel_id?: string
  user_id?: string
  text?: string
  post_id?: string
  root_id?: string
}

type PostResponse = {
  id?: string
}

export class MattermostAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", prepare: this.prepareImage.bind(this), send: this.uploadImage.bind(this) } as const
  readonly platform = "mattermost"
  private handler?: MessageHandler
  private url: string
  private token: string
  private webhookToken: string
  private host: string
  private port: number
  private hook: string
  readonly durableIngress = true
  private readonly listener: ListenerOwner

  constructor(opts: {
    url: string
    token: string
    webhookToken: string
    host?: string
    port?: number
    path?: string
    serve?: Serve
  }) {
    const url = channelServiceBase(opts.url)
    if (!url) throw new Error("Mattermost url must be a valid http:// or https:// URL")
    this.url = url
    this.token = opts.token
    this.webhookToken = opts.webhookToken
    if (!this.webhookToken.trim()) throw new Error("Mattermost webhook token is required")
    this.host = opts.host ?? webhookDefaults.mattermost.host
    this.port = opts.port ?? webhookDefaults.mattermost.port
    this.hook = path(opts.path, webhookDefaults.mattermost.path)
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
    console.log(`[Mattermost] Webhook listening at http://${server.hostname}:${server.port}${this.hook}`)
  }

  async stop(): Promise<void> {
    await this.listener.stop()
  }

  async sendMessage(channel: string, thread: string, text: string) {
    const receipt = await this.post({
      channel_id: channel,
      message: text,
      root_id: thread || undefined,
    })
    return providerReceipt(receipt.id)
  }

  async startThread(channel: string, text: string): Promise<string> {
    const data = await this.post({
      channel_id: channel,
      message: text,
    })
    return requiredProviderID(data.id, "mattermost missing thread identity")
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    return (await this.prepareImage(channel, thread, imageBuffer, filename, title))()
  }

  private async prepareImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    const form = new FormData()
    form.set("channel_id", channel)
    form.set("files", new Blob([Uint8Array.from(imageBuffer)]), filename)
    const uploaded = await fetch(`${this.url}/api/v4/files`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
      body: form,
      signal: this.listener.requestSignal(),
    })
    if (!uploaded.ok) throw await providerFailure(uploaded, "Mattermost upload", true)

    const data: unknown = await uploaded.json()
    if (!isRecord(data) || !Array.isArray(data.file_infos) || data.file_infos.length === 0) {
      throw new Error("Mattermost upload failed: missing file id")
    }
    const ids = data.file_infos.map((file: unknown) => {
      if (!isRecord(file) || typeof file.id !== "string" || !file.id.trim()) {
        throw new Error("Mattermost upload failed: missing file id")
      }
      return file.id
    })
    return async () => {
      const receipt = await this.post({
        channel_id: channel,
        message: title,
        root_id: thread || undefined,
        file_ids: ids,
      })
      return providerReceipt(receipt.id)
    }
  }

  private async post(payload: Record<string, unknown>) {
    const res = await fetch(`${this.url}/api/v4/posts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: this.listener.requestSignal(),
    })
    if (!res.ok) throw await providerFailure(res, "Mattermost send")
    let parsed: unknown
    try {
      parsed = await res.json()
    } catch {
      throw new Error("Mattermost returned a non-JSON post acknowledgement")
    }
    if (!isRecord(parsed)) {
      throw new Error("Mattermost returned a non-object post acknowledgement")
    }
    if (
      (typeof parsed.status_code === "number" && parsed.status_code >= 400) ||
      (typeof parsed.id === "string" && parsed.id.endsWith(".app_error")) ||
      (typeof parsed.detailed_error === "string" && parsed.detailed_error.trim().length > 0) ||
      (typeof parsed.error === "string" && parsed.error.trim().length > 0)
    ) {
      throw new DeliveryRejectedError("Mattermost rejected post creation")
    }
    const postID = nonBlankExternalID(parsed.id)
    if (!postID) throw new Error("Mattermost response omitted post identity")
    if ("channel_id" in parsed && parsed.channel_id !== payload.channel_id) {
      throw new Error("Mattermost post channel mismatch")
    }
    return { id: postID }
  }

  private async route(req: Request, admit: Admit) {
    const url = new URL(req.url)
    if (url.pathname !== this.hook) return new Response("Not Found", { status: 404 })
    if (req.method === "GET") return new Response("ok")
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 })

    const mediaType = (req.headers.get("content-type") ?? "").split(";", 1)[0]!.trim().toLowerCase()
    const parsed: unknown =
      mediaType === "application/json"
        ? await req.json().catch(() => undefined)
        : await this.form(req).catch(() => undefined)
    if (!isRecord(parsed)) return Response.json({ error: "invalid body" }, { status: 400 })
    const stringField = (key: keyof HookBody): string | undefined | null => {
      const value = parsed[key]
      if (value === undefined) return undefined
      if (typeof value !== "string") return null
      return value
    }
    const token = stringField("token")
    const channel = stringField("channel_id")
    const user = stringField("user_id")
    const postId = stringField("post_id")
    const rootId = stringField("root_id")
    const rawText = stringField("text")
    if (
      token === null ||
      channel === null ||
      user === null ||
      postId === null ||
      rootId === null ||
      rawText === null
    ) {
      return Response.json({ error: "invalid body" }, { status: 400 })
    }
    if (!this.valid(token)) return Response.json({ error: "invalid token" }, { status: 401 })

    const text = (rawText ?? "").trim()
    if (!text) return Response.json({ ok: true })
    if (channel === undefined || user === undefined || postId === undefined) {
      return Response.json({ ok: true })
    }
    const validChannel = nonBlankExternalID(channel)
    const validUser = nonBlankExternalID(user)
    const validPostId = nonBlankExternalID(postId)
    if (!validChannel || !validUser || !validPostId) {
      return Response.json({ error: "Mattermost message identifiers must not be blank" }, { status: 400 })
    }
    const thread = nonBlankExternalID(rootId) ?? validPostId

    const failure = await admit({
      id: validPostId,
      platform: this.platform,
      channel: validChannel,
      thread,
      user: validUser,
      text,
    })
    if (failure) return failure

    return Response.json({ ok: true })
  }

  private async form(req: Request): Promise<HookBody> {
    const data = await req.formData()
    const field = (name: keyof HookBody): string | undefined => {
      const entry = data.get(name)
      if (entry === null) return undefined
      if (typeof entry !== "string") throw new TypeError(`Mattermost multipart field ${name} must be a string`)
      return entry
    }
    return {
      token: field("token"),
      channel_id: field("channel_id"),
      user_id: field("user_id"),
      text: field("text"),
      post_id: field("post_id"),
      root_id: field("root_id"),
    }
  }

  private valid(token: string | undefined) {
    if (!token) return false
    return safeEqual(token, this.webhookToken)
  }
}
