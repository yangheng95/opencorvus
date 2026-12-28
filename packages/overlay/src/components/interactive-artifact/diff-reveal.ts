/**
 * Compute the minimal vertical scroll adjustment needed on a shared diff
 * viewport so the active search match clears both the top header and any
 * bottom CodeMirror search panel (e.g. `.cm-search` in narrow stacked diffs).
 */
export function computeStackedDiffRevealDelta(input: {
  matchTop: number
  matchBottom: number
  viewportTop: number
  viewportBottom: number
  obscuringBottomTop?: number
  marginPx?: number
}): number {
  const { matchTop, matchBottom, viewportTop, viewportBottom, obscuringBottomTop } = input
  if (
    !Number.isFinite(matchTop) ||
    !Number.isFinite(matchBottom) ||
    !Number.isFinite(viewportTop) ||
    !Number.isFinite(viewportBottom)
  ) {
    return 0
  }
  const effectiveBottom =
    obscuringBottomTop !== undefined && Number.isFinite(obscuringBottomTop)
      ? Math.min(viewportBottom, obscuringBottomTop)
      : viewportBottom
  const visibleHeight = effectiveBottom - viewportTop
  if (visibleHeight <= 0) return 0
  const matchHeight = Math.max(0, matchBottom - matchTop)
  const margin = Math.min(
    Math.max(0, input.marginPx ?? 12),
    Math.max(0, Math.floor((visibleHeight - matchHeight) / 2)),
  )
  const minTop = viewportTop + margin
  const maxBottom = effectiveBottom - margin
  if (matchBottom > maxBottom) {
    return Math.ceil(matchBottom - maxBottom)
  }
  if (matchTop < minTop) {
    return Math.floor(matchTop - minTop)
  }
  return 0
}
