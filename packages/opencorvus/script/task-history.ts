import z from "zod"
import { CONVERSATION_HISTORY_PAGE_LIMIT, ConversationHistoryQuery } from "../src/conversation/history-window"
import { compareTimelineOrderKeys } from "../src/timeline/order"

export const TranscriptPage = z.array(
  z.looseObject({
    info: z.looseObject({
      id: z.string().min(1),
      sessionID: z.string().min(1),
      role: z.string(),
      orderKey: z.string(),
      time: z.looseObject({ created: z.number(), completed: z.number().optional() }),
      tokens: z
        .looseObject({
          input: z.number(),
          output: z.number(),
          reasoning: z.number(),
          total: z.number().optional(),
          cache: z.object({ read: z.number(), write: z.number() }),
        })
        .optional(),
      agent: z.string().optional(),
      providerID: z.string().optional(),
      parentID: z.string().optional(),
      acceptedInputMessageIDs: z.array(z.string()).optional(),
      extra: z
        .looseObject({
          task_root_message: z.looseObject({ origin: z.string().optional(), kind: z.string().optional() }).optional(),
        })
        .optional(),
    }),
    parts: z.array(z.looseObject({ type: z.string(), id: z.string(), text: z.string().optional() })),
  }),
)

export async function collectTaskHistory(taskID: string, read: (route: string) => Promise<unknown>) {
  const pages: z.infer<typeof TranscriptPage>[] = []
  const seen = new Set<string>()
  const query = new URLSearchParams({ limit: String(CONVERSATION_HISTORY_PAGE_LIMIT) })
  for (;;) {
    const page = TranscriptPage.parse(await read("/task/" + encodeURIComponent(taskID) + "/transcript?" + query))
    let previous: string | undefined
    for (const { info } of page) {
      if (seen.has(info.id) || (previous && compareTimelineOrderKeys(previous, info.orderKey) >= 0))
        throw new Error("Task history repeated or unordered")
      seen.add(info.id)
      previous = info.orderKey
    }
    if (previous && pages.length && compareTimelineOrderKeys(previous, pages.at(-1)![0].info.orderKey) >= 0)
      throw new Error("Task history cursor did not advance")
    pages.push(page)
    if (page.length < CONVERSATION_HISTORY_PAGE_LIMIT) return pages.reverse().flat()
    const { id, orderKey, time } = page[0].info
    query.set("before", String(time.created))
    query.set("before_order_key", orderKey)
    query.set("before_id", id)
    ConversationHistoryQuery.parse(Object.fromEntries(query))
  }
}
