export type ToolPayloadScalar = string | number | boolean | null

const SKILL_TOOL_KEYS = new Set(["skill", "missionskill"])

const PREFERRED_SUMMARY_KEYS = [
  "title",
  "name",
  "label",
  "path",
  "file",
  "file_path",
  "filePath",
  "artifact_type",
  "type",
  "kind",
  "status",
  "action",
  "query",
  "id",
  "ref",
  "url",
  "message",
  "error",
] as const

const INLINE_SCALAR_ARRAY_MAX_ITEMS = 8
const INLINE_SCALAR_ARRAY_MAX_ITEM_CHARS = 60
const INLINE_SCALAR_ARRAY_MAX_TOTAL_CHARS = 160
const AUTO_EXPAND_ARRAY_OBJECT_ITEMS = 4
const AUTO_EXPAND_ARRAY_OBJECT_MAX_FIELDS = 12
const AUTO_EXPAND_ARRAY_CHILD_MAX_ITEMS = 6
const AUTO_EXPAND_NESTED_OBJECT_MAX_FIELDS = 6

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function isToolPayloadScalar(value: unknown): value is ToolPayloadScalar {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
}

export function isInlineEmptyCollection(value: unknown): "[]" | "{}" | null {
  if (Array.isArray(value) && value.length === 0) return "[]"
  if (isPlainObject(value) && Object.keys(value).length === 0) return "{}"
  return null
}

export function isInlineScalarArray(value: unknown): value is readonly ToolPayloadScalar[] {
  if (!Array.isArray(value)) return false
  if (value.length === 0 || value.length > INLINE_SCALAR_ARRAY_MAX_ITEMS) return false
  let totalChars = 0
  for (const item of value) {
    if (!isToolPayloadScalar(item)) return false
    const text = formatScalarToken(item)
    if (/[\r\n]/.test(text) || text.length > INLINE_SCALAR_ARRAY_MAX_ITEM_CHARS) return false
    totalChars += text.length
    if (totalChars > INLINE_SCALAR_ARRAY_MAX_TOTAL_CHARS) return false
  }
  return true
}

export function formatScalarToken(value: ToolPayloadScalar): string {
  if (value === null) return "null"
  if (value === "") return '""'
  return String(value)
}

export function payloadInitialLimit(depth: number, isArray: boolean): number {
  if (depth >= 1 && isArray) return 10
  return 30
}

function isCompactInlineValue(value: unknown): boolean {
  if (isToolPayloadScalar(value)) {
    return typeof value !== "string" || !/[\r\n]/.test(value)
  }
  return isInlineEmptyCollection(value) !== null || isInlineScalarArray(value)
}

/** Deterministic default expansion policy for JSON payload trees:
 *  - depth 0 renders directly without a wrapper.
 *  - depth 1 opens so top-level results/metadata are immediately scannable.
 *  - depth 2 opens the first few compact array items or small leaf objects
 *    so search hits and structured receipts require zero clicks to read.
 *  - deeper or trailing items start collapsed with a lossless inline preview. */
export function shouldAutoExpandPayloadNode(options: {
  value: unknown
  depth: number
  inArray?: boolean
  indexInParent?: number
}): boolean {
  const { value, depth, inArray = false, indexInParent = 0 } = options
  if (depth === 0) return true
  if (isInlineEmptyCollection(value) !== null || isInlineScalarArray(value)) return false
  if (depth === 1) return true
  if (depth === 2) {
    if (inArray) {
      if (indexInParent >= AUTO_EXPAND_ARRAY_OBJECT_ITEMS) return false
      if (Array.isArray(value)) return value.length <= AUTO_EXPAND_ARRAY_CHILD_MAX_ITEMS
      if (isPlainObject(value)) return Object.keys(value).length <= AUTO_EXPAND_ARRAY_OBJECT_MAX_FIELDS
      return false
    }
    if (isPlainObject(value)) {
      const entries = Object.entries(value)
      return (
        entries.length <= AUTO_EXPAND_NESTED_OBJECT_MAX_FIELDS &&
        entries.every(([, entryValue]) => isCompactInlineValue(entryValue))
      )
    }
  }
  return false
}

function singleLineClip(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function previewScalarText(value: ToolPayloadScalar, maxChars: number): string {
  if (value === null) return "null"
  if (value === "") return '""'
  if (typeof value === "string") return singleLineClip(value, maxChars)
  return String(value)
}

function primaryScalarForObject(record: Record<string, unknown>, maxChars: number): string | undefined {
  for (const key of PREFERRED_SUMMARY_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue
    const value = record[key]
    if (isToolPayloadScalar(value) && value !== null && value !== "") {
      return previewScalarText(value, maxChars)
    }
  }
  for (const [, value] of Object.entries(record)) {
    if (isToolPayloadScalar(value) && value !== null && value !== "") {
      return previewScalarText(value, maxChars)
    }
  }
  return undefined
}

/** Lossless single-line preview for collapsed objects and arrays, derived
 *  solely from the node's real scalar values in deterministic order. */
export function summarizePayloadNode(value: unknown, maxPreviewChars = 110): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return ""
    const parts: string[] = []
    let used = 0
    for (const item of value.slice(0, 4)) {
      let piece: string | undefined
      if (isToolPayloadScalar(item)) {
        piece = previewScalarText(item, 36)
      } else if (isPlainObject(item)) {
        piece = primaryScalarForObject(item, 40)
      }
      if (!piece) continue
      const sepLen = parts.length > 0 ? 3 : 0
      if (used + sepLen + piece.length > maxPreviewChars && parts.length > 0) break
      parts.push(piece)
      used += sepLen + piece.length
      if (parts.length >= 3) break
    }
    return parts.join(" · ")
  }

  if (isPlainObject(value)) {
    const pickedKeys: string[] = []
    const seen = new Set<string>()
    for (const key of PREFERRED_SUMMARY_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue
      const fieldValue = value[key]
      if (!isToolPayloadScalar(fieldValue) || fieldValue === "") continue
      pickedKeys.push(key)
      seen.add(key)
      if (pickedKeys.length >= 3) break
    }
    if (pickedKeys.length < 3) {
      for (const [key, fieldValue] of Object.entries(value)) {
        if (seen.has(key)) continue
        if (!isToolPayloadScalar(fieldValue) || fieldValue === "") continue
        pickedKeys.push(key)
        seen.add(key)
        if (pickedKeys.length >= 3) break
      }
    }
    const parts: string[] = []
    let used = 0
    for (const key of pickedKeys) {
      const piece = `${key}: ${previewScalarText(value[key] as ToolPayloadScalar, 36)}`
      const sepLen = parts.length > 0 ? 3 : 0
      if (used + sepLen + piece.length > maxPreviewChars && parts.length > 0) break
      parts.push(piece)
      used += sepLen + piece.length
    }
    return parts.join(" · ")
  }

  return ""
}

/** Native capability discovery and Skill/Mission-Skill loader outputs are large
 *  instruction/catalog payloads that auto-collapse completely once loaded, while
 *  MCP tools sharing a name retain their own identity contract. */
export function shouldCollapseCompletedToolOutput(options: {
  toolKey: string
  status?: string
  identityKind?: string
}): boolean {
  if (options.status !== "completed") return false
  if (options.identityKind === "capability_search") return true
  if (options.identityKind === "mcp") return false
  return SKILL_TOOL_KEYS.has(options.toolKey)
}

/** Strip only the outer `<skill_content ...>` / `<skill_file ...>` protocol
 *  wrapper for the Readable toggle while keeping raw XML verbatim in `value`. */
export function unwrapSkillToolOutput(output: string): string | undefined {
  const trimmed = output.trim()
  const match = /^<(skill_content|skill_file)\b[^>]*>\r?\n?([\s\S]*?)\r?\n?<\/\1>$/.exec(trimmed)
  if (!match) return undefined
  const body = match[2]
  if (!body || body === output) return undefined
  return body
}
