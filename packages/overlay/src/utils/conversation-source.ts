import type { SourceFilePart } from "@opencorvus-ai/sdk"
import { isZipArchive, zipMemberPreviewMime, zipMemberSymbol, type ZipDirectory, type ZipMemberLocation } from "@opencorvus-ai/util/zip-archive"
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

export type CitedFileTarget = {
  path: string
  archive?: { title: string; number: number; member: ZipMemberLocation; excerpt?: string }
}

/** Only a source preceding the answer in its own session can disambiguate a codespan. */
export async function citedFileTargets(
  reference: FileReference,
  directory: string,
  parts: readonly { type: string; messageID?: string; sessionID?: string }[],
  sessionID: string,
  messageID: string,
  loadDirectory: (path: string) => Promise<ZipDirectory>,
): Promise<CitedFileTarget[]> {
  const lineCitation = reference.line && !/[\\/]/.test(reference.path)
  if (!lineCitation && (reference.line || !reference.path.includes("/"))) return []
  const windows = isWindowsPath(directory)
  const key = (path: string) => windows ? path.toLowerCase() : path
  const name = key(reference.path)
  const projects = new Map<string, CitedFileTarget>()
  const archives = new Map<string, { title: string; excerpts: Map<string, string> }>()
  for (const part of parts) {
    if (part.sessionID !== sessionID) continue
    if (part.type === "text" && part.messageID === messageID) {
      const matches: CitedFileTarget[] = []
      let number = 0
      for (const [path, archive] of archives) {
        number++
        const directory = await loadDirectory(path)
        for (const entry of directory.entries) {
          if (entry.path !== reference.path || !zipMemberPreviewMime(entry)) continue
          const member = { index: entry.index, path: entry.path }
          matches.push({ path, archive: {
            title: archive.title, number, member, excerpt: archive.excerpts.get(zipMemberSymbol(member)),
          } })
        }
      }
      return [...matches, ...projects.values()]
    }
    if (!isConversationSourcePart(part) || part.type !== "source-file" || !part.path) continue
    if (part.origin === "attachment") {
      if (lineCitation || part.provider !== "opencorvus-read" || !part.title || !isZipArchive(undefined, part.title)) continue
      const archive = archives.get(part.path) ?? { title: part.title, excerpts: new Map<string, string>() }
      if (part.symbol && part.snippet) archive.excerpts.set(part.symbol, part.snippet)
      archives.set(part.path, archive)
      continue
    }
    const path = relativePathFrom(directory, part.path)
    if (path && key(lineCitation ? path.slice(path.lastIndexOf("/") + 1) : path) === name) projects.set(key(path), { path })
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
