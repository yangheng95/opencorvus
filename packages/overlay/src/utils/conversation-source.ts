import type { SourceFilePart } from "@opencorvus-ai/sdk"
import type { FileReference } from "./file-reference"
import { isWindowsPath } from "./server-path"
import { relativePathFrom } from "./tool"

export type ConversationSourcePart = {
  type: "source-url" | "source-document" | "source-file"
  sourceId: string
  sessionID?: string
  messageID?: string
  toolPartID?: SourceFilePart["toolPartID"]
  title?: string
  provider?: string
  snippet?: string
  author?: string
  publishedAt?: string
  url?: string
  path?: string
  mediaType?: string
  filename?: string
  origin?: SourceFilePart["origin"]
  symbol?: SourceFilePart["symbol"]
  range?: SourceFilePart["range"]
}

export function isConversationSourcePart<T>(part: T): part is T & ConversationSourcePart {
  if (!part || typeof part !== "object" || !("type" in part)) return false
  return part.type === "source-url" || part?.type === "source-document" || part?.type === "source-file"
}

/** Resolve a shorthand line citation only from earlier evidence in its own answer. */
export function citedProjectPaths(
  reference: FileReference,
  directory: string,
  parts: readonly { type: string; messageID?: string; sessionID?: string }[],
  sessionID: string,
  messageID: string,
): string[] {
  if (!reference.line || /[\\/]/.test(reference.path)) return []
  const windows = isWindowsPath(directory)
  const key = (path: string) => windows ? path.toLowerCase() : path
  const name = key(reference.path)
  const matches = new Map<string, string>()
  for (const part of parts) {
    if (part.sessionID !== sessionID) continue
    if (part.type === "text" && part.messageID === messageID) return [...matches.values()]
    if (!isConversationSourcePart(part) || part.type !== "source-file" || part.origin === "attachment" || !part.path) continue
    const path = relativePathFrom(directory, part.path)
    if (path && key(path.slice(path.lastIndexOf("/") + 1)) === name) matches.set(key(path), path)
  }
  return []
}

export function conversationSourceIdentity(source: ConversationSourcePart): string {
  return JSON.stringify([source.type, source.sessionID ?? null, source.messageID ?? null, source.sourceId])
}

export function conversationSourceExcerptKey(source: ConversationSourcePart): string {
  return `source-excerpt:${conversationSourceIdentity(source)}`
}

export function fileSourceLocation(label: string, range: ConversationSourcePart["range"]): string {
  if (!range) return label
  const lines = range.startLine === range.endLine ? `${range.startLine}` : `${range.startLine}-${range.endLine}`
  return `${label}:${lines}${range.startColumn === undefined ? "" : `:${range.startColumn}`}`
}

export function fileSourceLabel(label: string, symbol?: string): string {
  return symbol ? `${symbol} · ${label}` : label
}

export function conversationSourceLocation(source: ConversationSourcePart): string {
  if (source.type === "source-url") return source.url || ""
  if (source.type === "source-file" && source.path) return fileSourceLabel(fileSourceLocation(source.path, source.range), source.symbol)
  return ""
}
