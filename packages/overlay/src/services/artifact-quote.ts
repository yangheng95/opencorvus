import type { ArtifactSpaceItem } from "./artifact-space"
import { formatFileContextForChat } from "./right-dock-chat-bridge"
import { markdownBacktickFence } from "../utils/markdown-fence"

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

type WorkbookSheets = readonly { filename: string; text: string }[]
export type WorkbookQuoteReader = () => Promise<WorkbookSheets>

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
  workbook?: { label: string; sheets: WorkbookSheets }
  localCodeDraft?: {
    source: string
    language?: string
    modifiedLabel: string
  }
}): string {
  const { item, localCodeDraft, workbook } = input
  if (item.locator.kind === "interactive") {
    const base = `${formatFileContextForChat({ path: item.title })} [${item.locator.artifactID}]`
    if (workbook) {
      const sheets = workbook.sheets.map(({ filename, text }) =>
        formatFileContextForChat({ path: filename, selectedText: text }),
      )
      return [`${base} (${workbook.label})`, ...sheets].join("\n\n")
    }
    if (!localCodeDraft) return base
    const fence = markdownBacktickFence(localCodeDraft.source, 3)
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
