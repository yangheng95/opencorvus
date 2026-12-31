import type { ComposerAttachmentKind } from "./composer-attachment-capacity"
import { DIRECTORY_REFERENCE_MIME, DirectoryReferenceManifestSchema } from "@opencorvus-ai/transport-protocol"
import { fetchResourceAsBlob, type ApiAuthority } from "./api"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"

export interface StoredAttachmentReference {
  sha: string
  url: string
  mime: string
  size: number
  filename: string
}

export type PromptAttachment = Pick<StoredAttachmentReference, "url" | "mime"> & { filename?: string }

export interface ChatAttachment extends StoredAttachmentReference {
  kind: ComposerAttachmentKind
}

export interface StoredDirectoryReference extends StoredAttachmentReference {
  kind: "folder"
  path: string
  mime: typeof DIRECTORY_REFERENCE_MIME
}

export async function readStoredFolderPath(url: string, authority: ApiAuthority, signal?: AbortSignal): Promise<string> {
  if (!isStoredAttachmentUrl(url)) throw new TypeError("Invalid stored folder reference URL")
  const blob = await fetchResourceAsBlob(url, { authority, signal })
  return DirectoryReferenceManifestSchema.parse(JSON.parse(await blob.text())).path
}

export function attachmentDownloadFilename(reference: Pick<StoredAttachmentReference, "mime" | "filename">): string {
  return reference.mime === DIRECTORY_REFERENCE_MIME
    ? `${reference.filename}.directory.json`
    : reference.filename
}
