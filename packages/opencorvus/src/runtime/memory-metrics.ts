import { Log } from "@/util/log"

const log = Log.create({ service: "runtime.memory" })

const DEFAULT_INTERVAL_MS = 60_000
const MAX_TIMER_INTERVAL_MS = 2_147_483_647
const DISABLED_VALUES = new Set(["0", "false", "no", "off"])

type HeapObservation = { heapUsed: number; heapTotal: number }
type HeapMeasurement = HeapObservation | { heapUsed: null; heapTotal: null; heapError: "invalid" | "unavailable" }

type RuntimeMemorySnapshot = {
  pid: number
  uptimeMs: number
  process: {
    rss: number
    external: number
    arrayBuffers: number
  } & HeapMeasurement
  providers: Record<string, unknown>
}

export namespace ServeRuntimeMemoryMetrics {
  export type HeapSampler = () => HeapObservation | undefined

  function measureHeap(sample: HeapSampler): HeapMeasurement {
    let observation: HeapObservation | undefined
    try {
      observation = sample()
    } catch {
      return { heapUsed: null, heapTotal: null, heapError: "unavailable" }
    }
    if (!observation) return { heapUsed: null, heapTotal: null, heapError: "unavailable" }
    const { heapUsed, heapTotal } = observation
    if (!Number.isSafeInteger(heapUsed) || !Number.isSafeInteger(heapTotal) || heapUsed < 0 || heapUsed > heapTotal)
      return { heapUsed: null, heapTotal: null, heapError: "invalid" }
    return { heapUsed, heapTotal }
  }

  export type Provider = {
    id: string
    snapshot: () => unknown | Promise<unknown>
  }

  type ProviderRegistration = {
    snapshot: Provider["snapshot"]
  }

  const providers = new Map<string, ProviderRegistration>()

  export function register(provider: Provider): () => void {
    if (!provider.id.trim()) throw new Error("Runtime memory metrics provider id is required")
    const registration: ProviderRegistration = { snapshot: provider.snapshot }
    providers.set(provider.id, registration)
    return () => {
      if (providers.get(provider.id) === registration) providers.delete(provider.id)
    }
  }

  export async function providerSnapshots(): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = Object.create(null)
    for (const [id, registration] of providers) {
      try {
        result[id] = await registration.snapshot()
      } catch (error) {
        result[id] = {
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }
    return result
  }

  function validateIntervalMs(value: number, source: string): number | undefined {
    if (value === 0) return undefined
    if (!Number.isInteger(value) || value < 1 || value > MAX_TIMER_INTERVAL_MS) {
      throw new RangeError(
        `${source} must be 0 (disabled) or a positive integer <= ${MAX_TIMER_INTERVAL_MS}ms (got ${value})`,
      )
    }
    return value
  }

  export function intervalMsFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined {
    const raw = env.OPENCORVUS_RUNTIME_MEMORY_METRICS_INTERVAL_MS?.trim()
    if (!raw) return DEFAULT_INTERVAL_MS
    if (DISABLED_VALUES.has(raw.toLowerCase())) return undefined
    if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
      throw new RangeError(
        `OPENCORVUS_RUNTIME_MEMORY_METRICS_INTERVAL_MS must be an explicit disable value (0/false/no/off) or a positive integer <= ${MAX_TIMER_INTERVAL_MS}ms (got ${JSON.stringify(raw)})`,
      )
    }
    return validateIntervalMs(Number(raw), "OPENCORVUS_RUNTIME_MEMORY_METRICS_INTERVAL_MS")
  }

  export async function collect(input: {
    sampleHeap: HeapSampler
    providers?: () => Record<string, unknown> | Promise<Record<string, unknown>>
  }): Promise<RuntimeMemorySnapshot> {
    const mem = process.memoryUsage()
    return {
      pid: process.pid,
      uptimeMs: Math.round(process.uptime() * 1000),
      process: {
        rss: mem.rss,
        ...measureHeap(input.sampleHeap),
        external: mem.external,
        arrayBuffers: mem.arrayBuffers,
      },
      providers: await (input.providers ?? providerSnapshots)(),
    }
  }

  export function start(input: {
    sampleHeap: HeapSampler
    intervalMs?: number
    logger?: Pick<Log.Logger, "info" | "warn">
  }) {
    const intervalMs =
      input.intervalMs !== undefined
        ? validateIntervalMs(input.intervalMs, "ServeRuntimeMemoryMetrics.start intervalMs")
        : intervalMsFromEnv()
    const logger = input.logger ?? log
    if (!intervalMs) {
      return {
        intervalMs: 0,
        async stop() {},
      }
    }

    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let active: Promise<void> | undefined
    const emit = async () => {
      try {
        logger.info("runtime.memory.metrics", await collect({ sampleHeap: input.sampleHeap }))
      } catch (error) {
        try {
          logger.warn("runtime.memory.metrics.failed", {
            error: error instanceof Error ? error.message : String(error),
          })
        } catch (warnError) {
          console.warn(
            `[runtime.memory.metrics] logger.warn failed: ${
              warnError instanceof Error ? warnError.message : String(warnError)
            }`,
          )
        }
      }
    }
    const schedule = () => {
      if (stopped) return
      timer = setTimeout(run, intervalMs)
      timer.unref?.()
    }
    const run = () => {
      if (stopped || active) return
      const operation = emit()
      active = operation
      void operation
        .finally(() => {
          if (active === operation) active = undefined
          schedule()
        })
        .catch(() => undefined)
    }
    run()
    return {
      intervalMs,
      async stop() {
        stopped = true
        if (timer) clearTimeout(timer)
        timer = undefined
        await active
      },
    }
  }
}
