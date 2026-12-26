import { expect, test } from "bun:test"
import { Scheduler } from "@/scheduler"
import { InvalidAutomationRecurrenceError, Recurrence } from "@/scheduler/recurrence"

test("recurrence preserves phase over a long gap and excludes the exact next wall-clock occurrence", () => {
  const elapsed = "DTSTART:20000101T000001Z\nRRULE:FREQ=SECONDLY;INTERVAL=7"
  const start = Date.UTC(2000, 0, 1, 0, 0, 1)
  const cursor = start + 100_000_000 * 7000 + 1000
  expect(Recurrence.nextRun(elapsed, cursor)).toBe(cursor + 6000)
  const zoned = "DTSTART;TZID=Asia/Shanghai:20000101T080000\nRRULE:FREQ=MINUTELY;INTERVAL=5\nEXDATE:20260101T000500Z"
  expect(Recurrence.nextRun(zoned, Date.UTC(2026, 0, 1))).toBe(Date.UTC(2026, 0, 1, 0, 10))
  expect(Recurrence.withSuccessor(elapsed, cursor, read => read(cursor + 6000))).toBe(cursor + 13000)
})

test("weekday ordinals bind only to their allowed calendar periods", () => {
  const start = "DTSTART:20260101T000000Z\n"
  for (const body of ["DTSTART:20260102T000000Z\nRRULE:FREQ=DAILY", "RRULE:FREQ=MONTHLY;BYDAY=54MO",
    "RRULE:BYDAY=23MO;FREQ=DAILY", "RRULE:FREQ=YEARLY;BYDAY=1FR;BYWEEKNO=3"]) {
    expect(() => Recurrence.normalize(start + body)).toThrow(InvalidAutomationRecurrenceError)
  }
  expect(Recurrence.nextRun(start + "RRULE:FREQ=MONTHLY;BYDAY=-1FR", Date.UTC(2026, 0, 1))).toBe(Date.UTC(2026, 0, 30))
})

for (const expiry of [false, true]) {
  test("scheduler restores a draining registration once, deadline expired = " + expiry, async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const resumed = Promise.withResolvers<void>()
    let active = 0, peak = 0, runs = 0
    Scheduler.register({
      id: "generation-" + expiry, interval: 20, runAtStart: true,
      async run() {
        peak = Math.max(peak, ++active)
        if (++runs === 1) {
          started.resolve()
          await release.promise
        } else resumed.resolve()
        active--
      },
    })
    await started.promise
    const gate = Scheduler.acquireGlobalSettlementGate()
    const drain = Scheduler.disposeGlobal({ inactivityTimeoutMilliseconds: expiry ? 15 : 5000 })
    if (expiry) await expect(drain).rejects.toThrow("scheduler made no disposal progress")
    gate[Symbol.dispose]()
    await new Promise(resolve => setTimeout(resolve, 60))
    release.resolve()
    await gate.restored()
    if (!expiry) await drain
    await resumed.promise
    await Scheduler.disposeGlobal()
    expect({ peak, runs }).toEqual({ peak: 1, runs: 2 })
  })
}
