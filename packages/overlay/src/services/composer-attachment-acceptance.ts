import { createSignal } from "solid-js"
import type { StoredAttachmentInput } from "./attachment-reference"

type AttachmentInput = (source: StoredAttachmentInput) => Promise<void>
const [attachmentInput, setAttachmentInput] = createSignal<AttachmentInput>()

export function registerComposerAttachmentInput(input: AttachmentInput): () => void {
  setAttachmentInput(() => input)
  return () => setAttachmentInput(current => current === input ? undefined : current)
}

export function canAcceptComposerAttachment(): boolean {
  return Boolean(attachmentInput())
}

export function acceptStoredAttachment(source: StoredAttachmentInput): boolean {
  const input = attachmentInput()
  if (!input) return false
  void input(source)
  return true
}
