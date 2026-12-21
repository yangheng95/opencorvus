export function parseDataUrl(dataUrl: string): { mime: string; bytes: Uint8Array } | undefined {
  const match = /^data:([^;,]+)((?:;[^,;]+)*),([\s\S]+)$/i.exec(dataUrl.trim())
  if (!match) return undefined
  const [, mime, parameters, body] = match
  if (!mime || !body) return undefined
  // Percent escapes encode bytes, including non-UTF-8 binary data.
  if (/%(?![0-9a-f]{2})/i.test(body)) return undefined
  const decoded = Buffer.from(Buffer.from(body).toString("latin1").replace(/%([0-9a-f]{2})/gi,
    (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), "latin1")
  if (!/;base64$/i.test(parameters ?? "")) return { mime, bytes: decoded }
  const base64 = decoded.toString("latin1").replace(/\s/g, "")
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) return undefined
  return { mime, bytes: Buffer.from(base64, "base64") }
}

export function sanitizeAssetPreview(preview: string | undefined): string | undefined {
  if (!preview) return undefined
  if (/data:/i.test(preview)) return undefined
  return preview
}

export function collectVisibleStrings(value: unknown, key = ""): string[] {
  const visibleKeys = new Set([
    "alt",
    "fields",
    "headers",
    "items",
    "label",
    "rows",
    "sampleTexts",
    "text",
    "textPreview",
    "title",
    "value",
  ])
  if (typeof value === "string") return visibleKeys.has(key) ? [value] : []
  if (Array.isArray(value)) return value.flatMap((item) => collectVisibleStrings(item, key))
  if (!value || typeof value !== "object") return []
  return Object.entries(value as Record<string, unknown>).flatMap(([childKey, child]) =>
    collectVisibleStrings(child, childKey),
  )
}

export function collectSkeletonText(html: string): string[] {
  const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  return Array.from(withoutScripts.matchAll(/>([^<>]{2,180})</g), (match) => decodeEntities(match[1] ?? ""))
}

export function rankTextSignals(values: string[]): string[] {
  const unique = Array.from(new Set(values.map(canonicalText).filter((value): value is string => Boolean(value))))
  return unique
    .filter((value) => value.length >= 3 && value.length <= 120)
    .filter((value) => !/^https?:\/\//i.test(value))
    .map((value) => ({ value, score: textSignalScore(value) }))
    .sort((a, b) => b.score - a.score || a.value.length - b.value.length)
    .map((item) => item.value)
}

function textSignalScore(value: string): number {
  let score = Math.min(value.length, 40)
  if (/\d/.test(value)) score += 40
  if (/[A-Za-z]\s+[A-Za-z]/.test(value)) score += 20
  if (/[.%$€¥£]/.test(value)) score += 12
  if (value.length <= 24) score += 8
  return score
}

function canonicalText(value: string): string | undefined {
  const normalized = decodeEntities(value).replace(/\s+/g, " ").trim()
  if (!normalized) return undefined
  if (/^__COMPILED_WEBPAGE_[A-Z_]+_\d+__$/.test(normalized)) return undefined
  if (/^[{}[\],:;./\\|_-]+$/.test(normalized)) return undefined
  if (/data:/i.test(normalized)) return undefined
  return normalized
}

export function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => readString(item)).filter((item): item is string => Boolean(item))
}

export function readTableRows(value: unknown): string[][] {
  if (!Array.isArray(value)) return []
  return value
    .map((row) => (Array.isArray(row) ? row.map((cell) => readString(cell) ?? "") : []))
    .filter((row) => row.some((cell) => cell.length > 0))
}

export function readArray(value: unknown, key: string): unknown[] {
  const row = asRecord(value)
  return Array.isArray(row[key]) ? (row[key] as unknown[]) : []
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {}
}

export function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? decodeEntities(value).replace(/\s+/g, " ").trim()
    : undefined
}

export function toComponentName(name: string, index: number): string {
  const normalized = name
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")
  if (!normalized) return `SourceComponent${index + 1}`
  return /^[A-Za-z]/.test(normalized) ? normalized : `SourceComponent${normalized}`
}

export function normalizePackageName(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return normalized || "web-clone-source-project"
}

export function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

export function readPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
}
