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
export function safeStringify(value: unknown): string {
  const ancestors: object[] = []
  try {
    return (
      JSON.stringify(value, function (_key, v) {
        if (typeof v === "bigint") return `${v.toString()}n`
        if (typeof v === "function") return `[Function: ${v.name || "anonymous"}]`
        if (typeof v !== "object" || v === null) return v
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
