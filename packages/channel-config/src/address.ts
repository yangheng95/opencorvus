export class ChannelAddressError extends TypeError {
  readonly field: "channel" | "thread" | "reply_to"
  readonly platform: string

  constructor(platform: string, field: "channel" | "thread" | "reply_to", message: string) {
    super(message)
    this.name = "ChannelAddressError"
    this.platform = platform
    this.field = field
  }
}

const TELEGRAM_CHAT_ID_RE = /^(?:0|-?[1-9]\d*)$/
const DISCORD_SNOWFLAKE_RE = /^[1-9]\d{0,19}$/
const DISCORD_SNOWFLAKE_MAX = 0xffff_ffff_ffff_ffffn
const GOOGLE_CHAT_SPACE_RE = /^spaces\/[A-Za-z0-9._-]+$/
const GOOGLE_CHAT_THREAD_RE = /^spaces\/[^/\s]+\/threads\/[^/\s]+$/
const GOOGLE_CHAT_MESSAGE_RE = /^spaces\/[^/\s]+\/messages\/[^/\s]+$/

export function parseTelegramChatId(channel: string): number {
  if (typeof channel !== "string" || !TELEGRAM_CHAT_ID_RE.test(channel)) {
    throw new ChannelAddressError("telegram", "channel", `Invalid Telegram chat id: ${channel}`)
  }
  const parsed = Number(channel)
  if (!Number.isSafeInteger(parsed) || String(parsed) !== channel) {
    throw new ChannelAddressError("telegram", "channel", `Invalid Telegram chat id: ${channel}`)
  }
  return parsed
}

export function parseTelegramReplyMessageId(
  replyTo: string,
  field: "thread" | "reply_to" = "reply_to",
): number | undefined {
  if (replyTo === "") return undefined
  const id = Number(replyTo)
  if (typeof replyTo !== "string" || !Number.isSafeInteger(id) || id <= 0 || String(id) !== replyTo) {
    throw new ChannelAddressError("telegram", field, "Invalid Telegram reply message id")
  }
  return id
}

export function parseDiscordChannelId(channel: string): string {
  if (typeof channel !== "string" || !DISCORD_SNOWFLAKE_RE.test(channel) || BigInt(channel) > DISCORD_SNOWFLAKE_MAX) {
    throw new ChannelAddressError("discord", "channel", `Invalid Discord channel id: ${channel}`)
  }
  return channel
}

export function parseDiscordReplyMessageId(
  replyTo: string,
  field: "thread" | "reply_to" = "reply_to",
): string | undefined {
  if (replyTo === "") return undefined
  if (typeof replyTo !== "string" || !DISCORD_SNOWFLAKE_RE.test(replyTo) || BigInt(replyTo) > DISCORD_SNOWFLAKE_MAX) {
    throw new ChannelAddressError("discord", field, "Invalid Discord reply message id")
  }
  return replyTo
}

export function validateGoogleChatSpace(channel: string): string {
  if (!GOOGLE_CHAT_SPACE_RE.test(channel)) {
    throw new ChannelAddressError("googlechat", "channel", `Invalid Google Chat space name: ${channel}`)
  }
  return channel
}

export function classifyGoogleChatReplyTarget(
  channel: string,
  replyTo: string,
  field: "thread" | "reply_to" = "reply_to",
): "none" | "thread" | "message" {
  validateGoogleChatSpace(channel)
  if (replyTo === "") return "none"
  if (replyTo.startsWith(`${channel}/threads/`) && GOOGLE_CHAT_THREAD_RE.test(replyTo)) {
    return "thread"
  }
  if (replyTo.startsWith(`${channel}/messages/`) && GOOGLE_CHAT_MESSAGE_RE.test(replyTo)) {
    return "message"
  }
  throw new ChannelAddressError("googlechat", field, `Invalid Google Chat thread name: ${replyTo}`)
}

export function validateChannelDestination(input: {
  platform: string
  channel: string
  thread: string
  reply_to?: string
}): { field: "channel" | "thread" | "reply_to"; message: string } | undefined {
  if (input.channel.trim().length === 0) {
    return { field: "channel", message: "Channel destination must not be blank" }
  }
  try {
    switch (input.platform) {
      case "telegram":
        parseTelegramChatId(input.channel)
        parseTelegramReplyMessageId(input.thread, "thread")
        if (input.reply_to !== undefined) parseTelegramReplyMessageId(input.reply_to, "reply_to")
        return undefined
      case "discord":
        parseDiscordChannelId(input.channel)
        parseDiscordReplyMessageId(input.thread, "thread")
        if (input.reply_to !== undefined) parseDiscordReplyMessageId(input.reply_to, "reply_to")
        return undefined
      case "googlechat":
        classifyGoogleChatReplyTarget(input.channel, input.thread, "thread")
        if (input.reply_to !== undefined) classifyGoogleChatReplyTarget(input.channel, input.reply_to, "reply_to")
        return undefined
      default:
        return undefined
    }
  } catch (error) {
    if (error instanceof ChannelAddressError) {
      return { field: error.field, message: error.message }
    }
    throw error
  }
}
