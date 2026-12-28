import type { Message } from "./message"
import { supersededAppContexts } from "@/interactive-artifact/mcp-app-interaction"
import { indexedUserParts, typedFileNote } from "./attachment-index"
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

  /** One gap, even when the two retained ranges belong to different Parts. */
  function textWindow(length: number, maxChars: number) {
    if (maxChars <= OMITTED_MARKER.length) return { head: maxChars, tailStart: length, marker: "" }
    const budget = maxChars - OMITTED_MARKER.length
    const headBudget = Math.floor(budget * 0.6)
    return { head: headBudget, tailStart: length - (budget - headBudget), marker: OMITTED_MARKER }
  }

  function textInWindow(text: string, offset: number, window: ReturnType<typeof textWindow>) {
    const end = offset + text.length
    if (end < window.head || offset >= window.tailStart) return text
    const head = sliceUtf16(text, 0, Math.max(0, window.head - offset))
    const tail = sliceUtf16(text, window.tailStart - offset)
    const gap = (offset === 0 || offset < window.head) && end >= window.head
    return head + (gap ? window.marker : "") + tail
  }

  /** UTF-16 surrogate-safe deterministic 60% head + 40% tail bounding. */
  export function boundText(text: string, maxChars: number): string {
    return text.length <= maxChars ? text : textInWindow(text, 0, textWindow(text.length, maxChars))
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
      const note = typedFileNote(part)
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
    const reservedText = textParts.reduce((sum, part) => sum + Math.min(part.text.length, MIN_SLICE_BUDGET), 0)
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
      return { retained, pending, chars: totalLen + chars }
    }

    // A caption can refer to the image immediately before it. Allocate by
    // length, but always replay each slice at its own source position.
    function keep(part: Message.TextPart, text: string) {
      if (!text) return
      retained.set(part, text === part.text ? part : { ...part, text })
      chars += text.length
    }
    if (reservedText <= budgetChars - chars) {
      const shortestFirst = textParts.toSorted((a, b) => a.text.length - b.text.length)
      for (const [index, part] of shortestFirst.entries()) {
        const share = Math.floor((budgetChars - chars) / (shortestFirst.length - index))
        keep(part, boundText(part.text, share))
      }
    } else {
      // Too little space for a useful excerpt of every Part. Spend only
      // one omission marker, keeping both ends in their original Parts.
      const window = textWindow(totalLen, budgetChars - chars)
      let offset = 0
      for (const part of textParts) {
        keep(part, textInWindow(part.text, offset, window))
        offset += part.text.length
      }
    }
    return { retained, pending, chars }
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

    // Resolve replacements before budgeting. An empty update consumes no
    // excerpt space but must still retire the prior selection at this cut.
    const superseded = supersededAppContexts(input.chronological)
    const selected = new Map<Message.WithParts, Reservation>()
    const retainedNotices = new Set<string>()
    let remainingTotal = maxTotalChars

    for (let index = endIndex; index > anchorIndex; index--) {
      if (selected.size >= maxMessages) break
      if (remainingTotal < MIN_SLICE_BUDGET) break
      const candidate = input.chronological[index]!
      if (candidate.info.role !== "user") continue
      if (superseded.size && candidate.parts.some(part => superseded.has(part))) continue
      if (input.alreadyIncludedIDs.has(candidate.info.id)) continue
      const messageBudget = Math.min(maxMessageChars, remainingTotal)
      const reservation = reserveUserMessage(candidate, messageBudget, retainedNotices)
      if (!reservation) continue
      selected.set(candidate, reservation)
      remainingTotal -= reservation.chars
    }

    // Revisit every eligible input in recency order. A file-only input
    // whose first label exceeded its initial allowance had no reservation.
    const result: Message.WithParts[] = []
    for (let index = endIndex; index > anchorIndex && (selected.size || remainingTotal > 0); index--) {
      const message = input.chronological[index]!
      if (message.info.role !== "user" || input.alreadyIncludedIDs.has(message.info.id)) continue
      const reservation = selected.get(message)
      if (reservation) selected.delete(message)
      const retained = reservation?.retained ?? new Map<Message.Part, Message.Part>()
      for (const { source, view, chars } of reservation?.pending ?? fileViews(message.parts)) {
        if (chars > remainingTotal) break
        retained.set(source, view)
        remainingTotal -= chars
      }
      if (retained.size) result.push({
        info: message.info,
        parts: message.parts.flatMap(part => retained.get(part) ?? []),
      })
    }
    return result.reverse()
  }
}
