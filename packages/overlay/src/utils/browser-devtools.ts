import type { BrowserConsoleEntry, BrowserDevToolsSnapshot, BrowserNetworkEntry } from "../services/browser"

type Logs = Pick<BrowserDevToolsSnapshot, "console" | "pageErrors">
export type ConsoleFilter = "all" | "error" | "warning" | "log"
export type NetworkFilter = "all" | "error" | "fetch"
export type ConsoleItem = BrowserConsoleEntry & { stack?: string; kind?: "page" | "input" | "output" }

export function isFailedRequest(entry: BrowserNetworkEntry) {
  return entry.ok === false || entry.failureReason !== undefined || (entry.status ?? 0) >= 400
}

export function countDevToolsIssues(snapshot?: Logs & Pick<BrowserDevToolsSnapshot, "network">) {
  const consoleErrors = snapshot?.console.filter((entry) => entry.level === "error").length ?? 0
  const consoleWarnings = snapshot?.console.filter((entry) => entry.level === "warning").length ?? 0
  const pageErrors = snapshot?.pageErrors.length ?? 0
  const networkErrors = snapshot?.network.filter(isFailedRequest).length ?? 0
  return { consoleErrors, consoleWarnings, pageErrors, networkErrors, totalErrors: consoleErrors + pageErrors + networkErrors }
}

export function filterConsoleItems(snapshot: Logs | undefined, filter: ConsoleFilter, query: string, evaluations: ConsoleItem[] = []) {
  const search = query.trim().toLowerCase()
  const items: ConsoleItem[] = [...(snapshot?.console ?? []), ...evaluations]
  for (const { id, timestamp, message, stack } of snapshot?.pageErrors ?? []) {
    items.push({ id, timestamp, text: message, stack, level: "error", kind: "page" })
  }
  return items.filter(({ level, text, url, stack }) => {
    if (filter === "log" ? level === "error" || level === "warning" : filter !== "all" && filter !== level) return false
    return !search || [text, url, stack].some((field) => field?.toLowerCase().includes(search))
  }).sort((first, second) => first.timestamp - second.timestamp)
}

export function filterNetworkEntries(entries: readonly BrowserNetworkEntry[], filter: NetworkFilter, query: string) {
  const search = query.trim().toLowerCase()
  return entries.filter((entry) => {
    if (filter === "error" && !isFailedRequest(entry)) return false
    if (filter === "fetch" && entry.resourceType !== "xhr" && entry.resourceType !== "fetch") return false
    return !search || [entry.url, entry.method, entry.status, entry.statusText, entry.resourceType, entry.failureReason]
      .some((field) => field !== undefined && String(field).toLowerCase().includes(search))
  })
}

export function formatDevToolsBytes(bytes?: number | null, locale = "en-US") {
  if (bytes == null || !Number.isFinite(bytes)) return "—"
  const units = ["B", "KB", "MB", "GB", "TB"]
  let index = 0
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024
    index++
  }
  return `${bytes.toLocaleString(locale, { maximumFractionDigits: 1 })} ${units[index]}`
}

export function formatDevToolsDuration(ms?: number | null, locale = "en-US") {
  if (ms == null || !Number.isFinite(ms)) return "—"
  if (ms < 1000) return `${Math.round(ms).toLocaleString(locale)} ms`
  return `${(ms / 1000).toLocaleString(locale, { maximumFractionDigits: 2 })} s`
}
