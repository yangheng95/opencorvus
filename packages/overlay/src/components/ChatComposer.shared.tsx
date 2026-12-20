import { t } from "../utils/i18n"
import { nativeMessage } from "../services/app-dialog"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { ApiError } from "../services/api"

export function composerDialogErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body
    if (error.status === 409 && body && typeof body === "object" &&
      "name" in body && body.name === "AttachmentMediaTypeConflictError" && "data" in body) {
      const data = body.data
      if (data && typeof data === "object" &&
        "publishedMime" in data && typeof data.publishedMime === "string" &&
        "requestedMime" in data && typeof data.requestedMime === "string") {
        return t("chat.attach_media_type_conflict", {
          publishedMime: data.publishedMime,
          requestedMime: data.requestedMime,
        })
      }
    }
    return error.summary
  }
  return error instanceof Error ? error.message : String(error)
}

export function showComposerMessage(
  owner: string,
  message: string,
  options: { title?: string; kind?: string; okLabel?: string; details?: string } = {},
): void {
  void nativeMessage(message, options).catch((error) => {
    reportError({
      id: `chat-composer:${owner}`,
      title: t("common.error"),
      message: composerDialogErrorMessage(error),
      details: formatErrorDetails(error),
    })
  })
}

// ── Constants ──

export const REQUEST_PERFORMANCE_WARNING_BYTES = 50 * 1024
const UTF8_ENCODER = new TextEncoder()

// ── Helpers ──

const PASTE_EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "text/plain": "txt",
}

export const SUPPORTED_COMPOSER_FILE_ACCEPT = [
  "image/*",
  "audio/*",
  "video/*",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/tab-separated-values",
  "application/json",
  "application/xml",
  "text/xml",
  "application/zip",
  "application/gzip",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".c",
  ".cpp",
  ".cs",
  ".css",
  ".csv",
  ".doc",
  ".docx",
  ".env",
  ".gif",
  ".go",
  ".gz",
  ".heic",
  ".heif",
  ".hpp",
  ".html",
  ".java",
  ".jpeg",
  ".jpg",
  ".js",
  ".json",
  ".jsonc",
  ".jsx",
  ".kt",
  ".log",
  ".md",
  ".markdown",
  ".pdf",
  ".png",
  ".ppt",
  ".pptx",
  ".ps1",
  ".py",
  ".rs",
  ".rtf",
  ".sh",
  ".sql",
  ".svg",
  ".tar",
  ".tgz",
  ".toml",
  ".ts",
  ".tsx",
  ".tsv",
  ".txt",
  ".webp",
  ".xls",
  ".xlsx",
  ".xml",
  ".yaml",
  ".yml",
  ".zip",
].join(",")

export function chooseAttachmentFilename(original: string | undefined, mime: string): string {
  // Display identity belongs to the original file; the server owns staging names.
  if (original) return original
  const ext = PASTE_EXT_BY_MIME[mime] ?? (mime.split("/")[1] ?? "bin").replace(/[^A-Za-z0-9]/g, "")
  // Stamp lets the operator distinguish multiple pastes within one
  // composer session at a glance — sha-style handles all blur together.
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").replace(/\..+/, "")
  return `pasted-${stamp}.${ext || "bin"}`
}

export function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength
}

// ── Component ──
