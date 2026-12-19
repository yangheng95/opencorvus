export function goalCompactLabel(order: unknown, revision: unknown): string {
  const rawOrder = Number(order)
  const rawRevision = Number(revision)
  const safeOrder = Number.isFinite(rawOrder) ? Math.max(0, Math.trunc(rawOrder)) : 0
  const safeRevision = Number.isFinite(rawRevision) ? Math.max(1, Math.trunc(rawRevision)) : 1
  if (safeOrder <= 0) return `V${safeRevision}`
  return safeRevision > 1 ? `#G${safeOrder}·${safeRevision}` : `#G${safeOrder}`
}

export function goalCompactLabelForBoardGoal(goal: unknown, listIndex: number): string {
  const value = goal && typeof goal === "object" ? (goal as Record<string, unknown>) : {}
  const orderIndex = Number.isFinite(Number(value.orderIndex)) ? Number(value.orderIndex) : listIndex
  const revision = Number.isFinite(Number(value.revision)) ? Number(value.revision) : 1
  return goalCompactLabel(orderIndex + 1, revision)
}
