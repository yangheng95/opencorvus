import { LruCache } from "@opencorvus-ai/util/lru-cache"

export { LruCache }

type Pending<V> = { owner: AbortController; result: Promise<V>; readers: number }

/** Share pending work until settlement or invalidation. Only completed values
 * compete for retention. A zero limit shares requests without retaining results. */
export class AsyncLruCache<K, V> {
  private readonly pending = new Map<K, Pending<V>>()
  private readonly ready?: LruCache<K, V>

  constructor(limit: number, private readonly budget?: { max: number; size: (value: V) => number }) {
    if (limit !== 0) this.ready = new LruCache(limit)
  }

  get(key: K, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const job = this.pending.get(key)
    return job ? this.join(key, job, signal) : this.ready?.get(key)
  }

  private retain(key: K, value: V, keep?: (resident: V) => boolean) {
    const ready = this.ready
    if (!ready) return
    if (this.budget || keep) {
      const remaining = this.budget ? this.budget.max - this.budget.size(value) : 0
      if (remaining < 0) return
      const weightOf = this.budget?.size ?? (() => 0)
      if (!ready.trimToWeight(remaining, weightOf, ready.limit - 1, keep)) return
    }
    ready.set(key, value)
  }

  async load(
    key: K,
    start: (owner: AbortSignal) => Promise<V>,
    signal?: AbortSignal,
    keep?: (resident: V) => boolean,
  ): Promise<V> {
    const existing = this.get(key, signal)
    if (existing !== undefined) return existing

    const owner = new AbortController()
    const result = Promise.resolve().then(async () => {
      try {
        owner.signal.throwIfAborted()
        const value = await start(owner.signal)
        owner.signal.throwIfAborted()
        if (this.pending.get(key)?.owner === owner) this.retain(key, value, keep)
        return value
      } finally {
        if (this.pending.get(key)?.owner === owner) this.pending.delete(key)
      }
    })
    const job = { owner, result, readers: 0 }
    this.pending.set(key, job)
    return this.join(key, job, signal)
  }

  private join(key: K, job: Pending<V>, signal?: AbortSignal) {
    // Readers without a cancellation signal stay through physical settlement.
    job.readers++
    if (!signal) return job.result
    const reader = AbortSignal.any([signal])
    const wait = Promise.withResolvers<V>()
    const withdraw = () => {
      if (--job.readers > 0) {
        wait.reject(reader.reason)
        return
      }
      // Retire synchronously so a retry in this same turn gets its own job.
      // The last reader waits for the owner's actual cleanup below.
      if (this.pending.get(key) === job) this.pending.delete(key)
      job.owner.abort(reader.reason)
    }
    reader.addEventListener("abort", withdraw, { once: true })
    job.result.then(wait.resolve, wait.reject)
    return wait.promise.finally(() => {
      reader.removeEventListener("abort", withdraw)
      reader.throwIfAborted()
    })
  }

  delete(key: K) {
    this.pending.delete(key)
    this.ready?.delete(key)
  }

  *keys() {
    yield* this.pending.keys()
    if (this.ready) for (const [key] of this.ready.entries()) yield key
  }

  clear() {
    this.pending.clear()
    this.ready?.clear()
  }
}
