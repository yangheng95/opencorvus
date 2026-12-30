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
  label: string | (() => string)
  resolveTrigger: () => HTMLElement | null
  authority: ApiAuthority
  selection: number
}

const [attachmentPreviewState, setAttachmentPreviewState] = createSignal<AttachmentPreviewState>()
export { attachmentPreviewState }

// Streaming Markdown can replace the link while metadata loads or the
// preview is open. The same file may occur several times in one answer.
function captureAttachmentTrigger(trigger: HTMLElement): AttachmentPreviewState["resolveTrigger"] {
  const conversation = trigger.closest(".conversation-virtual-window")
  const owner = trigger.closest<HTMLElement>("[data-quotation-session][data-quotation-message]")
  const url = trigger.dataset.apiResourceUrl
  const session = owner?.dataset.quotationSession
  const message = owner?.dataset.quotationMessage
  // The controlled dialog reads this after close. Let unmounted views go.
  if (!conversation || !session || !message || !url) {
    const origin = new WeakRef(trigger)
    return () => origin.deref() ?? null
  }
  const surface = new WeakRef(conversation)
  const selector = `[data-quotation-session="${CSS.escape(session)}"][data-quotation-message="${CSS.escape(message)}"]` +
    ` a[data-api-resource-url="${CSS.escape(url)}"]`
  const occurrence = Array.from(conversation.querySelectorAll<HTMLElement>(selector)).indexOf(trigger)
  return () => {
    const root = surface.deref()
    if (!root?.isConnected || occurrence < 0) return null
    return root.querySelectorAll<HTMLElement>(selector).item(occurrence)
  }
}

export function openAttachmentPreview(input: {
  url: string
  downloadFilename?: string
  reference?: StoredAttachmentReference
  label: AttachmentPreviewState["label"]
  trigger: HTMLElement
}): void {
  const resource = parseAttachmentResourceUrl(input.url)
  if (!resource) throw new Error("Attachment preview requires a canonical source or named download URL")
  const { trigger, ...preview } = input
  setAttachmentPreviewState({
    ...preview, ...resource, downloadFilename: resource.downloadFilename ?? input.downloadFilename,
    resolveTrigger: captureAttachmentTrigger(trigger),
    open: true, authority: captureApiAuthority(), selection: boardStore.selectEpoch,
  })
}

export function closeAttachmentPreview(): void {
  setAttachmentPreviewState((entry) => entry ? { ...entry, open: false } : undefined)
}
