import { expect, test } from "bun:test"
import { createLogTimestampFormatter, orderLogEntries, readLogClock } from "../src/utils/log-clock"

test("explicit UTC and fractional-hour offsets identify their exact original millisecond instant", () => {
  for (const [value, millisecond] of [
    ["2026-12-01T00:00:00.009Z", 9],
    ["2026-11-30T20:30:00.008-03:30", 8],
    ["2026-12-01T05:45:00.007+05:45", 7],
    ["2026-12-01T08:00:00.010+08:00", 10],
  ] as const) expect(readLogClock(value)).toEqual({ kind: "known", epochMs: Date.UTC(2026, 11, 1, 0, 0, 0, millisecond) })
})

test("the Unix epoch and a valid leap-day are known chronology", () => {
  expect(readLogClock("1970-01-01T00:00:00.000Z")).toEqual({ kind: "known", epochMs: 0 })
  expect(readLogClock("2024-02-29T12:34:56Z")).toEqual({ kind: "known", epochMs: Date.UTC(2024, 1, 29, 12, 34, 56) })
})

test("ambiguous, subject-only and invalid calendar clocks have the explicit unknown state", () => {
  for (const value of ["2026-12-01T08:00:00.010", { created: 100, updated: 200 }, "2026-02-30T00:00:00.000Z",
    "2026-13-01T00:00:00.000Z", "2026-12-01T25:00:00.000Z", "2026-12-01T00:00:00.000Z\n", ""])
    expect(readLogClock(value)).toEqual({ kind: "unknown" })
})

test("mixed explicit clocks sort by actual time with stable ties and original unknown order", () => {
  const entries = [
    { id: "B", ts: "2026-12-01T08:00:00.010+08:00" },
    { id: "A", ts: "2026-12-01T00:00:00.009Z" },
    { id: "D", ts: "2026-12-01T00:00:00.010Z" },
    { id: "C", ts: "2026-11-30T20:30:00.008-03:30" },
    { id: "E", ts: "2026-12-01T05:45:00.007+05:45" },
    { id: "F", ts: "2026-12-01T00:00:00.011+00:00" },
    { id: "LOCAL", ts: "2026-12-01T08:00:00.010" },
    { id: "SUBJECT", ts: "" },
  ]
  expect(orderLogEntries(entries)).toEqual([entries[4], entries[3], entries[1], entries[0], entries[2], entries[5], entries[6], entries[7]])
  expect(entries.map((entry) => entry.id)).toEqual(["B", "A", "D", "C", "E", "F", "LOCAL", "SUBJECT"])
})

test("locale formatters retain full milliseconds and the selected zone's real wall time", () => {
  const instant = "2026-12-01T00:00:00.009Z"
  for (const locale of ["zh-CN", "en-US"]) {
    const actual = createLogTimestampFormatter(locale, "Asia/Shanghai")(instant)!
    expect(actual).toContain(locale === "zh-CN" ? "2026/12/01" : "12/01/2026")
    expect(actual).toContain("08:00:00.009")
    expect(actual).toContain("GMT+8")
    const utc = createLogTimestampFormatter(locale, "UTC")(instant)!
    expect(utc).toContain(locale === "zh-CN" ? "00:00:00.009" : "12:00:00.009")
    expect(utc).toContain("GMT")
  }
})
