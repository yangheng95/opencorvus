import type { CardNode } from "../store/card-tree"
import { isGoalControllerMessage } from "./message"
import { cardHasVisibleTranscriptContent, filterVisibleCardParts } from "./message-origin"
import { messagePartHasDisplayContent } from "./message-part"

export function renderAsBubble(node: CardNode): boolean {
  return node.kind === "message" || node.kind === "agent"
}

export function isHiddenConversationCard(
  node: CardNode,
  cards?: Record<string, CardNode | undefined>,
): boolean {
  return isGoalControllerMessage(node) || !cardHasVisibleTranscriptContent(node, cards)
}

export function renderAsPendingAgent(node: CardNode): boolean {
  if (node.kind !== "agent" || node.status !== "running") return false
  if (node.reviewStream || (node.childIDs?.length ?? 0) > 0) return false
  return !filterVisibleCardParts(node.parts, node.collapsedContexts).some(messagePartHasDisplayContent)
}

export function bubbleAlign(_node: CardNode): "left" {
  return "left"
}
