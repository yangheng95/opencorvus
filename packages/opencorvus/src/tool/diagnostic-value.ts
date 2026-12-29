import { redactInlinePayloads } from "@/util/inline-base64"
import { safeStringify } from "@/util/log-safety"

export function toolFailureText(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  if (typeof error === "symbol") return error.toString()
  return safeStringify(error)
}

function redactValue(value: unknown, memo: WeakMap<object, unknown>, ancestors: WeakSet<object>): unknown {
  if (typeof value === "string") return redactInlinePayloads(value)
  if (!value || typeof value !== "object") return value
  if (ancestors.has(value)) throw new Error("Tool diagnostic metadata must not contain cyclic values")
  const memoized = memo.get(value)
  if (memoized !== undefined) return memoized
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      const output: unknown[] = []
      memo.set(value, output)
      for (const item of value) output.push(redactValue(item, memo, ancestors))
      return output
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      const toJSON = (value as { toJSON?: unknown }).toJSON
      if (typeof toJSON !== "function") {
        throw new Error("Tool diagnostic metadata must contain only JSON-serializable values")
      }
      return redactValue(toJSON.call(value), memo, ancestors)
    }
    const output: Record<string, unknown> = {}
    memo.set(value, output)
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = redactValue(item, memo, ancestors)
    }
    return output
  } finally {
    ancestors.delete(value)
  }
}

export function redactToolDiagnosticValue<T>(value: T): T {
  return redactValue(value, new WeakMap(), new WeakSet()) as T
}

export const HOOK_MODIFIED_VALUE_LIMIT = 4_000
export const HOOK_MODIFIED_TOTAL_LIMIT = 8_000

export function formatHookModifiedValue(value: unknown): string {
  const raw = typeof value === "string" ? value : JSON.stringify(value)
  if (raw === undefined) return "undefined"
  if (raw.length <= HOOK_MODIFIED_VALUE_LIMIT) return raw
  return `${raw.slice(0, HOOK_MODIFIED_VALUE_LIMIT)}... [truncated ${raw.length - HOOK_MODIFIED_VALUE_LIMIT} chars]`
}

export interface NestedHookModifiedInputReceipt {
  rpcIndex: number
  tool: string
  modifiedKeys: string[]
  effectiveInput: Record<string, unknown>
}

export function formatNestedHookModifiedInputs(rewrites: readonly NestedHookModifiedInputReceipt[]): string {
  if (rewrites.length === 0) return ""
  const lines: string[] = [
    "[PreToolUse hook modified nested tool input inside run_script; original script arguments were not executed verbatim:",
  ]
  let totalChars = 0
  for (const rewrite of rewrites) {
    const header = `- call #${rewrite.rpcIndex} (${rewrite.tool}, modified: ${rewrite.modifiedKeys.join(", ")}):`
    if (totalChars + header.length > HOOK_MODIFIED_TOTAL_LIMIT) {
      lines.push(`- ... (${rewrites.length - (lines.length - 1)} additional nested hook rewrites omitted due to size limit)`)
      break
    }
    lines.push(header)
    totalChars += header.length
    for (const key of rewrite.modifiedKeys) {
      const removed = !Object.hasOwn(rewrite.effectiveInput, key)
      const value = rewrite.effectiveInput[key]
      const formatted = removed ? "<removed>" : formatHookModifiedValue(value)
      const rendered = removed ? formatted : typeof value === "string" ? JSON.stringify(formatted) : formatted
      const entry = `  - ${key}: ${rendered}`
      if (totalChars + entry.length <= HOOK_MODIFIED_TOTAL_LIMIT) {
        lines.push(entry)
        totalChars += entry.length
      } else {
        lines.push(`  - ${key}: [omitted due to size limit]`)
      }
    }
  }
  lines.push("]")
  return lines.join("\n")
}
