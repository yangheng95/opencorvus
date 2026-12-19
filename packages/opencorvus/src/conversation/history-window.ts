import z from "zod"
import type { AgentExecutionOccurrence } from "@/orchestrator/task-event"
import { compareTimelineText, compareTimelineOrderKeys, requireTimelineEntityOrderKey } from "@/timeline/order"

export const CONVERSATION_TAIL_MESSAGE_LIMIT = 80
export const CONVERSATION_HISTORY_PAGE_LIMIT = 160
export const CONVERSATION_ACTIVITY_MEMBER_LIMIT = 24

export const ConversationHydrationQuery = z.object({
  tail_limit: z.coerce.number().int().min(1).max(2000).optional(),
})

export const ConversationHistoryFields = z.object({
  before: z.coerce.number().positive().optional(),
  before_order_key: z.string().min(1).optional(),
  before_id: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(CONVERSATION_HISTORY_PAGE_LIMIT),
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

function conversationItemTimestamp(item: any): number {
  const value =
    typeof item?.timestamp === "number"
      ? item.timestamp
      : typeof item?.info?.time?.created === "number"
        ? item.info.time.created
        : 0
  return Number.isFinite(value) ? value : 0
}

function conversationItemID(item: any): string {
  return String(item?.info?.id || item?.id || "")
}

function conversationItemOrderKey(item: any): string {
  const key =
    typeof item?.orderKey === "string"
      ? item.orderKey
      : typeof item?.info?.orderKey === "string"
        ? item.info.orderKey
        : ""
  if (!key) throw new Error(`conversation item ${conversationItemID(item) || "<unknown>"} missing orderKey`)
  return key
}

export function compareConversationItems(left: any, right: any): number {
  return compareTimelineOrderKeys(conversationItemOrderKey(left), conversationItemOrderKey(right))
}

export function conversationHistoryState(allTranscript: any[], visibleTranscript: any[], limit: number) {
  const visibleKeys = new Set(visibleTranscript.map(conversationItemOrderKey))
  let oldestItem: any = null
  // Protected primary messages can precede gaps in the returned tail. Page from
  // the continuous covered suffix so those gaps remain reachable.
  let start = allTranscript.length
  while (start > 0 && visibleKeys.has(conversationItemOrderKey(allTranscript[start - 1]))) {
    oldestItem = allTranscript[--start]
  }
  return conversationHistoryBoundary(oldestItem, oldestItem != null && start > 0, limit)
}

export function conversationHistoryBoundary(oldestItem: any, hasMore: boolean, limit: number) {
  return {
    oldestTimestamp: oldestItem ? conversationItemTimestamp(oldestItem) : null,
    oldestOrderKey: oldestItem ? conversationItemOrderKey(oldestItem) : null,
    oldestMessageID: oldestItem ? conversationItemID(oldestItem) || null : null,
    hasMore,
    limit,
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
