import { RUNTIME_CONTEXT_METADATA_KEY } from "@opencorvus-ai/transport-protocol"

export const RUNTIME_CONTEXT_UPDATES_METADATA_KEY = "runtime_context_updates"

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

// Only the session can announce context it actually appended to a tool's output.
function toolMetadata(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  const metadata = value as Record<string, unknown>
  if (!(RUNTIME_CONTEXT_METADATA_KEY in metadata) && !(RUNTIME_CONTEXT_UPDATES_METADATA_KEY in metadata)) return metadata
  const copy = { ...metadata }
  delete copy[RUNTIME_CONTEXT_METADATA_KEY]
  delete copy[RUNTIME_CONTEXT_UPDATES_METADATA_KEY]
  return copy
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
      metadata: toolMetadata(result.metadata),
      ...(result.attachments !== undefined ? { attachments: result.attachments } : {}),
      ...(result.display !== undefined ? { display: result.display } : {}),
      ...(result.sources !== undefined ? { sources: result.sources } : {}),
    }
  }

  return { output: String(input ?? ""), title: "", metadata: {} }
}
