import {
  conversationMessageDisplayStage,
  isCollapsedContextMessage,
  isCompactionContextMessage,
  type ConversationMessageOrigin as MessageOrigin,
} from "@opencorvus-ai/transport-protocol"

export { conversationMessageDisplayStage, type MessageOrigin }

export type ContextKind = "message" | "compaction" | "automation"

export function messageContextKind(origin: MessageOrigin, extra?: unknown): ContextKind | undefined {
  if (!isCollapsedContextMessage(origin)) return undefined
  if (isCompactionContextMessage(origin)) return "compaction"
  const wake = extra && typeof extra === "object" && "wake_reason" in extra ? extra.wake_reason : undefined
  if (origin.author === "orchestrator" && wake && typeof wake === "object" &&
    "source" in wake && wake.source === "scheduler.automation") return "automation"
  return "message"
}

export function delegatedContextScopeNoteKey(
  kind: ContextKind | "control" | "input",
): "transcript.compaction_scope_note" | undefined {
  return kind === "compaction" ? "transcript.compaction_scope_note" : undefined
}
