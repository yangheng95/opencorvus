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

  /**
   * Single source of truth identifying rejected or incomplete compaction
   * attempts whose body parts are omitted from model prompt construction and
   * therefore must also be excluded from `/context` usage metering.
   */
  export function isRejectedAttemptMessage(message: {
    role: string
    author?: unknown
    agent?: unknown
    summary?: boolean
    finish?: unknown
    error?: unknown
    structured?: unknown
  }) {
    return (
      message.role === "assistant" &&
      !isValidSummaryMessage(message) &&
      (message.author === "compaction" || message.agent === "compaction")
    )
  }
}
