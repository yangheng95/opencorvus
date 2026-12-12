import type { Message } from "./message"
import { sliceUtf16 } from "@/util/utf8"

/**
 * Deterministic Host-side preservation of intermediate user messages across a
 * compaction boundary. Keeps original user role, Message/Part identity, author
 * attribution, and chronological order without asking an LLM to copy text.
 */
export namespace CompactionRetainedUsers {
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

  function projectUserMessage(message: Message.WithParts, budgetChars: number): {
    projected: Message.WithParts
    chars: number
  } | undefined {
    const textParts = message.parts.filter(
      (part): part is Message.TextPart => part.type === "text" && part.text.trim().length > 0,
    )
    if (textParts.length === 0) return undefined

    const totalLen = textParts.reduce((sum, part) => sum + part.text.length, 0)
    if (totalLen <= budgetChars) {
      return {
        projected: { info: message.info, parts: textParts },
        chars: totalLen,
      }
    }

    if (textParts.length === 1) {
      const only = textParts[0]!
      const bounded = boundText(only.text, budgetChars)
      return {
        projected: { info: message.info, parts: [{ ...only, text: bounded }] },
        chars: bounded.length,
      }
    }

    // Multiple text parts on one user message: combine bounded view onto the first part's identity
    // only when total length exceeds budget, preserving original role, message ID, and part ID.
    const combined = textParts.map((part) => part.text).join("\n\n")
    const bounded = boundText(combined, budgetChars)
    return {
      projected: { info: message.info, parts: [{ ...textParts[0]!, text: bounded }] },
      chars: bounded.length,
    }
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

    const selectedNewestFirst: Message.WithParts[] = []
    let remainingTotal = maxTotalChars

    for (let index = endIndex; index > anchorIndex; index--) {
      if (selectedNewestFirst.length >= maxMessages) break
      if (remainingTotal < MIN_SLICE_BUDGET) break
      const candidate = input.chronological[index]!
      if (candidate.info.role !== "user") continue
      if (input.alreadyIncludedIDs.has(candidate.info.id)) continue
      const messageBudget = Math.min(maxMessageChars, remainingTotal)
      const projected = projectUserMessage(candidate, messageBudget)
      if (!projected) continue
      selectedNewestFirst.push(projected.projected)
      remainingTotal -= projected.chars
    }

    return selectedNewestFirst.reverse()
  }
}
