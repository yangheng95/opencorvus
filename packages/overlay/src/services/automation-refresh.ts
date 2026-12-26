export type AutomationRefreshRequest = { kind: "definition" | "reconnect" } | { kind: "execution"; automationID: string }
type Invalidation = AutomationRefreshRequest | { kind: "due" }

const MAX_DELAY = 2_147_483_647
const RETRY_MS = 1_000

/** One outstanding list read, one trailing invalidation and one wake-up. */
export function createAutomationRefresh(refresh: (request: Invalidation) => Promise<boolean>, retryMs = RETRY_MS) {
  let active = false
  let disposed = false
  let pending: Invalidation | undefined
  let due: number | undefined
  let inFlight = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let retryAt = 0

  function queue(request: Invalidation) {
    if (!pending || request.kind === "reconnect" || pending.kind === "definition") pending = request
    else if (request.kind !== "definition") pending = { kind: "reconnect" }
  }

  async function run() {
    if (disposed || !active || inFlight) return
    const request = pending ?? { kind: "due" }
    pending = undefined
    inFlight = true
    let accepted = false
    try {
      accepted = await refresh(request)
    } catch {
      // The caller reports the read failure. Keep this invalidation until accepted.
    } finally {
      inFlight = false
      if (accepted) {
        failures = retryAt = 0
      } else if (!disposed) {
        queue(request)
        retryAt = Date.now() + retryMs * 2 ** Math.min(failures++, 5)
      }
      schedule()
    }
  }

  function schedule() {
    clearTimeout(timer)
    timer = undefined
    if (disposed || !active || inFlight || (!pending && due === undefined)) return
    const now = Date.now()
    const wait = pending ? Math.max(0, retryAt - now) : Math.max(retryMs, due! - now)
    timer = setTimeout(() => void run(), Math.min(MAX_DELAY, wait))
  }

  return {
    update(enabled: boolean, next?: number) {
      active = enabled
      due = next
      schedule()
    },
    invalidate(request: Invalidation) {
      if (disposed) return
      queue(request)
      schedule()
    },
    dispose() {
      disposed = true
      pending = undefined
      clearTimeout(timer)
    },
  }
}
