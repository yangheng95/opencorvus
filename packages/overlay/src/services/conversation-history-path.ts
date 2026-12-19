import type { BoardSource } from "../store/board"

export const CONVERSATION_HISTORY_PAGE_LIMIT = 48

export type HistoryState = {
  oldestTimestamp: number | null
  oldestOrderKey: string | null
  oldestMessageID: string | null
  hasMore: boolean
  limit: number
}

export function parseHistoryState(raw: any): HistoryState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("conversation hydrate missing history")
  }
  const oldestRaw = raw.oldestTimestamp
  const oldestTimestamp = oldestRaw === null || oldestRaw === undefined ? null : Number(oldestRaw)
  if (oldestTimestamp !== null && !Number.isFinite(oldestTimestamp)) {
    throw new Error(`conversation history oldestTimestamp invalid: ${JSON.stringify(raw)}`)
  }
  const oldestOrderKey =
    typeof raw.oldestOrderKey === "string" && raw.oldestOrderKey.trim() ? raw.oldestOrderKey.trim() : null
  if (raw.hasMore === true && !oldestOrderKey) {
    throw new Error(`conversation history oldestOrderKey required when hasMore=true: ${JSON.stringify(raw)}`)
  }
  const limit = Number(raw.limit)
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error(`conversation history limit invalid: ${JSON.stringify(raw)}`)
  }
  return {
    oldestTimestamp,
    oldestOrderKey,
    oldestMessageID: typeof raw.oldestMessageID === "string" && raw.oldestMessageID ? raw.oldestMessageID : null,
    hasMore: raw.hasMore === true,
    limit,
  }
}

export type ConversationCursor = {
  before: number
  beforeOrderKey: string
  beforeID: string | null
}

export function olderCursor(raw: unknown): ConversationCursor | undefined {
  const history = parseHistoryState(raw)
  if (!history.hasMore) return
  if (!history.oldestTimestamp || !history.oldestOrderKey) throw new Error("Missing conversation history cursor")
  return { before: history.oldestTimestamp, beforeOrderKey: history.oldestOrderKey, beforeID: history.oldestMessageID }
}

type ConversationHistoryPathInput = {
  directory: string
  limit?: number
  scope?: "session"
  member?: string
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
  if (input.scope) params.set("scope", input.scope)
  if (input.limit !== undefined) params.set("limit", String(input.limit))
  const endpoint = input.member ? `session/${encodeURIComponent(input.member)}` : "history"
  return `${prefix}/${encodeURIComponent(source.id)}/conversation/${endpoint}?${params.toString()}`
}
