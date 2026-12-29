import { PollFailure, PollRetry } from "./poll-retry"
import { DeliveryRejectedError, nonBlankExternalID, providerReceipt, providerFailure, requiredProviderID } from "../adapter"
import { byConversation } from "../adapter-lifecycle"
import type { ChannelAdapter, IncomingMessage, MessageHandler } from "../adapter"
import { base, deadline } from "./http"
import { channelServiceBase } from "@opencorvus-ai/channel-config"
import { isRecord } from "@opencorvus-ai/util/is-record"

type SendResponse = {
  timestamp?: unknown
}

function signalTimestamp(value: unknown): number | undefined {
  const timestamp = typeof value === "string" ? Number(value) : value
  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp <= 0) return
  if (typeof value === "string" && String(timestamp) !== value) return
  return timestamp
}

function quoteTimestamp(thread: string) {
  if (thread === "") return undefined
  const timestamp = signalTimestamp(thread)
  if (timestamp === undefined) throw new DeliveryRejectedError("Signal quote timestamp must be a canonical positive safe integer")
  return timestamp
}

function parseSignalSource(envelope: Record<string, unknown>): string | undefined | "invalid" {
  for (const field of ["source", "sourceNumber", "sourceUuid"] as const) {
    const raw = envelope[field]
    if (raw === undefined || raw === null) continue
    if (typeof raw !== "string") return "invalid"
    const valid = nonBlankExternalID(raw)
    if (valid !== undefined) return valid
  }
  return undefined
}

function parseSignalEnvelope(item: unknown, platform: string): IncomingMessage | undefined {
  const envelope = isRecord(item) && "envelope" in item ? item.envelope : item
  if (!isRecord(envelope) || !Object.keys(envelope).length) {
    console.warn("[Signal] skipping malformed envelope: expected a nonempty object")
    return undefined
  }
  const rawDataMessage = envelope.dataMessage
  if (rawDataMessage === undefined || rawDataMessage === null) return undefined
  if (!isRecord(rawDataMessage)) {
    console.warn("[Signal] skipping malformed envelope: dataMessage must be an object")
    return undefined
  }
  const rawMessage = rawDataMessage.message
  if (rawMessage === undefined || rawMessage === null) return undefined
  if (typeof rawMessage !== "string") {
    console.warn("[Signal] skipping malformed envelope: dataMessage.message must be a string")
    return undefined
  }
  const text = rawMessage.trim()
  if (!text) return undefined

  const source = parseSignalSource(envelope)
  if (source === "invalid" || !source) {
    console.warn("[Signal] skipping malformed envelope: missing or non-string source")
    return undefined
  }

  const rawOccurrence = rawDataMessage.timestamp ?? envelope.timestamp
  if (typeof rawOccurrence !== "number" || signalTimestamp(rawOccurrence) === undefined) {
    console.warn("[Signal] skipping malformed envelope: missing or invalid numeric timestamp")
    return undefined
  }

  let quoted: string | undefined
  if (rawDataMessage.quote !== undefined && rawDataMessage.quote !== null) {
    if (!isRecord(rawDataMessage.quote)) {
      console.warn("[Signal] skipping malformed envelope: dataMessage.quote must be an object")
      return undefined
    }
    const rawQuoteId = rawDataMessage.quote.id
    const timestamp = signalTimestamp(rawQuoteId)
    if (timestamp === undefined) {
      console.warn("[Signal] skipping malformed envelope: dataMessage.quote.id is invalid")
      return undefined
    }
    quoted = String(timestamp)
  }

  const occurrence = String(rawOccurrence)
  return {
    id: `${source}:${occurrence}`,
    platform,
    channel: source,
    thread: quoted ?? occurrence,
    ...(quoted !== undefined ? { replyTo: quoted } : {}),
    user: source,
    text,
  }
}

export class SignalAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", send: this.uploadImage.bind(this) } as const
  readonly platform = "signal"
  private handler?: MessageHandler
  private service: string
  private account: string
  private running = false
  private abortController?: AbortController
  private lifetime?: AbortSignal
  private failure?: (error: unknown) => void
  onFailure(handler: (error: unknown) => void) {
    this.failure = handler
  }

  private startPromise?: Promise<void>
  private loop?: Promise<void>

  constructor(opts: { service: string; account: string }) {
    const service = channelServiceBase(opts.service)
    if (!service) throw new Error("Signal service URL must be a valid http:// or https:// base URL")
    const account = opts.account.trim()
    if (!account) throw new Error("Signal account is required")
    this.service = base(service)
    this.account = account
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }

  async start(parent?: AbortSignal): Promise<void> {
    if (this.running) return
    if (this.startPromise) return this.startPromise
    const controller = new AbortController()
    this.abortController = controller
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
    this.lifetime = signal
    let startup!: Promise<void>
    startup = (async () => {
      try {
        const initial = await this.receive(signal)
        if (signal.aborted || this.abortController !== controller) return
        this.running = true
        await this.dispatch(initial, signal)
        if (!this.running || signal.aborted || this.abortController !== controller) return
        this.loop = this.pull(signal).catch((error) => {
          if (!signal.aborted) {
            this.running = false
            this.failure?.(error)
          }
        })
        console.log("[Signal] Receive loop started")
      } catch (err) {
        if (this.abortController === controller) {
          this.running = false
          this.abortController = undefined
        }
        throw err
      }
    })().finally(() => {
      if (this.startPromise === startup) this.startPromise = undefined
    })
    this.startPromise = startup
    return startup
  }

  async stop(): Promise<void> {
    this.running = false
    this.abortController?.abort()
    this.abortController = undefined
    const startup = this.startPromise
    if (startup) await startup.catch(() => undefined)
    const loop = this.loop
    this.loop = undefined
    // Poll loop may reject during shutdown — expected
    if (loop) await loop.catch(() => undefined)
  }

  async sendMessage(channel: string, thread: string, text: string) {
    const receipt = await this.send({
      recipients: [channel],
      message: text,
      quote_timestamp: quoteTimestamp(thread),
    })
    return providerReceipt(signalTimestamp(receipt.timestamp))
  }

  async startThread(channel: string, text: string): Promise<string> {
    const data = await this.send({
      recipients: [channel],
      message: text,
    })
    return requiredProviderID(signalTimestamp(data.timestamp), "signal missing thread identity")
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    const receipt = await this.send({
      recipients: [channel],
      message: title ?? filename,
      quote_timestamp: quoteTimestamp(thread),
      base64_attachments: [imageBuffer.toString("base64")],
    })
    return providerReceipt(signalTimestamp(receipt.timestamp))
  }

  private async send(payload: Record<string, unknown>) {
    const res = await fetch(`${this.service}/v2/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        number: this.account,
        ...payload,
      }),
      signal: deadline(30_000, this.lifetime),
    })
    if (!res.ok) throw await providerFailure(res, "Signal send")
    const parsed: unknown = await res.json().catch(() => undefined)
    if (!isRecord(parsed)) {
      throw new Error("Signal send returned non-object response")
    }
    if (
      parsed.error !== undefined &&
      parsed.error !== null &&
      parsed.error !== false &&
      parsed.error !== ""
    ) {
      throw new DeliveryRejectedError("Signal response included provider error")
    }
    return parsed as SendResponse
  }

  private async pull(stopSignal: AbortSignal) {
    const retry = new PollRetry(stopSignal)
    while (this.running && !stopSignal.aborted) {
      let messages: IncomingMessage[]
      try {
        messages = await this.receive(stopSignal)
      } catch (error) {
        await retry.wait(error)
        continue
      }
      if (!this.running || stopSignal.aborted) break
      retry.reset()
      await this.dispatch(messages, stopSignal)
    }
  }

  private async receive(stopSignal?: AbortSignal): Promise<IncomingMessage[]> {
    const timeout = AbortSignal.timeout(20_000)
    const signal = stopSignal ? AbortSignal.any([stopSignal, timeout]) : timeout
    const res = await fetch(`${this.service}/v1/receive/${encodeURIComponent(this.account)}?timeout=5`, {
      signal,
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new PollFailure(res)
    }
    const parsed: unknown = await res.json()
    if (!Array.isArray(parsed)) {
      throw new Error("Signal receive failed: expected an array of envelopes")
    }
    const messages: IncomingMessage[] = []
    for (const item of parsed) {
      const message = parseSignalEnvelope(item, this.platform)
      if (message) messages.push(message)
    }
    return messages
  }

  private async dispatch(messages: IncomingMessage[], stopSignal?: AbortSignal) {
    if (!this.handler || messages.length === 0) return
    const handle = this.handler
    await Promise.all(
      [...byConversation(messages).values()].map(async (group) => {
        for (const message of group) {
          if (!this.running || stopSignal?.aborted) return
          try {
            await handle(message)
          } catch (error) {
            if (!stopSignal?.aborted) console.error("[Signal] handler error:", error)
          }
        }
      }),
    )
  }
}
