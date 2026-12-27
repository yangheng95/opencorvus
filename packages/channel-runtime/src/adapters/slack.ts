import { startClient, type RetiredClient } from "../adapter-lifecycle"
import { providerReceipt } from "../adapter"
import { App } from "@slack/bolt"
import { createHttpAudioSource } from "./audio-download"
import type { AudioAttachment, ChannelAdapter, MessageHandler } from "../adapter"

export class SlackAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", send: this.uploadImage.bind(this) } as const
  readonly platform = "slack"
  private app: App
  private token: string
  private handler?: MessageHandler
  private botUserId?: string
  private handlersRegistered = false
  private startPromise?: Promise<void>
  /** Ignore messages older than this timestamp (seconds) to prevent replay on restart */
  private startTimeSec = Date.now() / 1000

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
      this.startTimeSec = Date.now() / 1000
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

          // Skip messages from before this bot instance started (prevents replay on restart)
          const msgTimeSec = Number(message.ts)
          if (Number.isFinite(msgTimeSec) && msgTimeSec < this.startTimeSec) return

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
    const result = await this.app.client.chat.postMessage({
      channel,
      thread_ts: thread,
      text,
    })
    return providerReceipt(result.ts)
  }

  async startThread(channel: string, text: string): Promise<string> {
    const result = await this.app.client.chat.postMessage({ channel, text })
    if (!result.ts) throw new Error("Slack postMessage failed: missing message ts")
    return result.ts
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    const result = await this.app.client.filesUploadV2({
      channel_id: channel,
      thread_ts: thread,
      file: imageBuffer,
      filename,
      title: title ?? filename,
    })
    if (!result.ok) throw new Error("Missing Slack upload acknowledgement")
    const fileIDs = result.files?.flatMap((group) => group.files?.flatMap((file) => (file.id ? [file.id] : [])) ?? [])
    if (!fileIDs?.length) throw new Error("Missing Slack file acknowledgement")
    return { receipt: JSON.stringify(fileIDs) }
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }
}
