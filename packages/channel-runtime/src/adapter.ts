import { ChannelAddressError } from "@opencorvus-ai/channel-config"
import type { AudioSource } from "./stt/types"

export type AudioAttachment = AudioSource

export type ProviderReceipt = { receipt: string; providerID?: string }

export function nonBlankExternalID(value: unknown): string | undefined {
  return typeof value === "string" && /\S/.test(value) ? value : undefined
}

export function requiredProviderID(id: unknown, message = "Provider acknowledgement omitted message identity"): string {
  if (typeof id === "number") {
    if (!Number.isFinite(id)) throw new Error(message)
    return String(id)
  }
  const valid = nonBlankExternalID(id)
  if (valid !== undefined) return valid
  throw new Error(message)
}

export function providerReceipt(id: string | number | undefined): ProviderReceipt {
  const resolved = requiredProviderID(id)
  return { receipt: resolved, providerID: resolved }
}

export function optionalProviderReceipt(id: unknown, fallbackReceipt: string): ProviderReceipt {
  if (typeof id === "number" && Number.isFinite(id)) {
    const resolved = String(id)
    return { receipt: resolved, providerID: resolved }
  }
  const valid = nonBlankExternalID(id)
  if (valid !== undefined) return { receipt: valid, providerID: valid }
  return { receipt: fallbackReceipt }
}
export class DeliveryRejectedError extends Error {
  override readonly name = "DeliveryRejectedError"
}
// A transport interruption, gateway timeout or server failure can follow a successful send.
// Only an explicit rejection is safe to put back on the pending queue.
// These are local diagnostic labels. Never include upstream prose, headers or bodies.
const publicDiagnostic = Symbol("providerDiagnostic")
const httpLabels = new Map([
  [404, "not found"],
  [408, "timeout"],
  [504, "timeout"],
])
const providerLabels = new Map([
  ["Feishu:230001", "invalid message_id"],
  ["Feishu:99991663", "app secret invalid"],
  ["WeCom:40001", "invalid credential"],
])

export function providerError(action: string, status: number, code?: number, rejected = true) {
  const operation = action.slice(0, 80).replace(/[^a-zA-Z0-9 ._-]/g, "_")
  const providerCode = Number.isSafeInteger(code) ? code : undefined
  const label =
    providerCode === undefined
      ? httpLabels.get(status)
      : providerLabels.get(`${operation.split(" ", 1)[0]}:${providerCode}`)
  const message = `${operation} failed: ${providerCode ?? status}${label ? " " + label : ""}`
  const error = rejected ? new DeliveryRejectedError(message) : new Error(message)
  return Object.assign(error, { operation, status, providerCode, retryable: rejected, [publicDiagnostic]: message })
}

export async function providerFailure(response: Response, action: string, preparation = false) {
  const status = response.status
  await response.body?.cancel().catch(() => undefined)
  return providerError(action, status, undefined, preparation || (status >= 400 && status < 500 && status !== 408))
}

export function oversizedChannelText(provider: string, bytes: number, limit: number) {
  const message = `${provider} text is ${bytes} UTF-8 bytes, maximum ${limit}`
  return Object.assign(new RangeError(message), { [publicDiagnostic]: message })
}

export function deliveryDiagnostic(error: unknown) {
  if (error instanceof Error && publicDiagnostic in error && typeof error[publicDiagnostic] === "string")
    return error[publicDiagnostic]
  if (error instanceof ChannelAddressError) return error.message
  if (error instanceof ReplyPendingError) return error.message
  return error instanceof Error ? error.name.slice(0, 64) : "unknown failure"
}

type PreparedSend = () => Promise<ProviderReceipt>

export type MediaDelivery =
  | {
      kind: "binary"
      prepare?(channel: string, thread: string, bytes: Buffer, filename: string, title?: string): Promise<PreparedSend>
      send(channel: string, thread: string, bytes: Buffer, filename: string, title?: string): Promise<ProviderReceipt>
    }
  | {
      kind: "url"
      prepare?(channel: string, thread: string, url: string, filename: string, title?: string): Promise<PreparedSend>
      send(channel: string, thread: string, url: string, filename: string, title?: string): Promise<ProviderReceipt>
    }

export interface ChannelAdapter {
  readonly platform: string
  /** Webhook acknowledgements and sync cursors require a committed backend occurrence. */
  readonly durableIngress?: boolean
  onFailure?(handler: (error: unknown) => void): void
  replyDestination?(channel: string, thread: string): ReplyDestination
  start(signal?: AbortSignal): Promise<void>
  stop(): Promise<void>
  prepareSend?(channel: string, thread: string, text: string): Promise<PreparedSend>
  sendMessage(channel: string, thread: string, text: string): Promise<ProviderReceipt>
  readonly media: MediaDelivery
  startThread?(channel: string, text: string): Promise<string>
  onMessage(handler: MessageHandler): void
}

export interface IncomingMessage {
  /** Provider event identity within its native scope. */
  id: string
  /** Platform-wide key when native identifiers are conversation-scoped. */
  requestID?: string
  platform: string
  channel: string
  thread: string
  replyTo?: string
  user: string
  text: string
  audio?: AudioAttachment
}

export type MessageHandler = (msg: IncomingMessage, admission?: "wait-for-capacity") => Promise<void>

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
