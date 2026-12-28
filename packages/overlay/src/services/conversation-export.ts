import type { ExportSessionResponse } from "@opencorvus-ai/sdk"
import { joinServerBaseUrl, ToolFailureCause, renderToolFailureCause, toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import stripAnsi from "strip-ansi"
import { parse, postprocess, preprocess } from "micromark"
import { Lexer } from "marked"
import { decodeHTMLStrict } from "entities"
import { artifactLabelFilename, markdownResourceReference } from "./artifact-export"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import { attachmentDownloadUrl, parseAttachmentResourceUrl } from "@opencorvus-ai/transport-protocol"
import { assistantMessageFailure, assistantStructuredResponseText } from "../utils/message-part"
import { ConversationExportError, readConversationSnapshot } from "./conversation-snapshot"
import { markdownBacktickFence } from "../utils/markdown-fence"
export { ConversationExportError } from "./conversation-snapshot"

export type ConversationExportArtifactRecord = {
  readonly id: string
  readonly sessionID: string
  readonly messageID: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly timeCreated?: number
  readonly timeUpdated?: number
  readonly mcpToolCallID?: string
}

export type ConversationExportInput = Pick<ExportSessionResponse, "session"> & {
  messages: ReadonlyArray<{
    info: Pick<ExportSessionResponse["messages"][number]["info"], "id" | "sessionID" | "time" | "author"> & {
      role: string
    }
    parts: readonly unknown[]
  }>
  artifacts?: readonly ConversationExportArtifactRecord[]
}

export type ConversationExportFormat = "markdown" | "json"
type ConversationAttachmentDestination =
  | { kind: "server"; url: string }
  | { kind: "bundle"; paths: ReadonlyMap<string, string> }
export type ConversationExportOptions = {
  sessionID: string
  attachmentDestination: ConversationAttachmentDestination
  format: ConversationExportFormat
  locale: string
  timeZone?: string
  labels: ConversationExportLabels
}
export type ConversationExportLabels = {
  sessionID: string
  messageID: string
  created: string
  updated: string
  lastSettledAt: string
  sessionData: string
  messageData: string
  structuredResponse: string
  empty: string
  stopped: string
  failed: string
  toolFailure: string
  toolSkipped: string
}

// Leave space for the download directory, browser metadata, and duplicate names.
export const CONVERSATION_FILENAME_BYTE_LIMIT = 200
const UTF8_ENCODER = new TextEncoder()

function htmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function heading(value: string): string {
  return htmlText(value).replace(/[\\`*_{}\[\]()#+.!|~-]/g, "\\$&").replace(/\r?\n/g, " ")
}

function code(value: string): string {
  const fence = markdownBacktickFence(value, 1)
  return `${fence} ${value} ${fence}`
}

function originalData(label: string, value: unknown): string {
  const json = JSON.stringify(value, null, 2)
  const fence = markdownBacktickFence(json, 3)
  return `<details>\n<summary>${htmlText(label)}</summary>\n\n${fence}json\n${json}\n${fence}\n\n</details>`
}

function storedAttachmentDestinations(text: string) {
  const destinations: Array<{ from: number; to: number; url: string }> = []
  const events = postprocess(parse().document().write(preprocess()(text, undefined, true)))
  for (const [phase, token] of events) {
    if (phase !== "enter" || (token.type !== "resourceDestination" && token.type !== "definitionDestination")) continue
    const from = token.start.offset, to = token.end.offset
    const destination = text.slice(from, to)
    const link = Lexer.lexInline(`[resource](${destination})`)[0]
    if (link?.type !== "link") continue
    const href = decodeHTMLStrict(link.href)
    if (!parseAttachmentResourceUrl(href)) continue
    destinations.push({ from, to, url: href })
  }
  return destinations
}

function fileMarkdown(part: Record<string, unknown>): string | undefined {
  if (isStoredAttachmentUrl(part.url as string)) {
    const filename = typeof part.filename === "string" && part.filename.trim() ? part.filename : undefined
    const url = filename === undefined ? part.url as string : attachmentDownloadUrl({ url: part.url as string, filename })
    const reference = markdownResourceReference((part.filename ?? part.url) as string, url)
    return (part.mime as string).split(";")[0]!.trim().toLowerCase().startsWith("image/") ? `!${reference}` : reference
  }
  return undefined
}

function messageMarkdown(part: Record<string, unknown>): string | undefined {
  if (part.type === "text") return part.text as string
  if (part.type === "file") return fileMarkdown(part)
  if (part.type === "tool" && part.state && typeof part.state === "object" && !Array.isArray(part.state)) {
    const state = part.state as Record<string, unknown>
    if (state.status === "completed" && Array.isArray(state.attachments)) {
      return state.attachments.flatMap((attachment) => fileMarkdown(attachment) ?? []).join("\n\n")
    }
  }
  return undefined
}

function toolFailureMarkdown(part: Record<string, unknown>, labels: ConversationExportLabels): string | undefined {
  if (part.type !== "tool" || typeof part.tool !== "string" || !part.state || typeof part.state !== "object" || Array.isArray(part.state)) return undefined
  const state = part.state as Record<string, unknown>
  if (state.status !== "error") return undefined
  const failure = ToolFailureCause.safeParse(state.failure)
  if (!failure.success) return undefined
  const status = toolExecutionStatus({ status: "error", failure: failure.data })
  const label = status === "cancelled" ? labels.stopped : status === "skipped" ? labels.toolSkipped : labels.toolFailure
  const diagnostic = stripAnsi(renderToolFailureCause(failure.data))
  const fence = markdownBacktickFence(diagnostic, 3)
  return `### ${heading(label)}: ${code(part.tool)}\n\n${fence}text\n${diagnostic}\n${fence}`
}

function interactiveArtifactMarkdown(
  part: Record<string, unknown>,
  artifactsByID: ReadonlyMap<string, ConversationExportArtifactRecord>,
): string | undefined {
  if (part.type !== "interactive-artifact" || typeof part.artifactID !== "string") return undefined
  const record = artifactsByID.get(part.artifactID)
  if (!record) return undefined
  const rawTitle = record.payload.title
  const title = typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : record.id
  const rawRenderer = record.payload.renderer
  const renderer = typeof rawRenderer === "string" && rawRenderer.trim() ? rawRenderer.trim() : "artifact"
  return `### ${heading(title)} (${code(renderer)})\n\n${originalData(title, record.payload)}`
}

export function conversationAttachmentUrls(exported: ConversationExportInput, sessionID: string): string[] {
  const { messages } = readConversationSnapshot(exported, sessionID)
  return [...new Set(messages.flatMap((message) => message.parts.flatMap((part) => {
    const text = messageMarkdown(part)
    return text === undefined ? [] : storedAttachmentDestinations(text).map((entry) => entry.url)
  })))]
}

/** Resolve actual Markdown destinations without rewriting prose or code examples. */
function exportedMessageText(text: string, destination: ConversationAttachmentDestination): string {
  const edits = storedAttachmentDestinations(text).map((entry) => {
    const url = destination.kind === "server" ? joinServerBaseUrl(destination.url, entry.url).href : destination.paths.get(entry.url)
    if (url === undefined) throw new ConversationExportError("INVALID_CONVERSATION_EXPORT", "attachmentDestination.paths")
    return { ...entry, text: `<${url}>` }
  })
  let end = text.length
  const pieces: string[] = []
  for (const edit of edits.reverse()) {
    pieces.push(text.slice(edit.to, end), edit.text)
    end = edit.from
  }
  pieces.push(text.slice(0, end))
  return pieces.reverse().join("")
}

/** Both downloads are projections of the same complete server snapshot. */
export function conversationExport(exported: ConversationExportInput, options: ConversationExportOptions): { filename: string; mime: string; text: string } {
  if (options.format !== "json" && options.format !== "markdown") throw new ConversationExportError("INVALID_CONVERSATION_EXPORT", "format")
  const { session, sessionID, title, created, updated, lastSettledAt, messages } = readConversationSnapshot(exported, options.sessionID)
  const filenameTitle = title || sessionID
  const identitySuffix = ` - ${sessionID}`
  const suffixBytes = UTF8_ENCODER.encode(`${identitySuffix}.json`).byteLength
  const titleBudget = Math.max(0, CONVERSATION_FILENAME_BYTE_LIMIT - suffixBytes)
  const { read } = UTF8_ENCODER.encodeInto(filenameTitle, new Uint8Array(titleBudget))
  const basename = `${filenameTitle.slice(0, read)}${identitySuffix}`
  if (options.format === "json") return {
    filename: artifactLabelFilename(`${basename}.json`),
    mime: "application/json;charset=utf-8",
    text: JSON.stringify(exported, null, 2) + "\n",
  }
  const labels = options.labels
  const artifactsByID = new Map(
    (exported.artifacts ?? []).map((record) => [record.id, record] as const),
  )
  const date = new Intl.DateTimeFormat(options.locale, { dateStyle: "medium", timeStyle: "short", timeZone: options.timeZone })
  const sections = [
    `# ${heading(title || sessionID)}`,
    `**${heading(labels.sessionID)}:** ${code(sessionID)}\n\n**${heading(labels.created)}:** ${date.format(created)}\n\n**${heading(labels.updated)}:** ${date.format(updated)}`,
    ...(lastSettledAt === undefined ? [] : [`**${heading(labels.lastSettledAt)}:** ${date.format(lastSettledAt)}`]),
    originalData(labels.sessionData, session),
  ]
  if (messages.length === 0) sections.push(labels.empty)
  for (const message of messages) {
    sections.push(`## ${heading(message.author)}\n\n**${heading(labels.messageID)}:** ${code(message.id)}\n\n**${heading(labels.created)}:** ${date.format(message.created)}`)
    for (const part of message.parts) {
      const text = messageMarkdown(part)
      if (text !== undefined) sections.push(exportedMessageText(text, options.attachmentDestination))
      const artifact = interactiveArtifactMarkdown(part, artifactsByID)
      if (artifact !== undefined) sections.push(artifact)
      const toolFailure = toolFailureMarkdown(part, labels)
      if (toolFailure !== undefined) sections.push(toolFailure)
    }
    const structured = assistantStructuredResponseText(message.info)
    if (structured !== undefined) {
      const fence = markdownBacktickFence(structured, 3)
      sections.push(`### ${heading(labels.structuredResponse)}\n\n${fence}json\n${structured}\n${fence}`)
    }
    const failure = assistantMessageFailure(message.info)
    if (failure) sections.push(`> **${heading(failure.cancelled ? labels.stopped : labels.failed)}**\n> ${failure.reason.split(/\r?\n/).join("\n> ")}`)
    sections.push(originalData(labels.messageData, message.original))
  }
  return {
    filename: artifactLabelFilename(`${basename}.md`),
    mime: "text/markdown;charset=utf-8",
    text: sections.join("\n\n") + "\n",
  }
}
