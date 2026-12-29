export type UsageAxisTick = {
  index: number
  align: "start" | "center" | "end"
}

/**
 * Choose axis tick indices that stay cleanly inside the visible bucket span.
 * When a chart scrolls horizontally (e.g. Today 24h or Month), selecting ticks
 * from [firstVisible, lastVisible] and inward-aligning the edge labels prevents
 * partial label clipping at either scroll boundary.
 */
export function selectUsageAxisTickIndices(input: {
  total: number
  firstVisible?: number
  lastVisible?: number
  maxTicks?: number
}): UsageAxisTick[] {
  const { total } = input
  if (total <= 0) return []
  const maxIndex = total - 1
  const start = Math.min(maxIndex, Math.max(0, Math.trunc(input.firstVisible ?? 0)))
  const end = Math.min(maxIndex, Math.max(start, Math.trunc(input.lastVisible ?? maxIndex)))
  if (start === end) return [{ index: start, align: "start" }]

  const span = end - start
  const maxTicks = Math.max(2, Math.trunc(input.maxTicks ?? 4))
  let raw: number[]
  if (maxTicks === 2 || span < 3) {
    raw = [start, end]
  } else if (maxTicks === 3 || span < 5) {
    raw = [start, start + Math.round(span / 2), end]
  } else {
    raw = [start, start + Math.round(span / 3), start + Math.round((span * 2) / 3), end]
  }
  const unique = [...new Set(raw)].sort((a, b) => a - b)
  return unique.map((index, position) => ({
    index,
    align: position === 0 ? "start" : position === unique.length - 1 ? "end" : "center",
  }))
}
