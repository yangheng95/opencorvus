import { ptyInputPrefix } from "@opencorvus-ai/transport-protocol"
import { ApiAuthorityChangedError, isApiAuthorityCurrent } from "../../services/api"
import { type TerminalLaunch, writePtyInput } from "../../services/pty"
import { t } from "../../utils/i18n"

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
  // A launch owns both its unsubmitted suffix and the one write awaiting a receipt.
  const newQueue = () => ({
    owner: undefined as TerminalLaunch | undefined,
    pending: "",
    outstanding: "",
    scheduled: false,
    blocked: false,
  })
  let queue = newQueue()

  function scheduleFlush() {
    const current = queue
    const target = activeSession()
    if (!target || current.scheduled || current.blocked || !running() || disposed()) return
    current.owner ??= target
    const owns = () => queue === current && current.owner === target && activeSession() === target &&
      !disposed() && !target.exited && isApiAuthorityCurrent(target.authority)
    if (!owns()) return
    current.scheduled = true
    queueMicrotask(async () => {
      try {
        while (owns() && running() && (current.outstanding || current.pending)) {
          if (!current.outstanding) {
            current.outstanding = ptyInputPrefix(current.pending)
            if (!current.outstanding) break
            current.pending = current.pending.slice(current.outstanding.length)
          }
          await options.beforeWrite?.()
          if (!owns() || !running()) return
          const accepted = await writePtyInput({
            directory: target.directory,
            ptyID: target.ptyID,
            data: current.outstanding,
            authority: target.authority,
          })
          if (!accepted) throw new Error(t("terminal.stream_error"))
          current.outstanding = ""
        }
      } catch (error) {
        if (!owns() || !running() || error instanceof ApiAuthorityChangedError) return
        // Never replay an uncertain write on the next keystroke. Retry is explicit.
        current.blocked = true
        options.onError(error)
      } finally {
        current.scheduled = false
      }
    })
  }

  function enqueueInput(data: string) {
    if (!data || disposed() || !accepting()) return
    queue.pending += data
    scheduleFlush()
  }

  function prependInput(data: string) {
    if (!data || disposed() || !accepting()) return
    queue.pending = data + queue.pending
    scheduleFlush()
  }

  function flushPendingInput(retry = false) {
    if (retry) queue.blocked = false
    if (queue.pending || queue.outstanding) scheduleFlush()
  }

  function resetInput() {
    queue = newQueue()
  }

  return { enqueueInput, prependInput, flushPendingInput, resetInput }
}
