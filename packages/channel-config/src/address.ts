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

const TELEGRAM_CHAT_ID_RE = /^-?\d+$/
const DISCORD_SNOWFLAKE_RE = /^[1-9]\d{0,19}$/
const DISCORD_SNOWFLAKE_MAX = 0xffff_ffff_ffff_ffffn
const GOOGLE_CHAT_SPACE_RE = /^spaces\/[A-Za-z0-9._-]+$/
const GOOGLE_CHAT_THREAD_RE = /^spaces\/[^/\s]+\/threads\/[^/\s]+$/
const GOOGLE_CHAT_MESSAGE_RE = /^spaces\/[^/\s]+\/messages\/[^/\s]+$/

export function parseTelegramChatId(channel: string): number {
  const trimmed = channel.trim()
  if (!TELEGRAM_CHAT_ID_RE.test(trimmed)) {
    throw new ChannelAddressError("telegram", "channel", `Invalid Telegram chat id: ${channel}`)
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed)) {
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
  const effectiveReply = input.reply_to ?? input.thread
  const replyField: "thread" | "reply_to" = input.reply_to !== undefined ? "reply_to" : "thread"
  try {
    switch (input.platform) {
      case "telegram":
        parseTelegramChatId(input.channel)
        parseTelegramReplyMessageId(effectiveReply, replyField)
        return undefined
      case "discord":
        parseDiscordReplyMessageId(effectiveReply, replyField)
        return undefined
      case "googlechat":
        classifyGoogleChatReplyTarget(input.channel, effectiveReply, replyField)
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
