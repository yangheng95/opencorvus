import { safeStringify } from "./log-safety"

const MAX_ERROR_DEPTH = 6
const MAX_AGGREGATE_CHILDREN = 16

export type ErrorDiagnostic = {
  name: string
  message: string
  stack?: string
  code?: string | number
  cause?: ErrorDiagnostic
  errors?: ErrorDiagnostic[]
  truncatedErrors?: number
}

function readProperty(target: unknown, key: string): unknown {
  if (!target || typeof target !== "object") return undefined
  try {
    return (target as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

function errorName(value: unknown): string {
  const name = readProperty(value, "name")
  if (typeof name === "string" && name.length > 0) return name
  return value instanceof Error ? value.constructor.name : "NonError"
}

function errorMessage(value: unknown): string {
  if (value instanceof Error) {
    const message = readProperty(value, "message")
    if (typeof message === "string") return message
  }
  if (typeof value === "string") return value
  if (typeof value === "symbol") return value.toString()
  const message = readProperty(value, "message")
  if (typeof message === "string") return message
  try {
    return String(value)
  } catch {
    return safeStringify(value)
  }
}

export function errorDiagnostic(value: unknown, depth = 0, seen = new Set<unknown>()): ErrorDiagnostic {
  const diagnostic: ErrorDiagnostic = { name: errorName(value), message: errorMessage(value) }
  if (!value || typeof value !== "object" || depth >= MAX_ERROR_DEPTH || seen.has(value)) return diagnostic
  seen.add(value)
  try {
    const stack = readProperty(value, "stack")
    const code = readProperty(value, "code")
    const cause = readProperty(value, "cause")
    if (typeof stack === "string") diagnostic.stack = stack
    if (typeof code === "string" || typeof code === "number") diagnostic.code = code
    if (cause !== undefined && cause !== value) {
      diagnostic.cause = errorDiagnostic(cause, depth + 1, seen)
    }
    if (value instanceof AggregateError) {
      const rawErrors = readProperty(value, "errors")
      if (Array.isArray(rawErrors)) {
        diagnostic.errors = rawErrors
          .slice(0, MAX_AGGREGATE_CHILDREN)
          .map((child) => errorDiagnostic(child, depth + 1, seen))
        if (rawErrors.length > MAX_AGGREGATE_CHILDREN) {
          diagnostic.truncatedErrors = rawErrors.length - MAX_AGGREGATE_CHILDREN
        }
      } else if (rawErrors && typeof (rawErrors as { [Symbol.iterator]?: unknown })[Symbol.iterator] === "function") {
        try {
          const collected: ErrorDiagnostic[] = []
          let truncated = 0
          for (const child of rawErrors as Iterable<unknown>) {
            if (collected.length < MAX_AGGREGATE_CHILDREN) {
              collected.push(errorDiagnostic(child, depth + 1, seen))
            } else {
              truncated += 1
              break
            }
          }
          diagnostic.errors = collected
          if (truncated > 0) diagnostic.truncatedErrors = truncated
        } catch {
          // Hostile iterable must never crash fatal error diagnostics.
        }
      }
    }
  } finally {
    seen.delete(value)
  }
  return diagnostic
}
