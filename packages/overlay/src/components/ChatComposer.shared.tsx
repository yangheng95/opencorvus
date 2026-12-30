import { t } from "../utils/i18n"
import { nativeMessage } from "../services/app-dialog"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { ApiError } from "../services/api"

export interface DroppedAttachmentPartition {
  files: File[]
  directoryNames: string[]
}

/** Synchronously classify dropped entries before any async file read so directories never reach File.arrayBuffer(). */
export function partitionDroppedAttachments(
  dataTransfer: Pick<DataTransfer, "items" | "files"> | null | undefined,
): DroppedAttachmentPartition {
  const files: File[] = []
  const directoryNames: string[] = []
  if (!dataTransfer) return { files, directoryNames }
  const items = dataTransfer.items
  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (!item || item.kind !== "file") continue
      const entry = (
        item as DataTransferItem & {
          webkitGetAsEntry?: () => { isDirectory?: boolean; name?: string } | null
        }
      ).webkitGetAsEntry?.()
      const file = item.getAsFile()
      if (entry?.isDirectory) {
        const name = entry.name || file?.name
        if (name) directoryNames.push(name)
        continue
      }
      if (file) files.push(file)
    }
    if (files.length > 0 || directoryNames.length > 0) return { files, directoryNames }
  }
  if (dataTransfer.files) {
    files.push(...Array.from(dataTransfer.files))
  }
  return { files, directoryNames }
}

export function composerDialogErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body
    if (body && typeof body === "object" && "name" in body && "data" in body) {
      const data = body.data
      if (
        error.status === 409 &&
        body.name === "AttachmentMediaTypeConflictError" &&
        data &&
        typeof data === "object" &&
        "publishedMime" in data &&
        typeof data.publishedMime === "string" &&
        "requestedMime" in data &&
        typeof data.requestedMime === "string"
      ) {
        return t("chat.attach_media_type_conflict", {
          publishedMime: data.publishedMime,
          requestedMime: data.requestedMime,
        })
      }
      if (
        error.status === 422 &&
        body.name === "AttachmentInvalidImageError" &&
        data &&
        typeof data === "object"
      ) {
        const mime = "mime" in data && typeof data.mime === "string" && data.mime ? data.mime : "image"
        const reason = "reason" in data && typeof data.reason === "string" ? data.reason : undefined
        const size = "size" in data && typeof data.size === "number" ? data.size : undefined
        if (reason === "empty" || size === 0) {
          return t("chat.attach_invalid_image_empty", { mime })
        }
        if (reason === "format_mismatch") {
          return t("chat.attach_invalid_image_mismatch", { mime })
        }
        return t("chat.attach_invalid_image_unreadable", { mime })
      }
    }
    if (error.status === 413) return t("chat.attach_too_large")
    if (error.status === 400) return t("chat.attach_invalid_request")
    return t("chat.attach_server_error", { status: String(error.status) })
  }
  if (
    error instanceof DOMException ||
    (error instanceof Error &&
      (error.name === "NotFoundError" || error.name === "NotReadableError" || error.name === "SecurityError"))
  ) {
    return t("chat.attach_local_unreadable")
  }
  return t("chat.attach_unexpected_error")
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
