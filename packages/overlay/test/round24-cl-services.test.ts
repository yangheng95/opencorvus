import { describe, expect, test } from "bun:test"
import { extractChannelFieldErrors } from "../src/services/config"
import { ApiError } from "../src/services/api"
import { parseTaskActivity } from "../src/services/conversation-decode"
import {
  recordSelectedTaskSseEventActivity, recordSelectedTaskSseSnapshot, selectedTaskSseActiveElapsedMs, taskRuntimeActivityKey,
} from "../src/services/task-runtime-activity"

test("timing validation reports an impossible active interval before applying a snapshot", () => {
  expect(() => parseTaskActivity({ active: true, runStartedAt: 100, observedAt: 200, elapsedMs: 101 }))
    .toThrow("Invalid task activity interval")
})

test("cold hydration retains the current Task clock across a short page, resumption and settlement", () => {
  const taskID = "round24-cl-03"
  const task = { id: taskID, time: { started: 1_000 }, status: "running" }
  const key = taskRuntimeActivityKey({ taskID, startedAt: task.time.started })
  const earlier = {
    task, taskID, activityAt: 11_000,
    activity: { runStartedAt: 1_000, elapsedMs: 10_000, observedAt: 11_000, active: false },
  }
  recordSelectedTaskSseSnapshot(earlier)
  expect(selectedTaskSseActiveElapsedMs(key)).toBe(10_000)
  recordSelectedTaskSseSnapshot({
    task, taskID, activityAt: 21_000,
    activity: { runStartedAt: 20_000, elapsedMs: 400, observedAt: 20_400, active: true },
  })
  recordSelectedTaskSseSnapshot(earlier)
  expect(selectedTaskSseActiveElapsedMs(key)).toBe(1_000)
  const event = (type: string, emittedAt: number) =>
    recordSelectedTaskSseEventActivity({ task, taskID, event: { taskID, type, emittedAt } })
  event("task.stop.settled", 19_000)
  event("task.settled", 21_250)
  expect(selectedTaskSseActiveElapsedMs(key)).toBe(1_250)
  event("task.message", 30_000)
  event("task.stop.settled", 30_250)
  expect(selectedTaskSseActiveElapsedMs(key)).toBe(1_500)
})

describe("channel validation attribution", () => {
  const fields = [{ key: "token" }, { key: "enabled" }]
  const extract = (body: unknown) =>
    extractChannelFieldErrors(new ApiError(400, "config", body, {}, "PATCH"), "slack", fields)

  test("matching channel paths attribute structured field errors alongside form diagnostics", () => {
    expect(extract({
      message: "token expired",
      error: [
        { path: ["channel", "telegram", "token"], message: "other token" },
        { path: ["token"], message: "token in another section" },
        { path: ["channel", "slack", "unknown"], message: "enabled" },
        { message: "token missing" },
        { path: ["channel", "slack", "token"], message: "  Invalid credential  " },
      ],
      data: {
        message: "logging enabled",
        issues: [{ path: ["channel", "slack", "enabled"], message: "Expected a boolean" }],
      },
    })).toEqual({ token: "Invalid credential", enabled: "Expected a boolean" })
  })
})
