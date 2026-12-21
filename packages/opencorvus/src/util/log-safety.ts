// ── Log safety helpers ──
//
// audit-2026-04-29 W2-V17. Lifted out of `log.ts` so the safety
// boundaries can be unit-tested without poking at process.stderr or
// the file-stream sink.

/**
 * `JSON.stringify` on a circular object throws TypeError. Pre-fix,
 * logging an extra tag whose value cycled (axios error referencing
 * its own request, solid-store node referencing its parent) bubbled
 * the throw up through `build()` and crashed the very logger.error
 * call that was supposed to record the failure.
 *
 * Replace cyclic references with the string "[Circular]". Render
 * BigInt as `<n>n` (engine-native suffix), function as
 * `[Function: name]`. Any other stringify failure (rare:
 * Symbol-as-key edge, very deep nesting hitting platform limits)
 * surfaces as `[unstringifiable: <ErrorName>]` rather than
 * re-throwing.
 */
export const MAX_LOG_ERROR_TEXT_CHARS = 16 * 1024
const MAX_SANITIZE_DEPTH = 8

export function summarizeBinaryValue(value: unknown): { type: string; byteLength: number } | undefined {
  if (value instanceof ArrayBuffer) {
    return { type: "ArrayBuffer", byteLength: value.byteLength }
  }
  if (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer) {
    return { type: "SharedArrayBuffer", byteLength: value.byteLength }
  }
  if (ArrayBuffer.isView(value)) {
    const type = Buffer.isBuffer(value) ? "Buffer" : value.constructor?.name || "ArrayBufferView"
    return { type, byteLength: value.byteLength }
  }
  return undefined
}

export function boundLogErrorText(text: string, maxChars = MAX_LOG_ERROR_TEXT_CHARS): string {
  if (text.length <= maxChars) return text
  const omitted = text.length - maxChars
  return `${text.slice(0, maxChars)}... [truncated ${omitted} chars]`
}

function sanitizeValueInternal(
  value: unknown,
  boundStrings: boolean,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === "string") return boundStrings ? boundLogErrorText(value) : value
  if (typeof value !== "object") return value
  const binary = summarizeBinaryValue(value)
  if (binary) return binary
  if (seen.has(value)) return "[Circular]"
  if (depth >= MAX_SANITIZE_DEPTH) return "[MaxDepth]"
  if (value instanceof Error) return serializeLogError(value, seen, depth + 1)
  if (value instanceof Date) return value
  if (Array.isArray(value)) {
    seen.add(value)
    return value.map((item) => sanitizeValueInternal(item, boundStrings, seen, depth + 1))
  }
  seen.add(value)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue
    out[k] = sanitizeValueInternal(v, boundStrings, seen, depth + 1)
  }
  return out
}

export function sanitizeLogAttribute(value: unknown, boundStrings = false): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === "string") return boundStrings ? boundLogErrorText(value) : value
  if (typeof value !== "object") return value
  const binary = summarizeBinaryValue(value)
  if (binary) return binary
  return sanitizeValueInternal(value, boundStrings, new WeakSet<object>(), 0)
}

export function serializeLogError(
  value: unknown,
  seen = new WeakSet<object>(),
  depth = 0,
): unknown {
  if (typeof value === "string") return boundLogErrorText(value)
  if (!(value instanceof Error)) return sanitizeValueInternal(value, true, seen, depth)
  if (seen.has(value)) return "[Circular]"
  seen.add(value)
  const out: Record<string, unknown> = {
    type: value.constructor?.name || value.name || "Error",
    message: boundLogErrorText(value.message ?? ""),
  }
  if (typeof value.stack === "string") {
    out.stack = boundLogErrorText(value.stack)
  }
  if ("cause" in value && value.cause !== undefined) {
    out.cause = sanitizeValueInternal(value.cause, true, seen, depth + 1)
  }
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || k === "message" || k === "stack" || k === "cause") continue
    out[k] = sanitizeValueInternal(v, true, seen, depth + 1)
  }
  return out
}

export function safeStringify(value: unknown): string {
  const ancestors: object[] = []
  try {
    return (
      JSON.stringify(value, function (_key, v) {
        if (typeof v === "bigint") return `${v.toString()}n`
        if (typeof v === "function") return `[Function: ${v.name || "anonymous"}]`
        if (typeof v !== "object" || v === null) return v
        const binary = summarizeBinaryValue(v)
        if (binary) return binary
        while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
          ancestors.pop()
        }
        if (ancestors.includes(v)) return "[Circular]"
        ancestors.push(v)
        return v
      }) ?? "undefined"
    )
  } catch (err) {
    return `[unstringifiable: ${err instanceof Error ? err.name : "unknown"}]`
  }
}

function coerceLogText(input: unknown): string {
  if (typeof input === "string") return input
  if (typeof input === "symbol") return input.toString()
  try {
    return String(input)
  } catch {
    return safeStringify(input)
  }
}

/**
 * Log-injection guard. Pre-fix, a user-controlled message containing
 * `\n` (or worse, ANSI / CR) split across multiple visible log lines,
 * masking malicious input as synthetic log entries that ops dashboards
 * then parsed as legitimate. Replace control chars and Unicode line
 * separators with their `\xNN` / `\uNNNN` form so each log call
 * produces exactly one physical line.
 *
 * The character class explicitly EXCLUDES `\n` (0x0a) from being
 * preserved — even though logger appends its own trailing `\n`, the
 * sanitised output must not contain mid-message newlines.
 */
export function sanitizeMessage(input: unknown): string {
  return coerceLogText(input).replace(/[\x00-\x1f\x7f\u2028\u2029]/g, (ch) => {
    const code = ch.charCodeAt(0)
    return code <= 0xff
      ? "\\x" + code.toString(16).padStart(2, "0")
      : "\\u" + code.toString(16).padStart(4, "0")
  })
}
