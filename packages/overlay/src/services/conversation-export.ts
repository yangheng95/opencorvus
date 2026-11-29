import type { ExportSessionResponse } from "@opencorvus-ai/sdk"
import { joinServerBaseUrl } from "@opencorvus-ai/transport-protocol"
import { parse, postprocess, preprocess } from "micromark"
import { Lexer } from "marked"
import { decodeHTMLStrict } from "entities"
import { artifactFilename, markdownResourceReference } from "./artifact-export"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import { parseAttachmentResourceUrl } from "@opencorvus-ai/transport-protocol"
import { assistantMessageFailure, assistantStructuredResponseText } from "../utils/message-part"
import { ConversationExportError, readConversationSnapshot } from "./conversation-snapshot"
export { ConversationExportError } from "./conversation-snapshot"

export type ConversationExportFormat = "markdown" | "json"
export type ConversationAttachmentDestination =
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
  sessionData: string
  messageData: string
  structuredResponse: string
  empty: string
  stopped: string
  failed: string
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

function ticks(value: string, minimum: number): string {
  let length = minimum
  for (const match of value.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1)
  return "`".repeat(length)
}

function code(value: string): string {
  const fence = ticks(value, 1)
  return `${fence} ${value} ${fence}`
}

function originalData(label: string, value: unknown): string {
  const json = JSON.stringify(value, null, 2)
  const fence = ticks(json, 3)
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

function messageMarkdown(part: Record<string, unknown>): string | undefined {
  if (part.type === "text") return part.text as string
  if (part.type === "file" && isStoredAttachmentUrl(part.url as string)) {
    const reference = markdownResourceReference((part.filename ?? part.url) as string, part.url as string)
    return part.mime && (part.mime as string).startsWith("image/") ? `!${reference}` : reference
  }
  return undefined
}

export function conversationAttachmentUrls(exported: ExportSessionResponse, sessionID: string): string[] {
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
export function conversationExport(exported: ExportSessionResponse, options: ConversationExportOptions): { filename: string; mime: string; text: string } {
  if (options.format !== "json" && options.format !== "markdown") throw new ConversationExportError("INVALID_CONVERSATION_EXPORT", "format")
  const { session, sessionID, title, created, updated, messages } = readConversationSnapshot(exported, options.sessionID)
  const filenameTitle = (title || sessionID).replace(/[\\/]/g, "_")
  const identitySuffix = ` - ${sessionID}`
  const suffixBytes = UTF8_ENCODER.encode(`${identitySuffix}.json`).byteLength
  const titleBudget = Math.max(0, CONVERSATION_FILENAME_BYTE_LIMIT - suffixBytes)
  const { read } = UTF8_ENCODER.encodeInto(filenameTitle, new Uint8Array(titleBudget))
  const basename = `${filenameTitle.slice(0, read)}${identitySuffix}`
  if (options.format === "json") return {
    filename: artifactFilename(`${basename}.json`),
    mime: "application/json;charset=utf-8",
    text: JSON.stringify(exported, null, 2) + "\n",
  }
  const labels = options.labels
  const date = new Intl.DateTimeFormat(options.locale, { dateStyle: "medium", timeStyle: "short", timeZone: options.timeZone })
  const sections = [
    `# ${heading(title || sessionID)}`,
    `**${heading(labels.sessionID)}:** ${code(sessionID)}\n\n**${heading(labels.created)}:** ${date.format(created)}\n\n**${heading(labels.updated)}:** ${date.format(updated)}`,
    originalData(labels.sessionData, session),
  ]
  if (messages.length === 0) sections.push(labels.empty)
  for (const message of messages) {
    sections.push(`## ${heading(message.author)}\n\n**${heading(labels.messageID)}:** ${code(message.id)}\n\n**${heading(labels.created)}:** ${date.format(message.created)}`)
    for (const part of message.parts) {
      const text = messageMarkdown(part)
      if (text !== undefined) sections.push(exportedMessageText(text, options.attachmentDestination))
    }
    const structured = assistantStructuredResponseText(message.info)
    if (structured !== undefined) {
      const fence = ticks(structured, 3)
      sections.push(`### ${heading(labels.structuredResponse)}\n\n${fence}json\n${structured}\n${fence}`)
    }
    const failure = assistantMessageFailure(message.info)
    if (failure) sections.push(`> **${heading(failure.cancelled ? labels.stopped : labels.failed)}**\n> ${failure.reason.split(/\r?\n/).join("\n> ")}`)
    sections.push(originalData(labels.messageData, message.original))
  }
  return {
    filename: artifactFilename(`${basename}.md`),
    mime: "text/markdown;charset=utf-8",
    text: sections.join("\n\n") + "\n",
  }
}
