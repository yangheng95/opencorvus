import type { Message } from "./message"
import { attachmentIndexText } from "./attachment-index"
import { sliceUtf16 } from "@/util/utf8"

/**
 * Deterministic Host-side preservation of intermediate user messages across a
 * compaction boundary. Keeps original user role, Message/Part identity, author
 * attribution, and chronological order without asking an LLM to copy text.
 */
export namespace CompactionRetainedUsers {
  // First-pass allowance. Only intact upload indexes may use unallocated space afterwards.
  export const MAX_MESSAGE_CHARS = 2_000
  export const MAX_MESSAGES = 12
  export const MAX_TOTAL_CHARS = 12_000
  export const OMITTED_MARKER = "\n\n[... middle omitted from compacted user message ...]\n\n"
  const MIN_SLICE_BUDGET = OMITTED_MARKER.length + 64

  /** UTF-16 surrogate-safe deterministic 60% head + 40% tail bounding. */
  export function boundText(text: string, maxChars: number): string {
    if (text.length <= maxChars) return text
    if (maxChars <= OMITTED_MARKER.length) return sliceUtf16(text, 0, maxChars)
    const budget = maxChars - OMITTED_MARKER.length
    const headBudget = Math.floor(budget * 0.6)
    const tailBudget = budget - headBudget
    const head = sliceUtf16(text, 0, headBudget)
    const tail = sliceUtf16(text, text.length - tailBudget)
    if (head.length + tail.length >= text.length) return text
    return `${head}${OMITTED_MARKER}${tail}`
  }

  type Reservation = {
    message: Message.WithParts
    retained: Map<Message.Part, Message.Part>
    pending: { part: Message.Part; chars: number }[]
    chars: number
  }

  function reserveUserMessage(message: Message.WithParts, budgetChars: number): Reservation | undefined {
    const textParts = message.parts.filter(
      (part): part is Message.TextPart => part.type === "text" && part.text.trim().length > 0,
    )
    const totalLen = textParts.reduce((sum, part) => sum + part.text.length, 0)
    const fileBudget = budgetChars - Math.min(totalLen, MIN_SLICE_BUDGET)
    const retained = new Map<Message.Part, Message.Part>()
    const pending: Reservation["pending"] = []
    let fileChars = 0
    for (const part of message.parts) {
      const index = attachmentIndexText(part)
      if (index === undefined) continue
      // Never cut a locator in half or shift a later same-name file to an earlier position.
      if (pending.length || fileChars + index.length > fileBudget) {
        pending.push({ part, chars: index.length })
        continue
      }
      retained.set(part, part)
      fileChars += index.length
    }
    if (!retained.size && !textParts.length) return undefined
    if (totalLen + fileChars <= budgetChars) {
      for (const part of textParts) retained.set(part, part)
      return { message, retained, pending, chars: totalLen + fileChars }
    }
    // Keep the first text part's identity and the original positions of the file parts.
    const bounded = boundText(textParts.map((part) => part.text).join("\n\n"), budgetChars - fileChars)
    const first = textParts[0]!
    retained.set(first, { ...first, text: bounded })
    return { message, retained, pending, chars: bounded.length + fileChars }
  }

  export function select(input: {
    chronological: readonly Message.WithParts[]
    anchorID?: string
    cutoffMessageID: string
    alreadyIncludedIDs: ReadonlySet<string>
    maxMessages?: number
    maxMessageChars?: number
    maxTotalChars?: number
  }): Message.WithParts[] {
    const maxMessages = input.maxMessages ?? MAX_MESSAGES
    const maxMessageChars = input.maxMessageChars ?? MAX_MESSAGE_CHARS
    const maxTotalChars = input.maxTotalChars ?? MAX_TOTAL_CHARS
    if (maxMessages <= 0 || maxMessageChars <= 0 || maxTotalChars <= 0) return []

    const cutoffIndex = input.chronological.findIndex((message) => message.info.id === input.cutoffMessageID)
    const endIndex = cutoffIndex >= 0 ? cutoffIndex : input.chronological.length - 1
    const anchorIndex = input.anchorID
      ? input.chronological.findIndex((message) => message.info.id === input.anchorID)
      : -1

    const selectedNewestFirst: Reservation[] = []
    let remainingTotal = maxTotalChars

    for (let index = endIndex; index > anchorIndex; index--) {
      if (selectedNewestFirst.length >= maxMessages) break
      if (remainingTotal < MIN_SLICE_BUDGET) break
      const candidate = input.chronological[index]!
      if (candidate.info.role !== "user") continue
      if (input.alreadyIncludedIDs.has(candidate.info.id)) continue
      const messageBudget = Math.min(maxMessageChars, remainingTotal)
      const reservation = reserveUserMessage(candidate, messageBudget)
      if (!reservation) continue
      selectedNewestFirst.push(reservation)
      remainingTotal -= reservation.chars
    }

    // Long filenames can exceed one turn's allowance. Spend only the surplus
    // after preserving every selected correction, including older turns.
    for (const { pending, retained } of selectedNewestFirst) {
      for (const { part, chars } of pending) {
        if (chars > remainingTotal) break
        retained.set(part, part)
        remainingTotal -= chars
      }
    }
    return selectedNewestFirst.reverse().map(({ message, retained }) => ({
      info: message.info,
      parts: message.parts.flatMap((part) => retained.get(part) ?? []),
    }))
  }
}
