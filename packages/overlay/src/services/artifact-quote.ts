import type { ArtifactSpaceItem } from "./artifact-space"
import { formatFileContextForChat } from "./right-dock-chat-bridge"

/**
 * Single authoritative reader state key shared between InteractiveArtifactPart
 * (including Right Dock and Artifact Space) and Artifact Space chat quoting.
 */
export function interactiveArtifactReaderStateKey(input: {
  authorityRevision: number
  directory: string
  sessionID: string
  artifactID: string
}): string {
  return JSON.stringify([
    "artifact-reader",
    "interactive",
    input.authorityRevision,
    input.directory.trim(),
    input.sessionID,
    input.artifactID,
  ])
}

function markdownCodeFence(source: string): string {
  let longest = 0
  const matches = source.match(/`+/g)
  if (matches) {
    for (const run of matches) {
      if (run.length > longest) longest = run.length
    }
  }
  return "`".repeat(Math.max(3, longest + 1))
}

export function resolveArtifactSpaceDisplayedBytes(input: {
  publishedBytes: number | null
  localDraftSource?: string
}): number | null {
  if (input.localDraftSource !== undefined) {
    return new TextEncoder().encode(input.localDraftSource).byteLength
  }
  return input.publishedBytes
}

export function formatArtifactSpaceQuoteForChat(input: {
  item: Pick<ArtifactSpaceItem, "title" | "locator" | "sourceDownload">
  localCodeDraft?: {
    source: string
    language?: string
    modifiedLabel: string
  }
}): string {
  const { item, localCodeDraft } = input
  if (item.locator.kind === "interactive") {
    const base = `${formatFileContextForChat({ path: item.title })} [${item.locator.artifactID}]`
    if (!localCodeDraft) return base
    const fence = markdownCodeFence(localCodeDraft.source)
    const lang = localCodeDraft.language?.trim() ?? ""
    const label = localCodeDraft.modifiedLabel.trim()
    const heading = label ? `${base} (${label})` : base
    return `${heading}\n${fence}${lang}\n${localCodeDraft.source}\n${fence}`
  }
  const path =
    item.locator.kind === "task_resource"
      ? item.locator.path
      : item.sourceDownload?.kind === "attachment" && item.sourceDownload.filename
        ? item.sourceDownload.filename
        : item.title
  return item.title && item.title !== path
    ? `${formatFileContextForChat({ path })} (${item.title})`
    : formatFileContextForChat({ path })
}
