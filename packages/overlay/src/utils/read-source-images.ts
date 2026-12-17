import type { ToolPart } from "@opencorvus-ai/sdk"
import { decodeReadOutput } from "@opencorvus-ai/transport-protocol"
import { isStoredAttachmentUrl } from "./attachment-resource"
import type { ConversationSourcePart } from "./conversation-source"
import { IMAGE_EXTENSIONS, normalizedExtension } from "./file-extension"
import { isAbsoluteServerPath, isWindowsPath, normalizeServerPath, projectFileLocation } from "./server-path"

export function isProjectImageRead(source: ConversationSourcePart) {
  return source.type === "source-file" && source.provider === "opencorvus-read" && !source.origin &&
    source.snippet === undefined && !!source.sessionID && !!source.messageID && !!source.toolPartID &&
    IMAGE_EXTENSIONS.has(normalizedExtension(source.path))
}

type RecordedImage = { path: string; url: string; filename: string }

/** Use the saved original, even when a read delivered just a region. A read
 * position and an attachment position need not match in a mixed batch. */
export function readSourceImages(source: ConversationSourcePart, part: ToolPart, directory: string) {
  if (!isProjectImageRead(source) || !source.path || part.id !== source.toolPartID ||
      part.sessionID !== source.sessionID || part.messageID !== source.messageID ||
      part.state.status !== "completed" || (part.tool !== "read" && part.tool !== "run_script")) return
  const { metadata, output } = part.state
  const windows = isWindowsPath(directory)
  const selectedPath = normalizeServerPath(source.path, windows)
  const items: RecordedImage[] = []
  let index = -1
  function append(path: unknown, snapshot: unknown) {
    if (typeof path !== "string" || !path || isStoredAttachmentUrl(path) || !snapshot || typeof snapshot !== "object" ||
        !("url" in snapshot) || typeof snapshot.url !== "string" || !isStoredAttachmentUrl(snapshot.url) ||
        !("mime" in snapshot) || typeof snapshot.mime !== "string" || !snapshot.mime.startsWith("image/")) return
    const full = isAbsoluteServerPath(path) ? normalizeServerPath(path, windows) : projectFileLocation({ directory, path })
    if (full === selectedPath && index < 0) index = items.length
    items.push({ path: full, url: snapshot.url, filename: full.split("/").at(-1)! })
  }
  if (part.tool === "read" && !Array.isArray(metadata.snapshots)) {
    // A single binary read has one file source and no batch sections.
    append(source.path, metadata.source)
  } else if (Array.isArray(metadata.snapshots)) {
    const receipt = part.tool === "read" ? decodeReadOutput(output, metadata) : undefined
    for (const snapshot of metadata.snapshots) {
      if (!Number.isSafeInteger(snapshot?.index) || snapshot.index < 0) continue
      if (part.tool === "run_script") {
        if (typeof snapshot.filePath === "string" && !snapshot.filePath.startsWith("attachment:")) {
          append(snapshot.filePath, snapshot.source)
        }
      } else {
        const section = receipt?.sections[snapshot.index]
        if (section?.kind === "binary" && isAbsoluteServerPath(section.path)) append(section.path, snapshot.source)
      }
    }
  }
  if (index >= 0) return { index, items }
}
