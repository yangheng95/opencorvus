import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { AttachmentStore } from "@/storage/attachment-store"
import { decodeRawBase64Payload } from "@/session/text-mime"
import { decodeMcpResourceBlob } from "./resource-content"
import { materializeToolResultData, type ToolResultFile } from "@/tool/result-attachment-materialization"
import { safeStringify } from "@/util/log-safety"
import { MCP_TOOL_RESULT_METADATA_FIELD, sanitizeAttachmentDownloadFilename } from "@opencorvus-ai/transport-protocol"

export interface MaterializedMcpToolResult {
  text: string
  attachments: ToolResultFile[]
  metadata: Record<string, unknown>
}

export async function materializeMcpToolResult(input: {
  projectID: string
  signal?: AbortSignal
  result: CallToolResult & { metadata?: unknown }
}): Promise<MaterializedMcpToolResult> {
  type PendingBlobWrite = {
    bytes: Buffer
    mime: string
    filename?: string
    source?: string
  }
  const rawTextParts: string[] = []
  const pendingWrites: PendingBlobWrite[] = []

  // Validate all content items synchronously first so malformed items reject
  // cleanly without leaving partial writes, then commit each admitted write before admitting the next.
  input.signal?.throwIfAborted()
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
        pendingWrites.push({
          bytes,
          mime,
          filename: sanitizeAttachmentDownloadFilename(resource.uri),
          source: resource.uri,
        })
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

  const attachments: AttachmentStore.Reference[] = []
  for (const item of pendingWrites) {
    input.signal?.throwIfAborted()
    const written = await AttachmentStore.write(input.projectID, item.bytes, item.mime, item.filename, input.signal)
    attachments.push(item.source ? { ...written, source: item.source } : written)
  }
  input.signal?.throwIfAborted()

  const metadata =
    input.result.metadata && typeof input.result.metadata === "object" && !Array.isArray(input.result.metadata)
      ? (input.result.metadata as Record<string, unknown>)
      : {}

  const { result, indexes } = await materializeToolResultData({
    projectID: input.projectID,
    signal: input.signal,
    value: {
      text: rawTextParts.join("\n\n"),
      attachments,
      metadata: {
        ...metadata,
        [MCP_TOOL_RESULT_METADATA_FIELD]: { is_error: input.result.isError === true },
      },
    },
  })
  input.signal?.throwIfAborted()
  return { ...result, attachments: [...result.attachments, ...indexes] }
}
