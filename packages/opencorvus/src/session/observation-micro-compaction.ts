import { SessionEventLog, type SessionEventRecord } from "./event-log"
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

  export const DEFAULT_POLICY: ToolContextPruning.Policy = ToolContextPruning.Policy.parse({
    threshold_chars: 4_000,
    head_chars: 1_200,
    tail_chars: 800,
  })

  export function loadLatchedReceiptsFromEvents(
    events: readonly SessionEventRecord[],
  ): Map<string, ToolContextPruning.Receipt> {
    let lastCompactionSeq = 0
    for (const event of events) {
      if (event.kind === "compaction_checkpoint" && event.seq > lastCompactionSeq) {
        lastCompactionSeq = event.seq
      }
    }
    const receipts = new Map<string, ToolContextPruning.Receipt>()
    for (const event of events) {
      if (event.kind !== "session_control" || event.seq <= lastCompactionSeq) continue
      if (event.payload.control_kind !== CONTROL_KIND) continue
      const rawReceipts = event.payload.receipts
      if (!rawReceipts || typeof rawReceipts !== "object" || Array.isArray(rawReceipts)) continue
      for (const [partID, candidate] of Object.entries(rawReceipts as Record<string, unknown>)) {
        const parsed = ToolContextPruning.Receipt.safeParse(candidate)
        if (parsed.success) {
          receipts.set(partID, parsed.data)
        }
      }
    }
    return receipts
  }

  export function loadLatchedReceipts(sessionID: string): Map<string, ToolContextPruning.Receipt> {
    const events = SessionEventLog.listAfterLatestKind(sessionID, {
      checkpointKind: "compaction_checkpoint",
      kinds: ["session_control"],
    })
    return loadLatchedReceiptsFromEvents(events)
  }

  /**
   * Projects already-latched historical micro-compaction receipts onto
   * `messages` without mutating stored rows or appending new events. Returns
   * `messages` untouched when no receipts match.
   */
  export function projectLatchedReceipts(
    sessionID: string,
    messages: Message.WithParts[],
    preloaded?: ReadonlyMap<string, ToolContextPruning.Receipt>,
  ): Message.WithParts[] {
    if (messages.length === 0) return messages
    const receipts = preloaded ?? loadLatchedReceipts(sessionID)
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
