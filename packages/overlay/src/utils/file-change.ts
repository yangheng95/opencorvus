import type { VcsDiffData } from "@opencorvus-ai/sdk"
import type { ConversationDeferredToolState, ToolTextExcerpt } from "@opencorvus-ai/transport-protocol"
import type { StoredAttachmentReference } from "../services/attachment-reference"

export type FileChangeReceipt =
  | {
      sessionID: string
      messageID: string
      partID: string
      fileIndex?: number
      directory?: string
      deferredState?: ConversationDeferredToolState
    }
  | { artifactID: string; fileIndex: number }
  | { sessionID: string; fileIndex: number }

export type FileChangeIncompleteReason =
  | "binary_versions"
  | "excerpt"
  | "missing_endpoints"
  | "saved_session_flags_missing"
  | "path_only"
  | "vcs_diff_unavailable"
  | "deferred"
  | "missing_message_facts"
  | "ambiguous_tool_step"
  | "non_normal_step"
  | "intervening_tool"
  | "changed_input_batch"
  | "endpoint_discontinuity"
  | "unsupported_lifecycle"
  | "conflicting_receipt"
  | "unknown_resource"

type FileChangeEvidence =
  | { kind: "complete"; receipts: readonly FileChangeReceipt[] }
  | { kind: "incomplete"; reason: FileChangeIncompleteReason; receipts: readonly FileChangeReceipt[] }

export interface FileChange {
  gitPatch?: string
  /** VCS diff mode when this comparison comes from Git patch hunks (full file loaded on demand). */
  vcsDiffMode?: NonNullable<NonNullable<VcsDiffData["query"]>["mode"]>
  /** Comparison identity; a rename includes both original and target labels. */
  file: string
  /** Actual current-file destination, resolved within the owning project. */
  openPath: string
  /** Recorded source path when the Tool moved this file. */
  previousPath?: string
  status?: "added" | "deleted" | "modified" | "conflicted"
  additions: number | null
  deletions: number | null
  evidence: FileChangeEvidence
  before?: string
  after?: string
  isText?: boolean
  beforeObject?: { oid: string; bytes: number } | null
  afterObject?: { oid: string; bytes: number } | null
  /** Exact immutable versions recorded by one attachment write. */
  beforeAttachment?: StoredAttachmentReference
  afterAttachment?: StoredAttachmentReference
  excerpt?: ToolTextExcerpt
}
