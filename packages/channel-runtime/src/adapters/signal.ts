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
  private startPromise?: Promise<void>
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
    if (this.startPromise) return this.startPromise
    const controller = new AbortController()
    this.abortController = controller
    let startup!: Promise<void>
    startup = (async () => {
      try {
        const initial = await this.receive(controller.signal)
        if (controller.signal.aborted || this.abortController !== controller) return
        this.running = true
        await this.dispatch(initial, controller.signal)
        if (!this.running || controller.signal.aborted || this.abortController !== controller) return
        this.loop = this.pull(controller.signal)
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
      await this.dispatch(data, stopSignal)
    }
  }

  private async receive(stopSignal?: AbortSignal): Promise<Envelope[]> {
    const timeout = AbortSignal.timeout(20_000)
    const signal = stopSignal ? AbortSignal.any([stopSignal, timeout]) : timeout
    const res = await fetch(`${this.service}/v1/receive/${encodeURIComponent(this.account)}?timeout=5`, {
      signal,
    })
    if (!res.ok) throw new Error(`Signal receive failed: ${res.status} ${await res.text()}`)
    const parsed: unknown = await res.json().catch(() => [])
    return Array.isArray(parsed) ? (parsed as Envelope[]) : []
  }

  private async dispatch(data: Envelope[], stopSignal?: AbortSignal) {
    if (!this.handler || data.length === 0) return
    for (const item of data) {
      if (!this.running || stopSignal?.aborted) break
      if (!item || typeof item !== "object") continue
      const envelope = item.envelope ?? item
      const source = envelope.source ?? envelope.sourceNumber ?? envelope.sourceUuid
      const text = (envelope.dataMessage?.message ?? "").trim()
      if (!source || !text) continue
      const occurrence = envelope.dataMessage?.timestamp ?? envelope.timestamp
      if (occurrence === undefined || occurrence === null) continue
      const thread = String(envelope.dataMessage?.quote?.id ?? occurrence)
      try {
        await this.handler({
          id: `${source}:${occurrence}`,
          platform: this.platform,
          channel: source,
          thread,
          user: source,
          text,
        })
      } catch (err) {
        console.error("[Signal] handler error:", err)
      }
    }
  }
}
