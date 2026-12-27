import type { ManagedTab } from "./worker-entry.model"
import type { BrowserConsoleEntry } from "./protocol"
import { sliceUtf16 } from "@/util/utf8"

function diagnostics(tab: Pick<ManagedTab, "consoleEntries" | "pageErrors" | "networkEntries">) {
  return {
    consoleErrors: tab.consoleEntries
      .filter(({ level }) => level === "error" || level === "warning")
      .slice(-50)
      .map(({ level, text, url, lineNumber }) => ({ type: level, text: sliceUtf16(text, 0, 500), url, lineNumber })),
    pageErrors: tab.pageErrors
      .slice(-50)
      .map(({ message, stack }) => ({
        message: sliceUtf16(message, 0, 500),
        stack: stack !== undefined ? sliceUtf16(stack, 0, 800) : undefined,
      })),
    failedRequests: tab.networkEntries
      .filter((entry) => entry.failureReason !== undefined)
      .slice(-50)
      .map(({ url, method, resourceType, failureReason }) => ({ url, method, resourceType, reason: failureReason })),
    httpErrors: tab.networkEntries
      .filter((entry) => (entry.status ?? 0) >= 400)
      .slice(-50)
      .map(({ url, status, statusText, resourceType }) => ({ url, status, statusText, resourceType })),
  }
}

function consoleLevel(type: string): BrowserConsoleEntry["level"] {
  if (type === "warn") return "warning"
  if (type === "warning" || type === "info" || type === "debug" || type === "error") return type
  return "log"
}

function pushBounded<T>(list: T[], item: T, max = 50): void {
  list.push(item)
  if (list.length > max) list.splice(0, list.length - max)
}

export { pushBounded, consoleLevel, diagnostics }
