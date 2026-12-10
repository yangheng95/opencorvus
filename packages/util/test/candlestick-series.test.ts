import { expect, test } from "bun:test"
import { projectCandlestickSeries } from "../src/candlestick-series"

test("projects every original interval chronologically while retaining source order and optional volume", () => {
  const latest = { time: 30, open: 20.5, high: 20.535, low: 20.48, close: 20.515, volume: 15 }
  const earliest = { time: 10, open: 20, high: 20.035, low: 19.98, close: 20.015, volume: 0 }
  const middle = { time: 20, open: 20.2, high: 20.235, low: 20.18, close: 20.215 }
  const source = [latest, earliest, middle]
  expect({ projection: projectCandlestickSeries(source), source }).toStrictEqual({
    projection: { kind: "series", series: [earliest, middle, latest] },
    source: [latest, earliest, middle],
  })
})

test.each([{ source: [{ time: 10 }] }, { source: [{ time: 10 }, { time: 20 }, { time: 30 }] }])(
  "projects a valid single or chronological series completely: %j", ({ source }) => {
    expect(projectCandlestickSeries(source)).toStrictEqual({ kind: "series", series: [...source] })
  },
)

test.each([
  { source: [{ time: 30 }, { time: 10 }, { time: 10 }], time: 10, rows: [2, 3] },
  { source: [{ time: 30 }, { time: 10 }, { time: 20 }, { time: 30 }], time: 30, rows: [1, 4] },
  { source: [{ time: 10 }, { time: 10 }, { time: 10 }], time: 10, rows: [1, 2] },
])("identifies the first conflicting source rows without merging observations: %j", ({ source, time, rows }) => {
  expect(projectCandlestickSeries(source)).toStrictEqual({ kind: "duplicate-time", time, rows: [rows[0], rows[1]] })
})

test("projects the complete supported date boundary while preserving authored order", () => {
  const latest = { time: 8_640_000_000_000, volume: 0 }
  const earliest = { time: -8_640_000_000_000 }
  const middle = { time: 8_639_999_999_100, volume: 1 }
  const source = [latest, earliest, middle]
  expect({ projection: projectCandlestickSeries(source), source }).toStrictEqual({
    projection: { kind: "series", series: [earliest, middle, latest] },
    source: [latest, earliest, middle],
  })
})

test.each([
  { source: [{ time: 8_640_000_000_001 }], time: 8_640_000_000_001, row: 1 },
  { source: [{ time: -8_640_000_000_001 }], time: -8_640_000_000_001, row: 1 },
  { source: [{ time: 1 }, { time: Number.NaN }], time: Number.NaN, row: 2 },
  { source: [{ time: Number.POSITIVE_INFINITY }], time: Number.POSITIVE_INFINITY, row: 1 },
  { source: [{ time: Number.NEGATIVE_INFINITY }], time: Number.NEGATIVE_INFINITY, row: 1 },
  { source: [{ time: 1 }, { time: 9_000_000_000_000 }, { time: 9_000_000_000_900 }], time: 9_000_000_000_000, row: 2 },
])("identifies the first unsupported source date and its exact row: %j", ({ source, time, row }: {
  source: readonly { time: number }[]; time: number; row: number
}) => {
  const original = source.map((point) => ({ ...point }))
  expect({ projection: projectCandlestickSeries(source), source }).toStrictEqual({
    projection: { kind: "time-out-of-range", time, row, maxTime: 8_640_000_000_000 },
    source: original,
  })
})

test("reports the first encountered source problem for mixed date and duplicate cases", () => {
  expect([
    projectCandlestickSeries([{ time: 100 }, { time: 100 }, { time: 9_000_000_000_000 }]),
    projectCandlestickSeries([{ time: 100 }, { time: 9_000_000_000_000 }, { time: 100 }]),
  ]).toStrictEqual([
    { kind: "duplicate-time", time: 100, rows: [1, 2] },
    { kind: "time-out-of-range", time: 9_000_000_000_000, row: 2, maxTime: 8_640_000_000_000 },
  ])
})
