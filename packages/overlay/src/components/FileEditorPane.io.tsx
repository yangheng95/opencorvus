import { baseMediaType, delimitedTextFormat } from "@opencorvus-ai/util/mime"
import { decodeText } from "@opencorvus-ai/util/text-decoding"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { ApiError, apiJson, apiRequest, assertApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { type FileContent, type FileEditorTarget } from "../services/file-workbench"
import { projectScopedPath } from "../services/project-directory"
import { artifactExportBlob } from "../services/file-download"
import { bytesToArrayBuffer } from "../utils/binary"
import { extToLang } from "../utils/markdown"

function fileContentPath(target: FileEditorTarget): string {
  const query = new URLSearchParams({
    path: target.sourceAbsolutePath || target.path,
    directory: target.directory,
  })
  if (!target.sourceAbsolutePath) query.set("includeDiff", "false")
  return `file/${target.sourceAbsolutePath ? "source-content" : "content"}?${query.toString()}`
}

export async function readFileContent(target: FileEditorTarget | null, authority: ApiAuthority, signal?: AbortSignal): Promise<FileContent | null> {
  if (!target) return null
  if (target.attachment) {
    const { mime, size, filename } = target.attachment
    if (isDecodableText(mime, filename)) {
      const blob = await artifactExportBlob(target.attachment, { authority, signal })
      const bytes = new Uint8Array(await blob.arrayBuffer())
      try {
        return { type: "text", content: decodeText(bytes, mime), mimeType: mime, sizeBytes: size }
      } catch {
        return { type: "binary", content: "", mimeType: mime, sizeBytes: size }
      }
    }
    return { type: "binary", content: "", mimeType: mime, sizeBytes: size }
  }
  return (await apiJson(fileContentPath(target), { authority, signal })) as FileContent
}

export async function readFileOriginal(resource: FileEditorTarget, authority: ApiAuthority, signal: AbortSignal): Promise<Blob> {
  if (resource.attachment) return artifactExportBlob(resource.attachment, { authority, signal })
  const requestPath = `file/download?${new URLSearchParams({
    path: resource.sourceAbsolutePath || resource.path,
    directory: resource.directory,
    ...(resource.sourceAbsolutePath ? { scope: "source" } : {}),
  })}`
  const response = await apiRequest<Uint8Array>(requestPath, { authority, responseKind: "binary", signal })
  assertApiAuthorityCurrent(authority)
  signal.throwIfAborted()
  if (!response.ok) throw new ApiError(response.status, requestPath, response.body, response.headers, "GET")
  return new Blob([bytesToArrayBuffer(response.body)], { type: response.headers["content-type"] ?? "application/octet-stream" })
}

export async function writeFileContent(
  target: FileEditorTarget,
  content: string,
  expectedRevision: string,
  authority: ApiAuthority,
): Promise<FileContent> {
  if (target.sourceAbsolutePath) throw new Error("Absolute source files are read-only")
  return (await apiJson(projectScopedPath("file/content", target.directory), {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: target.path, content, expectedRevision }),
  })) as FileContent
}

export function canEdit(content: FileContent | null | undefined): boolean {
  return !!content && content.type === "text" && !content.encoding
}

export function textPreviewKind(filePath: string, mimeType?: string) {
  const format = delimitedTextFormat(mimeType)
  if (format) return format
  const trimmed = filePath.trim()
  if (/\.csv$/i.test(trimmed)) return "csv"
  if (/\.tsv$/i.test(trimmed)) return "tsv"
  const mime = mimeType?.split(";")[0]?.trim().toLowerCase()
  if (mime === "text/html" || /\.html?$/i.test(trimmed)) return "html"
  if (mime === "image/svg+xml" || /\.svg$/i.test(trimmed)) return "svg"
  if (mime === "application/json" || /\.json$/i.test(trimmed)) return "json"
  if (extToLang(filePath) === "markdown") return "markdown"
}

export function binaryMediaKind(filePath: string, mimeType?: string): "audio" | "video" | undefined {
  if (mimeType?.trim()) {
    try {
      const mime = baseMediaType(mimeType)
      if (mime.startsWith("audio/")) return "audio"
      if (mime.startsWith("video/")) return "video"
    } catch {
      // Malformed MIME strings should not block extension-based classification or other binary previews.
    }
  }
  const lower = filePath.trim().toLowerCase()
  if (/\.(?:mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(lower)) return "audio"
  if (/\.(?:mp4|webm|mov|m4v|ogv)$/i.test(lower)) return "video"
  return undefined
}

export type EditableFileSnapshot = FileContent & { revision: string; resourceID: string }

export function isEditableFileSnapshot(content: FileContent | null | undefined): content is EditableFileSnapshot {
  return canEdit(content) && typeof content?.content === "string" &&
    typeof content.revision === "string" && Boolean(content.revision) &&
    typeof content.resourceID === "string" && Boolean(content.resourceID)
}

export function fileReadFailureKind(error: unknown): "missing" | "invalid_path" | "failed" {
  if (error instanceof ApiError && error.body && typeof error.body === "object") {
    const name = (error.body as { name?: unknown }).name
    if (error.status === 404 && name === "FileNotFoundError") return "missing"
    if (error.status === 400 && name === "FileInvalidPathError") return "invalid_path"
  }
  return "failed"
}

export function saveFailureMessageKey(error: unknown): string {
  if (
    error instanceof ApiError &&
    error.body &&
    typeof error.body === "object"
  ) {
    const name = (error.body as { name?: unknown }).name
    if (error.status === 409 && name === "FileWriteConflictError") return "file_editor.save_conflict"
    if (error.status === 404 && name === "FileNotFoundError") return "file_editor.save_missing"
    if (error.status === 400 && (name === "FileInvalidPathError" ||
      ("success" in error.body && error.body.success === false && "error" in error.body && Array.isArray(error.body.error)))) {
      return "file_editor.save_failed"
    }
  }
  return "file_editor.save_unconfirmed"
}

export function isUnconfirmedSave(key: string | undefined): boolean {
  return key === "file_editor.save_unconfirmed" || key === "file_editor.save_unconfirmed_resource_changed"
}

export function sameFileResourceTarget(left: FileEditorTarget | null, right: FileEditorTarget | null): boolean {
  return (
    left?.directory === right?.directory &&
    left?.path === right?.path &&
    left?.sourceAbsolutePath === right?.sourceAbsolutePath
  )
}
