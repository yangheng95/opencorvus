import { attachmentNameFromUrl, DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import type { Message } from "./message"

/** The same string is charged to compaction and sent during provider replay. */
export function attachmentIndexText(
  part: Message.Part | Pick<Message.FilePart, "type" | "presentation" | "mime" | "filename" | "url">,
): string | undefined {
  if (part.type !== "file" || part.presentation !== "attachment-index" || !attachmentNameFromUrl(part.url)) return
  return part.mime === DIRECTORY_REFERENCE_MIME
    ? `[Attached folder index: ${part.filename ?? "folder"} — ${part.url}]`
    : `[Attached file index: ${part.filename ?? "file"} — ${part.mime} — ${part.url}]`
}
