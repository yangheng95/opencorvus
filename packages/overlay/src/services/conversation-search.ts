import { unicodeSimpleCaseFold } from "@opencorvus-ai/util/unicode-search"
import { assistantMessageFailure, assistantStructuredResponseText } from "../utils/message-part"
import { isGoalControllerMessage } from "../utils/message"
import { isHiddenControlTextPart, isHiddenTranscriptMessage } from "../utils/message-origin"
import type { ConversationSearchSnapshot } from "./conversation-snapshot"
import { conversationSourceLocation, isConversationSourcePart } from "../utils/conversation-source"
import { markdownPreviewText } from "@opencorvus-ai/util/markdown-preview"
import {
  LOCAL_FILE_CONTEXT_METADATA_KEY,
  LocalFileContextMetadataSchema,
  RUNTIME_CONTEXT_METADATA_KEY,
  RuntimeContextMetadataSchema,
} from "@opencorvus-ai/transport-protocol"

type SearchTarget = {
  sourceId?: string
  filePartID?: string
  structuredResponse?: true
}

export type ConversationSearchHit = Pick<
  ConversationSearchSnapshot["messages"][number],
  "id" | "role" | "author" | "created"
> & SearchTarget & {
  preview: { before: string; match: string; after: string }
}

function collapseSearchWhitespace(text: string): string {
  return text.trim().replace(/\s+/gu, " ")
}

export function normalizeConversationSearchQuery(query: string): string {
  // Match the same width-preserving fold as the indexed message segments.
  return unicodeSimpleCaseFold(collapseSearchWhitespace(query))
}

/** Project the accepted snapshot once; each query searches that same original message order. */
export function createConversationSearch(
  snapshot: ConversationSearchSnapshot,
): (query: string) => ConversationSearchHit[] {
  const documents = snapshot.messages
    .filter((message) => !isGoalControllerMessage(message) && !isHiddenTranscriptMessage({ info: message.info, parts: message.parts }))
    .map((message) => {
    const failure = assistantMessageFailure(message.info)
    const segments = message.parts.flatMap((part): Array<{ text: string; target?: SearchTarget }> => {
      if (part.type === "file" && typeof part.filename === "string") {
        return [{ text: part.filename, target: typeof part.id === "string" && part.id ? { filePartID: part.id } : undefined }]
      }
      if (part.type === "text") {
        if (isHiddenControlTextPart(part)) return []
        const metadata = part.metadata as Record<string, unknown> | undefined
        const literalContext =
          part.kind === "context" &&
          part.source === "system" &&
          (LocalFileContextMetadataSchema.safeParse(metadata?.[LOCAL_FILE_CONTEXT_METADATA_KEY]).success ||
            RuntimeContextMetadataSchema.safeParse(metadata?.[RUNTIME_CONTEXT_METADATA_KEY]).success)
        return [
          {
            text: literalContext
              ? String(part.text)
              : markdownPreviewText(String(part.text), { linkDestinations: true }),
          },
        ]
      }
      if (!isConversationSourcePart(part)) return []
      return [
        {
          target: { sourceId: part.sourceId },
          text: [part.title, part.filename, conversationSourceLocation(part), part.snippet, part.author, part.mediaType]
            .filter(Boolean)
            .join("\n"),
        },
      ]
    })
    if (failure) segments.push({ text: failure.reason })
    const structured = assistantStructuredResponseText(message.info)
    if (structured !== undefined) segments.push({ text: structured, target: { structuredResponse: true } })
    const visibleSegments = segments
      .map((segment) => ({ ...segment, text: collapseSearchWhitespace(segment.text) }))
      .filter((segment) => segment.text)
    const body = visibleSegments.map((segment) => segment.text).join(" ")
    const folded = visibleSegments.map(segment => unicodeSimpleCaseFold(segment.text))
    return { message, visibleSegments, body, foldedBody: folded.join(" "), lengths: folded.map(text => text.length) }
  })
  return (query) => {
    const needle = normalizeConversationSearchQuery(query)
    if (!needle) return []
    return documents.flatMap(({ message, visibleSegments, body, foldedBody, lengths }) => {
      const index = foldedBody.indexOf(needle)
      if (index < 0) return []
    let target: SearchTarget = {}
    let offset = 0,
        previewBody = body,
        previewIndex = index
      for (const [i, segment] of visibleSegments.entries()) {
        const segmentEnd = offset + lengths[i]
        if (index < segmentEnd) {
          if (segment.target && index + needle.length <= segmentEnd) {
            target = segment.target
            previewBody = segment.text
            previewIndex = index - offset
          }
          break
        }
        offset = segmentEnd + 1
      }
      const points = Array.from(previewBody)
      let folded = 0
      let matchStart = 0
      let matchEnd = 0
      const foldedMatchEnd = previewIndex + needle.length
      while (matchEnd < points.length && folded < foldedMatchEnd) {
        folded += unicodeSimpleCaseFold(points[matchEnd]).length
        matchEnd += 1
        if (folded <= previewIndex) matchStart = matchEnd
      }
      const start = Math.max(0, matchStart - 50)
      const end = Math.min(points.length, matchEnd + 100)
      return [
        {
          id: message.id,
          role: message.role,
          author: message.author,
          created: message.created,
          preview: {
            before: `${start ? "…" : ""}${points.slice(start, matchStart).join("")}`,
            match: points.slice(matchStart, matchEnd).join(""),
            after: `${points.slice(matchEnd, end).join("")}${end < points.length ? "…" : ""}`,
          },
          ...target,
        },
      ]
    })
  }
}
