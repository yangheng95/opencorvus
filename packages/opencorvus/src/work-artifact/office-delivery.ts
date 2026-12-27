import { ATTACHMENT_WRITE_URL_PATTERN } from "@opencorvus-ai/transport-protocol"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { WorkArtifactProfileRegistry } from "./profile-registry"

export const WORK_ARTIFACT_VALIDATION_RECEIPT_MIME = "application/vnd.opencorvus.work-artifact-validation-receipt+json"

const formats = [
  { category: "presentation", extension: ".pptx", profile: "office.presentation@1" },
  { category: "document", extension: ".docx", profile: "office.document@1" },
  { category: "spreadsheet", extension: ".xlsx", profile: "office.spreadsheet@1" },
] as const

export function officeCategoryFromMimeOrFilename(mime?: string | null, filename?: string | null) {
  const media = mime ? baseMediaType(mime) : ""
  const name = filename?.trim().toLowerCase()
  return formats.find(format => WorkArtifactProfileRegistry.require(format.profile).mimeTypes.includes(media))?.category ??
    formats.find(format => name?.endsWith(format.extension))?.category
}

// Tool results identify the editable source by its content identity. A
// preview, page render or another Office attachment cannot take its place.
export function officeDeliverySource<T extends { url: string; mime: string }>(
  attachments: readonly T[], sourceSha: unknown,
): T | undefined {
  if (typeof sourceSha !== "string") return
  return attachments.find(item =>
    ATTACHMENT_WRITE_URL_PATTERN.exec(item.url)?.[1] === sourceSha && officeCategoryFromMimeOrFilename(item.mime),
  )
}
