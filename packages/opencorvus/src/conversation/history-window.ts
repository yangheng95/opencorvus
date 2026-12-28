import z from "zod"
import type { AgentExecutionOccurrence } from "@/orchestrator/task-event"
import { compareTimelineText, compareTimelineOrderKeys, requireTimelineEntityOrderKey } from "@/timeline/order"

export const CONVERSATION_TAIL_MESSAGE_LIMIT = 80
export const CONVERSATION_HISTORY_PAGE_LIMIT = 160
export const CONVERSATION_ACTIVITY_MEMBER_LIMIT = 24

function decimalPositiveInteger(schema: z.ZodNumber) {
  return z.preprocess((value) => (typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value), schema)
}

export const ConversationHydrationQuery = z.strictObject({
  tail_limit: decimalPositiveInteger(z.number().int().min(1).max(2000)).optional(),
})

export const ConversationHistoryFields = z.strictObject({
  before: decimalPositiveInteger(z.number().positive()).optional(),
  before_order_key: z.string().min(1).optional(),
  before_id: z.string().optional(),
  limit: decimalPositiveInteger(z.number().int().min(1).max(1000)).default(CONVERSATION_HISTORY_PAGE_LIMIT),
})

export function conversationHistoryCursor(query: z.output<typeof ConversationHistoryFields>, ctx: z.RefinementCtx) {
  if (query.before === undefined && query.before_order_key === undefined && query.before_id === undefined) return
  let before
  try {
    before = requireTimelineEntityOrderKey(query.before_order_key, "message", null)
  } catch {
    ctx.addIssue({ code: "custom", path: ["before_order_key"], message: "Expected a canonical message order key" })
    return z.NEVER
  }
  if (query.before !== before.timeCreated) {
    ctx.addIssue({ code: "custom", path: ["before"], message: "Timestamp must match before_order_key" })
  }
  if (query.before_id !== undefined && query.before_id !== before.id) {
    ctx.addIssue({ code: "custom", path: ["before_id"], message: "Message ID must match before_order_key" })
  }
  return before
}

export const ConversationHistoryQuery = ConversationHistoryFields.transform((query, ctx) => ({
  before: conversationHistoryCursor(query, ctx),
  limit: query.limit,
}))

type HistoryItem =
  | { info: { id: string; time: { created: number }; orderKey: string } }
  | { info: { id: string; time: { created: number } }; orderKey: string }
  | { id: string; timestamp: number; orderKey: string }

function historyCursor(item: HistoryItem) {
  const id = "info" in item ? item.info.id : item.id
  const orderKey = "orderKey" in item ? item.orderKey : item.info.orderKey
  if (!orderKey) throw new Error("conversation item " + (id || "<unknown>") + " missing orderKey")
  const timestamp = "info" in item ? item.info.time.created : item.timestamp
  return { id, orderKey, timestamp: Number.isFinite(timestamp) ? timestamp : 0 }
}

export function compareConversationItems(left: HistoryItem, right: HistoryItem): number {
  return compareTimelineOrderKeys(historyCursor(left).orderKey, historyCursor(right).orderKey)
}

export function conversationHistoryState(allTranscript: readonly HistoryItem[], visibleTranscript: readonly HistoryItem[], limit: number) {
  const visibleKeys = new Set(visibleTranscript.map(item => historyCursor(item).orderKey))
  let oldestItem: HistoryItem | null = null
  // Protected primary messages can precede gaps in the returned tail. Page from
  // the continuous covered suffix so those gaps remain reachable.
  let start = allTranscript.length
  while (start > 0 && visibleKeys.has(historyCursor(allTranscript[start - 1]).orderKey)) {
    oldestItem = allTranscript[--start]
  }
  return conversationHistoryBoundary(oldestItem, oldestItem != null && start > 0, limit)
}

export function conversationHistoryBoundary(oldestItem: HistoryItem | null | undefined, hasMore: boolean, limit: number) {
  const cursor = oldestItem && historyCursor(oldestItem)
  return {
    oldestTimestamp: cursor?.timestamp ?? null,
    oldestOrderKey: cursor?.orderKey ?? null,
    oldestMessageID: cursor?.id || null,
    hasMore,
    limit,
  }
}

/** Session keys follow all Message keys at the same millisecond. The oldest
 * page also owns errors anchored before the first Message was created. */
export function conversationHistoryEventWindow(
  history: ReturnType<typeof conversationHistoryBoundary>,
  before?: { timeCreated: number },
) {
  if (history.oldestTimestamp === null) return null
  return {
    from: history.hasMore ? history.oldestTimestamp : 0,
    before: before?.timeCreated,
  }
}

/** Descriptor rows and lifecycle-only rows arrive in different orders. */
export function conversationExecutionWindow(
  occurrences: readonly AgentExecutionOccurrence[],
  transcript: readonly { info: { id: string; parentID?: string } }[] = [],
) {
  const visible = new Set(transcript.map(({ info }) => info.parentID ?? info.id))
  const ordered = [...occurrences].sort((a, b) =>
    (a.preparedAt ?? 0) - (b.preparedAt ?? 0) || compareTimelineText(a.inputMessageID, b.inputMessageID))
  const last = new Map(ordered.map(row => [row.sessionID, row]))
  return ordered.filter((row, i) =>
    i >= ordered.length - CONVERSATION_TAIL_MESSAGE_LIMIT ||
    last.get(row.sessionID) === row || visible.has(row.inputMessageID) ||
    !row.latest || row.latest.status.type === "streaming" || row.latest.status.type === "retry")
}
