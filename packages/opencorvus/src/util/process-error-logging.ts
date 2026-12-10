import { Log } from "./log"

function errorPayload(reason: unknown) {
  return reason instanceof Error ? { error: reason } : { reason }
}

function rethrowAfterProcessError(event: "unhandledRejection" | "uncaughtException", reason: unknown): never {
  process.removeAllListeners(event)
  throw reason
}

let installed = false

function logFatalSafely(message: string, reason: unknown) {
  try {
    Log.Default.error(message, errorPayload(reason))
  } catch {
    // Logging must never mask the original fatal error before rethrow.
  }
}

export function installProcessErrorLogging() {
  if (installed) return
  installed = true

  process.on("unhandledRejection", (reason) => {
    logFatalSafely("unhandled rejection", reason)
    rethrowAfterProcessError("unhandledRejection", reason)
  })

  process.on("uncaughtException", (error) => {
    logFatalSafely("uncaught exception", error)
    rethrowAfterProcessError("uncaughtException", error)
  })
}
