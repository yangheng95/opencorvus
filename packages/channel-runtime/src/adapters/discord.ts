import { startClient, type RetiredClient } from "../adapter-lifecycle"
import { providerError, providerReceipt } from "../adapter"
import {
  AttachmentBuilder,
  ChannelType,
  Client,
  DiscordAPIError,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  type Message,
  type MessageCreateOptions,
  type TextBasedChannel,
} from "discord.js"
import type { ChannelAdapter, MessageHandler } from "../adapter"

function classifyDiscordSendError(action: string, error: unknown): never {
  if (error instanceof DiscordAPIError && error.status >= 400 && error.status < 500 && error.status !== 408) {
    throw providerError(action, error.status, typeof error.code === "number" ? error.code : undefined, true)
  }
  throw error
}

function discordReply(thread: string): Pick<MessageCreateOptions, "reply"> {
  if (thread === "") return {}
  if (typeof thread !== "string" || !/^[1-9]\d{0,19}$/.test(thread) || BigInt(thread) > 0xffff_ffff_ffff_ffffn) {
    throw new TypeError("Invalid Discord reply message id")
  }
  return { reply: { messageReference: thread, failIfNotExists: true } }
}

type SendChannel = TextBasedChannel & {
  send: (options: MessageCreateOptions) => Promise<unknown>
}

function root(msg: Message<true>): string {
  if (msg.channel.isThread()) return msg.channel.id
  if (msg.type === 19 && msg.reference?.messageId) return msg.reference.messageId
  return msg.id
}

function allow(msg: Message): msg is Message<true> {
  if (msg.author.bot) return false
  if (!msg.inGuild() && msg.channel.type !== ChannelType.DM) return false
  return true
}

export class DiscordAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", prepare: this.prepareImage.bind(this), send: this.uploadImage.bind(this) } as const
  readonly platform = "discord"
  private client: Client
  private token: string
  private handler?: MessageHandler

  private retired?: RetiredClient
  private startPromise?: Promise<void>

  constructor(opts: { token: string }) {
    this.token = opts.token
    this.client = this.createClient()
  }

  private createClient() {
    const client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
      ],
      partials: [Partials.Channel],
    })

    client.once("ready", () => {
      if (client !== this.client || this.retired) return
      console.log(`[Discord] Logged in as ${this.client.user?.tag}`)
    })

    client.on("messageCreate", async (msg: Message) => {
      if (client !== this.client || this.retired) return
      if (!allow(msg)) return
      if (!this.handler) return

      try {
        await this.handler({
          id: msg.id,
          platform: this.platform,
          channel: msg.channelId,
          thread: root(msg),
          replyTo: msg.id,
          user: msg.author.id,
          text: msg.content ?? "",
        })
      } catch (err) {
        console.error("[Discord] handler error:", err)
      }
    })

    return client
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
      this.client = this.createClient()
      this.retired = undefined
    }
    const client = this.client
    await startClient(
      signal,
      () => client.login(this.token),
      (owner) => {
        this.retired = owner
      },
      () => client.destroy(),
    )
  }

  async stop(): Promise<void> {
    if (this.retired) await this.retired.release()
    else await this.client.destroy()
  }

  private async textChannel(id: string): Promise<SendChannel> {
    let ch
    try {
      ch = await this.client.channels.fetch(id)
    } catch (error) {
      classifyDiscordSendError("Discord fetch channel", error)
    }
    if (!ch || !ch.isTextBased() || !("send" in ch)) {
      throw new Error(`Channel ${id} not found or not text-based`)
    }
    return ch as SendChannel
  }

  private async sendReply(channel: SendChannel, reply: Pick<MessageCreateOptions, "reply">, text: string) {
    const opts: MessageCreateOptions = {
      content: text,
      allowedMentions: { parse: [] },
      ...reply,
    }

    try {
      return providerReceipt(((await channel.send(opts)) as Message).id)
    } catch (error) {
      classifyDiscordSendError("Discord send", error)
    }
  }

  async sendMessage(channel: string, thread: string, text: string) {
    return (await this.prepareSend(channel, thread, text))()
  }

  async prepareSend(channel: string, thread: string, text: string) {
    const reply = discordReply(thread)
    const ch = await this.textChannel(channel)
    return () => this.sendReply(ch, reply, text)
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    return (await this.prepareImage(channel, thread, imageBuffer, filename, title))()
  }

  private async prepareImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    const reply = discordReply(thread)
    const ch = await this.textChannel(channel)
    const file = new AttachmentBuilder(imageBuffer, { name: filename })

    const options: MessageCreateOptions = {
      content: title,
      files: [file],
      ...reply,
      flags: MessageFlags.SuppressNotifications,
      allowedMentions: { parse: [] },
    }
    return async () => {
      try {
        return providerReceipt(((await ch.send(options)) as Message).id)
      } catch (error) {
        classifyDiscordSendError("Discord send image", error)
      }
    }
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }
}
