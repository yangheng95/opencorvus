import { Show } from "solid-js"

import type { CardNode, CardRetryState } from "../store/card-tree"
import { renderAsBubble, renderAsPendingAgent } from "../utils/chat-bubble"
import { localeTag, t } from "../utils/i18n"
import { Card } from "./Card"
import { ChatBubble } from "./ChatBubble"

function formatPendingRetryLabel(retry: CardRetryState): string {
  const parts = [`${t("automations.outcome.retry_wait")} (#${retry.attempt})`]
  if (retry.next > 0) {
    const time = new Intl.DateTimeFormat(localeTag(), {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(retry.next))
    parts.push(t("automations.retry_at", { value: time }))
  }
  if (retry.message) {
    const compact = retry.message.replace(/\s+/g, " ").trim()
    if (compact) parts.push(compact.length > 140 ? `${compact.slice(0, 139)}…` : compact)
  }
  return parts.join(" · ")
}

export function ConversationCard(props: {
  node: CardNode
  depth: number
  collapsible?: boolean
  showTurnControl?: boolean
  showTurnActions?: boolean
}) {
  const retry = () => props.node.retry
  const label = () => {
    const activeRetry = retry()
    return activeRetry ? formatPendingRetryLabel(activeRetry) : t("chat.thinking")
  }
  return (
    <Show
      when={renderAsPendingAgent(props.node)}
      fallback={
        // Keep branch identity separate from the changing transcript object.
        // A plain conditional here recreates the bubble on every live projection.
        <Show when={renderAsBubble(props.node)} fallback={<Card node={props.node} depth={props.depth} />}>
          <ChatBubble
            node={props.node}
            depth={props.depth}
            collapsible={props.collapsible}
            showTurnControl={props.showTurnControl}
            showTurnActions={props.showTurnActions}
          />
        </Show>
      }
    >
      <div
        class="conversation-thinking"
        data-card-id={props.node.id}
        data-kind={props.node.kind}
        data-status={props.node.status}
        data-retry={retry() ? "true" : undefined}
        role="status"
      >
        <span class="conversation-thinking__text">{label()}</span>
      </div>
    </Show>
  )
}
