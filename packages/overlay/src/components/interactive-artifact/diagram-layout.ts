export interface DiagramDisplayMetrics {
  explicit: boolean
  width: number
  height: number
}

export interface DiagramScrollAnchor {
  rightPinned: boolean
  bottomPinned: boolean
  centerX: number
  centerY: number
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

/**
 * Capture a logical viewport reading anchor while in Actual Size mode so
 * expanding and collapsing the enclosing workspace restores right-edge pans
 * or visible center instead of leaving the clamped expanded offset behind.
 */
export function captureDiagramScrollAnchor(input: {
  scrollLeft: number
  scrollTop: number
  clientWidth: number
  clientHeight: number
  scrollWidth: number
  scrollHeight: number
  edgeTolerance?: number
}): DiagramScrollAnchor {
  const tol = input.edgeTolerance ?? 6
  const maxLeft = Math.max(0, input.scrollWidth - input.clientWidth)
  const maxTop = Math.max(0, input.scrollHeight - input.clientHeight)
  return {
    rightPinned: maxLeft > 0 && input.scrollLeft >= maxLeft - tol,
    bottomPinned: maxTop > 0 && input.scrollTop >= maxTop - tol,
    centerX: input.scrollLeft + input.clientWidth / 2,
    centerY: input.scrollTop + input.clientHeight / 2,
  }
}

export function resolveDiagramResizeScroll(input: {
  anchor: DiagramScrollAnchor
  clientWidth: number
  clientHeight: number
  scrollWidth: number
  scrollHeight: number
}): { left: number; top: number } {
  const maxLeft = Math.max(0, input.scrollWidth - input.clientWidth)
  const maxTop = Math.max(0, input.scrollHeight - input.clientHeight)
  const left = input.anchor.rightPinned
    ? maxLeft
    : Math.max(0, Math.min(maxLeft, Math.round(input.anchor.centerX - input.clientWidth / 2)))
  const top = input.anchor.bottomPinned
    ? maxTop
    : Math.max(0, Math.min(maxTop, Math.round(input.anchor.centerY - input.clientHeight / 2)))
  return { left, top }
}
