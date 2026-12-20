import type { AudioSource } from "./stt/types"

export type AudioAttachment = AudioSource

export interface ChannelAdapter {
  readonly platform: string
  /** Webhook acknowledgements and sync cursors require a committed backend occurrence. */
  readonly durableIngress?: boolean
  readonly textLimit?: number
  onFailure?(handler: (error: unknown) => void): void
  replyDestination?(channel: string): ReplyDestination
  start(signal?: AbortSignal): Promise<void>
  stop(): Promise<void>
  sendMessage(channel: string, thread: string, text: string): Promise<void>
  uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string): Promise<void>
  uploadImageUrl?(channel: string, thread: string, url: string, filename: string, title?: string): Promise<void>
  startThread?(channel: string, text: string): Promise<string>
  onMessage(handler: MessageHandler): void
}

export interface IncomingMessage {
  /** Stable provider event/message identity used for durable ingress ownership. */
  id: string
  platform: string
  channel: string
  thread: string
  user: string
  text: string
  audio?: AudioAttachment
}

export type MessageHandler = (msg: IncomingMessage) => Promise<void>

export type ReplyDestination =
  | { status: "ready" }
  | { status: "pending"; reason: "expired" | "missing"; context: "serviceUrl" | "sessionWebhook" }

export class ReplyPendingError extends Error {
  readonly status = "pending"
  constructor(
    readonly platform: string,
    readonly channel: string,
    readonly destination: Extract<ReplyDestination, { status: "pending" }>,
  ) {
    super([platform, channel, "reply pending", destination.context, destination.reason].join(" "))
    this.name = "ReplyPendingError"
  }
}
