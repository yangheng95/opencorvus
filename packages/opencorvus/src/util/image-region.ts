export const IMAGE_REGION_SCALE = 1000

// A read covers every pixel touched by its half-open interval.
export function regionStartPixel(size: number, edge: number) {
  return Math.floor(size * edge / IMAGE_REGION_SCALE)
}

export function regionEndPixel(size: number, edge: number) {
  return Math.ceil(size * edge / IMAGE_REGION_SCALE)
}

/** Encode a nonempty pixel interval for the tightest covering read. */
export function normalizedImageInterval(size: number, start: number, end: number): [number, number] {
  const from = start * IMAGE_REGION_SCALE / size
  const to = end * IMAGE_REGION_SCALE / size
  // Round inward only when the reader's outward rounding recovers the edge.
  const left = regionStartPixel(size, Math.ceil(from)) === start ? Math.ceil(from) : Math.floor(from)
  const right = regionEndPixel(size, Math.floor(to)) === end ? Math.floor(to) : Math.ceil(to)
  if (left < right) return [left, right]

  // A thin mark can straddle one tick. Keep the cheaper adjoining interval.
  const before = start - regionStartPixel(size, left - 1)
  const after = regionEndPixel(size, right + 1) - end
  return before <= after ? [left - 1, right] : [left, right + 1]
}
