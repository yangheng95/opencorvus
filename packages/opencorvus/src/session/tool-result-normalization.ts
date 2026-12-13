export type CanonicalToolResult = {
  output: string
  title: string
  metadata: Record<string, unknown>
  attachments?: unknown
  display?: unknown
  sources?: unknown
}

function safeJsonStringify(value: unknown): string {
  try {
    const fast = JSON.stringify(value)
    if (fast !== undefined) return fast
  } catch {
    // Fall through to cycle- and BigInt-safe serializer.
  }
  const seen = new WeakSet<object>()
  try {
    const safe = JSON.stringify(value, (_key, current: unknown) => {
      if (typeof current === "bigint") return current.toString()
      if (current && typeof current === "object") {
        if (seen.has(current)) return "[Circular]"
        seen.add(current)
      }
      return current
    })
    return safe ?? String(value ?? "")
  } catch {
    return String(value ?? "")
  }
}

/** Canonicalize every successful provider-stream Tool result at the Session
 * persistence boundary. */
export function normalizeToolResult(input: unknown): CanonicalToolResult {
  if (typeof input === "string") return { output: input, title: "", metadata: {} }

  if (input && typeof input === "object") {
    const result = input as Record<string, unknown>
    const output = (() => {
      if (typeof result.output === "string") return result.output
      if (typeof result.text === "string") return result.text
      if (result.output !== undefined) return safeJsonStringify(result.output)
      if (result.attachments !== undefined) {
        throw new Error("Tool returned attachments without string output/text")
      }
      return safeJsonStringify(result)
    })()
    return {
      ...result,
      output,
      title: typeof result.title === "string" ? result.title : "",
      metadata:
        result.metadata && typeof result.metadata === "object" && !Array.isArray(result.metadata)
          ? (result.metadata as Record<string, unknown>)
          : {},
      ...(result.attachments !== undefined ? { attachments: result.attachments } : {}),
      ...(result.display !== undefined ? { display: result.display } : {}),
      ...(result.sources !== undefined ? { sources: result.sources } : {}),
    }
  }

  return { output: String(input ?? ""), title: "", metadata: {} }
}
