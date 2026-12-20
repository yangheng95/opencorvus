import { sanitize } from "./markdown"
import { capabilities } from "./capabilities"
import { writeSync } from "node:fs"
import type { EventEmitter } from "node:events"

type InputStream = Pick<NodeJS.ReadStream, "isTTY" | "isRaw" | "setRawMode" | "pause" | "resume" | "readableFlowing">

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
  const terminal = capabilities(input === process.stdin ? process.stdout : input, "auto", env)
  const keyboard = terminal.keyboardProtocol
  let active = false
  let closed = false

  let title = ""
  let progress = ""
  let failure: ReturnType<typeof setTimeout> | undefined
  function progressCode(state: "idle" | "busy" | "attention" | "error") {
    const code = { idle: "0;0", busy: "3;0", attention: "4;0", error: "2;100" }[state]
    return terminal.progress ? "\x1b]9;4;" + code + "\x07" : ""
  }
  function status(state: "idle" | "busy" | "attention" | "error") {
    if (!active || !terminal.progress || (failure && state !== "attention")) return
    if (progress === state) return
    if (failure) clearTimeout(failure)
    failure = undefined
    progress = state
    write(progressCode(state))
    if (state === "error") {
      failure = setTimeout(() => {
        failure = undefined
        status("idle")
      }, 900)
      failure.unref()
    }
  }
  function bell() {
    if (active && terminal.bell) write("\x07")
  }
  function setTitle(value: string) {
    if (!terminal.title) return
    const next = "OpenCorvus · " + sanitize(value).replace(/\s+/g, " ").trim().slice(0, 200)
    if (title === next) return
    if (active) write((title ? "" : "\x1b[22;0t") + "\x1b]0;" + next + "\x07")
    title = next
  }

  function suspend() {
    if (!active) return
    active = false
    if (failure) clearTimeout(failure)
    failure = undefined
    progress = ""
    try {
      if (terminal.progress) write(progressCode("idle"))
      if (title) write("\x1b]0;\x07\x1b[23;0t")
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
      if (title) write("\x1b[22;0t\x1b]0;" + title + "\x07")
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
    bell,
    status,
    setTitle,
    suspend,
    resume,
    close,
    get active() {
      return active
    },
  }
}
