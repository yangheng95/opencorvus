import { ATTACHMENT_WRITE_URL_PATTERN, attachmentNameFromUrl, DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import { Identifier } from "@/id/id"
import type { Message } from "./message"

export const attachmentLocatorPattern = new RegExp(
  "^attachment:(" + Identifier.canonicalPattern("part").source.slice(1, -1) + ")/(file|result|before|after|original|region)/(?:0|[1-9][0-9]*)$",
)

/** Bind an occurrence, independently of the visible list order or shared bytes. */
export function attachmentLocator(partID: string, url: string, role: string, position: number) {
  const locator = `attachment:${partID}/${role}/${position}`
  if (ATTACHMENT_WRITE_URL_PATTERN.test(url) && attachmentLocatorPattern.test(locator)) return locator
}

/** The same string is charged to compaction and sent during provider replay. */
export function attachmentIndexText(
  part: Message.Part | Pick<Message.FilePart, "type" | "presentation" | "mime" | "filename" | "url">,
  position?: number,
): string | undefined {
  if (part.type !== "file" || part.presentation !== "attachment-index" || !attachmentNameFromUrl(part.url)) return
  const number = position === undefined ? "" : ` ${position}`
  if (part.mime === DIRECTORY_REFERENCE_MIME) return `[Attached folder index${number}: ${part.filename ?? "folder"} — ${part.url}]`
  const locator = position !== undefined && "id" in part && attachmentLocator(part.id, part.url, "file", 0)
  const source = locator ? `read/write: ${locator} — link: ${part.url}` : part.url
  return `[Attached file index${number}: ${part.filename ?? "file"} — ${part.mime} — ${source}]`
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
