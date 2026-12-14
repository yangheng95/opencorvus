import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { AttachmentStore } from "@/storage/attachment-store"
import { decodeDataUrlBase64Bytes, decodeRawBase64Payload } from "@/session/text-mime"
import { decodeMcpResourceBlob } from "./resource-content"
import { Identifier } from "@/id/id"
import type { Message } from "@/session/message"
import { safeStringify } from "@/util/log-safety"
import { findNextInlineBase64DataUrl } from "@/util/inline-base64"
import { MCP_TOOL_RESULT_METADATA_FIELD } from "@opencorvus-ai/transport-protocol"

export interface MaterializedMcpToolResult {
  text: string
  attachments: AttachmentStore.Reference[]
  metadata: Record<string, unknown>
}

const MIN_INLINE_MCP_TEXT_BASE64_CHARS = 64

export function materializedMcpAttachmentsToFileParts(input: {
  attachments: readonly AttachmentStore.Reference[]
  sessionID: string
  messageID: string
}): Message.FilePart[] {
  return input.attachments.map((attachment) => ({
    id: Identifier.ascending("part"),
    sessionID: input.sessionID,
    messageID: input.messageID,
    type: "file",
    mime: attachment.mime,
    url: attachment.url,
    ...(attachment.filename ? { filename: attachment.filename } : {}),
  }))
}

async function materializeInlineDataUrlsInText(
  projectID: string,
  text: string,
  seenByDataUrl: Map<string, AttachmentStore.Reference>,
  attachments: AttachmentStore.Reference[],
): Promise<string> {
  const first = findNextInlineBase64DataUrl(text, 0)
  if (!first) return text
  const chunks: string[] = []
  let cursor = 0
  let span: ReturnType<typeof findNextInlineBase64DataUrl> = first
  let changed = false
  while (span) {
    const payloadLength = span.end - (span.start + span.header.length)
    let replacement: string | undefined
    if (span.mime && payloadLength >= MIN_INLINE_MCP_TEXT_BASE64_CHARS) {
      const dataUrl = text.slice(span.start, span.end)
      let ref = seenByDataUrl.get(dataUrl)
      if (!ref) {
        try {
          const bytes = decodeDataUrlBase64Bytes(dataUrl, "materializeMcpToolResult inline text data URL")
          ref = await AttachmentStore.write(projectID, bytes, span.mime)
          seenByDataUrl.set(dataUrl, ref)
          attachments.push(ref)
        } catch {
          ref = undefined
        }
      }
      if (ref) replacement = ref.url
    }
    if (replacement !== undefined) {
      if (span.start > cursor) chunks.push(text.slice(cursor, span.start))
      chunks.push(replacement)
      cursor = span.end
      changed = true
    }
    span = findNextInlineBase64DataUrl(text, span.end)
  }
  if (!changed) return text
  if (cursor < text.length) chunks.push(text.slice(cursor))
  return chunks.join("")
}

export async function materializeMcpToolResult(input: {
  projectID: string
  result: CallToolResult & { metadata?: unknown }
  imageFilename?: string
  /** Canonical request Part of this real invocation, exposed with screenshot evidence. */
  sourceToolPartID?: string
  /**
   * The MCP server this result came from, preserved for provenance and audit metadata.
   */
  serverName?: string
}): Promise<MaterializedMcpToolResult> {
  type PendingBlobWrite = {
    bytes: Buffer
    mime: string
    filename?: string
  }
  const rawTextParts: string[] = []
  const pendingWrites: PendingBlobWrite[] = []

  // Validate all content items synchronously first so malformed items reject
  // cleanly without leaving partial writes, then persist blobs concurrently.
  for (const contentItem of input.result.content ?? []) {
    if (contentItem.type === "text") {
      rawTextParts.push(contentItem.text)
      continue
    }
    if (contentItem.type === "resource_link") {
      const { uri, name, title, description, mimeType, size } = contentItem
      rawTextParts.push(safeStringify({ type: "resource_link", uri, name, title, description, mimeType, size }))
      continue
    }
    if (contentItem.type === "image" || contentItem.type === "audio") {
      if (!contentItem.mimeType) throw new Error(`MCP ${contentItem.type} content missing mimeType`)
      pendingWrites.push({
        bytes: decodeRawBase64Payload(contentItem.data, `MCP tool ${contentItem.type} content`),
        mime: contentItem.mimeType,
        filename: contentItem.type === "image" ? input.imageFilename : undefined,
      })
      continue
    }
    if (contentItem.type === "resource") {
      const { resource } = contentItem
      let materialized = false
      if ("text" in resource && typeof resource.text === "string") {
        rawTextParts.push(resource.text)
        materialized = true
      }
      if ("blob" in resource && typeof resource.blob === "string") {
        const mime = resource.mimeType ?? "application/octet-stream"
        const bytes = decodeMcpResourceBlob(resource.blob, `MCP tool resource blob ${resource.uri}`)
        pendingWrites.push({ bytes, mime, filename: resource.uri })
        materialized = true
      }
      if (!materialized) throw new Error(`MCP tool resource ${resource.uri} did not return usable text or blob content`)
      continue
    }
    throw new Error(`Unsupported MCP content item type: ${(contentItem as { type?: string }).type ?? "(missing)"}`)
  }

  // Generic structured output is independent of content, including any text
  // copy supplied by the server. Preserve both without guessing from text.
  if (input.result.structuredContent !== undefined) {
    rawTextParts.push(safeStringify(input.result.structuredContent))
  }

  const attachments: AttachmentStore.Reference[] =
    pendingWrites.length > 0
      ? await Promise.all(
          pendingWrites.map((item) => AttachmentStore.write(input.projectID, item.bytes, item.mime, item.filename)),
        )
      : []

  const inlineSeen = new Map<string, AttachmentStore.Reference>()
  const textParts: string[] = []
  for (const rawText of rawTextParts) {
    textParts.push(await materializeInlineDataUrlsInText(input.projectID, rawText, inlineSeen, attachments))
  }

  const metadata =
    input.result.metadata && typeof input.result.metadata === "object" && !Array.isArray(input.result.metadata)
      ? (input.result.metadata as Record<string, unknown>)
      : {}

  return {
    text: textParts.join("\n\n"),
    attachments,
    metadata: {
      ...metadata,
      [MCP_TOOL_RESULT_METADATA_FIELD]: { is_error: input.result.isError === true },
    },
  }
}
