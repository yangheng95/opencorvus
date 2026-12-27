import { createSignal } from "solid-js"
import type { SessionForkIsolation } from "../services/session-fork"

export interface PendingConversationFork {
  sessionID: string
  isolation: SessionForkIsolation
}

const [pendingConversationFork, setPendingConversationFork] = createSignal<PendingConversationFork | null>(null)

export { pendingConversationFork, setPendingConversationFork }

export function isConversationForkPendingForSession(
  pending: PendingConversationFork | null,
  sessionID: string | undefined,
): boolean {
  return Boolean(pending && sessionID && pending.sessionID === sessionID)
}
