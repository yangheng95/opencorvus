import type { ArtifactSpaceItem } from "./artifact-space"
import { artifactExports, artifactOriginalDocument } from "./artifact-export"
import type { InteractiveArtifact, InteractiveArtifactPayload } from "./interactive-artifact"
import { formatFileContextForChat, type RightDockChatContext } from "./right-dock-chat-bridge"
import { markdownBacktickFence } from "../utils/markdown-fence"
import { t } from "../utils/i18n"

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

export function formatPublishedArtifactQuote(artifact: InteractiveArtifact): RightDockChatContext {
  const { id, payload, downloads } = artifact
  if (payload.renderer === "file-preview@1" || payload.renderer === "presentation@1") {
    const original = artifactOriginalDocument(downloads)
    if (original) return originalContext(original)
  }
  return publishedContext(`${formatFileContextForChat({ path: payload.title })} [${id}]`, payload)
}

function originalContext(original: { url: string; filename?: string }): RightDockChatContext {
  if (!original.filename) throw new Error(t("artifact.load_failed"))
  return { url: original.url, filename: original.filename }
}

export function formatArtifactSpaceQuoteForChat(input: {
  item: Pick<ArtifactSpaceItem, "title" | "sourceKind" | "sourceDownload"> & {
    locator: Exclude<ArtifactSpaceItem["locator"], { kind: "task_resource" }>
  }
  published?: InteractiveArtifactPayload
  workbook?: { label: string; sheets: WorkbookSheets }
  localCodeDraft?: {
    source: string
    language?: string
    modifiedLabel: string
  }
}): RightDockChatContext {
  const { item, localCodeDraft, workbook } = input
  // The Office renderer can own a PDF preview. Editing uses the delivery's
  // original attachment, including its filename and project-scoped address.
  if (item.sourceKind === "work_office") {
    const original = item.sourceDownload
    if (original?.kind !== "attachment") throw new Error(t("artifact.load_failed"))
    return originalContext(original)
  }
  if (item.locator.kind === "session_file") {
    const { url, filename } = item.locator
    return { url, filename }
  }
  const base = `${formatFileContextForChat({ path: item.title })} [${item.locator.artifactID}]`
  if (workbook) {
    const sheets = workbook.sheets.map(({ filename, text }) =>
      formatFileContextForChat({ path: filename, selectedText: text }),
    )
    return [`${base} (${workbook.label})`, ...sheets].join("\n\n")
  }
  if (localCodeDraft) {
    const fence = markdownBacktickFence(localCodeDraft.source, 3)
    const lang = localCodeDraft.language?.trim() ?? ""
    const label = localCodeDraft.modifiedLabel.trim()
    const heading = label ? `${base} (${label})` : base
    return `${heading}\n${fence}${lang}\n${localCodeDraft.source}\n${fence}`
  }
  const { published } = input
  if (!published || published.renderer !== item.locator.renderer) throw new Error(t("artifact.load_failed"))
  return publishedContext(base, published)
}

function publishedContext(base: string, published: InteractiveArtifactPayload): RightDockChatContext {
  // Quote the renderer's content, not a separate download supplied alongside it.
  const files = artifactExports(published)
  const primary = files[0]
  if (primary && "url" in primary) return { url: primary.url, filename: primary.filename }
  const quotes = files.flatMap(file => "text" in file
    ? [formatFileContextForChat({ path: file.filename, selectedText: file.text })]
    : [])
  return [base, ...quotes].join("\n\n")
}
