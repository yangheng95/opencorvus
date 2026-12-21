import type { CardPart } from "./message-part"
import { TODO_TOOLS, toolNameKey } from "./tool"
import { extractTodos, type TodoItem } from "./todos"
import { timelineOrderKeyTime } from "./timeline-order"

export function activityHitTime(part: CardPart, label: string): number {
  return timelineOrderKeyTime(part?.orderKey, label)
}

export function extractTodoList(part: CardPart): TodoItem[] | null {
  if (!part || part.type !== "tool") return null
  const key = toolNameKey(part.tool || "")
  if (!TODO_TOOLS.has(key)) return null
  return extractTodos(part.state || {})
}
