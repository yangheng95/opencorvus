import { providerError, providerReceipt } from "../adapter"
import { Bot, GrammyError, InputFile } from "grammy"
import { createHttpAudioSource } from "./audio-download"
import type { AudioAttachment, ChannelAdapter, IncomingMessage, MessageHandler } from "../adapter"
import { assertSTTAudioSize } from "../stt/limits"

function parseTelegramChatId(channel: string): number {
  const trimmed = channel.trim()
  if (!/^-?\d+$/.test(trimmed)) throw new Error(`Invalid Telegram chat id: ${channel}`)
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed)) throw new Error(`Invalid Telegram chat id: ${channel}`)
  return parsed
}

function parseOptionalMessageId(thread: string): number | undefined {
  if (thread === "") return undefined
  const id = Number(thread)
  if (typeof thread !== "string" || !Number.isSafeInteger(id) || id <= 0 || String(id) !== thread) {
    throw new TypeError("Invalid Telegram reply message id")
  }
  return id
}

function classifyTelegramSendError(action: string, error: unknown): never {
  if (
    error instanceof GrammyError &&
    error.ok === false &&
    error.error_code >= 400 &&
    error.error_code < 500 &&
    error.error_code !== 408
  ) {
    throw providerError(action, error.error_code, error.error_code, true)
  }
  throw error
}

function assertSafeTelegramFilePath(filePath: string): string {
  if (
    !filePath ||
    filePath.startsWith("/") ||
    filePath.includes("\\") ||
    filePath.includes("?") ||
    filePath.includes("#") ||
    /[\x00-\x1f\x7f]/.test(filePath)
  ) {
    throw new Error("[Telegram] getFile returned an unsafe file_path")
  }
  const segments = filePath.split("/")
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error("[Telegram] getFile returned an unsafe file_path")
  }
  return filePath
}

export class TelegramAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", prepare: this.prepareImage.bind(this), send: this.uploadImage.bind(this) } as const
  readonly platform = "telegram"
  private bot: Bot
  private token: string
  private handler?: MessageHandler
  private polling?: Promise<void>
  private handlersRegistered = false
  private failure?: (error: unknown) => void
  onFailure(handler: (error: unknown) => void) {
    this.failure = handler
  }

  private startPromise?: Promise<void>

  constructor(opts: { token: string }) {
    this.token = opts.token
    this.bot = new Bot(opts.token)
  }

  async start(signal?: AbortSignal): Promise<void> {
    if (this.bot.isRunning()) return
    if (this.startPromise) return this.startPromise

    if (!this.handlersRegistered) {
      this.handlersRegistered = true
      this.bot.catch?.((err) => {
        console.error("[Telegram] bot error:", err)
      })
      this.bot.on("message:text", async (ctx) => {
        if (ctx.from.id === this.bot.botInfo.id) return
        const channel = String(ctx.chat.id)
        const thread = String(
          ctx.message.message_thread_id ?? ctx.message.reply_to_message?.message_id ?? ctx.message.message_id,
        )
        await this.dispatchIncoming({
          id: `${channel}:${ctx.message.message_id}`,
          platform: this.platform,
          channel,
          thread,
          replyTo: String(ctx.message.message_id),
          user: String(ctx.from.id),
          text: ctx.message.text,
        })
      })

      // Voice messages (Telegram voice notes, always .ogg opus)
      this.bot.on("message:voice", async (ctx) => {
        if (ctx.from.id === this.bot.botInfo.id) return
        const channel = String(ctx.chat.id)
        const thread = String(
          ctx.message.message_thread_id ?? ctx.message.reply_to_message?.message_id ?? ctx.message.message_id,
        )
        const audio = this.createTelegramAudioSource(
          ctx.message.voice.file_id,
          "audio/ogg",
          ctx.message.voice.duration,
          undefined,
          ctx.message.voice.file_size,
        )
        await this.dispatchIncoming({
          id: `${channel}:${ctx.message.message_id}`,
          platform: this.platform,
          channel,
          thread,
          replyTo: String(ctx.message.message_id),
          user: String(ctx.from.id),
          text: ctx.message.caption ?? "",
          audio,
        })
      })

      // Audio file attachments (e.g., .mp3, .m4a sent as documents)
      this.bot.on("message:audio", async (ctx) => {
        if (ctx.from.id === this.bot.botInfo.id) return
        const channel = String(ctx.chat.id)
        const thread = String(
          ctx.message.message_thread_id ?? ctx.message.reply_to_message?.message_id ?? ctx.message.message_id,
        )
        const audio = this.createTelegramAudioSource(
          ctx.message.audio.file_id,
          ctx.message.audio.mime_type ?? "audio/mpeg",
          ctx.message.audio.duration,
          ctx.message.audio.file_name,
          ctx.message.audio.file_size,
        )
        await this.dispatchIncoming({
          id: `${channel}:${ctx.message.message_id}`,
          platform: this.platform,
          channel,
          thread,
          replyTo: String(ctx.message.message_id),
          user: String(ctx.from.id),
          text: ctx.message.caption ?? "",
          audio,
        })
      })
    }

    let startup!: Promise<void>
    const readiness = Promise.withResolvers<void>()
    const abort = () => readiness.reject(signal?.reason)
    signal?.throwIfAborted()
    signal?.addEventListener("abort", abort, { once: true })
    try {
      let ready = false
      const polling = this.bot.start({
        onStart: () => {
          ready = true
          readiness.resolve()
        },
      })
      const failed = (error: unknown) => {
        if (!ready) readiness.reject(error)
        else if (this.polling === owned) this.failure?.(error)
      }
      const owned = polling.then(() => {
        if (!this.bot.isRunning()) failed(new Error("Telegram polling ended"))
      }, failed)
      this.polling = owned
    } catch (error) {
      readiness.reject(error)
    }
    startup = readiness.promise
      .then(() => {
        console.log(`[Telegram] Bot started (long polling)`)
      })
      .finally(() => {
        signal?.removeEventListener("abort", abort)
        if (this.startPromise === startup) this.startPromise = undefined
      })
    this.startPromise = startup
    return startup
  }

  private async dispatchIncoming(msg: IncomingMessage): Promise<void> {
    if (!this.handler) return
    try {
      await this.handler(msg)
    } catch (err) {
      console.error("[Telegram] handler error:", err)
    }
  }

  private createTelegramAudioSource(
    fileId: string,
    mime: string,
    duration?: number,
    filename?: string,
    metadataSize?: number,
  ): AudioAttachment {
    return {
      mime,
      filename,
      size: metadataSize,
      duration,
      read: async (maxFileSizeBytes, signal) => {
        if (metadataSize !== undefined) {
          assertSTTAudioSize(metadataSize, maxFileSizeBytes)
        }
        signal?.throwIfAborted()
        const file = await this.bot.api.getFile(fileId)
        signal?.throwIfAborted()
        const rawPath = file.file_path
        if (!rawPath) {
          throw new Error("[Telegram] getFile returned no file_path")
        }
        const filePath = assertSafeTelegramFilePath(rawPath)

        const url = `https://api.telegram.org/file/bot${this.token}/${filePath}`
        return createHttpAudioSource({
          url,
          mime,
          filename,
          size: file.file_size ?? metadataSize,
          duration,
        }).read(maxFileSizeBytes, signal)
      },
    }
  }

  async stop(): Promise<void> {
    const polling = this.polling
    if (this.bot.isRunning()) await this.bot.stop()
    await polling
    if (this.polling === polling) this.polling = undefined
  }

  async sendMessage(channel: string, thread: string, text: string) {
    return (await this.prepareSend(channel, thread, text))()
  }

  async prepareSend(channel: string, thread: string, text: string) {
    const chatId = parseTelegramChatId(channel)
    const replyTo = parseOptionalMessageId(thread)
    return async () => {
      try {
        const result = await this.bot.api.sendMessage(
          chatId,
          text,
          replyTo !== undefined ? { reply_parameters: { message_id: replyTo } } : undefined,
        )
        return providerReceipt(result.message_id)
      } catch (error) {
        classifyTelegramSendError("Telegram send", error)
      }
    }
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    return (await this.prepareImage(channel, thread, imageBuffer, filename, title))()
  }

  private async prepareImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    const chatId = parseTelegramChatId(channel)
    const replyTo = parseOptionalMessageId(thread)
    const photo = new InputFile(imageBuffer, filename)
    return async () => {
      try {
        const result = await this.bot.api.sendPhoto(chatId, photo, {
          caption: title ?? filename,
          ...(replyTo !== undefined ? { reply_parameters: { message_id: replyTo } } : {}),
        })
        return providerReceipt(result.message_id)
      } catch (error) {
        classifyTelegramSendError("Telegram send image", error)
      }
    }
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }
}
