import { PollFailure, PollRetry } from "./poll-retry"
import { DeliveryRejectedError, providerReceipt, providerFailure } from "../adapter"
import { byConversation } from "../adapter-lifecycle"
import type { ChannelAdapter, IncomingMessage, MessageHandler } from "../adapter"
import { base, deadline } from "./http"
import { isRecord } from "@opencorvus-ai/util/is-record"

type Envelope = {
  envelope?: {
    source?: string
    sourceNumber?: string
    sourceUuid?: string
    timestamp?: number
    dataMessage?: {
      message?: string
      timestamp?: number
      quote?: {
        id?: number
      }
    }
  }
  source?: string
  sourceNumber?: string
  sourceUuid?: string
  timestamp?: number
  dataMessage?: {
    message?: string
    timestamp?: number
    quote?: {
      id?: number
    }
  }
}

type SendResponse = {
  timestamp?: number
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
    this.service = base(opts.service)
    this.account = opts.account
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
        if (this.abortController === controller) this.abortController = undefined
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
      quote_timestamp: thread ? Number(thread) || undefined : undefined,
    })
    return providerReceipt(receipt.timestamp)
  }

  async startThread(channel: string, text: string): Promise<string> {
    const data = await this.send({
      recipients: [channel],
      message: text,
    })
    const id = data.timestamp
    if (!id) throw new Error("signal missing thread identity")
    return String(id)
  }

  async uploadImage(channel: string, thread: string, imageBuffer: Buffer, filename: string, title?: string) {
    const receipt = await this.send({
      recipients: [channel],
      message: title ?? filename,
      quote_timestamp: thread ? Number(thread) || undefined : undefined,
      base64_attachments: [imageBuffer.toString("base64")],
    })
    return providerReceipt(receipt.timestamp)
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
      let data: Envelope[]
      try {
        data = await this.receive(stopSignal)
      } catch (error) {
        await retry.wait(error)
        continue
      }
      if (!this.running || stopSignal.aborted) break
      retry.reset()
      await this.dispatch(data, stopSignal)
    }
  }

  private async receive(stopSignal?: AbortSignal): Promise<Envelope[]> {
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
    if (
      !Array.isArray(parsed) ||
      parsed.some((item) => {
        if (!isRecord(item)) return true
        const envelope = "envelope" in item ? item.envelope : item
        return !isRecord(envelope) || !Object.keys(envelope).length
      })
    ) {
      throw new Error("Signal receive failed: expected an array of envelopes")
    }
    return parsed
  }

  private async dispatch(data: Envelope[], stopSignal?: AbortSignal) {
    if (!this.handler || data.length === 0) return
    const handle = this.handler
    const messages: IncomingMessage[] = []
    for (const item of data) {
      if (!this.running || stopSignal?.aborted) break
      if (!item || typeof item !== "object") continue
      const envelope = item.envelope ?? item
      const source = envelope.source ?? envelope.sourceNumber ?? envelope.sourceUuid
      const text = (envelope.dataMessage?.message ?? "").trim()
      if (!source || !text) continue
      const occurrence = envelope.dataMessage?.timestamp ?? envelope.timestamp
      if (occurrence === undefined || occurrence === null) continue
      const quoted = envelope.dataMessage?.quote?.id
      messages.push({
        id: `${source}:${occurrence}`,
        platform: this.platform,
        channel: source,
        thread: String(quoted ?? occurrence),
        ...(quoted != null ? { replyTo: String(quoted) } : {}),
        user: source,
        text,
      })
    }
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
