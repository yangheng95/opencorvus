import { startClient, type RetiredClient } from "../adapter-lifecycle"
import { providerError, providerReceipt, requiredProviderID } from "../adapter"
import { App } from "@slack/bolt"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { createHttpAudioSource } from "./audio-download"
import type { AudioAttachment, ChannelAdapter, MessageHandler } from "../adapter"

function classifySlackSendError(action: string, error: unknown): never {
  if (isRecord(error)) {
    if (error.code === "slack_webapi_platform_error" && isRecord(error.data) && error.data.ok === false) {
      throw providerError(action, 400, undefined, true)
    }
    if (error.code === "slack_webapi_rate_limited_error") {
      throw providerError(action, 429, undefined, true)
    }
    if (
      error.code === "slack_webapi_http_error" &&
      typeof error.statusCode === "number" &&
      error.statusCode >= 400 &&
      error.statusCode < 500 &&
      error.statusCode !== 408
    ) {
      throw providerError(action, error.statusCode, undefined, true)
    }
  }
  throw error
}

export class SlackAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", send: this.uploadImage.bind(this) } as const
  readonly platform = "slack"
  private app: App
  private token: string
  private handler?: MessageHandler
  private botUserId?: string
  private handlersRegistered = false
  private startPromise?: Promise<void>
  private startTimeSec?: number

  private retired?: RetiredClient

  constructor(private readonly opts: { token: string; signingSecret?: string; appToken: string }) {
    this.token = opts.token
    this.app = this.createApp()
  }

  private createApp() {
    const opts = this.opts
    return new App({
      token: opts.token,
      signingSecret: opts.signingSecret ?? "",
      socketMode: true,
      appToken: opts.appToken,
      // SlackAdapter.start() explicitly calls and awaits auth.test(); disabling
      // @slack/bolt's constructor-time fire-and-forget auth.test() prevents
      // unhandled rejections before start() is ever invoked.
      tokenVerificationEnabled: false,
    })
  }

  async start(signal?: AbortSignal): Promise<void> {
    if (this.startPromise) return this.startPromise
    const startup = this.connect(signal).finally(() => {
      if (this.startPromise === startup) this.startPromise = undefined
    })
    this.startPromise = startup
    return startup
  }

  private async connect(signal?: AbortSignal) {
    if (this.retired) {
      await this.retired.release()
      this.app = this.createApp()
      this.handlersRegistered = false
      this.retired = undefined
    }
    const app = this.app
    await startClient(signal, async () => {
      this.startTimeSec = undefined
      const auth = await app.client.auth.test()
      signal?.throwIfAborted()
      const botUserId = typeof auth?.user_id === "string" ? auth.user_id.trim() : ""
      if (!botUserId) throw new Error("Slack auth.test failed: missing user_id")
      this.botUserId = botUserId
      console.log(`[Slack] Bot user ID: ${this.botUserId}`)

      if (!this.handlersRegistered) {
        this.handlersRegistered = true
        app.message(async ({ message }) => {
          if (app !== this.app || this.retired) return
          // Allow file_share subtype (voice messages), block other subtypes
          if (message.subtype && message.subtype !== "file_share") return
          if ("user" in message && message.user === this.botUserId) return
          if (!this.handler) return

          // Extract text (may be empty for voice-only messages)
          const text = ("text" in message ? message.text : undefined) ?? ""

          // Detect audio attachments from message files
          let audio: AudioAttachment | undefined
          const msgAny = message as unknown as Record<string, unknown>
          const files = msgAny.files as
            | Array<{
                mimetype: string
                url_private: string
                name?: string
                size?: number
                duration_ms?: number
              }>
            | undefined

          if (files) {
            const audioFile = files.find((f) => f.mimetype?.startsWith("audio/"))
            if (audioFile) {
              audio = createHttpAudioSource({
                url: audioFile.url_private,
                headers: { Authorization: `Bearer ${this.token}` },
                mime: audioFile.mimetype,
                filename: audioFile.name,
                size: audioFile.size,
                duration: audioFile.duration_ms ? audioFile.duration_ms / 1000 : undefined,
              })
            }
          }

          // Skip if no text and no audio
          if (!text && !audio) return

          // Socket Mode supplies the clock. Equal timestamps remain eligible for retries.
          // Slack message timestamps use contemporary Unix seconds and an optional fraction.
          if (!/^[1-9]\d{9,}(?:\.\d+)?$/.test(message.ts)) return
          const msgTimeSec = Number(message.ts)
          if (!Number.isFinite(msgTimeSec)) return
          this.startTimeSec ??= msgTimeSec
          if (msgTimeSec < this.startTimeSec) return

          const msgTs = message.ts

          const channel = message.channel
          const thread = (msgAny.thread_ts as string) || message.ts

          await this.handler({
            id: msgTs,
            requestID: `${channel}:${msgTs}`,
            platform: this.platform,
            channel,
            thread,
            user: ("user" in message ? message.user : undefined) ?? "unknown",
            text,
            audio,
          })
        })
      }

      await app.start()
    }, (owner) => { this.retired = owner }, () => app.stop())
  }

  async stop(): Promise<void> {
    if (this.retired) await this.retired.release()
    else await this.app.stop()
  }

  async sendMessage(channel: string, thread: string, text: string) {
    try {
      const result = await this.app.client.chat.postMessage({
        channel,
        thread_ts: thread,
        text,
      })
      if (result.ok === false) throw providerError("Slack send", 400, undefined, true)
      return providerReceipt(result.ts)
    } catch (error) {
      classifySlackSendError("Slack send", error)
    }
  }

  async startThread(channel: string, text: string): Promise<string> {
    try {
      const result = await this.app.client.chat.postMessage({ channel, text })
      if (result.ok === false) throw providerError("Slack start thread", 400, undefined, true)
      return requiredProviderID(result.ts, "Slack postMessage failed: missing message ts")
    } catch (error) {
      classifySlackSendError("Slack start thread", error)
    }
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    try {
      const result = await this.app.client.filesUploadV2({
        channel_id: channel,
        thread_ts: thread,
        file: imageBuffer,
        filename,
        title: title ?? filename,
      })
      if (result.ok === false) throw providerError("Slack upload image", 400, undefined, true)
      if (!result.ok) throw new Error("Missing Slack upload acknowledgement")
      const fileIDs = result.files?.flatMap((group) => group.files?.flatMap((file) => (file.id ? [file.id] : [])) ?? [])
      if (!fileIDs?.length) throw new Error("Missing Slack file acknowledgement")
      return { receipt: JSON.stringify(fileIDs) }
    } catch (error) {
      classifySlackSendError("Slack upload image", error)
    }
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }
}
