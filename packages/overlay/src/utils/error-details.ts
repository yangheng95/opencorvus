import { configMutationReceiptDiagnostic, readConfigMutationReceipt } from "../services/config-mutation-receipt"
import { t } from "./i18n"

const BROWSER_NETWORK_FETCH_MESSAGES = new Set([
  "failed to fetch",
  "load failed",
  "fetch failed",
  "networkerror when attempting to fetch resource.",
  "networkerror when attempting to fetch resource",
])

function isBrowserNetworkFetchSummary(err: Error, primary: string): boolean {
  const meta = err as Error & { status?: unknown }
  if (typeof meta.status === "number") return false
  return BROWSER_NETWORK_FETCH_MESSAGES.has(primary.trim().toLowerCase())
}

/**
 * Render a thrown value into a multi-line detail string suitable for the
 * notification's collapsible details block. Pulls stack, and when the error is
 * an ApiError, the HTTP status, path, and response body. Committed configuration
 * receipts expose their reconciliation details while retaining the snapshot
 * exclusively on the original error.
 */
export function formatErrorDetails(err: unknown): string {
  return errorDetails(err, new Set())
}

/**
 * Extract a concise, user-facing single-line summary without raw JavaScript
 * bundle stack frames. Full stack traces and response bodies remain available
 * via `formatErrorDetails` inside collapsible diagnostic disclosures.
 */
export function formatErrorSummary(err: unknown): string {
  return errorSummary(err, new Set())
}

function stripStackFrames(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").trim()
  if (!normalized) return ""
  const lines = normalized.split("\n")
  const firstLine = lines[0]?.trim() || ""
  const inlineFrame = firstLine.search(/\s+at\s+(?:async\s+)?[\w$.<>[\]]+\s*\((?:https?:|file:|tauri:|<)/)
  const cleaned = inlineFrame > 0 ? firstLine.slice(0, inlineFrame).trim() : firstLine
  return cleaned.replace(/^(?:Error|TypeError|DOMException):\s*/, "").trim() || cleaned
}

function errorSummary(err: unknown, ancestors: Set<Error>): string {
  if (err == null) return ""
  if (err instanceof Error) {
    if (ancestors.has(err)) return err.message.trim() || err.name
    const branch = new Set(ancestors)
    branch.add(err)
    const meta = err as Error & { summary?: unknown; body?: unknown }
    const receipt = readConfigMutationReceipt(meta.body)
    const primary =
      receipt?.data.message?.trim() ||
      (typeof meta.summary === "string" && meta.summary.trim() ? meta.summary.trim() : "") ||
      stripStackFrames(err.message) ||
      err.name
    if (isBrowserNetworkFetchSummary(err, primary)) {
      return t("connection.banner_backend_offline")
    }
    const causeText = err.cause === undefined ? "" : errorSummary(err.cause, branch)
    if (causeText && !primary.toLowerCase().includes(causeText.toLowerCase())) {
      return `${primary}: ${causeText}`
    }
    return primary
  }
  if (typeof err === "string") return stripStackFrames(err)
  const receipt = readConfigMutationReceipt(err)
  if (receipt?.data.message?.trim()) return receipt.data.message.trim()
  if (typeof err === "object") {
    const record = err as Record<string, unknown>
    for (const key of ["message", "error", "detail"]) {
      const value = record[key]
      if (typeof value === "string" && value.trim()) return stripStackFrames(value)
    }
  }
  return stripStackFrames(String(err))
}

function errorDetails(err: unknown, ancestors: Set<Error>): string {
  if (err == null) return ""
  if (err instanceof Error) {
    if (ancestors.has(err)) return `[Circular error reference: ${err.name}: ${err.message}]`
    const branch = new Set(ancestors)
    branch.add(err)
    const cause = err.cause === undefined ? "" : errorDetails(err.cause, branch)
    if (err instanceof AggregateError && err.errors.length) {
      return [err.stack || err.message, ...err.errors.map(error => errorDetails(error, branch)), cause ? `cause:\n${cause}` : ""]
        .filter(Boolean).join("\n\n")
    }
    const parts: string[] = []
    const meta = err as Error & {
      status?: unknown
      path?: unknown
      method?: unknown
      body?: unknown
      requestID?: unknown
    }
    if (typeof meta.status === "number" && typeof meta.path === "string") {
      parts.push(`HTTP ${typeof meta.method === "string" ? `${meta.method} ` : ""}${meta.status} ${meta.path}`)
    }
    if (typeof meta.requestID === "string" && meta.requestID) parts.push(`Request ID: ${meta.requestID}`)
    const receipt = readConfigMutationReceipt(meta.body)
    parts.push(receipt ? `${receipt.name}: ${receipt.data.message}` : err.stack || `${err.name}: ${err.message}`)
    const body = receipt ? configMutationReceiptDiagnostic(receipt) : meta.body
    if (body !== undefined) {
      let rendered: string
      try {
        rendered = typeof body === "string" ? body : JSON.stringify(body, null, 2)
      } catch {
        rendered = String(body)
      }
      if (rendered) parts.push(`response body:\n${rendered}`)
    }
    if (cause) parts.push(`cause:\n${cause}`)
    return parts.join("\n\n")
  }
  if (typeof err === "string") return err
  try {
    const receipt = readConfigMutationReceipt(err)
    return JSON.stringify(receipt ? configMutationReceiptDiagnostic(receipt) : err, null, 2)
  } catch {
    return String(err)
  }
}
