/**
 * Wall-clock timeout race for an arbitrary promise.
 *
 * cancelTask and other tear-down paths await internal prompt and ingress owners.
 * If an owner never resolves, the await pins the entire cancel chain — task row stays active,
 * UI spinner never clears, deleteTask blocks. `withTimeout` provides an
 * upper bound; the caller decides whether timeout is fatal (throw) or
 * tolerable (catch + log + proceed).
 */
export class AwaitTimeoutError extends Error {
  readonly label: string
  readonly ms: number

  constructor(label: string, ms: number) {
    super(`${label} timed out after ${ms}ms`)
    this.name = "AwaitTimeoutError"
    this.label = label
    this.ms = ms
  }
}

const MAX_TIMEOUT_MS = 2_147_483_647

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  if (!Number.isFinite(ms) || ms < 0) {
    void p.catch(() => undefined)
    return Promise.reject(new RangeError(`withTimeout(${label}) requires a finite non-negative timeout in ms, got ${ms}`))
  }
  const deadline = Date.now() + ms
  let timer: ReturnType<typeof setTimeout> | undefined
  let settled = false
  const clear = () => {
    settled = true
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      const arm = (delayMs: number) => {
        if (settled) return
        timer = setTimeout(() => {
          timer = undefined
          if (settled) return
          const remaining = deadline - Date.now()
          if (remaining <= 0) {
            clear()
            reject(new AwaitTimeoutError(label, ms))
            return
          }
          arm(remaining)
        }, Math.min(delayMs, MAX_TIMEOUT_MS))
      }
      arm(ms)
    }),
  ]).finally(clear)
}
