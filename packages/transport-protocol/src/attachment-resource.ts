import { isRecord } from "@opencorvus-ai/util/is-record"
import { z } from "zod"

export const ATTACHMENT_ROUTE_PREFIX = "/attachment"
export const AttachmentDownloadFilenameSchema = z.string().min(1).max(1024)

/** The write tool consumes a stored blob identity. Capture its complete digest for the receipt. */
export const ATTACHMENT_WRITE_URL_PATTERN = /^\/attachment\/[^/\\?#\s]+\/([a-f0-9]{64})\.[^/\\?#\s]+$/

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
  const location = attachmentNameFromUrl(source.url)
  if (location) return {
    projectID: location.projectID, bytes: Number(source.size), url: source.url,
    filename: typeof source.filename === "string" ? source.filename : undefined,
  }
}
