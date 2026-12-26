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
  let inputGeneration = 0
  let inputWriteTail = Promise.resolve()

  function flushInputQueue() {
    pendingInputScheduled = false
    const chunk = pendingInputBuffer
    pendingInputBuffer = ""
    const generation = inputGeneration
    const target = activeSession()
    if (!chunk || !target || disposed() || !running() || !isApiAuthorityCurrent(target.authority)) return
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

  function enqueueInput(data: string) {
    if (!data || !activeSession() || !running()) return
    pendingInputBuffer += data
    if (!pendingInputScheduled) {
      pendingInputScheduled = true
      queueMicrotask(flushInputQueue)
    }
  }

  function resetInput() {
    inputGeneration += 1
    pendingInputBuffer = ""
  }

  return { enqueueInput, resetInput }
}
