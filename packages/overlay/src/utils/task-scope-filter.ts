export type TaskAcceptanceFilter = "all" | "pending" | "accepted"

export interface AcceptanceTrackableItem {
  acceptance: { accepted: boolean }
}

export function filterByAcceptance<T extends AcceptanceTrackableItem>(
  items: readonly T[],
  filter: TaskAcceptanceFilter,
): T[] {
  if (filter === "all") return [...items]
  const wantAccepted = filter === "accepted"
  return items.filter((item) => Boolean(item.acceptance?.accepted) === wantAccepted)
}

export function countAcceptanceStates(items: readonly AcceptanceTrackableItem[]): {
  all: number
  pending: number
  accepted: number
} {
  let accepted = 0
  for (const item of items) {
    if (item.acceptance?.accepted) accepted += 1
  }
  return {
    all: items.length,
    accepted,
    pending: items.length - accepted,
  }
}
