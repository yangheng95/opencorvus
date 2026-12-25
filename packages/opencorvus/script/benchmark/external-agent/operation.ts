export const EXTERNAL_BENCHMARK_SCHEMA_VERSION = 1 as const

export async function awaitBenchmarkOperationDeadline<T>(input: {
  operation: Promise<T>
  signal?: AbortSignal
  timeoutMs: number
  timeoutMessage: string
}): Promise<T> {
  if (input.signal?.aborted) {
    void input.operation.catch(() => undefined)
    throw input.signal.reason
  }
  let timeout: ReturnType<typeof setTimeout> | undefined
  let abortListener: (() => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    if (!input.signal) return
    abortListener = () => reject(input.signal!.reason)
    input.signal.addEventListener("abort", abortListener, { once: true })
  })
  const expired = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => reject(new Error(input.timeoutMessage)), input.timeoutMs)
  })
  try {
    return await Promise.race([input.operation, aborted, expired])
  } finally {
    if (timeout) clearTimeout(timeout)
    if (abortListener) input.signal?.removeEventListener("abort", abortListener)
  }
}

export class EmptySuccessfulJsonResponseError extends Error {
  constructor(readonly route: string) {
    super(`Successful JSON response for ${route} had an empty body`)
    this.name = "EmptySuccessfulJsonResponseError"
  }
}

export function parseRequiredJsonResponse<T>(body: string, route: string, decoder: (value: unknown) => T): T {
  if (!body) throw new EmptySuccessfulJsonResponseError(route)
  return decoder(JSON.parse(body))
}

export async function retryReadOnlyProjection<T>(input: {
  read: () => Promise<T>
  deadline: number
  delayMs?: number
  now?: () => number
  delay?: (milliseconds: number) => Promise<void>
}): Promise<T> {
  const now = input.now ?? Date.now
  const delay = input.delay ?? ((milliseconds: number) => Bun.sleep(milliseconds))
  const delayMs = input.delayMs ?? 250
  while (true) {
    try {
      return await input.read()
    } catch (error) {
      if (!(error instanceof EmptySuccessfulJsonResponseError) || now() >= input.deadline) throw error
      await delay(Math.min(delayMs, Math.max(0, input.deadline - now())))
      if (now() >= input.deadline) throw error
    }
  }
}

export async function settlePendingSnapshotAfterRefresh<Pending, Snapshot>(input: {
  pending: Set<Pending>
  include?: (item: Pending) => boolean
  refresh: () => Promise<Snapshot>
  settle: (items: readonly Pending[], snapshot: Snapshot) => Promise<void>
}) {
  const items = [...input.pending].filter((item) => input.include?.(item) ?? true)
  for (const item of items) input.pending.delete(item)
  const snapshot = await input.refresh()
  await input.settle(items, snapshot)
  return items
}

export async function mapSettledWithBoundedConcurrency<Input, Output>(
  values: readonly Input[],
  concurrency: number,
  mapper: (value: Input, index: number) => Promise<Output>,
  options: { shouldStart?: () => boolean } = {},
) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new Error("Bounded concurrency must be a positive safe integer")
  }
  const results = new Array<PromiseSettledResult<Output>>(values.length)
  let nextIndex = 0
  const workerCount = Math.min(concurrency, values.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        if (options.shouldStart && !options.shouldStart()) {
          while (nextIndex < values.length) {
            const stoppedIndex = nextIndex
            nextIndex += 1
            results[stoppedIndex] = {
              status: "rejected",
              reason: new Error("Bounded concurrency admission stopped before mapper start"),
            }
          }
          return
        }
        const index = nextIndex
        nextIndex += 1
        if (index >= values.length) return
        try {
          results[index] = { status: "fulfilled", value: await mapper(values[index]!, index) }
        } catch (reason) {
          results[index] = { status: "rejected", reason }
        }
      }
    }),
  )
  return results
}

export function createRestartableDrain(input: { hasWork: () => boolean; drain: () => Promise<void> }) {
  let failure: Error | undefined
  let running: Promise<void> | undefined
  const start = () => {
    if (failure || running || !input.hasWork()) return
    const settled = Promise.resolve()
      .then(input.drain)
      .catch((error) => {
        failure = error instanceof Error ? error : new Error(String(error))
      })
    const tracked = settled.finally(() => {
      if (running === tracked) running = undefined
      start()
    })
    running = tracked
  }
  return {
    wake: start,
    failure: () => failure,
    waitForIdle: async () => {
      while (running || input.hasWork()) {
        if (failure) throw failure
        start()
        const current = running
        if (current) await current
      }
      if (failure) throw failure
    },
  }
}

export function benchmarkRunKey(startedAt: number, runID: string) {
  return `${new Date(startedAt).toISOString().replaceAll(":", "-")}-${runID}`
}

export async function within<T>(promise: Promise<T>, timeoutMs: number, label: string) {
  return awaitBenchmarkOperationDeadline({
    operation: promise,
    timeoutMs,
    timeoutMessage: `${label} exceeded ${timeoutMs}ms`,
  })
}
