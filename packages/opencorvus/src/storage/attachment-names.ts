import path from "node:path"
import { DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"

// Map MIME types to the canonical file extension used when we lay attachments
// down inside a project's .opencorvus/.r/project/attachments store. The list only
// covers MIME types that a provider might send back as multimodal content.
// Anything not in this table uses the filename's own extension, and
// only if that is also missing do we store a raw ".bin" (explicit enough that
// a human or tool can still inspect the file).
const MIME_EXT: Record<string, string> = {
  [DIRECTORY_REFERENCE_MIME]: "directory.json",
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
  "application/vnd.opencorvus.work-artifact-validation-receipt+json": "work-artifact-receipt.json",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/webm": "weba",
  "audio/ogg": "oga",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
}

const SAFE_EXTENSION = "[a-z0-9][a-z0-9_-]{0,15}"
export const SAFE_EXTENSION_RE = new RegExp(`^${SAFE_EXTENSION}$`)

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

const compoundExtensions = Object.values(MIME_EXT)
  .filter((extension) => extension.includes("."))
  .map((extension) => extension.replaceAll(".", "\\."))
const blobPattern = String.raw`([0-9a-f]{64})\.(?:` + [...compoundExtensions, SAFE_EXTENSION].join("|") + ")"
export const REFERENCE_RE = new RegExp(String.raw`/attachment/[^/"\s]+/${blobPattern}(?![a-z0-9_-])`, "gi")
const blobName = new RegExp(`^${blobPattern}$`, "i")
const stagingName = new RegExp(
  String.raw`^\.(${blobPattern})\.staging-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.metadata\.json)?$`,
  "i",
)

/** Both a published blob and its temporary sibling identify one canonical name. */
export function parseAttachmentName(name: string) {
  const staging = stagingName.exec(name)
  const canonical = staging?.[1] ?? name
  const match = blobName.exec(canonical)
  if (match) return { sha: match[1]!.toLowerCase(), canonical, staging: Boolean(staging) }
}
