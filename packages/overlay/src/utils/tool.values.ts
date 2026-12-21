import { t } from "./i18n"
import { isWindowsPath, normalizeServerPath } from "./server-path"
import { toolExecutionStatus } from "@opencorvus-ai/transport-protocol"

export function record(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export function toolPayloadText(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined) return ""
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

function stableClone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stableClone(item))
  if (!record(value)) return value
  return Object.keys(value)
    .sort()
    .reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = stableClone((value as Record<string, unknown>)[key])
      return acc
    }, {})
}

export function singleLine(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
}

export function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return ""
}

export function parseDisplayRecord(value: unknown): Record<string, unknown> | undefined {
  if (record(value)) return value as Record<string, unknown>
  if (typeof value !== "string") return undefined
  const text = value.trim()
  if (!text.startsWith("{") || !text.endsWith("}")) return undefined
  try {
    const parsed = JSON.parse(text)
    return record(parsed) ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

export function shortValue(value: unknown): string {
  const text = singleLine(value)
  return text
}

export function toolNameKey(name: string): string {
  return String(name || "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "")
}

export function isAgentDispatchTool(name: string): boolean {
  return name === "dispatch_agent"
}

export function normalizeToolPartKind(type: unknown): "tool" | "tool_call" | "tool_result" | null {
  const key = toolNameKey(typeof type === "string" ? type : "")
  if (key === "tool" || key === "toolinvocation") return "tool"
  if (key === "toolcall" || key === "tooluse") return "tool_call"
  if (key === "toolresult") return "tool_result"
  return null
}

export function parseToolInputValue(value: unknown): unknown {
  if (Array.isArray(value)) return stableClone(value)
  if (record(value)) return stableClone(value)
  if (typeof value !== "string") return value

  const text = value.trim()
  if (!text) return {}
  if ((text.startsWith("{") && text.endsWith("}")) || (text.startsWith("[") && text.endsWith("]"))) {
    try {
      return stableClone(JSON.parse(text))
    } catch {
      // fall through to raw command text
    }
  }
  return { raw: value }
}

export function serializeToolField(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (value == null) return undefined
  if (Array.isArray(value)) {
    const textItems = value.flatMap((item) => {
      if (typeof item === "string") return item ? [item] : []
      if (!record(item)) return []
      const text = firstNonEmptyString((item as any).text, (item as any).content)
      return text ? [text] : []
    })
    if (textItems.length === value.length && textItems.length > 0) {
      return textItems.join("\n\n").trim()
    }
    return JSON.stringify(stableClone(value), null, 2)
  }
  if (record(value)) {
    const text = firstNonEmptyString((value as any).text, (value as any).content)
    if (text) return text
    return JSON.stringify(stableClone(value), null, 2)
  }
  return String(value)
}

export function toolInputCommand(input: any): string {
  if (!record(input)) return ""
  const value = (input as any).command ?? (input as any).argv ?? (input as any).cmd
  if (typeof value === "string") return value.trim()
  if (!Array.isArray(value)) return ""
  return (value as any[])
    .flatMap((item: any) => (typeof item === "string" && item.trim() ? [item.trim()] : []))
    .join(" ")
    .trim()
}

export function flattenToolArgumentValue(value: unknown): string {
  if (value == null) return ""
  if (typeof value === "string") return singleLine(value)
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value)
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => flattenToolArgumentValue(item))
      .filter(Boolean)
      .join(" ")
      .trim()
  }
  if (!record(value)) return singleLine(value)

  const stable = stableClone(value) as Record<string, unknown>
  const preferredKeys = [
    "command",
    "cmd",
    "argv",
    "args",
    "query",
    "pattern",
    "prompt",
    "description",
    "text",
    "title",
    "reason",
    "url",
    "filePath",
    "file_path",
    "path",
    "dirPath",
    "directory",
    "value",
  ]
  for (const key of preferredKeys) {
    const next = flattenToolArgumentValue(stable[key])
    if (next) return next
  }

  return Object.entries(stable)
    .flatMap(([key, item]) => {
      const next = flattenToolArgumentValue(item)
      return next ? [`${key}=${next}`] : []
    })
    .join(" ")
    .trim()
}

// ── Path helpers ──
// activeDirectory is provided externally (from board store) to avoid
// coupling this pure utility to the reactive store.

export function relativePathFrom(base: string, target: string): string {
  if (typeof base !== "string" || typeof target !== "string" || !base || !target) return ""
  // The server's path syntax, rather than the browser's platform, owns this comparison.
  const windows = isWindowsPath(base)
  const basePath = normalizeServerPath(base, windows)
  const baseText = basePath.replace(/\/+$/, "") || (basePath.startsWith("/") ? "/" : "")
  const targetText = normalizeServerPath(target, windows).replace(/\/+$/, "")
  const prefix = baseText === "/" ? "/" : baseText + "/"
  const comparablePrefix = windows ? prefix.toLowerCase() : prefix
  const comparableTarget = windows ? targetText.toLowerCase() : targetText
  return comparableTarget.startsWith(comparablePrefix) ? targetText.slice(prefix.length) : ""
}

export function shortPath(p: string): string {
  return p || ""
}

/** Shorten a path relative to a base directory.
 * Pass activeDirectory (e.g. boardStore.board?.task?.directory) as `base`. */
export function shortRelativePath(p: string, base = ""): string {
  if (!p) return ""
  const rel = relativePathFrom(base, p)
  return rel || shortPath(p)
}

export type ToolDisplayStatus = "pending" | "running" | ReturnType<typeof toolExecutionStatus>

export function normalizeToolStatus(status: unknown): Exclude<ToolDisplayStatus, "cancelled" | "skipped"> | undefined {
  const value = typeof status === "string" ? status.trim().toLowerCase() : ""
  if (value === "pending") return "pending"
  if (value === "running") return "running"
  if (value === "completed") return "completed"
  if (value === "error" || value === "failed") return "error"
  return undefined
}

// Both card-tree readers use the same compact label. Plans have their own
// progress row and structured output is a transport wrapper.
export const TODO_TOOLS: ReadonlySet<string> = new Set(["todo", "todoupdate", "updateplan"])

// ── Tool status label ──

export function toolStatusLabel(status: string): string {
  if (status === "cancelled") return t("task.status.cancelled")
  if (status === "skipped") return t("tool.skipped")
  const normalized = normalizeToolStatus(status)
  if (normalized === "completed") return t("task.status.completed")
  if (normalized === "running") return t("common.active")
  if (normalized === "error") return t("common.error")
  if (normalized === "pending") return t("tool.receiving_input")
  return t("checks.pending")
}
