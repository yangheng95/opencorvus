import type { AudioSource } from "./stt/types"

export type AudioAttachment = AudioSource

export type ProviderReceipt = { receipt: string; providerID?: string }
export function providerReceipt(id: string | number | undefined): ProviderReceipt {
  if (id === undefined || id === "") throw new Error("Provider acknowledgement omitted message identity")
  return { receipt: String(id), providerID: String(id) }
}
export class DeliveryRejectedError extends Error {
  override readonly name = "DeliveryRejectedError"
}
// A transport interruption, gateway timeout or server failure can follow a successful send.
// Only an explicit rejection is safe to put back on the pending queue.
export async function providerFailure(response: Response, action: string) {
  const message = `${action} failed: ${response.status} ${await response.text()}`
  return response.status >= 400 && response.status < 500 && response.status !== 408
    ? new DeliveryRejectedError(message)
    : new Error(message)
}

export type MediaDelivery =
  | {
      kind: "binary"
      send(
        channel: string,
        thread: string,
        bytes: Buffer,
        filename: string,
        title?: string,
      ): Promise<ProviderReceipt | void>
    }
  | {
      kind: "url"
      send(
        channel: string,
        thread: string,
        url: string,
        filename: string,
        title?: string,
      ): Promise<ProviderReceipt | void>
    }

export interface ChannelAdapter {
  readonly platform: string
  /** Webhook acknowledgements and sync cursors require a committed backend occurrence. */
  readonly durableIngress?: boolean
  readonly textLimit?: number
  onFailure?(handler: (error: unknown) => void): void
  replyDestination?(channel: string): ReplyDestination
  start(signal?: AbortSignal): Promise<void>
  stop(): Promise<void>
  sendMessage(channel: string, thread: string, text: string): Promise<ProviderReceipt | void>
  readonly media: MediaDelivery
  startThread?(channel: string, text: string): Promise<string>
  onMessage(handler: MessageHandler): void
}

export interface IncomingMessage {
  /** Stable provider event/message identity used for durable ingress ownership. */
  id: string
  platform: string
  channel: string
  thread: string
  replyTo?: string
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
