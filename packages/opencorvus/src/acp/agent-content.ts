import { type ToolCallContent, type ToolKind } from "@agentclientprotocol/sdk"
import { mediaInputModality } from "@opencorvus-ai/util/mime"
import { isAbsolute, posix } from "node:path"
import { toolTextEvidence } from "@opencorvus-ai/transport-protocol"
import { pathToFileURL } from "node:url"
import { Message } from "@/session"
import { Instance } from "@/project/instance"
import type { OpenCorvusClient, ToolPart } from "@opencorvus-ai/sdk"
import { AttachmentStore } from "@/storage/attachment-store"
import { decodeDataUrlBase64 } from "@/session/text-mime"


export function committedEditDiffs(part: ToolPart): ToolCallContent[] {
  if (part.state.status !== "completed" && part.state.status !== "error") return []
  const metadata = part.state.metadata
  if (!metadata) return []
  const changes = Message.observedFileChanges(part) ?? []
  const rows = part.tool === "edit" || part.tool === "write" ? [metadata.filediff] : metadata.files
  if (!Array.isArray(rows)) return []
  const result: ToolCallContent[] = []
  for (const change of changes) {
    const path = change.movePath ?? change.filePath
    const row = rows[change.fileIndex]
    if (!isAbsolute(path) || !row || typeof row !== "object") continue
    const evidence = toolTextEvidence(row)
    if (evidence?.kind !== "text") continue
    result.push({
      type: "diff",
      path,
      oldText: change.status === "added" ? null : evidence.before,
      newText: evidence.after,
    })
  }
  return result
}

export function attachmentSourceUri(sdk: OpenCorvusClient, url: string): string {
  return AttachmentStore.nameFromUrl(url) ? sdk.resourceUrl(url) : url
}

export async function toolImageAttachmentContent(
  sdk: OpenCorvusClient,
  directory: string,
  attachments: Message.FilePart[] | undefined,
): Promise<ToolCallContent[]> {
  if (!attachments?.length) return []
  const content: ToolCallContent[] = []
  for (const attachment of attachments) {
    if (mediaInputModality(attachment.mime) !== "image") continue
    const label = `ACP tool image attachment ${attachment.filename ?? attachment.url}`
    let payload: string
    if (attachment.url.startsWith("data:")) {
      payload = decodeDataUrlBase64(attachment.url, label)
    } else {
      const { bytes } = await Instance.provide({
        directory,
        fn: () => AttachmentStore.readVerifiedReference({
          projectID: Instance.project.id,
          url: attachment.url,
          mime: attachment.mime,
        }),
      })
      if (bytes.length === 0) throw new Error(`${label} is empty`)
      payload = bytes.toString("base64")
    }
    content.push({
      type: "content",
      content: {
        type: "image",
        mimeType: attachment.mime,
        data: payload,
        uri: attachmentSourceUri(sdk, attachment.url),
      },
    })
  }
  return content
}

export function toToolKind(toolName: string): ToolKind {
  const tool = toolName.toLocaleLowerCase()
  switch (tool) {
    case "bash":
    case "run_script":
      return "execute"
    case "webfetch":
      return "fetch"

    case "edit":
    case "apply_patch":
    case "write":
      return "edit"

    case "search_code":
    case "external_code_search":
    case "websearch":
    case "glob":
    case "context7_resolve_library_id":
    case "context7_get_library_docs":
      return "search"

    case "list":
    case "read":
      return "read"

    default:
      return "other"
  }
}

export function toLocations(toolName: string, rawInput: unknown): { path: string }[] {
  // P0 (commit f4b08c75b) relaxed ToolStatePending/Running/Error.input to
  // `z.unknown()` — narrow to an object surface before keyed access; treat
  // any non-string field as absent.
  const input: Record<string, unknown> =
    rawInput && typeof rawInput === "object" && !Array.isArray(rawInput) ? (rawInput as Record<string, unknown>) : {}
  const tool = toolName.toLocaleLowerCase()
  const filePath = typeof input["filePath"] === "string" ? input["filePath"] : ""
  const dirPath = typeof input["path"] === "string" ? input["path"] : ""
  switch (tool) {
    case "read": {
      if (filePath) return [{ path: filePath }]
      if (Array.isArray(input["files"])) {
        return input["files"].flatMap((item) => {
          if (typeof item === "string" && item.trim()) return [{ path: item }]
          if (item && typeof item === "object" && !Array.isArray(item)) {
            const entryPath = (item as Record<string, unknown>)["filePath"]
            if (typeof entryPath === "string" && entryPath.trim()) return [{ path: entryPath }]
          }
          return []
        })
      }
      return []
    }
    case "edit":
    case "write":
      return filePath ? [{ path: filePath }] : []
    case "glob":
    case "search_code":
      return dirPath ? [{ path: dirPath }] : []
    case "bash":
      return []
    case "list":
      return dirPath ? [{ path: dirPath }] : []
    default:
      return []
  }
}

export function parseUri(
  uri: string,
): { type: "file"; url: string; filename: string; mime: string } | { type: "text"; text: string } {
  try {
    let fileUri = uri
    if (uri.startsWith("zed://")) {
      const editorPath = new URL(uri).searchParams.get("path")
      if (editorPath) fileUri = pathToFileURL(editorPath).href
    }
    if (fileUri.startsWith("file://")) {
      const pathname = new URL(fileUri).pathname
      return {
        type: "file",
        url: fileUri,
        filename: decodeURIComponent(posix.basename(pathname)),
        mime: "text/plain",
      }
    }
  } catch {
    // A URI that cannot be interpreted as a file remains literal text.
  }
  return { type: "text", text: uri }
}

export function isHttpUri(uri: string): boolean {
  try {
    const protocol = new URL(uri).protocol
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}
