/**
 * Pure viewport-caret preservation helpers for CodeMirror workspace resize
 * transitions (e.g. collapsing an expanded code artifact back to its dock).
 */

export function isViewportRangeVisible(input: {
  scrollTop: number
  clientHeight: number
  itemTop: number
  itemBottom: number
  margin?: number
}): boolean {
  if (input.clientHeight <= 0) return false
  const margin = input.margin ?? 2
  return (
    input.itemBottom > input.scrollTop + margin &&
    input.itemTop < input.scrollTop + input.clientHeight - margin
  )
}

export function shouldRevealCaretAfterResize(input: {
  wasCaretVisible: boolean
  isCaretVisibleNow: boolean
  previousWidth: number
  previousHeight: number
  nextWidth: number
  nextHeight: number
}): boolean {
  if (!input.wasCaretVisible || input.isCaretVisibleNow) return false
  if (input.previousWidth <= 0 || input.previousHeight <= 0) return false
  if (input.nextWidth <= 0 || input.nextHeight <= 0) return false
  return Math.abs(input.nextHeight - input.previousHeight) > 2 || Math.abs(input.nextWidth - input.previousWidth) > 2
}
