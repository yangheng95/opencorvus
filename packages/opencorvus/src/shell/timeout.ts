export const DEFAULT_BASH_TIMEOUT_MS = 5 * 60 * 1000
export const DEFAULT_BASH_BACKGROUND_LEASE_MS = 60 * 60 * 1000
export const BASH_BACKGROUND_READINESS_MAX_MS = 1500
export const PROCESS_WAIT_MAX_MS = 30_000

/** The readiness window ends on physical exit, handoff time or caller cancellation.
 * The owning executor records the actual exit and awaits process cleanup. */
export function waitForBackgroundReadiness(exited: Promise<unknown>, ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    timer.unref?.()
    signal.addEventListener("abort", finish, { once: true })
    void exited.then(finish, finish)
  })
}
