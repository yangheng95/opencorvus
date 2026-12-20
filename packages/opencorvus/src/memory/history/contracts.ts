import { Log } from "@/util/log"
import { inspectedImageRead } from "@/util/image-region"
import type { RecordedRegion } from "@/session/attachment-index"
import type { SessionKind } from "@/session/session.sql"

export const log = Log.create({ service: "memory.conversation-history" })

export const HISTORICAL_EVIDENCE_AUTHORITY = "historical_evidence_only" as const
/** Keep every serialized history JSON response well below Truncate.MAX_BYTES (50 KiB). */
export const MAX_RESPONSE_BYTES = 32 * 1024
export const MAX_METADATA_PREVIEW_CHARS = 200
export const MAX_ECHOED_QUERY_CHARS = 500
export const MAX_FTS_QUERY_TOKENS = 64
export const DEFAULT_SEARCH_LIMIT = 8
export const MAX_SEARCH_LIMIT = 20
export const DEFAULT_CONTEXT_WINDOW = 1
export const MAX_CONTEXT_WINDOW = 3
export const SEARCH_CONTEXT_MAX_CHARS = 500
export const DEFAULT_READ_BEFORE = 2
export const DEFAULT_READ_AFTER = 4
export const MAX_READ_NEIGHBORS = 10
export const DEFAULT_READ_MAX_CHARS = 1500
export const MIN_READ_MAX_CHARS = 200
export const MAX_READ_MAX_CHARS = 4000
export const PART_SEPARATOR = "\n\n"

export type AttachmentRef = {
  partID: string
  locator?: string
  read?: ReturnType<typeof inspectedImageRead>
  url: string
  filename?: string
  tool?: string
  role?: "before" | "after" | "original" | "region"
  fileIndex?: number
  filePath?: string
  bytes?: number
  imageRegion?: RecordedRegion
}

export type AttachmentScope = { projectID: string; directory: string; toolPartID?: string }
export type AttachmentSource = Pick<AttachmentRef, "url" | "filename" | "locator">
export type Observation = Pick<AttachmentRef, "role" | "fileIndex" | "filePath" | "bytes" | "imageRegion"> & {
  inspectedMime?: string
}

export type ContextMessage = {
  messageID: string
  role: string
  author: string
  timeCreated: number
  isTarget?: boolean
  offset?: number
  nextOffset?: number | null
  text: string
  truncated: boolean
  totalChars: number
  toolNames?: string[]
  attachments?: string[]
  attachmentRefs?: AttachmentRef[]
  attachmentOffset?: number
  nextAttachmentOffset?: number | null
  attachmentRefCount?: number
  metadataTruncated?: boolean
  authorTotalChars?: number
  attachmentCount?: number
  toolNameCount?: number
}

export type SearchResultItem = {
  sessionID: string
  sessionTitle: string
  sessionTitleTruncated?: boolean
  sessionTitleTotalChars?: number
  sessionKind: SessionKind
  sessionArchived: boolean
  messageID: string
  partID: string
  timeCreated: number
  score: number
  excerpt: string
  textCoverage: "full_message" | "excerpt"
  matchOffset?: number
  totalChars?: number
  citation: string
  context: {
    before: ContextMessage[]
    after: ContextMessage[]
    hasOlder: boolean
    hasNewer: boolean
  }
}

export type SearchResponse = {
  authority: typeof HISTORICAL_EVIDENCE_AUTHORITY
  query: string
  truncated?: boolean
  results: SearchResultItem[]
}

export type ContextResponse = {
  authority: typeof HISTORICAL_EVIDENCE_AUTHORITY
  session: {
    id: string
    title: string
    titleTruncated?: boolean
    titleTotalChars?: number
    kind: SessionKind
    archived: boolean
    timeCreated: number
    timeUpdated: number
  }
  targetMessageID: string
  hasOlder: boolean
  hasNewer: boolean
  truncated?: boolean
  oldestMessageID: string | null
  newestMessageID: string | null
  messages: ContextMessage[]
}

export type MessageDataLike = {
  role?: unknown
  author?: unknown
  path?: { cwd: string }
  copySources?: unknown
  summary?: unknown
}

export type PartDataLike = {
  type?: unknown
  text?: unknown
  kind?: unknown
  source?: unknown
  filename?: unknown
  url?: unknown
  mime?: unknown
}
