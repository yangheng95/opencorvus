export const SCROLL_OVERFLOW_BOTTOM_THRESHOLD_PX = 8

export interface ScrollOverflowMetrics {
  scrollHeight: number
  scrollTop: number
  clientHeight: number
}

/**
 * Determine whether a scroll container currently has meaningful content below
 * its visible bottom edge, so jump-to-latest controls never render for a
 * zero-distance scroll range.
 */
export function hasScrollableContentBelow(
  metrics: ScrollOverflowMetrics,
  threshold = SCROLL_OVERFLOW_BOTTOM_THRESHOLD_PX,
): boolean {
  if (metrics.clientHeight <= 0) return false
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight > threshold
}

export interface ScrollOverflowObserver {
  measure: () => boolean
  dispose: () => void
}

/**
 * Observe whether a scroll container has scrollable content below the fold
 * across scroll events, container/layout resizes, and DOM/disclosure updates.
 */
export function observeScrollableContentBelow(
  el: HTMLElement,
  onChange: (below: boolean) => void,
  threshold = SCROLL_OVERFLOW_BOTTOM_THRESHOLD_PX,
): ScrollOverflowObserver {
  let disposed = false
  let frame = 0
  let last: boolean | undefined

  const measure = (): boolean => {
    const next = el.isConnected ? hasScrollableContentBelow(el, threshold) : false
    if (next !== last) {
      last = next
      onChange(next)
    }
    return next
  }

  const schedule = () => {
    if (disposed || frame) return
    frame = window.requestAnimationFrame(() => {
      frame = 0
      if (!disposed) measure()
    })
  }

  const onScroll = () => {
    measure()
  }
  el.addEventListener("scroll", onScroll, { passive: true })

  const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : undefined
  resizeObserver?.observe(el)

  const mutationObserver = typeof MutationObserver !== "undefined" ? new MutationObserver(schedule) : undefined
  mutationObserver?.observe(el, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["open", "hidden", "aria-expanded", "data-expanded", "style", "class"],
  })

  measure()
  schedule()

  return {
    measure: () => {
      const value = measure()
      schedule()
      return value
    },
    dispose: () => {
      disposed = true
      if (frame) {
        window.cancelAnimationFrame(frame)
        frame = 0
      }
      el.removeEventListener("scroll", onScroll)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
    },
  }
}
