import { capabilities } from "./capabilities"
import { writeSync } from "node:fs"
import type { EventEmitter } from "node:events"

type InputStream = Pick<NodeJS.ReadStream, "isRaw" | "setRawMode" | "pause" | "resume" | "readableFlowing">

/** Keep emergency restoration independent of promises, logging and the render queue. */
export function lifecycle(
  interrupted: () => void,
  input: InputStream = process.stdin,
  write: (s: string) => void = (s) => {
    writeSync(1, s)
  },
  env: NodeJS.ProcessEnv = process.env,
) {
  const raw = !!input.isRaw
  const flowing = input.readableFlowing === true
  const { keyboardProtocol: keyboard } = capabilities({ isTTY: true }, "auto", env)
  let active = false
  let closed = false

  function suspend() {
    if (!active) return
    active = false
    try {
      write("\x1b[?2026l" + (keyboard ? "\x1b[<u" : "") + "\x1b[?2004l\x1b[?25h\x1b[0m")
    } finally {
      input.pause()
      input.setRawMode(raw)
    }
  }
  function resume() {
    if (closed || active) return
    active = true
    try {
      input.setRawMode(true)
      write("\x1b[?2004h" + (keyboard ? "\x1b[>1u" : ""))
      input.resume()
    } catch (error) {
      close()
      throw error
    }
  }
  function signal() {
    try {
      close()
    } finally {
      interrupted()
    }
  }
  const fatal = ["uncaughtException", "unhandledRejection", "beforeExit", "exit"] as const
  function close() {
    if (closed) return
    closed = true
    for (const event of fatal) process.off(event, close)
    process.off("SIGINT", signal)
    process.off("SIGTERM", signal)
    suspend()
    if (flowing) input.resume()
  }
  // The runtime's error logger removes listeners and rethrows synchronously.
  const events: EventEmitter = process
  for (const event of fatal) events.prependListener(event, close)
  process.prependListener("SIGINT", signal)
  process.prependListener("SIGTERM", signal)
  resume()
  return {
    suspend,
    resume,
    close,
    get active() {
      return active
    },
  }
}
