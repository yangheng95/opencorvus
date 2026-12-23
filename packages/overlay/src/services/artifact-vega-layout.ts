export const VEGA_COMPACT_LAYOUT_WIDTH = 460
export const VEGA_TITLE_LIMIT_EXPRESSION =
  "containerSize()[0] > 0 ? max(160, containerSize()[0] - 88) : max(160, width)"

export function isCompactVegaLayout(measuredWidth: number, containerSized: boolean): boolean {
  return containerSized && measuredWidth > 0 && measuredWidth < VEGA_COMPACT_LAYOUT_WIDTH
}

export function artifactVegaResponsiveConfig(compact: boolean, containerSized: boolean): {
  title: { frame: "bounds"; limit?: { signal: string } }
  legend?: { orient: "bottom"; direction: "horizontal" }
} {
  return {
    title: containerSized
      ? { frame: "bounds", limit: { signal: VEGA_TITLE_LIMIT_EXPRESSION } }
      : { frame: "bounds" },
    ...(compact ? { legend: { orient: "bottom", direction: "horizontal" } } : {}),
  }
}
