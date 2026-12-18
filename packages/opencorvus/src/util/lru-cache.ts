/**
 * Bounded least-recently-used cache backed by Map insertion order.
 * Reads promote entries; writes evict the oldest entry before insertion.
 */
export class LruCache<K, V> {
  private readonly values = new Map<K, V>()

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error(`LruCache limit must be a positive integer (got ${limit})`)
    }
  }

  get size(): number {
    return this.values.size
  }

  /** Oldest first, without promoting the entries being copied. */
  entries() {
    return this.values.entries()
  }

  peek(key: K): V | undefined {
    return this.values.get(key)
  }

  get(key: K): V | undefined {
    if (!this.values.has(key)) return undefined
    const value = this.values.get(key)!
    this.values.delete(key)
    this.values.set(key, value)
    return value
  }

  set(key: K, value: V): void {
    if (this.values.has(key)) {
      this.values.delete(key)
    } else if (this.values.size >= this.limit) {
      const oldest = this.values.keys().next()
      if (!oldest.done) this.values.delete(oldest.value)
    }
    this.values.set(key, value)
  }

  delete(key: K): boolean {
    return this.values.delete(key)
  }

  /** Evict the oldest positive-weight entries first, leaving zero-weight work in flight. */
  trimToWeight(limit: number, weightOf: (value: V) => number): void {
    let total = 0
    for (const value of this.values.values()) total += weightOf(value)
    for (const [key, value] of this.values) {
      if (total <= limit) break
      const weight = weightOf(value)
      if (weight === 0) continue
      this.values.delete(key)
      total -= weight
    }
  }

  clear(): void {
    this.values.clear()
  }
}

type Pending<V> = { owner: AbortController; result: Promise<V>; readers: number }

/** Share pending work until settlement or invalidation. Only completed values
 * compete for retention. A zero limit shares requests without retaining results. */
export class AsyncLruCache<K, V> {
  private readonly pending = new Map<K, Pending<V>>()
  private readonly ready?: LruCache<K, V>

  constructor(limit: number, private readonly budget?: { max: number; size: (value: V) => number }) {
    if (limit !== 0) this.ready = new LruCache(limit)
  }

  get(key: K) {
    const job = this.pending.get(key)
    return job ? this.join(key, job) : this.ready?.get(key)
  }

  async load(key: K, start: (owner: AbortSignal) => Promise<V>, signal?: AbortSignal): Promise<V> {
    signal?.throwIfAborted()
    const active = this.pending.get(key)
    if (active) return this.join(key, active, signal)
    const existing = this.ready?.get(key)
    if (existing !== undefined) return existing

    const owner = new AbortController()
    const result = Promise.resolve().then(async () => {
      try {
        owner.signal.throwIfAborted()
        const value = await start(owner.signal)
        owner.signal.throwIfAborted()
        if (this.pending.get(key)?.owner === owner && this.ready && (!this.budget || this.budget.size(value) <= this.budget.max)) {
          this.ready.set(key, value)
          if (this.budget) this.ready.trimToWeight(this.budget.max, this.budget.size)
        }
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
