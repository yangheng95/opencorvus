import { createOpenCorvus, createOpenCorvusClient, type Event, type OpenCorvusClient } from "@opencorvus-ai/sdk"
import { channelServiceBase } from "@opencorvus-ai/channel-config"
import { deliveryDiagnostic, type ChannelAdapter, type IncomingMessage } from "./adapter"
import { AdapterLifecycle } from "./adapter-lifecycle"
import { Generation, type ChannelRuntimeOptions, type ChannelRuntimeStartReceipt, type SessionEntry } from "./contracts"
import { Delivery, type DeliveryDisposition } from "./delivery"
import { EventConsumer } from "./event-consumer"
import { subscribeEvents } from "./event-subscription"
import { handleInbound } from "./inbound"
import { SessionCoordinator } from "./session-coordinator"
import { SharedSession } from "./shared-session"
import { abortableSleep } from "./adapters/http"
import type { STTPipeline } from "./stt/pipeline"
import type { VisionPipeline } from "./vision"

export class AdapterRegistrationConflict extends Error {
  override readonly name = "AdapterRegistrationConflict"
  constructor(readonly platform: string) {
    super("Duplicate channel adapter: " + platform)
  }
}

export class ChannelRuntime {
  private readonly candidates = new Map<string, ChannelAdapter>()
  private adapters: ChannelAdapter[] = []
  private readonly session = new SessionCoordinator<SessionEntry>()
  private bootstrapFailures: ChannelRuntimeStartReceipt["failedChannels"] = []
  private generation = new Generation(0)
  private lifecycle = new AdapterLifecycle(this.generation, this.adapters)
  private client!: OpenCorvusClient
  private server?: Awaited<ReturnType<typeof createOpenCorvus>>["server"]
  private stt?: STTPipeline
  private vision?: VisionPipeline
  private running = false
  private startPromise?: Promise<ChannelRuntimeStartReceipt>
  private stopPromise?: Promise<void>
  private services?: ReturnType<ChannelRuntime["compose"]>
  private shared?: SharedSession

  constructor(private readonly options: Readonly<ChannelRuntimeOptions> = {}) {
    const raw = options.baseUrl?.trim()
    const baseUrl = raw ? channelServiceBase(raw) : undefined
    if (raw && !baseUrl) throw new Error("Channel server URL must be a valid HTTP(S) service base with a positive port")
    this.options = Object.freeze({ ...options, baseUrl })
  }

  setSTT(pipeline: STTPipeline): void {
    this.stt = pipeline
  }

  setVision(pipeline: VisionPipeline): void {
    this.vision = pipeline
  }

  get adapterCount(): number {
    return this.health.channels.length
  }

  register(adapter: ChannelAdapter): this {
    if (this.candidates.has(adapter.platform)) throw new AdapterRegistrationConflict(adapter.platform)
    this.candidates.set(adapter.platform, adapter)
    return this
  }

  setBootstrapFailures(failures: ChannelRuntimeStartReceipt["failedChannels"]) {
    this.bootstrapFailures = Object.freeze(failures.map(failure => Object.freeze({ ...failure })))
  }

  private receipt(): ChannelRuntimeStartReceipt {
    const { channels, failedChannels } = this.lifecycle.receipt()
    return Object.freeze({ channels, failedChannels: Object.freeze([...this.bootstrapFailures, ...failedChannels]) })
  }

  get health() {
    const { channels, failedChannels } = this.receipt()
    return {
      channels: this.running ? channels : [],
      failedChannels,
      terminal: this.lifecycle.terminal,
      cleanupPending: !this.running && !!(this.server || this.adapters.length || this.lifecycle.cleanup.size),
    }
  }

  private sharedSession() {
    if (!this.options.sharedMode) return
    return (this.shared ??= new SharedSession(this.options, this.generation.signal))
  }

  private compose() {
    const signal = this.generation.signal
    const adapters = () => this.adapters
    const report = this.options.onDiagnostic ?? console.warn
    const delivery = new Delivery(this.client, signal, report, this.options.mirrorStdout)
    const drains = new Map<ChannelAdapter, { again: boolean; done: Promise<void> }>()
    const reconcile = (adapter: ChannelAdapter) => {
      const current = drains.get(adapter)
      if (current) {
        current.again = true
        return current.done
      }
      const state = { again: true, done: Promise.resolve() }
      drains.set(adapter, state)
      state.done = Promise.resolve().then(async () => {
        try {
          while (state.again && adapters().includes(adapter)) {
            signal.throwIfAborted()
            state.again = false
            await delivery.reconcile(adapter)
          }
        } finally {
          drains.delete(adapter)
        }
      })
      return state.done
    }
    const wake = async () => {
      await Promise.all(
        adapters().map((adapter) =>
          reconcile(adapter).catch((error) => {
            if (signal.aborted) return
            report("Channel delivery reconciliation failed for " + adapter.platform + ": " + deliveryDiagnostic(error))
          }),
        ),
      )
      signal.throwIfAborted()
    }
    const deps = {
      signal,
      adapters,
      delivery,
      client: this.client,
      session: this.session,
      shared: this.sharedSession(),
      reconcile,
      wake,
      options: this.options,
      vision: () => this.vision,
    }
    return { deps, consumer: new EventConsumer(deps) }
  }

  /** Page by the last returned id. Unknown outcomes stay fenced until an explicit disposition. */
  inspectAmbiguous(platform: string, after = 0) {
    return this.generation.run(() => this.components.deps.delivery.operate(platform, { kind: "ambiguous", after }))
  }

  resolveAmbiguous(platform: string, disposition: DeliveryDisposition) {
    return this.generation.run(async () => {
      const { delivery, reconcile } = this.components.deps
      const result = await delivery.operate(platform, disposition)
      const adapter = this.adapters.find((a) => a.platform === platform)
      if (adapter && (result.status === "confirmed" || result.status === "pending")) await reconcile(adapter)
      return result
    })
  }

  private get components() {
    return (this.services ??= this.compose())
  }

  async start(): Promise<ChannelRuntimeStartReceipt> {
    if (this.stopPromise) throw new Error("Channel runtime stopping")
    if (this.startPromise) return this.startPromise
    if (this.running && !this.lifecycle.terminal) return this.receipt()
    const retire = this.running || this.health.cleanupPending
    const generation = new Generation(this.generation.id + 1)
    // Retirement is part of this start. A concurrent stop must also own the
    // interval before a replacement generation can acquire any resources.
    this.startPromise = Promise.resolve()
      .then(async () => {
        if (retire) await this.release()
        if (this.stopPromise) throw new Error("Channel runtime stopped")
        this.generation = generation
        this.lifecycle = new AdapterLifecycle(generation, this.adapters)
        this.running = true
        await this.open(generation)
      })
      .then(() => {
        generation.signal.throwIfAborted()
        return this.receipt()
      })
      .catch(async (error) => {
        if (this.generation === generation && !this.stopPromise) {
          this.closeAdmission()
          try {
            await this.release()
          } catch (cleanup) {
            throw new AggregateError([error, cleanup], "Channel runtime startup rollback failed")
          }
        }
        throw error
      })
      .finally(() => {
        this.startPromise = undefined
      })
    if (retire) this.closeAdmission()
    return this.startPromise
  }

  private async open(generation: Generation) {
    generation.signal.throwIfAborted()
    const directory = this.options.directory?.trim()
    if (!directory) throw new Error("ChannelRuntime requires options.directory for project-scoped channel routes")
    const shared = this.sharedSession()
    if (shared) await shared.load()
    generation.signal.throwIfAborted()
    const baseUrl = this.options.baseUrl
    const connection = { directory, username: this.options.username, password: this.options.password }
    if (baseUrl) this.client = createOpenCorvusClient({ baseUrl, ...connection })
    else {
      const opened = await createOpenCorvus({ port: this.options.port, ...connection, signal: generation.signal })
      this.server = opened.server
      this.client = opened.client
    }
    generation.signal.throwIfAborted()
    const consumer = this.components.consumer
    if (!this.candidates.get("slack")?.startThread) consumer.retireMirror()
    this.subscribeEvents()
    await this.lifecycle.start(
      [...this.candidates.values()],
      (message, accepted) => this.handleMessage(message, accepted),
      async adapter => {
        if (adapter.platform === "slack") await this.reconcileShared(true)
      },
      (adapter) => {
        if (adapter.platform === "slack") consumer.retireMirror()
      },
    )
    void generation
      .run(async () => {
        for (const adapter of this.adapters) {
          try {
            let after = 0
            while (!generation.signal.aborted) {
              const page = await this.inspectAmbiguous(adapter.platform, after)
              if (!page.parts.length) break
              for (const part of page.parts) {
                const report = this.options.onDiagnostic ?? console.warn
                report(`Channel ${adapter.platform} delivery ${part.id} requires provider outcome inspection`)
              }
              after = page.parts.at(-1)!.id
            }
          } catch (error) {
            if (!generation.signal.aborted) (this.options.onDiagnostic ?? console.warn)(String(error))
          }
        }
        while (!generation.signal.aborted) {
          await this.reconcileShared()
          await this.components.deps.wake()
          await abortableSleep(15000, generation.signal)
        }
      })
      .catch((error) => {
        if (!generation.signal.aborted) console.error("[ChannelRuntime] delivery reconciliation failed", error)
      })
  }

  private closeAdmission() {
    this.running = false
    this.services?.consumer.retireMirror()
    this.generation.controller.abort(new Error("Channel runtime stopped"))
  }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise
    const starting = this.startPromise
    this.stopPromise = Promise.resolve(starting)
      .catch(() => {})
      .then(() => this.release())
      .finally(() => {
        this.stopPromise = undefined
      })
    this.closeAdmission()
    return this.stopPromise
  }

  private async release() {
    await this.generation.join()
    const failures = await this.lifecycle.release()
    if (this.server) {
      try {
        await this.server.close()
        this.server = undefined
      } catch (error) {
        failures.push(error)
      }
    }
    this.services = undefined
    this.shared = undefined
    this.session.clear()
    if (failures.length) throw new AggregateError(failures, "Channel runtime failed to release resource owners")
  }

  handleMessage(message: IncomingMessage, accepted?: () => void): Promise<void> {
    return this.generation.run(async () => {
      const adapter = this.adapters.find((item) => item.platform === message.platform)
      if (!adapter) throw new Error("No active adapter for " + message.platform)
      return handleInbound({ ...this.components.deps, stt: this.stt }, message, adapter, accepted)
    })
  }

  private handleEvent(event: Event) {
    return this.generation.run(() => this.components.consumer.handleEvent(event))
  }

  private async reconcileShared(ready = false) {
    try {
      await this.components.consumer.reconcileShared(ready)
    } catch (error) {
      this.generation.signal.throwIfAborted()
      const report = this.options.onDiagnostic ?? console.warn
      report("Shared message reconciliation failed: " + deliveryDiagnostic(error))
    }
  }

  private subscribeEvents() {
    const { signal } = this.generation
    void this.generation
      .run(() =>
        subscribeEvents(
          this.client,
          this.options.directory!.trim(),
          signal,
          (event) => this.handleEvent(event),
          async () => {
            await this.reconcileShared()
            await this.components.deps.wake()
          },
        ),
      )
      .catch((error) => {
        if (!signal.aborted) console.error("[ChannelRuntime] event subscription failed", error)
      })
  }

  injectPrompt(platform: string, channel: string, text: string): Promise<void> {
    return this.generation.run(async () => {
      const adapter = this.adapters.find((a) => a.platform === platform)
      if (!adapter) throw new Error(`No adapter for platform: ${platform}`)
      if (!adapter.startThread) throw new Error(`Adapter ${platform} does not support injectPrompt`)

      // Post the prompt as a visible message and get its ts for threading
      const ts = await adapter.startThread(channel, `[OpenCorvus Task] ${text}`)

      // Treat it as an incoming message — this creates session + sends prompt
      await this.handleMessage({
        id: `${platform}:${channel}:${ts}`,
        platform,
        channel,
        thread: ts,
        user: "system",
        text,
      })
    })
  }
}
