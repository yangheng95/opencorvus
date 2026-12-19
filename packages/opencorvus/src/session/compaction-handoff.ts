import type { Message } from "./message"
/**
 * Compaction summaries are ordinary visible assistant messages. This helper
 * identifies the maintenance boundary without assigning a second structured
 * state snapshot or domain-specific handoff payload to the message.
 */
export namespace CompactionHandoff {
  export function isCheckpoint(message: Message.WithParts) {
    return (
      message.info.role === "assistant" &&
      isValidSummaryMessage(message.info) &&
      message.info.time?.completed !== undefined &&
      message.parts.some((part) => part.type === "compaction")
    )
  }

  export function isComplete(finish: unknown) {
    return finish === "stop"
  }

  export function isValidSummaryMessage(message: {
    role: string
    summary?: boolean
    finish?: unknown
    error?: unknown
    structured?: unknown
  }) {
    return (
      message.role === "assistant" &&
      message.summary === true &&
      isComplete(message.finish) &&
      !message.error &&
      message.structured === undefined
    )
  }
}
