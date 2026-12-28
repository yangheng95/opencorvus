/**
 * Pure geometry solver for revealing a PDF Find match across both the inner
 * `.msg-artifact-pdf` reading viewport and any vertically scrollable outer
 * `.msg-artifact-file__pdf-preview` split container (keeping a sticky Find bar
 * visible at the top of short panes).
 */
export interface PdfFindRevealInput {
  matchTop: number
  matchBottom: number
  matchLeft: number
  innerRectTop: number
  innerRectBottom: number
  innerRectLeft: number
  outerRectTop?: number
  outerRectBottom?: number
  outerScrollTop?: number
  outerMaxScrollTop?: number
  stickyFindHeight?: number
  leadMarginPx?: number
}

export interface PdfFindRevealPlan {
  outerScrollTopDelta: number
  innerScrollTopDelta: number
  innerScrollLeftDelta: number
}

export function computePdfFindRevealPlan(input: PdfFindRevealInput): PdfFindRevealPlan {
  const {
    matchTop,
    matchBottom,
    matchLeft,
    innerRectTop,
    innerRectBottom,
    innerRectLeft,
    outerRectTop,
    outerRectBottom,
    outerScrollTop = 0,
    outerMaxScrollTop = 0,
    stickyFindHeight = 0,
    leadMarginPx = 72,
  } = input

  if (
    !Number.isFinite(matchTop) ||
    !Number.isFinite(matchBottom) ||
    !Number.isFinite(innerRectTop) ||
    !Number.isFinite(innerRectBottom)
  ) {
    return { outerScrollTopDelta: 0, innerScrollTopDelta: 0, innerScrollLeftDelta: 0 }
  }

  let outerScrollTopDelta = 0
  let visibleTop = innerRectTop
  let visibleBottom = innerRectBottom

  if (
    outerRectTop !== undefined &&
    outerRectBottom !== undefined &&
    Number.isFinite(outerRectTop) &&
    Number.isFinite(outerRectBottom)
  ) {
    const stickyBottom = outerRectTop + Math.max(0, stickyFindHeight)
    const remainingOuterScroll = Math.max(0, outerMaxScrollTop - outerScrollTop)
    // When a short split pane has a scrollable outer preview container and the
    // non-sticky toolbar pushes the PDF viewport below the sticky Find bar,
    // scroll the outer container past the toolbar so the PDF opens directly
    // beneath the sticky Find bar.
    if (remainingOuterScroll > 0 && innerRectTop > stickyBottom) {
      outerScrollTopDelta = Math.min(innerRectTop - stickyBottom, remainingOuterScroll)
    }
    const shiftedInnerTop = innerRectTop - outerScrollTopDelta
    const shiftedInnerBottom = innerRectBottom - outerScrollTopDelta
    visibleTop = Math.max(shiftedInnerTop, stickyBottom)
    visibleBottom = Math.min(shiftedInnerBottom, outerRectBottom)
  }

  const visibleHeight = Math.max(0, visibleBottom - visibleTop)
  const matchHeight = Math.max(0, matchBottom - matchTop)
  const adaptiveLead =
    visibleHeight > 0
      ? Math.min(leadMarginPx, Math.max(8, Math.floor((visibleHeight - matchHeight) / 3)))
      : leadMarginPx

  const shiftedMatchTop = matchTop - outerScrollTopDelta
  const targetMatchTop = visibleTop + adaptiveLead
  const innerScrollTopDelta = shiftedMatchTop - targetMatchTop
  const innerScrollLeftDelta = Number.isFinite(matchLeft) && Number.isFinite(innerRectLeft)
    ? matchLeft - (innerRectLeft + 32)
    : 0

  return {
    outerScrollTopDelta,
    innerScrollTopDelta,
    innerScrollLeftDelta,
  }
}
