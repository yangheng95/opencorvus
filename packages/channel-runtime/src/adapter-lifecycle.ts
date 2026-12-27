import type { ChannelAdapter, IncomingMessage, MessageHandler } from "./adapter"
import { conversationKey, type Generation, type ChannelRuntimeStartReceipt } from "./contracts"

const loginCleanupTimeoutMs = 1000
const capacity = 1000
const conversationLimit = 64
type Dispatch = (message: IncomingMessage, accepted?: () => void) => Promise<void>

async function boundedCleanup<T>(cleanup: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      cleanup,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Client login cleanup pending")), loginCleanupTimeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// A close during login cannot prove that the SDK will not connect later.
// Keep both disposal attempts and the physical client until stop joins them.
function observeCleanup(operation: Promise<unknown>) {
  // Late login can settle before the lifecycle calls stop. Retain its result,
  // including failures, so a caller always observes the disposal outcome.
  return operation.then(
    () => ({ ok: true as const }),
    (error) => ({ ok: false as const, error }),
  )
}

export class RetiredClient {
  private cleanup?: ReturnType<typeof observeCleanup>

  constructor(
    login: Promise<unknown>,
    immediate: Promise<unknown>,
    private close: () => Promise<unknown>,
  ) {
    this.cleanup = observeCleanup(
      Promise.allSettled([login, immediate]).then(async ([connection, first]) => {
        if (connection.status === "fulfilled") await close()
        else if (first.status === "rejected") throw first.reason
      }),
    )
  }

  async release() {
    const pending = (this.cleanup ??= observeCleanup(Promise.resolve().then(this.close)))
    const result = await boundedCleanup(pending)
    if (!result.ok) {
      if (this.cleanup === pending) this.cleanup = undefined
      throw result.error
    }
  }
}

export async function startClient(
  signal: AbortSignal | undefined,
  start: () => Promise<unknown>,
  retire: (client: RetiredClient) => void,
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
    const immediate = Promise.resolve().then(close)
    retire(new RetiredClient(login, immediate, close))
    try {
      await boundedCleanup(immediate)
    } catch (cleanup) {
      throw new AggregateError([signal.reason, cleanup], "Cancelled client login cleanup failed")
    }
    throw signal.reason
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

export function byConversation(messages: IncomingMessage[]) {
  const groups = new Map<string, IncomingMessage[]>()
  for (const message of messages) {
    const key = conversationKey(message.platform, message.channel, message.thread)
    const group = groups.get(key)
    if (group) group.push(message)
    else groups.set(key, [message])
  }
  return groups
}

// A sync batch owns one sequential producer per conversation. Limit active
// producers too, since a single sync may contain thousands of conversations.
export async function admitConversations(messages: IncomingMessage[], handle: MessageHandler, signal: AbortSignal) {
  const groups = byConversation(messages)
  const next = groups.values()
  let admitted = true
  const worker = async () => {
    for (const group of next) {
      for (const message of group) {
        if (signal.aborted) return
        try {
          await handle(message, "wait-for-capacity")
        } catch {
          // Retry this conversation from the durable cursor. Other rooms
          // can finish their admissions before the next sync.
          admitted = false
          break
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(groups.size, 16) }, worker))
  return admitted && !signal.aborted
}

async function settleStartup(operations: Promise<void>[]) {
  const results = await Promise.allSettled(operations)
  const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, "Channel startup failed in " + errors.length + " operations")
}

class Conversations {
  private readonly conversations = new Map<string, { tail?: Promise<void>; depth: number }>()
  private queued = 0
  private space?: ReturnType<typeof Promise.withResolvers<void>>

  constructor(
    private generation: Generation,
    private dispatch: Dispatch,
    private durable: boolean,
  ) {}

  async drain(buffered: IncomingMessage[]) {
    // Reserve a single ordered queue slot per conversation before live traffic
    // can arrive. Only one buffered dispatch per slot is in flight at a time.
    await settleStartup([...byConversation(buffered)].map(([key, messages]) => this.enqueueGroup(key, messages)))
  }

  async enqueue(message: IncomingMessage, admission?: "wait-for-capacity") {
    const key = conversationKey(message.platform, message.channel, message.thread)
    // A durable receipt can precede completion of the original dispatch.
    // Bounded sync producers can wait for those slots. Webhooks still fail fast.
    while (
      admission === "wait-for-capacity" &&
      (this.queued >= capacity || (this.conversations.get(key)?.depth ?? 0) >= conversationLimit)
    ) {
      await (this.space ??= Promise.withResolvers<void>()).promise
      this.generation.signal.throwIfAborted()
    }
    return this.enqueueGroup(key, [message])
  }

  private enqueueGroup(key: string, messages: IncomingMessage[]) {
    if (this.queued + messages.length > capacity) return Promise.reject(new Error("Channel delivery capacity exceeded"))
    const conversation = this.conversations.get(key) ?? { depth: 0 }
    if (conversation.depth >= conversationLimit)
      return Promise.reject(new Error("Conversation delivery capacity exceeded"))
    this.conversations.set(key, conversation)
    conversation.depth++
    const previous = conversation.tail
    const admission = this.durable ? Promise.withResolvers<void>() : undefined
    let acknowledged = false
    this.queued += messages.length
    const operation = this.generation.run(async () => {
      await previous
      const failures: Error[] = []
      for (const message of messages) {
        this.generation.signal.throwIfAborted()
        try {
          await this.dispatch(
            message,
            admission &&
              (() => {
                acknowledged = true
                admission.resolve()
              }),
          )
        } catch (cause) {
          // Live calls have their own caller. The startup buffer has already
          // been dequeued, so settle every remaining message in this slot.
          if (messages.length === 1) throw cause
          failures.push(new Error("Startup message " + message.id + " failed", { cause }))
        }
      }
      if (failures.length) throw new AggregateError(failures, failures.map((failure) => failure.message).join(", "))
      if (admission && !acknowledged) throw new Error("Channel occurrence requires durable admission")
    })
    conversation.tail = operation
      .catch((error) => {
        if (acknowledged) {
          if (!this.generation.signal.aborted) console.error("[ChannelRuntime] accepted operation failed", error)
        } else admission?.reject(error)
      })
      .finally(() => {
        this.queued -= messages.length
        this.space?.resolve()
        this.space = undefined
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

  async start(
    candidates: ChannelAdapter[],
    dispatch: Dispatch,
    onReady: (adapter: ChannelAdapter) => Promise<void>,
    onFailed?: (adapter: ChannelAdapter) => void,
  ) {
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
          onFailed?.(adapter)
        }
        try {
          adapter.onFailure?.((error) => {
            if (signal.aborted || this.failed.has(adapter)) return
            this.terminal = true
            fail(error)
          })
          adapter.onMessage(async (message, admission) => {
            signal.throwIfAborted()
            if (this.failed.has(adapter)) throw this.failed.get(adapter)
            if (message.platform !== adapter.platform) throw new Error("Channel platform mismatch")
            if (ready) return queue.enqueue(message, admission)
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
          await settleStartup([queue.drain(buffered.splice(0)), onReady(adapter)])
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
