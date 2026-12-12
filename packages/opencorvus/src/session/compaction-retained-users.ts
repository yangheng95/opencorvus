import type { Message } from "./message"
import { attachmentIndexText } from "./attachment-index"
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
    const totalLen = textParts.reduce((sum, part) => sum + part.text.length, 0)
    const fileBudget = budgetChars - Math.min(totalLen, MIN_SLICE_BUDGET)
    const retained = new Set<Message.Part>(textParts)
    let fileChars = 0
    for (const part of message.parts) {
      const index = attachmentIndexText(part)
      if (index === undefined) continue
      // Never cut a locator in half or shift a later same-name file to an earlier position.
      if (fileChars + index.length > fileBudget) break
      retained.add(part)
      fileChars += index.length
    }
    if (!retained.size) return undefined
    const parts = message.parts.filter((part) => retained.has(part))
    if (totalLen + fileChars <= budgetChars) {
      return { projected: { info: message.info, parts }, chars: totalLen + fileChars }
    }
    // Keep the first text part's identity and the original positions of the file parts.
    const bounded = boundText(textParts.map((part) => part.text).join("\n\n"), budgetChars - fileChars)
    const projected = parts.filter((part) => part.type !== "text" || part === textParts[0])
      .map((part) => part.type === "text" ? { ...part, text: bounded } : part)
    return { projected: { info: message.info, parts: projected }, chars: bounded.length + fileChars }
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
