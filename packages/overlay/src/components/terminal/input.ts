import { ApiAuthorityChangedError, isApiAuthorityCurrent } from "../../services/api"
import { type TerminalLaunch, writePtyInput } from "../../services/pty"

// Bound queued keystrokes during PTY startup so early typing stays responsive
// without unbounded memory growth if a shell takes longer to initialize.
const MAX_PENDING_INPUT_CHARS = 65_536

export function createTerminalInput(options: {
  activeSession: () => TerminalLaunch | undefined
  disposed: () => boolean
  running: () => boolean
  accepting?: () => boolean
  beforeWrite?: () => Promise<void> | void
  onError: (error: unknown) => void
}) {
  const { activeSession, disposed, running } = options
  const accepting = options.accepting ?? running
  let pendingInputBuffer = ""
  let pendingInputScheduled = false
  let inputGeneration = 0
  let inputWriteTail = Promise.resolve()

  function flushInputQueue() {
    pendingInputScheduled = false
    if (disposed() || !accepting()) {
      pendingInputBuffer = ""
      return
    }
    const target = activeSession()
    if (!pendingInputBuffer || !target || !running() || !isApiAuthorityCurrent(target.authority)) return
    const chunk = pendingInputBuffer
    pendingInputBuffer = ""
    const generation = inputGeneration
    inputWriteTail = inputWriteTail
      .then(async () => {
        if (
          disposed() ||
          !running() ||
          generation !== inputGeneration ||
          activeSession() !== target ||
          !isApiAuthorityCurrent(target.authority)
        ) {
          return
        }
        await options.beforeWrite?.()
        if (
          disposed() ||
          !running() ||
          generation !== inputGeneration ||
          activeSession() !== target ||
          !isApiAuthorityCurrent(target.authority)
        ) {
          return
        }
        await writePtyInput({
          directory: target.directory,
          ptyID: target.ptyID,
          data: chunk,
          authority: target.authority,
        })
      })
      .catch((error) => {
        if (
          disposed() ||
          !running() ||
          generation !== inputGeneration ||
          activeSession() !== target ||
          !isApiAuthorityCurrent(target.authority) ||
          error instanceof ApiAuthorityChangedError
        ) {
          return
        }
        options.onError(error)
      })
  }

  function scheduleFlush() {
    if (!pendingInputBuffer || pendingInputScheduled) return
    pendingInputScheduled = true
    queueMicrotask(flushInputQueue)
  }

  function enqueueInput(data: string) {
    if (!data || disposed() || !accepting()) return
    const remaining = MAX_PENDING_INPUT_CHARS - pendingInputBuffer.length
    if (remaining > 0) {
      pendingInputBuffer += data.length <= remaining ? data : data.slice(0, remaining)
    }
    if (running() && activeSession()) scheduleFlush()
  }

  function prependInput(data: string) {
    if (!data || disposed() || !accepting()) return
    const combined = data + pendingInputBuffer
    pendingInputBuffer =
      combined.length <= MAX_PENDING_INPUT_CHARS ? combined : combined.slice(0, MAX_PENDING_INPUT_CHARS)
    if (running() && activeSession()) scheduleFlush()
  }

  function flushPendingInput() {
    if (disposed() || !accepting()) {
      pendingInputBuffer = ""
      return
    }
    if (pendingInputBuffer && running() && activeSession()) scheduleFlush()
  }

  function resetInput() {
    inputGeneration += 1
    pendingInputBuffer = ""
  }

  return { enqueueInput, prependInput, flushPendingInput, resetInput }
}
