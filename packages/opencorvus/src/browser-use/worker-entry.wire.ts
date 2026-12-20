import type { BrowserWorkerResponse, BrowserWorkerEvent } from "./protocol"

function writeMessage(payload: BrowserWorkerResponse | BrowserWorkerEvent): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function logStderr(message: string): void {
  process.stderr.write(`[browser-worker] ${message}\n`)
}

export { logStderr, writeMessage }
