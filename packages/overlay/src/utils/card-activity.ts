import { TODO_TOOLS, toolNameKey } from "./tool"
import { extractTodos } from "./todos"
import { timelineOrderKeyTime } from "./timeline-order"

export function activityHitTime(part: any, label: string): number {
  return timelineOrderKeyTime(part?.orderKey, label)
}

export function extractTodoList(part: any): any[] | null {
  if (!part || part.type !== "tool") return null
  const key = toolNameKey(part.tool || "")
  if (!TODO_TOOLS.has(key)) return null
  return extractTodos(part.state || {})
}
