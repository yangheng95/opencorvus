import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { AttachmentStore } from "@/storage/attachment-store"
import { decodeRawBase64Payload } from "@/session/text-mime"
import { decodeMcpResourceBlob } from "./resource-content"
import { Identifier } from "@/id/id"
import type { Message } from "@/session/message"
import { safeStringify } from "@/util/log-safety"
import { MCP_TOOL_RESULT_METADATA_FIELD } from "@opencorvus-ai/transport-protocol"

export interface MaterializedMcpToolResult {
  text: string
  attachments: AttachmentStore.Reference[]
  metadata: Record<string, unknown>
}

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
  const textParts: string[] = []
  const attachments: AttachmentStore.Reference[] = []

  for (const contentItem of input.result.content ?? []) {
    if (contentItem.type === "text") {
      textParts.push(contentItem.text)
      continue
    }
    if (contentItem.type === "resource_link") {
      const { uri, name, title, description, mimeType, size } = contentItem
      textParts.push(safeStringify({ type: "resource_link", uri, name, title, description, mimeType, size }))
      continue
    }
    if (contentItem.type === "image" || contentItem.type === "audio") {
      if (!contentItem.mimeType) throw new Error(`MCP ${contentItem.type} content missing mimeType`)
      attachments.push(
        await AttachmentStore.write(
          input.projectID,
          decodeRawBase64Payload(contentItem.data, `MCP tool ${contentItem.type} content`),
          contentItem.mimeType,
          contentItem.type === "image" ? input.imageFilename : undefined,
        ),
      )
      continue
    }
    if (contentItem.type === "resource") {
      const { resource } = contentItem
      let materialized = false
      if ("text" in resource && typeof resource.text === "string") {
        textParts.push(resource.text)
        materialized = true
      }
      if ("blob" in resource && typeof resource.blob === "string") {
        const mime = resource.mimeType ?? "application/octet-stream"
        const bytes = decodeMcpResourceBlob(resource.blob, `MCP tool resource blob ${resource.uri}`)
        attachments.push(
          await AttachmentStore.write(
            input.projectID,
            bytes,
            mime,
            resource.uri,
          ),
        )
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
    textParts.push(safeStringify(input.result.structuredContent))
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
