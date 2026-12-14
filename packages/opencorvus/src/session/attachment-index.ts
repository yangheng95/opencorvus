import { attachmentNameFromUrl, DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import type { Message } from "./message"

/** The same string is charged to compaction and sent during provider replay. */
export function attachmentIndexText(
  part: Message.Part | Pick<Message.FilePart, "type" | "presentation" | "mime" | "filename" | "url">,
  position?: number,
): string | undefined {
  if (part.type !== "file" || part.presentation !== "attachment-index" || !attachmentNameFromUrl(part.url)) return
  const number = position === undefined ? "" : ` ${position}`
  return part.mime === DIRECTORY_REFERENCE_MIME
    ? `[Attached folder index${number}: ${part.filename ?? "folder"} — ${part.url}]`
    : `[Attached file index${number}: ${part.filename ?? "file"} — ${part.mime} — ${part.url}]`
}

/** Number manual uploads in message order, independently of later tool requests. */
export function* indexedUserParts(parts: readonly Message.Part[]) {
  let position = 1
  for (const part of parts) {
    const index = attachmentIndexText(part, position)
    if (index !== undefined) position++
    yield { part, index }
  }
}
