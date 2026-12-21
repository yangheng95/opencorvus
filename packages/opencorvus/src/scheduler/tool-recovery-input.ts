import type { Message } from "@/session/message"
import { type ScheduledToolOccurrence } from "./tool-occurrence"

export type RecoveredToolResult = {
  title: string
  output: string
  metadata: Record<string, unknown>
}

export function objectInput(part: Message.ToolPart): Record<string, unknown> {
  const input = part.state.input
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`Scheduled Tool request ${part.id} has no canonical object input`)
  }
  return input as Record<string, unknown>
}

export function recoveryOccurrence(
  part: Message.ToolPart,
  toolName: ScheduledToolOccurrence["toolName"],
): ScheduledToolOccurrence {
  return {
    sessionID: part.sessionID,
    messageID: part.messageID,
    toolPartID: part.id,
    toolCallID: part.callID,
    toolName,
  }
}
