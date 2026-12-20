import { RUNTIME_CONTEXT_METADATA_KEY } from "@opencorvus-ai/transport-protocol"

export const RUNTIME_CONTEXT_UPDATES_METADATA_KEY = "runtime_context_updates"

// The receipt owns the raw tool output. Session notices belong to the
// completed outcome, including when that outcome refers to a receipt.
export const SESSION_TOOL_NOTICE = "session_tool_notice_v1"
export const SESSION_TOOL_RAW_OUTPUT_CHARS = "session_tool_raw_output_chars_v1"

export function visibleToolResult(output: string, metadata: Record<string, unknown>) {
  const notice = metadata[SESSION_TOOL_NOTICE]
  if (typeof notice !== "string" || !notice) return { output, metadata }
  const { [SESSION_TOOL_NOTICE]: _, ...visible } = metadata
  return {
    output: output ? `${output}\n\n${notice}` : notice,
    metadata: { ...visible, [SESSION_TOOL_RAW_OUTPUT_CHARS]: output.length },
  }
}

export function rawToolResultOutput(output: string, metadata?: unknown): string {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return output
  const rawChars = (metadata as Record<string, unknown>)[SESSION_TOOL_RAW_OUTPUT_CHARS]
  if (
    typeof rawChars === "number" &&
    Number.isInteger(rawChars) &&
    rawChars >= 0 &&
    rawChars <= output.length &&
    (rawChars === 0 || rawChars === output.length || output.startsWith("\n\n", rawChars))
  ) {
    return output.slice(0, rawChars)
  }
  return output
}

export type CanonicalToolResult = {
  output: string
  title: string
  metadata: Record<string, unknown>
  attachments?: unknown
  publications?: unknown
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
  if (
    !(RUNTIME_CONTEXT_METADATA_KEY in metadata) &&
    !(RUNTIME_CONTEXT_UPDATES_METADATA_KEY in metadata) &&
    !(SESSION_TOOL_NOTICE in metadata) &&
    !(SESSION_TOOL_RAW_OUTPUT_CHARS in metadata)
  ) return metadata
  const copy = { ...metadata }
  delete copy[RUNTIME_CONTEXT_METADATA_KEY]
  delete copy[RUNTIME_CONTEXT_UPDATES_METADATA_KEY]
  delete copy[SESSION_TOOL_NOTICE]
  delete copy[SESSION_TOOL_RAW_OUTPUT_CHARS]
  return copy
}

/** Canonicalize every successful provider-stream Tool result at the Session
 * persistence boundary. */
export function normalizeToolResult(input: unknown): CanonicalToolResult {
  if (typeof input === "string") return { output: input, title: "", metadata: {} }

  if (input && typeof input === "object") {
    // Tool adapters may expose computed fields. Snapshot the result once so
    // the persisted text, title and citations describe the same invocation.
    const { output: body, text, title, metadata, attachments, display, sources, ...extra } = input as Record<string, unknown>
    const output = (() => {
      if (typeof body === "string") return body
      if (typeof text === "string") return text
      if (body !== undefined) return safeJsonStringify(body)
      if (attachments !== undefined) throw new Error("Tool returned attachments without string output/text")
      return safeJsonStringify(input)
    })()
    return {
      ...extra,
      output,
      title: typeof title === "string" ? title : "",
      metadata: toolMetadata(metadata),
      ...(text !== undefined ? { text } : {}),
      ...(attachments !== undefined ? { attachments } : {}),
      ...(display !== undefined ? { display } : {}),
      ...(sources !== undefined ? { sources } : {}),
    }
  }

  return { output: String(input ?? ""), title: "", metadata: {} }
}
