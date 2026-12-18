export async function settledWork<T, R>(input: {
  concurrency: number
  items: Iterable<T> | AsyncIterable<T>
  run: (item: T, index: number) => Promise<R>
  signal?: AbortSignal
  /** Long-lived durable discovery consumes each result as it settles instead
   * of retaining a second in-memory history. The returned array is then empty. */
  onSettled?: (result: PromiseSettledResult<R>, index: number) => void
}): Promise<PromiseSettledResult<R>[]> {
  if (!Number.isSafeInteger(input.concurrency) || input.concurrency < 1) {
    throw new Error(`Work concurrency must be a positive safe integer: ${input.concurrency}`)
  }
  const results: PromiseSettledResult<R>[] = []
  const iterator =
    Symbol.asyncIterator in input.items ? input.items[Symbol.asyncIterator]() : input.items[Symbol.iterator]()
  let nextIndex = 0
  let firstItemFailure: { reason: unknown } | undefined
  const worker = async () => {
    while (true) {
      input.signal?.throwIfAborted()
      const next = await iterator.next()
      input.signal?.throwIfAborted()
      if (next.done) return
      const index = nextIndex++
      let result: PromiseSettledResult<R>
      try {
        result = { status: "fulfilled", value: await input.run(next.value, index) }
      } catch (reason) {
        result = { status: "rejected", reason }
        if (!input.signal?.aborted || reason !== input.signal.reason) firstItemFailure ??= { reason }
      }
      if (input.onSettled) input.onSettled(result, index)
      else results[index] = result
    }
  }
  // Keep the caller's Project/settlement scope alive until all admitted work
  // has unwound, including cancellation or a source read fault.
  const workers = await Promise.allSettled(Array.from({ length: input.concurrency }, worker))
  const faults = workers.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
  try {
    await iterator.return?.()
  } catch (reason) {
    faults.push(reason)
  }
  const retainedItemFailure = firstItemFailure
  const signal = input.signal
  // A terminal discovery/cleanup failure prevents the ordinary result contract
  // from reaching its caller. Retain one real item cause, not another history.
  if (faults.length > 0 && retainedItemFailure &&
    (!signal?.aborted || retainedItemFailure.reason !== signal.reason) &&
    !faults.some((reason) => reason === retainedItemFailure.reason)) {
    faults.push(retainedItemFailure.reason)
  }
  if (signal?.aborted && faults.length > 0 && faults.every((reason) => reason === signal.reason)) {
    throw signal.reason
  }
  if (faults.length === 1) throw faults[0]
  if (faults.length > 1) throw new AggregateError(faults, "Work discovery failed")
  return results
}

/** Keep the owning scope open until every operation started together has settled. */
export function joinAll<const T extends readonly Promise<unknown>[]>(operations: T) {
  return joinOperations(operations)
}

/** A failed member can withdraw waits in the same batch, including nested
 * joins that share a reader. The parent and unrelated batches stay independent. */
export function cancellableBatch(parent?: AbortSignal) {
  const stop = new AbortController()
  return {
    signal: parent ? AbortSignal.any([parent, stop.signal]) : stop.signal,
    join<const T extends readonly Promise<unknown>[]>(operations: T) {
      return joinOperations(operations, stop)
    },
  }
}

async function joinOperations<const T extends readonly Promise<unknown>[]>(operations: T, stop?: AbortController) {
  try {
    return await Promise.all(operations)
  } catch (error) {
    stop?.abort()
    const settled = await Promise.allSettled(operations)
    if (stop) {
      // Preserve input order for real failures. An earlier reader may have
      // rejected solely because a later one failed and ended its lock wait.
      for (const result of settled) {
        if (result.status === "rejected" && result.reason !== stop.signal.reason) throw result.reason
      }
    }
    throw error
  }
}

/** Stop taking inputs on error, but join the active readers before rejecting. */
export async function mapBounded<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  if (!items.length) return []
  const results: R[] = []
  let failure: PromiseRejectedResult | undefined
  function* pending() {
    for (const item of items) {
      if (failure) return
      yield item
    }
  }
  await settledWork({
    items: pending(), concurrency: Math.min(limit, items.length), run,
    onSettled(result, index) {
      if (result.status === "rejected") failure ??= result
      else results[index] = result.value
    },
  })
  if (failure) throw failure.reason
  return results
}

type PermitWaiter = {
  resolve: (release: () => void) => void
  reject: (reason: unknown) => void
  signal?: AbortSignal
  onAbort?: () => void
}

/** Process-local physical admission only. It owns no business occurrence,
 * retry, lease, due time or settlement state. */
export class FifoPermitPool {
  private active = 0
  private readonly waiters: PermitWaiter[] = []
  private capacity: number

  constructor(limit: number) {
    this.capacity = FifoPermitPool.assertLimit(limit)
  }

  get limit(): number {
    return this.capacity
  }

  get snapshot(): { active: number; pending: number; limit: number } {
    return { active: this.active, pending: this.waiters.length, limit: this.limit }
  }

  resize(limit: number): void {
    this.capacity = FifoPermitPool.assertLimit(limit)
    this.drain()
  }

  tryAcquire(signal?: AbortSignal): (() => void) | undefined {
    signal?.throwIfAborted()
    if (this.active < this.limit && this.waiters.length === 0) return this.grant()
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    const immediate = this.tryAcquire(signal)
    if (immediate) return immediate
    return new Promise<() => void>((resolve, reject) => {
      const waiter: PermitWaiter = { resolve, reject, signal }
      waiter.onAbort = () => {
        const index = this.waiters.indexOf(waiter)
        if (index < 0) return
        this.waiters.splice(index, 1)
        reject(signal?.reason)
        this.drain()
      }
      signal?.addEventListener("abort", waiter.onAbort, { once: true })
      this.waiters.push(waiter)
      if (signal?.aborted) waiter.onAbort()
      else this.drain()
    })
  }

  async run<R>(fn: () => Promise<R>, signal?: AbortSignal): Promise<R> {
    const release = await this.acquire(signal)
    try {
      return await fn()
    } finally {
      release()
    }
  }

  private grant(): () => void {
    this.active += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.active -= 1
      this.drain()
    }
  }

  private drain(): void {
    while (this.active < this.limit && this.waiters.length > 0) {
      const waiter = this.waiters.shift()!
      waiter.signal?.removeEventListener("abort", waiter.onAbort!)
      if (waiter.signal?.aborted) {
        waiter.reject(waiter.signal.reason)
        continue
      }
      waiter.resolve(this.grant())
    }
  }

  private static assertLimit(limit: number): number {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error(`Permit limit must be a positive safe integer: ${limit}`)
    }
    return limit
  }
}
