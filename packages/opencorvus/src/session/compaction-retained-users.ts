import type { Message } from "./message"
import { indexedUserParts, typedImageNote } from "./attachment-index"
import { isHostRuntimeContextPart } from "./runtime-context-part"
import { RUNTIME_CONTEXT_METADATA_KEY } from "@opencorvus-ai/transport-protocol"
import { sliceUtf16 } from "@/util/utf8"

/**
 * Deterministic Host-side preservation of intermediate user messages across a
 * compaction boundary. Keeps original user role, Message/Part identity, author
 * attribution, and chronological order without asking an LLM to copy text.
 */
export namespace CompactionRetainedUsers {
  // First-pass allowance. Only intact upload indexes may use unallocated space afterwards.
  export const MAX_MESSAGE_CHARS = 2_000
  // Recent inputs keep their text. Earlier uploads can use the remaining character budget.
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

  type FileView = { source: Message.Part; view: Message.Part; chars: number }

  // A copied checkpoint can still quote the source session's locators.
  // Render the original Part in place, using only the current copy's identity.
  function* fileViews(parts: Message.Part[]): Generator<FileView> {
    for (const { part, index } of indexedUserParts(parts)) {
      if (index !== undefined) {
        yield { source: part, view: part, chars: index.length }
        continue
      }
      if (part.type !== "file") continue
      const note = typedImageNote(part)
      if (!note) continue
      const text = `${note} (original reference only)`
      const { id, sessionID, messageID, orderKey } = part
      yield {
        source: part,
        view: { id, sessionID, messageID, orderKey, type: "text", kind: "context", source: "system", text },
        chars: text.length,
      }
    }
  }

  type Reservation = {
    message: Message.WithParts
    retained: Map<Message.Part, Message.Part>
    pending: FileView[]
    chars: number
  }

  function reserveUserMessage(
    message: Message.WithParts,
    budgetChars: number,
    retainedNotices: Set<string>,
  ): Reservation | undefined {
    const textParts: Message.TextPart[] = []
    const runtime: Message.TextPart[] = []
    for (const part of message.parts) {
      if (part.type !== "text" || !part.text.trim()) continue
      if (isHostRuntimeContextPart(part)) runtime.push(part)
      else textParts.push(part)
    }
    const totalLen = textParts.reduce((sum, part) => sum + part.text.length, 0)
    const reservedText = Math.min(totalLen, MIN_SLICE_BUDGET)
    const fileBudget = budgetChars - reservedText
    const retained = new Map<Message.Part, Message.Part>()
    const pending: Reservation["pending"] = []
    let fileChars = 0
    for (const file of fileViews(message.parts)) {
      // Never cut a locator in half or shift a later same-name file to an earlier position.
      if (pending.length || fileChars + file.chars > fileBudget) {
        pending.push(file)
        continue
      }
      retained.set(file.source, file.view)
      fileChars += file.chars
    }
    // Runtime snapshots must stay on their own Parts, even when the user's text is sliced.
    let chars = fileChars
    for (const part of runtime) {
      const notice = part.metadata?.[RUNTIME_CONTEXT_METADATA_KEY]?.kind === "project_memory"
      if (notice && retainedNotices.has(part.text)) continue
      if (chars + part.text.length + reservedText > budgetChars) continue
      retained.set(part, part)
      chars += part.text.length
      if (notice) retainedNotices.add(part.text)
    }
    if (!retained.size && !textParts.length) return undefined
    if (totalLen + chars <= budgetChars) {
      for (const part of textParts) retained.set(part, part)
      return { message, retained, pending, chars: totalLen + chars }
    }
    // Keep the first text part's identity and the original positions of the file parts.
    const bounded = boundText(textParts.map((part) => part.text).join("\n\n"), budgetChars - chars)
    const first = textParts[0]!
    retained.set(first, { ...first, text: bounded })
    return { message, retained, pending, chars: bounded.length + chars }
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
    const retainedNotices = new Set<string>()
    let remainingTotal = maxTotalChars

    let index = endIndex
    for (; index > anchorIndex; index--) {
      if (selectedNewestFirst.length >= maxMessages) break
      if (remainingTotal < MIN_SLICE_BUDGET) break
      const candidate = input.chronological[index]!
      if (candidate.info.role !== "user") continue
      if (input.alreadyIncludedIDs.has(candidate.info.id)) continue
      const messageBudget = Math.min(maxMessageChars, remainingTotal)
      const reservation = reserveUserMessage(candidate, messageBudget, retainedNotices)
      if (!reservation) continue
      selectedNewestFirst.push(reservation)
      remainingTotal -= reservation.chars
    }

    // Long filenames can exceed one turn's allowance. Spend only the surplus
    // after preserving every selected correction, including older turns.
    for (const { pending, retained } of selectedNewestFirst) {
      for (const { source, view, chars } of pending) {
        if (chars > remainingTotal) break
        retained.set(source, view)
        remainingTotal -= chars
      }
    }
    const result = selectedNewestFirst.map(({ message, retained }) => ({
      info: message.info,
      parts: message.parts.flatMap((part) => retained.get(part) ?? []),
    }))
    // Older summaries can cite a different session's uploads after a fork.
    // Replay only complete prefixes from the actual local user parts.
    for (; index > anchorIndex && remainingTotal > 0; index--) {
      const message = input.chronological[index]!
      if (message.info.role !== "user" || input.alreadyIncludedIDs.has(message.info.id)) continue
      const parts: Message.Part[] = []
      for (const { view, chars } of fileViews(message.parts)) {
        if (chars > remainingTotal) break
        parts.push(view)
        remainingTotal -= chars
      }
      if (parts.length) result.push({ info: message.info, parts })
    }
    return result.reverse()
  }
}
