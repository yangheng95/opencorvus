/** Maximum absolute Unix seconds representable by an ECMAScript Date. */
export const CANDLESTICK_MAX_TIME = 8_640_000_000_000

export type CandlestickSeriesProjection<T> =
  | { kind: "series"; series: T[] }
  | { kind: "duplicate-time"; time: number; rows: [number, number] }
  | { kind: "time-out-of-range"; time: number; row: number; maxTime: number }

/** Adapt authored intervals to a native time axis without changing their source. */
export function projectCandlestickSeries<T extends { time: number }>(
  source: readonly T[],
): CandlestickSeriesProjection<T> {
  const firstRows = new Map<number, number>()
  for (const [index, point] of source.entries()) {
    if (!Number.isFinite(point.time) || Math.abs(point.time) > CANDLESTICK_MAX_TIME)
      return { kind: "time-out-of-range", time: point.time, row: index + 1, maxTime: CANDLESTICK_MAX_TIME }
    const first = firstRows.get(point.time)
    if (first !== undefined) return { kind: "duplicate-time", time: point.time, rows: [first, index + 1] }
    firstRows.set(point.time, index + 1)
  }
  return { kind: "series", series: [...source].sort((a, b) => a.time - b.time) }
}
