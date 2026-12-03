export type CandlestickSeriesProjection<T> =
  | { kind: "series"; series: T[] }
  | { kind: "duplicate-time"; time: number; rows: [number, number] }

/** Adapt authored intervals to a native time axis without changing their source. */
export function projectCandlestickSeries<T extends { time: number }>(
  source: readonly T[],
): CandlestickSeriesProjection<T> {
  const firstRows = new Map<number, number>()
  for (const [index, point] of source.entries()) {
    const first = firstRows.get(point.time)
    if (first !== undefined) return { kind: "duplicate-time", time: point.time, rows: [first, index + 1] }
    firstRows.set(point.time, index + 1)
  }
  return { kind: "series", series: [...source].sort((a, b) => a.time - b.time) }
}
