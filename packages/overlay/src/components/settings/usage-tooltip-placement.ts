export type UsageActivityTooltipPlacement = "top" | "bottom" | "left" | "right"

/**
 * Choose a tooltip placement for usage activity buckets so tooltips remain
 * inside the plot region and never cover the period selector controls above
 * non-year bar charts.
 */
export function resolveUsageActivityTooltipPlacement(input: {
  isYear: boolean
  gridRow: number
  columnIndex: number
  columnCount: number
}): UsageActivityTooltipPlacement {
  if (input.isYear) {
    return input.gridRow <= 2 ? "bottom" : "top"
  }
  const midpoint = Math.floor(Math.max(1, input.columnCount) / 2)
  return input.columnIndex >= midpoint ? "left" : "right"
}
