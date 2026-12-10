import type { ChannelAdapter, MessageHandler } from "../adapter"
import { abortableSleep, base } from "./http"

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
  readonly platform = "signal"
  private handler?: MessageHandler
  private service: string
  private account: string
  private running = false
  private abortController?: AbortController
  private loop?: Promise<void>

  constructor(opts: { service: string; account: string }) {
    this.service = base(opts.service)
    this.account = opts.account
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }

  async start(): Promise<void> {
    if (this.running) return
    const controller = new AbortController()
    this.abortController = controller
    const initial = await this.receive(controller.signal)
    this.running = true
    await this.dispatch(initial)
    this.loop = this.pull(controller.signal)
    console.log("[Signal] Receive loop started")
  }

  async stop(): Promise<void> {
    this.running = false
    this.abortController?.abort()
    this.abortController = undefined
    const loop = this.loop
    this.loop = undefined
    // Poll loop may reject during shutdown — expected
    if (loop) await loop.catch(() => undefined)
  }

  async sendMessage(channel: string, thread: string, text: string): Promise<void> {
    await this.send({
      recipients: [channel],
      message: text,
      quote_timestamp: thread ? Number(thread) || undefined : undefined,
    })
  }

  async startThread(channel: string, text: string): Promise<string> {
    const data = await this.send({
      recipients: [channel],
      message: text,
    })
    return String(data.timestamp ?? Date.now())
  }

  async uploadImage(
    channel: string,
    thread: string,
    imageBuffer: Buffer,
    filename: string,
    title?: string,
  ): Promise<void> {
    await this.send({
      recipients: [channel],
      message: title ?? filename,
      quote_timestamp: thread ? Number(thread) || undefined : undefined,
      base64_attachments: [imageBuffer.toString("base64")],
    })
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
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) throw new Error(`Signal send failed: ${res.status} ${await res.text()}`)
    return (await res.json().catch(() => ({}))) as SendResponse
  }

  private async pull(stopSignal: AbortSignal) {
    while (this.running && !stopSignal.aborted) {
      const data = await this.receive(stopSignal).catch(() => undefined)
      if (!this.running || stopSignal.aborted) break
      if (!data) {
        await abortableSleep(1000, stopSignal)
        continue
      }
      await this.dispatch(data)
    }
  }

  private async receive(stopSignal?: AbortSignal): Promise<Envelope[]> {
    const timeout = AbortSignal.timeout(20_000)
    const signal = stopSignal ? AbortSignal.any([stopSignal, timeout]) : timeout
    const res = await fetch(`${this.service}/v1/receive/${encodeURIComponent(this.account)}?timeout=5`, {
      signal,
    })
    if (!res.ok) throw new Error(`Signal receive failed: ${res.status} ${await res.text()}`)
    return (await res.json().catch(() => [])) as Envelope[]
  }

  private async dispatch(data: Envelope[]) {
    if (!this.handler || data.length === 0) return
    for (const item of data) {
        const envelope = item.envelope ?? item
        const source = envelope.source ?? envelope.sourceNumber ?? envelope.sourceUuid
        const text = (envelope.dataMessage?.message ?? "").trim()
        if (!source || !text) continue
        const occurrence = envelope.dataMessage?.timestamp ?? envelope.timestamp
        if (occurrence === undefined || occurrence === null) continue
        const thread = String(envelope.dataMessage?.quote?.id ?? occurrence)
        await this.handler({
          id: `${source}:${occurrence}`,
          platform: this.platform,
          channel: source,
          thread,
          user: source,
          text,
        })
    }
  }
}
