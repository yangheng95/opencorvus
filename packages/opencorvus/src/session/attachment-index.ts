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

/** Keep the newest complete rows in execution order, without renumbering
 * occurrences or cutting through either endpoint of a replacement. */
function recentFiles(
  messageID: string,
  total: number,
  maxBytes: number,
  at: (index: number) => Record<string, unknown> | undefined,
) {
  const files: Record<string, unknown>[] = []
  const receipt = () => ({ messageID, total, omittedEarlier: total - files.length, files })
  let remaining = maxBytes - Buffer.byteLength(JSON.stringify(receipt()))
  for (let i = total - 1; i >= 0; i--) {
    const item = at(i)
    if (!item) break
    remaining -= Buffer.byteLength(JSON.stringify(item)) + (files.length ? 1 : 0)
    if (remaining < 0) break
    files.push(item)
  }
  files.reverse()
  return receipt()
}

export function recordedFileChanges(
  part: Pick<Message.ToolPart, "id" | "messageID" | "tool">,
  state: Message.ToolStateCompleted | Message.ToolStateError,
  changes: readonly ConversationToolFileChange[],
  maxBytes: number,
) {
  return recentFiles(part.messageID, changes.length, maxBytes, i => {
    const { fileIndex, filePath, movePath, status, isText } = changes[i]!
    const item: Record<string, unknown> = { fileIndex, filePath, movePath, status }
    if (isText === false) {
      const write = part.tool === "write" ? state.metadata : state.metadata?.files?.[fileIndex]
      const before = recordedAttachmentEndpoint(write?.previousSource)
      const after = recordedAttachmentEndpoint(write?.source)
      if (before) item.before = attachmentLocator(part.id, before.url, "before", fileIndex)
      if (after) item.after = attachmentLocator(part.id, after.url, "after", fileIndex)
    }
    return item
  })
}

/** The fixed attachments list already supplies delivered media. An original
 * saved without media, or alongside a crop, needs its own read locator. */
export function recordedReadSnapshots(
  part: Pick<Message.ToolPart, "id" | "messageID">,
  state: Message.ToolStateCompleted,
  maxBytes: number,
) {
  const snapshots = state.metadata.snapshots
  return recentFiles(part.messageID, snapshots.length, maxBytes, i => {
    const snapshot = snapshots[i]
    const source = recordedAttachmentEndpoint(snapshot?.source)
    if (!source || !Number.isSafeInteger(snapshot.index) || snapshot.index < 0) return
    const { index, filePath, attachmentIndex, imageRegion, tool, profile } = snapshot
    const detail = recordedAttachmentEndpoint(imageRegion?.detail)
    const delivered = Number.isSafeInteger(attachmentIndex) && attachmentIndex >= 0 &&
      state.attachments?.[attachmentIndex]?.url === (detail ?? source).url
    const item: Record<string, unknown> = { fileIndex: index, filePath, profile }
    if (tool === "vision_inspect") item.tool = tool
    if (delivered) item.attachmentIndex = attachmentIndex
    if (detail || !delivered) item.original = attachmentLocator(part.id, source.url, "original", index)
    if (detail && delivered) {
      const { detail: _detail, ...box } = imageRegion
      item.imageRegion = box
    }
    return item
  })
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
