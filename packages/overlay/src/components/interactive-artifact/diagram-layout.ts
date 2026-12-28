export interface DiagramDisplayMetrics {
  explicit: boolean
  width: number
  height: number
}

/**
 * Resolve Mermaid diagram viewport metrics for Fit vs Actual Size modes.
 * Fit view must always present the complete diagram viewBox inside the
 * container without forcing horizontal overflow; Actual Size renders 1:1.
 */
export function resolveDiagramDisplayMetrics(input: {
  naturalSize: boolean
  dimensions: { width: number; height: number } | undefined
}): DiagramDisplayMetrics | undefined {
  const size = input.dimensions
  if (!size || size.width <= 0 || size.height <= 0) return undefined
  return {
    explicit: input.naturalSize,
    width: size.width,
    height: size.height,
  }
}
