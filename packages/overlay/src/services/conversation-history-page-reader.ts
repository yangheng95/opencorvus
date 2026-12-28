import type { TaskConversationHistoryResponse, TaskConversationSessionResponse } from "@opencorvus-ai/sdk"
import { requireNonnegativeInteger } from "./conversation-history-path"

type TaskWindow = TaskConversationHistoryResponse | TaskConversationSessionResponse
type HistoryEvent = TaskWindow["events"][number]

/** Only events advance inside a message window. Never publish a partially drained page. */
export async function readTaskHistoryWindow<T extends TaskWindow>(
  taskID: string,
  read: (afterEventSequence?: number) => Promise<T>,
  assertActive: () => void,
): Promise<T> {
  const events = new Map<string, HistoryEvent>()
  let first: T | undefined
  let cursor: number | undefined
  for (;;) {
    assertActive()
    const page = await read(cursor)
    assertActive()
    first ??= page
    if (first.history.oldestOrderKey !== page.history.oldestOrderKey ||
        first.history.oldestMessageID !== page.history.oldestMessageID ||
        first.history.oldestTimestamp !== page.history.oldestTimestamp) {
      throw new Error("Task history window changed during event pagination")
    }
    for (const event of page.events) {
      if (!event.event_id || event.task_id !== taskID) throw new Error("Task history event identity mismatch")
      requireNonnegativeInteger(event.sequence, "event.sequence")
      events.set(event.event_id, event)
    }
    if (page.nextEventSequence == null) break
    const next = requireNonnegativeInteger(page.nextEventSequence, "nextEventSequence")
    if (next <= (cursor ?? 0)) throw new Error("Task history event cursor did not advance")
    cursor = next
  }
  return { ...first, events: [...events.values()].sort((a, b) => a.sequence - b.sequence), nextEventSequence: null }
}

/** The scroll reader and explicit navigation join the same source-owned page request. */
export class ConversationHistoryPageReader {
  private active: { scope: string; promise: Promise<boolean> } | undefined

  read(scope: string, load: () => Promise<boolean>): Promise<boolean> {
    if (this.active?.scope === scope) return this.active.promise
    const request = { scope, promise: Promise.resolve().then(load) }
    request.promise = request.promise.finally(() => {
      if (this.active === request) this.active = undefined
    })
    this.active = request
    return request.promise
  }
}
