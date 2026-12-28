import { isRecord } from "./tree/event-identity"
import { requireTimelineOrderKey } from "../utils/timeline-order"
import type { BoardSource } from "../store/board"

export const CONVERSATION_HISTORY_PAGE_LIMIT = 48

export type HistoryState = {
  oldestTimestamp: number | null
  oldestOrderKey: string | null
  oldestMessageID: string | null
  hasMore: boolean
  limit: number
}

export function requireNonnegativeInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`conversation payload ${name} must be a nonnegative safe integer`)
  return value
}

function cursorText(value: unknown, field: string): string | null {
  if (value === null) return null
  if (typeof value !== "string" || !value.trim() || value.trim() !== value)
    throw new Error(`conversation history ${field} invalid`)
  return value
}

export function parseHistoryState(raw: unknown): HistoryState {
  if (!isRecord(raw)) throw new Error("conversation hydrate missing history")
  const { hasMore } = raw
  if (typeof hasMore !== "boolean") throw new Error("Invalid history continuation flag")
  const oldestOrderKey = cursorText(raw.oldestOrderKey, "oldestOrderKey")
  const oldestMessageID = cursorText(raw.oldestMessageID ?? null, "oldestMessageID")
  if (oldestOrderKey !== null) requireTimelineOrderKey(oldestOrderKey, "conversation history")
  const limit = requireNonnegativeInteger(raw.limit, "history.limit")
  if (!limit) throw new Error("conversation history limit must be positive")
  const oldestTimestamp = raw.oldestTimestamp === null
    ? null
    : requireNonnegativeInteger(raw.oldestTimestamp, "history.oldestTimestamp")
  if ((oldestTimestamp === null) !== (oldestOrderKey === null) ||
      (oldestTimestamp === null && (hasMore || oldestMessageID !== null)))
    throw new Error("conversation history inconsistent cursor")
  return { oldestTimestamp, oldestOrderKey, oldestMessageID, hasMore, limit }
}

export type ConversationCursor = {
  before: number
  beforeOrderKey: string
  beforeID: string | null
}

export function olderCursor(raw: unknown): ConversationCursor | undefined {
  const history = parseHistoryState(raw)
  if (!history.hasMore) return
  if (history.oldestTimestamp === null || !history.oldestOrderKey) throw new Error("Missing conversation history cursor")
  return { before: history.oldestTimestamp, beforeOrderKey: history.oldestOrderKey, beforeID: history.oldestMessageID }
}

type ConversationHistoryPathInput = {
  directory: string
  limit?: number
  scope?: "session"
  member?: string
  afterEventSequence?: number
} & (ConversationCursor | { before?: undefined })

/** Select the canonical persisted-history route for the exact active source.
 * Task and Session pages share one cursor and response contract; only their
 * route family differs. */
export function conversationHistoryPath(source: BoardSource, input: ConversationHistoryPathInput): string {
  const prefix = source.kind === "task" ? "task" : "session"
  const params = new URLSearchParams({ directory: input.directory })
  if ("beforeOrderKey" in input) {
    params.set("before", String(input.before))
    params.set("before_order_key", input.beforeOrderKey)
    if (input.beforeID) params.set("before_id", input.beforeID)
  }
  if (input.afterEventSequence !== undefined) {
    if (source.kind !== "task") throw new Error("Event history requires a Task source")
    params.set("after_event_sequence", String(requireNonnegativeInteger(input.afterEventSequence, "after_event_sequence")))
  }
  if (input.scope) params.set("scope", input.scope)
  if (input.limit !== undefined) params.set("limit", String(input.limit))
  const endpoint = input.member ? `session/${encodeURIComponent(input.member)}` : "history"
  return `${prefix}/${encodeURIComponent(source.id)}/conversation/${endpoint}?${params.toString()}`
}
