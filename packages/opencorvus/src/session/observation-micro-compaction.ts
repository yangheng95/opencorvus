import { SessionEventLog } from "./event-log"
import type { Message } from "./message"
import { ToolContextPruning } from "./tool-context-pruning"

/**
 * Historical read-only replay projector for `observation_micro_compaction`
 * receipts persisted in earlier sessions.
 *
 * Live turns strictly preserve append-only historical message bytes to keep the
 * Provider KV Cache prefix 100% intact up to the 90% Same-Prefix Compaction
 * checkpoint (`SessionCompaction`). Existing databases that already contain
 * `observation_micro_compaction` events continue to replay those receipts
 * deterministically without migration.
 */
export namespace SessionObservationMicroCompactor {
  export const CONTROL_KIND = "observation_micro_compaction" as const

  export function* validReceipts(raw: unknown) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return
    for (const [partID, candidate] of Object.entries(raw)) {
      const parsed = ToolContextPruning.Receipt.safeParse(candidate)
      if (parsed.success) yield [partID, parsed.data] as const
    }
  }

  export function loadLatchedReceipts(sessionID: string): Map<string, ToolContextPruning.Receipt> {
    const events = SessionEventLog.listAfterLatestKind(sessionID, {
      checkpointKind: "compaction_checkpoint",
      kinds: ["session_control"],
      controlKind: CONTROL_KIND,
    })
    const receipts = new Map<string, ToolContextPruning.Receipt>()
    for (const event of events) {
      for (const [partID, receipt] of validReceipts(event.payload.receipts)) receipts.set(partID, receipt)
    }
    return receipts
  }

  /**
   * Projects already-latched historical micro-compaction receipts onto
   * `messages` without mutating stored rows or appending new events. Returns
   * `messages` untouched when no receipts match.
   */
  export function projectLatchedReceipts(
    sessionID: string,
    messages: Message.WithParts[],
  ): Message.WithParts[] {
    if (!messages.some(msg => msg.parts.some(part => part.type === "tool" && !part.contextPruning))) return messages
    const receipts = loadLatchedReceipts(sessionID)
    if (receipts.size === 0) return messages

    let mutatedAnyMessage = false
    const nextMessages = messages.map((msg) => {
      let mutatedParts = false
      const nextParts = msg.parts.map((part) => {
        if (part.type !== "tool" || part.contextPruning) return part
        const receipt = receipts.get(part.id)
        if (!receipt) return part
        mutatedParts = true
        return {
          ...part,
          contextPruning: receipt,
        }
      })
      if (!mutatedParts) return msg
      mutatedAnyMessage = true
      return {
        ...msg,
        parts: nextParts,
      }
    })
    return mutatedAnyMessage ? nextMessages : messages
  }
}
