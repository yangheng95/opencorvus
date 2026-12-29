import path from "node:path"
import { DIRECTORY_REFERENCE_MIME, SAFE_EXTENSION_RE, ATTACHMENT_COMPOUND_EXTENSIONS } from "@opencorvus-ai/transport-protocol"
export { SAFE_EXTENSION_RE, parseAttachmentName, ATTACHMENT_REFERENCE_RE as REFERENCE_RE } from "@opencorvus-ai/transport-protocol"

// Map MIME types to the canonical file extension used when we lay attachments
// down inside a project's .opencorvus/.r/project/attachments store. The list only
// covers MIME types that a provider might send back as multimodal content.
// Anything not in this table uses the filename's own extension, and
// only if that is also missing do we store a raw ".bin" (explicit enough that
// a human or tool can still inspect the file).
const MIME_EXT: Record<string, string> = {
  [DIRECTORY_REFERENCE_MIME]: ATTACHMENT_COMPOUND_EXTENSIONS.directory,
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  // PPTX means PowerPoint Open XML Presentation.
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  // DOCX means Word Open XML Document.
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  // XLSX means Excel Open XML Spreadsheet.
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "application/json": "json",
  "application/vnd.opencorvus.work-artifact-validation-receipt+json": ATTACHMENT_COMPOUND_EXTENSIONS.receipt,
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/webm": "weba",
  "audio/ogg": "oga",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
}

const MIME_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/**
 * Parse and validate an RFC 9110 media type string (e.g. `text/plain` or
 * `text/plain; charset=utf-8`). Returns the canonical comparison key with
 * lowercased `type/subtype`, lowercased parameter names, sorted parameters,
 * normalized quoting, and case-insensitive `charset` values, or `undefined`
 * when invalid.
 */
export function parseValidMimeType(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const semicolon = trimmed.indexOf(";")
  const essenceRaw = (semicolon === -1 ? trimmed : trimmed.slice(0, semicolon)).trim()
  const slash = essenceRaw.indexOf("/")
  if (slash <= 0 || slash !== essenceRaw.lastIndexOf("/")) return undefined
  const type = essenceRaw.slice(0, slash)
  const subtype = essenceRaw.slice(slash + 1)
  if (type === "*" || subtype === "*") return undefined
  if (!MIME_TOKEN_RE.test(type) || !MIME_TOKEN_RE.test(subtype)) return undefined
  const essence = `${type.toLowerCase()}/${subtype.toLowerCase()}`
  if (semicolon === -1) return essence
  if (semicolon + 1 >= trimmed.length) return undefined
  const normalizedParams: Array<[string, string]> = []
  const seenParams = new Set<string>()
  let idx = semicolon + 1
  while (idx < trimmed.length) {
    while (idx < trimmed.length && (trimmed[idx] === " " || trimmed[idx] === "\t")) idx++
    if (idx >= trimmed.length) return undefined
    const nameStart = idx
    while (idx < trimmed.length && trimmed[idx] !== "=" && trimmed[idx] !== ";") idx++
    if (idx >= trimmed.length || trimmed[idx] !== "=") return undefined
    const name = trimmed.slice(nameStart, idx).trim()
    if (!MIME_TOKEN_RE.test(name)) return undefined
    const lowerName = name.toLowerCase()
    if (seenParams.has(lowerName)) return undefined
    seenParams.add(lowerName)
    idx++ // skip '='
    while (idx < trimmed.length && (trimmed[idx] === " " || trimmed[idx] === "\t")) idx++
    if (idx >= trimmed.length) return undefined
    let value: string
    if (trimmed[idx] === '"') {
      idx++ // opening quote
      let closed = false
      let unquoted = ""
      while (idx < trimmed.length) {
        const ch = trimmed[idx]!
        if (ch === "\\") {
          if (idx + 1 >= trimmed.length) return undefined
          const escaped = trimmed[idx + 1]!
          const code = escaped.charCodeAt(0)
          if (code !== 9 && (code < 0x20 || code === 0x7f)) return undefined
          unquoted += escaped
          idx += 2
          continue
        }
        if (ch === '"') {
          idx++
          closed = true
          break
        }
        const code = ch.charCodeAt(0)
        if (code !== 9 && (code < 0x20 || code === 0x7f)) return undefined
        unquoted += ch
        idx++
      }
      if (!closed) return undefined
      value = unquoted
      while (idx < trimmed.length && (trimmed[idx] === " " || trimmed[idx] === "\t")) idx++
      if (idx < trimmed.length) {
        if (trimmed[idx] !== ";") return undefined
        idx++
        if (idx >= trimmed.length) return undefined
      }
    } else {
      const valStart = idx
      while (idx < trimmed.length && trimmed[idx] !== ";") idx++
      value = trimmed.slice(valStart, idx).trim()
      if (!value || !MIME_TOKEN_RE.test(value)) return undefined
      if (idx < trimmed.length) {
        idx++
        if (idx >= trimmed.length) return undefined
      }
    }
    const normalizedValue = lowerName === "charset" ? value.toLowerCase() : value
    const serializedValue =
      normalizedValue && MIME_TOKEN_RE.test(normalizedValue)
        ? normalizedValue
        : `"${normalizedValue.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
    normalizedParams.push([lowerName, serializedValue])
  }
  normalizedParams.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return normalizedParams.length > 0
    ? `${essence}; ${normalizedParams.map(([k, v]) => `${k}=${v}`).join("; ")}`
    : essence
}

export function sameMimeIdentity(a: string, b: string): boolean {
  const parsedA = parseValidMimeType(a)
  const parsedB = parseValidMimeType(b)
  if (parsedA && parsedB) return parsedA === parsedB
  return a.trim() === b.trim()
}

export function mediaTypeOf(mime: string): string {
  return (mime || "").split(";", 1)[0]!.trim().toLowerCase()
}

// Reverse of MIME_EXT — built once at module load so writeFromPath can infer
// MIME from a tool-produced PNG path without callers spelling out the MIME
// string at every call site. Unknown extensions throw at write time (rule 1:
// no silent application/octet-stream fallback for content the LLM is meant
// to look at).
const EXT_TO_MIME: Record<string, string> = (() => {
  const out: Record<string, string> = {}
  for (const [mime, ext] of Object.entries(MIME_EXT)) {
    // First-write wins so canonical jpg → image/jpeg (not the duplicate
    // jpg-only entry, if one were added later).
    if (!(ext in out)) out[ext] = mime
  }
  return out
})()

export function mimeFromPath(absPath: string): string {
  const ext = path.extname(absPath).replace(/^\./, "").toLowerCase()
  const mime = EXT_TO_MIME[ext]
  if (!mime) {
    throw new Error(
      `AttachmentStore.writeFromPath: unsupported extension '.${ext}' at ${absPath} — pass an explicit mime`,
    )
  }
  return mime
}

export function extensionFor(mime: string, filename?: string): string {
  if (filename) {
    const raw = path.extname(filename).replace(/^\./, "").toLowerCase()
    if (SAFE_EXTENSION_RE.test(raw)) return raw
  }
  return MIME_EXT[mediaTypeOf(mime)] ?? "bin"
}

// ASCII-printable + space; reject shell metacharacters, path separators, dot entries, and edge whitespace/trailing dot.
const SAFE_FILENAME_RE = /^[A-Za-z0-9._\-一-鿿 ]+$/

function isSafeDisplayFilename(name: string): boolean {
  return SAFE_FILENAME_RE.test(name) && name !== "." && name !== ".." && name.trim() === name && !name.endsWith(".")
}

/**
 * Single source of truth for "what name should the LLM / user see for
 * this attachment?" (CLAUDE.md rule 9). Use this everywhere a sha-based
 * raw storage handle would otherwise show through, including worktree staging.
 *
 * Generated display-name policy when `original` is missing or contains
 * shell-unsafe characters:
 *   1. `attachment-{index+1}-{sha8}.{ext}` — preserves task-relative
 *      ordering and traces back to storage; readable at a glance.
 *   2. With no sha:  `attachment-{index+1}-noref.{ext}` — signals the
 *      missing provenance instead of letting the caller invent one.
 *
 * Never returns a 64-char sha alone: that is the storage filename, not
 * a UI / LLM filename, and surfacing it directly was the bug a previous
 * commit tried to fix only for the staging path.
 */
export function displayFilename(input: { filename?: string; mime?: string; sha?: string; index?: number }): string {
  if (input.filename && isSafeDisplayFilename(input.filename)) return input.filename
  const ext = extensionFor(input.mime ?? "", input.filename)
  const shaPrefix = (input.sha ?? "").slice(0, 8) || "noref"
  const idx = typeof input.index === "number" ? input.index + 1 : 1
  return `attachment-${idx}-${shaPrefix}.${ext}`
}
