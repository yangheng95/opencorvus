import {
  ATTACHMENT_WRITE_URL_PATTERN,
  attachmentNameFromUrl,
  DIRECTORY_REFERENCE_MIME,
  recordedAttachmentEndpoint,
  type ConversationToolFileChange,
} from "@opencorvus-ai/transport-protocol"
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

/** Keep the newest complete rows in execution order, including both versions
 * of a replacement. An omitted prefix never renumbers the underlying writes. */
export function recordedFileChanges(
  part: Pick<Message.ToolPart, "id" | "messageID" | "tool">,
  state: Message.ToolStateCompleted | Message.ToolStateError,
  changes: readonly ConversationToolFileChange[],
  maxBytes: number,
) {
  const total = changes.length
  const files: Record<string, unknown>[] = []
  const receipt = () => ({ messageID: part.messageID, total, omittedEarlier: total - files.length, files })
  let remaining = maxBytes - Buffer.byteLength(JSON.stringify(receipt()))
  for (let i = total - 1; i >= 0; i--) {
    const { fileIndex, filePath, movePath, status, isText } = changes[i]!
    const item: Record<string, unknown> = { fileIndex, filePath, movePath, status }
    if (isText === false) {
      const write = part.tool === "write" ? state.metadata : state.metadata?.files?.[fileIndex]
      const before = recordedAttachmentEndpoint(write?.previousSource)
      const after = recordedAttachmentEndpoint(write?.source)
      if (before) item.before = attachmentLocator(part.id, before.url, "before", fileIndex)
      if (after) item.after = attachmentLocator(part.id, after.url, "after", fileIndex)
    }
    remaining -= Buffer.byteLength(JSON.stringify(item)) + (files.length ? 1 : 0)
    if (remaining < 0) break
    files.push(item)
  }
  files.reverse()
  return receipt()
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
