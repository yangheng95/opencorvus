import { createSignal } from "solid-js"
import { boardStore } from "../store/board"
import { parseAttachmentResourceUrl } from "@opencorvus-ai/transport-protocol"
import { captureApiAuthority, type ApiAuthority } from "./api"
import type { StoredAttachmentReference } from "./attachment-reference"

interface AttachmentPreviewState {
  open: boolean
  url: string
  downloadFilename?: string
  reference?: StoredAttachmentReference
  label: string
  trigger: HTMLElement
  authority: ApiAuthority
  selection: number
}

const [attachmentPreviewState, setAttachmentPreviewState] = createSignal<AttachmentPreviewState>()
export { attachmentPreviewState }

export function openAttachmentPreview(input: {
  url: string
  downloadFilename?: string
  reference?: StoredAttachmentReference
  label: string
  trigger: HTMLElement
}): void {
  const resource = parseAttachmentResourceUrl(input.url)
  if (!resource) throw new Error("Attachment preview requires a canonical source or named download URL")
  setAttachmentPreviewState({
    ...input, ...resource, downloadFilename: resource.downloadFilename ?? input.downloadFilename,
    open: true, authority: captureApiAuthority(), selection: boardStore.selectEpoch,
  })
}

export function closeAttachmentPreview(): void {
  setAttachmentPreviewState((entry) => entry ? { ...entry, open: false } : undefined)
}
