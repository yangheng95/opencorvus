import { ApiAuthorityChangedError, isApiAuthorityCurrent } from "../../services/api"
import { type TerminalLaunch, writePtyInput } from "../../services/pty"

export function createTerminalInput(options: {
  activeSession: () => TerminalLaunch | undefined
  disposed: () => boolean
  running: () => boolean
  onError: (error: unknown) => void
}) {
  const { activeSession, disposed, running } = options
  let pendingInputBuffer = ""
  let pendingInputScheduled = false
  let inputWriteTail = Promise.resolve()

  function flushInputQueue() {
    pendingInputScheduled = false
    const chunk = pendingInputBuffer
    pendingInputBuffer = ""
    const target = activeSession()
    if (!chunk || !target || disposed() || !isApiAuthorityCurrent(target.authority)) return
    inputWriteTail = inputWriteTail
      .then(async () => {
        if (disposed() || activeSession() !== target || !isApiAuthorityCurrent(target.authority)) return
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
          activeSession() !== target ||
          !isApiAuthorityCurrent(target.authority) ||
          !running() ||
          error instanceof ApiAuthorityChangedError
        ) {
          return
        }
        options.onError(error)
      })
  }

  function enqueueInput(data: string) {
    if (!data || !activeSession() || !running()) return
    pendingInputBuffer += data
    if (!pendingInputScheduled) {
      pendingInputScheduled = true
      queueMicrotask(flushInputQueue)
    }
  }

  function resetInput() {
    pendingInputBuffer = ""
  }

  return { enqueueInput, resetInput }
}
