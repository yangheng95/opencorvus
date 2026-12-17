/**
 * AI SDK v5 contract normalization.
 *
 * AI SDK's StreamTextOnChunkCallback types `tool-call.input` as `unknown`:
 * providers are allowed to deliver unparsed arg strings. Early revisions of
 * session-stream consumed `chunk.input` directly into a `z.record(...)` schema
 * field, so the first provider that streamed string-shaped args (observed:
 * OpenAI-compatible gateways under multimodal prompts) caused a Zod throw
 * inside onChunk. We now canonicalize tool-call / tool-result payloads here
 * at the single protocol boundary, and return an explicit failure when the
 * payload cannot be coerced — no silent fallbacks.
 */

type NormalizedInput = Record<string, unknown>

export type NormalizeResult = { ok: true; value: NormalizedInput } | { ok: false; reason: string; raw: unknown }

function isPlainObject(value: unknown): value is NormalizedInput {
  if (value === null || typeof value !== "object") return false
  if (Array.isArray(value)) return false
  return true
}

/** Preserve positions for partial batches, including repeated paths and window objects. */
export function readInputPaths(input: unknown, redirectedReadPaths?: unknown) {
  // A completed read may have run with a different set of paths after a hook.
  if (Array.isArray(redirectedReadPaths)) {
    return redirectedReadPaths.map(entry => typeof entry === "string" ? entry : undefined)
  }
  if (!isPlainObject(input)) return []
  const entries: unknown[] = Array.isArray(input.files) ? input.files : [input.filePath]
  return entries.map(entry => {
    const path = isPlainObject(entry) ? entry.filePath : entry
    return typeof path === "string" ? path : undefined
  })
}

/** Missing entries keep their slots for page, snapshot and citation indexes. */
export function returnedReadPaths(paths: ReturnType<typeof readInputPaths>, missingIndexes: unknown) {
  if (!Array.isArray(missingIndexes)) return paths
  return paths.map((path, index) => missingIndexes.includes(index) ? undefined : path)
}

/** A script can interleave text pages, directories and inspected originals.
 * Use the recorded input order even when parallel calls finished out of order. */
export function scriptReadPaths(metadata: Record<string, unknown>) {
  const byIndex = new Map<number, string>()
  for (const entries of [metadata.readPages, metadata.snapshots]) {
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      if (!isPlainObject(entry) || typeof entry.filePath !== "string") continue
      const index = entry.index
      if (typeof index === "number" && Number.isSafeInteger(index) && index >= 0) byIndex.set(index, entry.filePath)
    }
  }
  return [...byIndex.entries()].sort(([a], [b]) => a - b).map(([, filePath]) => filePath)
}

/** Vision receipts capture the paths after tool hooks, including the optional
 * comparison input. A generated image occupies a different output sequence. */
export function inspectedImagePaths(metadata: Record<string, unknown>) {
  if (!Array.isArray(metadata.snapshots)) return []
  return metadata.snapshots.map(entry =>
    isPlainObject(entry) && typeof entry.filePath === "string" ? entry.filePath : undefined,
  )
}

/**
 * Normalize a tool-call `input` (or tool-result `input` echo) into a plain
 * object. `null`/`undefined`/`""` → empty object. Plain object → passthrough.
 * String → JSON.parse + object check. Everything else → explicit failure.
 */
export function normalizeToolInput(raw: unknown): NormalizeResult {
  if (raw === undefined || raw === null) return { ok: true, value: {} }
  if (isPlainObject(raw)) return { ok: true, value: raw }
  if (typeof raw === "string") {
    const text = raw.trim()
    if (!text) return { ok: true, value: {} }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (err) {
      return {
        ok: false,
        reason: `tool-call input is a string but JSON.parse failed: ${err instanceof Error ? err.message : String(err)}`,
        raw,
      }
    }
    if (isPlainObject(parsed)) return { ok: true, value: parsed }
    return {
      ok: false,
      reason: `tool-call input JSON decoded to ${Array.isArray(parsed) ? "array" : typeof parsed}, not an object`,
      raw,
    }
  }
  return {
    ok: false,
    reason: `tool-call input has unexpected type "${typeof raw}" (expected object, string, or nullish)`,
    raw,
  }
}
