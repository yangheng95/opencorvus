import { isRecord } from "@opencorvus-ai/util/is-record"
import { z } from "zod"

function isWellFormedUtf16(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) return false
      i++
      continue
    }
    if (code >= 0xdc00 && code <= 0xdfff) return false
  }
  return true
}

export const ATTACHMENT_ROUTE_PREFIX = "/attachment"
export const AttachmentDownloadFilenameSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(isWellFormedUtf16, {
    message: "Attachment download filename must be well-formed Unicode",
  })
  .refine((value) => value.trim().length > 0, {
    message: "Attachment download filename must contain non-whitespace characters",
  })
  .refine((value) => !/[/\\]/.test(value) && isSafeAttachmentSegment(value) && isSafeAttachmentSegment(value.trim()), {
    message: "Attachment download filename must be a single safe filename without path separators or control characters",
  })

const SAFE_EXTENSION = "[a-z0-9][a-z0-9_-]{0,15}"
export const SAFE_EXTENSION_RE = new RegExp("^" + SAFE_EXTENSION + "$")
export const ATTACHMENT_COMPOUND_EXTENSIONS = {
  directory: "directory.json",
  receipt: "work-artifact-receipt.json",
  archive: "tar.gz",
} as const
const compound = Object.values(ATTACHMENT_COMPOUND_EXTENSIONS).map(extension => extension.replaceAll(".", "\\."))
const blobPattern = "([0-9a-f]{64})\\.(?:" + [...compound, SAFE_EXTENSION].join("|") + ")"
export const ATTACHMENT_WRITE_URL_PATTERN = new RegExp("^/attachment/[^/\\\\?#\\s]+/" + blobPattern + "$")
export const ATTACHMENT_REFERENCE_RE = new RegExp('/attachment/[^/"\\s]+/' + blobPattern + '(?![.a-z0-9_-])', "gi")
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

function isSafeAttachmentSegment(segment: string): boolean {
  return segment !== "." && segment !== ".." && !/[\u0000-\u001f\u007f]/.test(segment)
}

/** A byte identity is always the query-free canonical resource. */
export function attachmentNameFromUrl(url: string): { projectID: string; name: string } | undefined {
  const match = /^\/attachment\/([^/\\?#]+)\/([^/\\?#]+)$/.exec(url)
  if (!match) return undefined
  const projectID = match[1]!
  const name = match[2]!
  if (!isSafeAttachmentSegment(projectID) || !isSafeAttachmentSegment(name)) return undefined
  return { projectID, name }
}

/** A named download changes the response's suggested name, never its byte identity. */
export function attachmentDownloadUrl(reference: { url: string; filename?: string }): string {
  const located = attachmentNameFromUrl(reference.url)
  if (!located) throw new TypeError("Attachment downloads require a canonical attachment URL")
  const filename = AttachmentDownloadFilenameSchema.parse(reference.filename ?? located.name)
  return `${reference.url}?${new URLSearchParams({ download: filename })}`
}

export function parseAttachmentResourceUrl(value: string): { url: string; downloadFilename?: string } | undefined {
  const query = value.indexOf("?")
  const url = query === -1 ? value : value.slice(0, query)
  if (!attachmentNameFromUrl(url)) return undefined
  if (query === -1) return { url }
  if (value.includes("#")) return undefined
  const params = new URLSearchParams(value.slice(query + 1))
  const keys = [...params.keys()]
  if (keys.length !== 1 || keys[0] !== "download") return undefined
  const filename = AttachmentDownloadFilenameSchema.safeParse(params.get("download"))
  return filename.success ? { url, downloadFilename: filename.data } : undefined
}

/** Validate a recorded snapshot identity. Reading the bytes still requires the project attachment store. */
export function recordedAttachmentEndpoint(value: unknown) {
  if (!isRecord(value)) return
  const source = value
  if (typeof source.url !== "string" || typeof source.sha !== "string" ||
      !Number.isSafeInteger(source.size) || Number(source.size) < 0 ||
      ATTACHMENT_WRITE_URL_PATTERN.exec(source.url)?.[1] !== source.sha) return
  const filename = AttachmentDownloadFilenameSchema.optional().safeParse(source.filename)
  if (!filename.success) return
  const location = attachmentNameFromUrl(source.url)
  if (location) return {
    projectID: location.projectID, bytes: Number(source.size), url: source.url,
    filename: filename.data,
  }
}
