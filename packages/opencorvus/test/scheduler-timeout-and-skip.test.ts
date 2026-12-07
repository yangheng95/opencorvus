import { afterEach, describe, expect, test } from "bun:test"
import { Scheduler, SchedulerTaskTimeoutError } from "@/scheduler"
import { Log } from "@/util/log"

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition did not settle in time")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

type LogRecord = {
  level?: string
  service?: string
  message?: string
  data?: Record<string, unknown>
}

async function readSchedulerLogRecords(taskID: string): Promise<LogRecord[]> {
  await Log.flush()
  const { lines } = await Log.read({ lines: 200 })
  return lines
    .map((line) => {
      try {
        return JSON.parse(line) as LogRecord
      } catch {
        return undefined
      }
    })
    .filter(
      (record): record is LogRecord =>
        record !== undefined && record.service === "scheduler" && record.data?.id === taskID,
    )
}

afterEach(async () => {
  await Scheduler.disposeGlobal()
})

describe("scheduler per-run timeout and skipped tick diagnostics", () => {
  test("aborts a stalled run after runTimeoutMs, logs timeout and skipped ticks, and runs the coalesced retry", async () => {
    await Log.init({ print: false, dev: true, level: "INFO" })
    const taskID = `test.scheduler.timeout.${Date.now()}`
    const outcomes: string[] = []
    let abortReason: unknown
    let runCount = 0

    Scheduler.register({
      id: taskID,
      interval: 25,
      runAtStart: true,
      runTimeoutMs: 90,
      run: async (signal) => {
        runCount += 1
        if (runCount === 1) {
          await new Promise<void>((_resolve, reject) => {
            if (signal.aborted) {
              abortReason = signal.reason
              reject(signal.reason)
              return
            }
            signal.addEventListener(
              "abort",
              () => {
                abortReason = signal.reason
                outcomes.push("first-aborted")
                reject(signal.reason)
              },
              { once: true },
            )
          })
          return
        }
        outcomes.push("second-completed")
      },
    })

    await waitFor(() => outcomes.includes("second-completed"), 5_000)
    await Scheduler.disposeGlobal()

    expect(outcomes.slice(0, 2)).toEqual(["first-aborted", "second-completed"])
    expect(abortReason).toBeInstanceOf(SchedulerTaskTimeoutError)
    const timeoutError = abortReason as SchedulerTaskTimeoutError
    expect({ taskID: timeoutError.taskID, timeoutMilliseconds: timeoutError.timeoutMilliseconds }).toEqual({
      taskID,
      timeoutMilliseconds: 90,
    })

    const records = await readSchedulerLogRecords(taskID)
    const skipWarn = records.find(
      (record) => record.message === "scheduled task tick skipped while previous run is still active",
    )
    const timeoutErr = records.find((record) => record.message === "scheduled task run timed out")

    expect(skipWarn).toBeDefined()
    expect(skipWarn?.level).toBe("warn")
    expect(skipWarn?.data?.state).toBe("active")
    expect(skipWarn?.data?.intervalMs).toBe(25)
    expect(Number(skipWarn?.data?.skippedTicks)).toBeGreaterThanOrEqual(1)

    expect(timeoutErr).toBeDefined()
    expect(timeoutErr?.level).toBe("error")
    expect(timeoutErr?.data?.timeoutMs).toBe(90)
  }, 15_000)

  test("allows explicit runTimeoutMs: null for long-lived orchestrator polls while still logging skipped ticks", async () => {
    await Log.init({ print: false, dev: true, level: "INFO" })
    const taskID = `test.scheduler.unbounded.${Date.now()}`
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let runCount = 0

    Scheduler.register({
      id: taskID,
      interval: 25,
      runAtStart: true,
      runTimeoutMs: null,
      run: async () => {
        runCount += 1
        if (runCount === 1) {
          started.resolve()
          await release.promise
        }
      },
    })

    await started.promise
    await waitFor(() => false, 80).catch(() => undefined)
    release.resolve()
    await waitFor(() => runCount >= 2, 5_000)
    await Scheduler.disposeGlobal()

    const records = await readSchedulerLogRecords(taskID)
    const skipWarn = records.find(
      (record) => record.message === "scheduled task tick skipped while previous run is still active",
    )
    expect(skipWarn).toBeDefined()
    expect(skipWarn?.level).toBe("warn")
    expect(skipWarn?.data?.timedOut).toBe(false)
    expect(Number(skipWarn?.data?.skippedTicks)).toBeGreaterThanOrEqual(1)
  }, 15_000)

  test("rejects non-positive or non-integer scheduler intervals and per-run timeouts", () => {
    for (const invalidInterval of [0, -100, 12.5, Number.NaN]) {
      expect(() =>
        Scheduler.register({
          id: `test.scheduler.invalid-interval.${String(invalidInterval)}`,
          interval: invalidInterval,
          runAtStart: false,
          run: async () => {},
        }),
      ).toThrow(/Invalid scheduler interval/)
    }

    for (const invalidTimeout of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        Scheduler.register({
          id: `test.scheduler.invalid-timeout.${String(invalidTimeout)}`,
          interval: 1_000,
          runAtStart: false,
          runTimeoutMs: invalidTimeout,
          run: async () => {},
        }),
      ).toThrow(/Invalid scheduler per-run timeout/)
    }

    expect(Scheduler.DEFAULT_RUN_TIMEOUT_MILLISECONDS).toBeGreaterThan(0)
  })
})
