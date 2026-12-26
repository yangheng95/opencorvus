import type { ChannelAdapter, IncomingMessage } from "./adapter"
import { conversationKey, type Generation, type ChannelRuntimeStartReceipt } from "./contracts"

const loginCleanupTimeoutMs = 1000
const capacity = 1000
const conversationLimit = 64
type Dispatch = (message: IncomingMessage, accepted?: () => void) => Promise<void>

// These SDKs do not accept an AbortSignal during login. Retire the physical
// client on cancellation, including a connection established after retirement.
export async function startClient(
  signal: AbortSignal | undefined,
  start: () => Promise<unknown>,
  retire: () => void,
  close: () => Promise<unknown>,
) {
  signal?.throwIfAborted()
  if (!signal) {
    await start()
    return
  }
  const pending = Promise.withResolvers<void>()
  const abort = () => pending.reject(signal.reason)
  signal.addEventListener("abort", abort, { once: true })
  const login = Promise.resolve().then(() => {
    signal.throwIfAborted()
    return start()
  })
  try {
    await Promise.race([login, pending.promise])
    signal.throwIfAborted()
  } catch (error) {
    if (!signal.aborted) throw error
    retire()
    const cleanup = () => Promise.resolve().then(close).catch(() => undefined)
    void login.then(cleanup, () => undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([cleanup(), new Promise<void>(resolve => { timer = setTimeout(resolve, loginCleanupTimeoutMs) })])
    } finally {
      clearTimeout(timer)
    }
    throw signal.reason
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

class Conversations {
  private readonly conversations = new Map<string, { tail?: Promise<void>; depth: number }>()
  private queued = 0

  constructor(
    private generation: Generation,
    private dispatch: Dispatch,
    private durable: boolean,
  ) {}

  enqueue(message: IncomingMessage) {
    if (this.queued >= capacity) return Promise.reject(new Error("Channel delivery capacity exceeded"))
    const key = conversationKey(message.platform, message.channel, message.thread)
    const conversation = this.conversations.get(key) ?? { depth: 0 }
    if (conversation.depth >= conversationLimit)
      return Promise.reject(new Error("Conversation delivery capacity exceeded"))
    this.conversations.set(key, conversation)
    conversation.depth++
    const previous = conversation.tail
    const admission = this.durable ? Promise.withResolvers<void>() : undefined
    let acknowledged = false
    this.queued++
    const operation = this.generation.run(async () => {
      await previous
      this.generation.signal.throwIfAborted()
      await this.dispatch(
        message,
        admission &&
          (() => {
            acknowledged = true
            admission.resolve()
          }),
      )
      if (admission && !acknowledged) throw new Error("Channel occurrence requires durable admission")
    })
    conversation.tail = operation
      .catch((error) => {
        if (acknowledged) {
          if (!this.generation.signal.aborted) console.error("[ChannelRuntime] accepted operation failed", error)
        } else admission?.reject(error)
      })
      .finally(() => {
        this.queued--
        if (--conversation.depth === 0) this.conversations.delete(key)
      })
    return admission?.promise ?? operation
  }
}

export class AdapterLifecycle {
  private readonly failed = new Map<ChannelAdapter, unknown>()
  readonly cleanup = new Set<ChannelAdapter>()
  terminal = false

  constructor(
    private generation: Generation,
    private active: ChannelAdapter[],
  ) {}

  receipt(): ChannelRuntimeStartReceipt {
    return Object.freeze({
      channels: Object.freeze(this.active.map((adapter) => adapter.platform)),
      failedChannels: Object.freeze(
        [...this.failed].map(([adapter, error]) =>
          Object.freeze({ channel: adapter.platform, detail: error instanceof Error ? error.message : String(error) }),
        ),
      ),
    })
  }

  async start(candidates: ChannelAdapter[], dispatch: Dispatch) {
    const { signal } = this.generation
    const results = await Promise.allSettled(
      candidates.map(async (adapter) => {
        let ready = false
        const buffered: IncomingMessage[] = []
        const queue = new Conversations(this.generation, dispatch, !!adapter.durableIngress)
        const fail = (error: unknown) => {
          ready = false
          this.failed.set(adapter, error)
          const index = this.active.indexOf(adapter)
          if (index >= 0) this.active.splice(index, 1)
          this.cleanup.add(adapter)
        }
        try {
          adapter.onFailure?.((error) => {
            if (signal.aborted || this.failed.has(adapter)) return
            this.terminal = true
            fail(error)
          })
          adapter.onMessage(async (message) => {
            signal.throwIfAborted()
            if (this.failed.has(adapter)) throw this.failed.get(adapter)
            if (message.platform !== adapter.platform) throw new Error("Channel platform mismatch")
            if (ready) return queue.enqueue(message)
            // A webhook can race listen(). Never acknowledge an in-memory startup buffer.
            if (adapter.durableIngress) throw new Error("Channel listener starting")
            if (buffered.length >= capacity) {
              const error = new Error(
                adapter.platform + " adapter exceeded 1000 buffered startup messages before readiness",
              )
              fail(error)
              throw error
            }
            buffered.push(message)
          })
          await adapter.start(signal)
          if (this.failed.has(adapter)) throw this.failed.get(adapter)
          signal.throwIfAborted()
          ready = true
          this.active.push(adapter)
          this.active.sort((a, b) => candidates.indexOf(a) - candidates.indexOf(b))
          const deliveries = await Promise.allSettled(buffered.splice(0).map((message) => queue.enqueue(message)))
          const failure = deliveries.find((item) => item.status === "rejected")
          if (failure) throw failure.reason
        } catch (error) {
          fail(error)
          if (!signal.aborted) {
            await adapter.stop()
            this.cleanup.delete(adapter)
          }
        }
      }),
    )
    signal.throwIfAborted()
    const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (errors.length)
      throw new AggregateError(
        errors,
        "Channel runtime could not settle " + errors.length + " rejected adapter owner(s)",
      )
    if (candidates.length && !this.active.length)
      throw new AggregateError([...this.failed.values()], "Channel runtime did not start any configured adapter")
  }

  async release() {
    const adapters = new Set([...this.active, ...this.cleanup])
    const results = await Promise.allSettled(
      [...adapters].map(async (adapter) => {
        await adapter.stop()
        this.cleanup.delete(adapter)
        const index = this.active.indexOf(adapter)
        if (index >= 0) this.active.splice(index, 1)
      }),
    )
    return results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
  }
}
