/**
 * Shared transport contracts used by the server, desktop host, browser
 * overlay, and their tests. Keeping these values here prevents route,
 * lifecycle, settings, and native-command validation from drifting.
 */
export * from "./stream-socket"
export * from "./attachment-resource"
export * from "./mcp-tool-result"
export * from "./mcp-discovery"
export { decodeProviderStreamError } from "./provider-stream-error"

export { ProductPillarSchema } from "@opencorvus-ai/util/product-pillar"
export type { ProductPillar } from "@opencorvus-ai/util/product-pillar"

export * from "./composer-intent"
export * from "./conversation-projection"
export * from "./route-policy"
export * from "./native-commands"
export { isHttpBrowserPreviewUrl } from "./native/preview"

export * from "./tool-results"
export * from "./task-requests"
export * from "./visible-mentions"
export * from "./stream-contracts"

export const PTY_INPUT_MAX_CODE_UNITS = 65_536

/** A trailing high surrogate belongs to the next write, even across input events. */
export function ptyInputPrefix(text: string): string {
  const end = Math.min(text.length, PTY_INPUT_MAX_CODE_UNITS)
  const last = text.charCodeAt(end - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end)
}

export * from "./work-ledger"
export * from "./artifact-space"
export * from "./project-worktree"
export * from "./global-memory"
export {
  type ConversationMessageOrigin,
  isDelegatedContextMessage,
  isCompactionContextMessage,
  isCollapsedContextMessage,
  conversationMessageDisplayStage,
  CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY,
  CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
  CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY,
  CONVERSATION_TOOL_IDENTITY_METADATA_KEY,
  type ConversationScheduleAction,
  isScheduleCollectionPreview,
  type ConversationToolIdentity,
  decodeNativeToolReceipt,
  conversationToolIdentity,
  ToolTextExcerptSchema,
  type ToolTextExcerpt,
  toolTextEvidence,
  type ConversationToolFileChange,
  conversationAttachmentWriteChange,
  conversationToolFileChanges,
  type ConversationDeferredToolState,
  conversationDeferredToolState,
} from "./conversation-tools"
