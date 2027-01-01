import { createSignal } from "solid-js"
import type { StoredAttachmentInput } from "./attachment-reference"

export type ComposerAttachmentInput = File | StoredAttachmentInput
type AttachmentInput = (source: ComposerAttachmentInput) => Promise<void>
const [attachmentInput, setAttachmentInput] = createSignal<AttachmentInput>()

export function registerComposerAttachmentInput(input: AttachmentInput): () => void {
  setAttachmentInput(() => input)
  return () => setAttachmentInput(current => current === input ? undefined : current)
}

export function canAcceptComposerAttachment(): boolean {
  return Boolean(attachmentInput())
}

export function acceptComposerAttachment(source: ComposerAttachmentInput): boolean {
  const input = attachmentInput()
  if (!input) return false
  void input(source)
  return true
}
