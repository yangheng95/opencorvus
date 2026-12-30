import {
  conversationMessageDisplayStage,
  isCollapsedContextMessage,
  isCompactionContextMessage,
  type ConversationMessageOrigin as MessageOrigin,
} from "@opencorvus-ai/transport-protocol"
import type { CardNode } from "../store/card-tree"
import { isGoalControllerMessage } from "./message"
import { type CardPart, isBoundaryMessagePart, messagePartHasDisplayContent } from "./message-part"

export { conversationMessageDisplayStage, type MessageOrigin }

export type ContextKind = "message" | "compaction" | "automation"
export type VisibleContextKind = Exclude<ContextKind, "message">

export function messageContextKind(origin: MessageOrigin, extra?: unknown): ContextKind | undefined {
  if (!isCollapsedContextMessage(origin)) return undefined
  if (isCompactionContextMessage(origin)) return "compaction"
  const wake = extra && typeof extra === "object" && "wake_reason" in extra ? extra.wake_reason : undefined
  if (origin.author === "orchestrator" && wake && typeof wake === "object" &&
    "source" in wake && wake.source === "scheduler.automation") return "automation"
  return "message"
}

export function isHiddenControlTextPart(part: unknown): boolean {
  return Boolean(
    part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text" &&
      (part as { kind?: unknown }).kind === "control",
  )
}

export function isHiddenTranscriptContextKind(kind: ContextKind | undefined): boolean {
  return kind === "message"
}

export function isVisibleTranscriptContextKind(kind: ContextKind | undefined): kind is VisibleContextKind {
  return kind === "compaction" || kind === "automation"
}

export function hiddenCollapsedContextMessageIDs(
  collapsedContexts?: CardNode["collapsedContexts"],
): Set<string> {
  const hidden = new Set<string>()
  for (const entry of collapsedContexts ?? []) {
    if (entry.messageID && isHiddenTranscriptContextKind(entry.kind)) {
      hidden.add(entry.messageID)
    }
  }
  return hidden
}

export function visibleCollapsedContextMessageIDs(
  collapsedContexts?: CardNode["collapsedContexts"],
): string[] {
  const visible: string[] = []
  for (const entry of collapsedContexts ?? []) {
    if (entry.messageID && isVisibleTranscriptContextKind(entry.kind)) {
      visible.push(entry.messageID)
    }
  }
  return visible
}

export function messageOriginFromInfo(
  info: Record<string, unknown> | null | undefined,
  fallbackChannel?: string,
): MessageOrigin | undefined {
  if (!info || typeof info !== "object") return undefined
  const role = String(info.role || "").trim()
  const author = String(info.author || "").trim()
  const channel = String(info.channel || fallbackChannel || "").trim()
  if (!role || !author || !channel) return undefined
  const extra = info.extra && typeof info.extra === "object" ? (info.extra as Record<string, unknown>) : undefined
  const source = String(info.originSource ?? info.source ?? extra?.source ?? "").trim()
  return { role, author, channel, source }
}

/** Single-source filter hiding internal delegated messages and control context
 * across Chat, Mission, Task, Subagent, Side Chat, and conversation search. */
export function isHiddenTranscriptMessage(input: {
  info?: Record<string, unknown> | null
  parts?: readonly unknown[]
  fallbackChannel?: string
}): boolean {
  const info = input.info
  if (!info || typeof info !== "object") return false
  const origin = messageOriginFromInfo(info, input.fallbackChannel)
  if (origin && isHiddenTranscriptContextKind(messageContextKind(origin, info.extra))) {
    return true
  }
  const role = String(info.role || "").trim()
  const author = String(info.author || "").trim()
  if (role === "user" && author && author !== "user" && Array.isArray(input.parts) && input.parts.length > 0) {
    const hasControl = input.parts.some(isHiddenControlTextPart)
    if (hasControl && !input.parts.some((part) => !isHiddenControlTextPart(part) && messagePartHasDisplayContent(part))) {
      return true
    }
  }
  return false
}

export function filterVisibleCardParts(
  parts: readonly CardPart[] | undefined,
  collapsedContexts?: CardNode["collapsedContexts"],
): CardPart[] {
  const source = parts ?? []
  if (source.length === 0) return []
  const hiddenIDs = hiddenCollapsedContextMessageIDs(collapsedContexts)
  const visible: CardPart[] = []
  for (const part of source) {
    if (!part) continue
    const messageID = String(part.messageID || "")
    if (messageID && hiddenIDs.has(messageID)) continue
    if (!isBoundaryMessagePart(part) && isHiddenControlTextPart(part)) continue
    visible.push(part)
  }
  return visible
}

export function cardHasVisibleTranscriptContent(
  node: CardNode,
  cards?: Record<string, CardNode | undefined>,
): boolean {
  if (node.kind !== "message" && node.kind !== "agent") return true
  if (node.reviewStream || node.habitGuard || (node.habitGuardReviews?.length ?? 0) > 0) return true
  if ((node.pendingInputCount ?? 0) > 0) return true
  if (node.status === "error" || node.terminalReason === "aborted") return true
  const hiddenIDs = hiddenCollapsedContextMessageIDs(node.collapsedContexts)
  if (node.messageFailures?.some((failure) => !hiddenIDs.has(failure.messageID))) return true
  if (node.structuredResponses?.some((response) => !hiddenIDs.has(response.messageID))) return true
  if (node.turnArtifacts?.some((summary) => !hiddenIDs.has(summary.messageID))) return true
  const visibleParts = filterVisibleCardParts(node.parts, node.collapsedContexts)
  if (visibleParts.some(messagePartHasDisplayContent)) return true
  if (node.kind === "agent" && node.status === "running") return true
  for (const childID of node.childIDs ?? []) {
    const child = cards?.[childID]
    if (!child) continue
    if (!isGoalControllerMessage(child) && cardHasVisibleTranscriptContent(child, cards)) return true
  }
  return false
}

export function delegatedContextScopeNoteKey(
  kind: VisibleContextKind,
): "transcript.compaction_scope_note" | undefined {
  return kind === "compaction" ? "transcript.compaction_scope_note" : undefined
}
