import type { VisibleTask } from "./board.types"

function taskStableKey(item: VisibleTask): string {
  const task = item?.task
  const key = task?.id || task?.requestID || ("requestID" in item && item.requestID)
  if (typeof key === "string" && key.trim()) return key
  throw new Error("task list item is missing stable id/requestID")
}

function taskContentSignature(item: VisibleTask): string {
  const signature = JSON.stringify(item)
  if (typeof signature === "string") return signature
  throw new Error(`task list item ${taskStableKey(item)} is not JSON serializable`)
}

export function reconcileTaskItems<T extends VisibleTask>(next: T[], previous: T[]): T[] {
  const previousByKey = new Map<string, { item: T; signature: string }>()
  for (const item of previous) {
    const key = taskStableKey(item)
    if (previousByKey.has(key)) throw new Error(`duplicate task list item id/requestID: ${key}`)
    previousByKey.set(key, { item, signature: taskContentSignature(item) })
  }

  const seen = new Set<string>()
  const reconciled = next.map((item) => {
    const key = taskStableKey(item)
    if (seen.has(key)) throw new Error(`duplicate task list item id/requestID: ${key}`)
    seen.add(key)
    const previousItem = previousByKey.get(key)
    if (previousItem?.signature === taskContentSignature(item)) return previousItem.item
    return item
  })

  if (reconciled.length === previous.length && reconciled.every((item, index) => item === previous[index])) {
    return previous
  }
  return reconciled
}

// ── Task list derived utilities ──

/**
 * Returns the authoritative global-task ordering timestamp.
 */
export function taskUpdatedAt(item: VisibleTask): number {
  const task = item?.task
  const updated = task?.time?.updated
  if (typeof updated === "number" && Number.isFinite(updated)) return updated
  throw new Error(`task list item ${task?.id || "<unknown>"} is missing task.time.updated`)
}

export function taskIDForGlobalOrder(item: VisibleTask): string {
  const taskID = item?.task?.id
  if (typeof taskID === "string" && taskID.trim() && taskID === taskID.trim()) return taskID
  throw new Error("global task list item is missing task.id")
}

/**
 * Match the backend's global-task order: updated time descending, then task
 * ID descending so equal timestamps retain the compound-cursor order.
 */
export function sortedTasks<T extends VisibleTask>(data: { tasks: T[] }): T[] {
  return [...data.tasks].sort((a, b) => {
    const updatedDelta = taskUpdatedAt(b) - taskUpdatedAt(a)
    if (updatedDelta !== 0) return updatedDelta
    const aID = taskIDForGlobalOrder(a)
    const bID = taskIDForGlobalOrder(b)
    return aID === bID ? 0 : aID < bID ? 1 : -1
  })
}
