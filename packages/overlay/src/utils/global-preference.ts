import { GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH } from "@opencorvus-ai/transport-protocol"
import { graphemePrefix } from "./document-selection"

export function preferenceNoteDraft(draft: string) {
  const content = draft.trim()
  const overLimit = content.length > GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH
  return { content, overLimit, valid: content.length > 0 && !overLimit }
}

export function preferenceNoteExcerpt(content: string) {
  const prefix = graphemePrefix(content, 48)
  return prefix.length < content.length ? prefix + "…" : prefix
}
