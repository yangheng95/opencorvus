import { describe, expect, test } from "bun:test"
import type { VisibleMessageWithParts } from "@opencorvus-ai/sdk"
import { extractChannelFieldErrors } from "../src/components/settings/ChannelsPanel.reads"
import { ApiError } from "../src/services/api"
import { latestTranscriptRunTiming } from "../src/services/conversation-projection"
import {
  accumulateTaskActiveElapsedFromEvents, recordSelectedTaskSseEventActivity, recordSelectedTaskSseSnapshot,
  selectedTaskSseActiveElapsedMs, taskRuntimeActivityKey,
} from "../src/services/task-runtime-activity"

const taskID = "round24-cl-03"
const task = { id: taskID, time: { started: 1_000 } }
const events = [
  { taskID, type: "task.created", emittedAt: 1_000 },
  { taskID, type: "task.settled", emittedAt: 11_000 },
  { taskID, type: "task.message", emittedAt: 20_000 },
  { taskID, type: "task.stop.settled", emittedAt: 21_000 },
]
const model = { modelID: "model", providerID: "provider" }
function user(created: number, sessionID = "root"): VisibleMessageWithParts {
  return {
    info: {
      id: String(created), orderKey: String(created), sessionID, role: "user", agent: "user", author: "user",
      model, time: { created },
    },
    parts: [],
  }
}
function assistant(created: number, completed: number): VisibleMessageWithParts {
  return {
    info: {
      id: String(created), orderKey: String(created), sessionID: "worker", role: "assistant",
      agent: "worker", author: "worker", parentID: "input", path: { cwd: "/project", root: "/project" },
      ...model, time: { created, completed },
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } }, cost: 0,
    },
    parts: [],
  }
}

describe("current task occurrence", () => {
  test("both transcript and event replay measure the second run at 1,000 ms", () => {
    const timing = latestTranscriptRunTiming([
      user(1_000), assistant(1_000, 11_000), user(20_000), assistant(20_000, 21_000), user(20_900, "worker"),
    ], "root")
    expect(timing).toEqual({ runStartedAt: 20_000, settledDurationMs: 1_000 })
    expect(accumulateTaskActiveElapsedFromEvents({ taskID, events, runStartedAt: timing.runStartedAt }))
      .toEqual({ elapsedMs: 1_000, observedAt: 21_000, active: false })
  })

  test("crossing intervals are clipped and parallel work and idle gaps are counted correctly", () => {
    expect(latestTranscriptRunTiming([
      assistant(19_000, 20_500), user(20_000), assistant(20_200, 20_600), assistant(21_000, 21_400),
    ], "root")).toEqual({ runStartedAt: 20_000, settledDurationMs: 1_000 })
    const crossing = [
      { taskID, type: "task.message", emittedAt: 19_000 },
      { taskID, type: "task.settled", emittedAt: 20_600 },
      { taskID, type: "task.message", emittedAt: 21_000 },
      { taskID: "other", type: "task.settled", emittedAt: 21_200 },
      { taskID, type: "task.settled", emittedAt: 21_400 },
    ]
    expect(accumulateTaskActiveElapsedFromEvents({ taskID, events: crossing.reverse(), runStartedAt: 20_000 }))
      .toEqual({ elapsedMs: 1_000, observedAt: 21_400, active: false })
  })

  test("running and settled hydration replace older maxima and keep the newest occurrence", () => {
    const key = taskRuntimeActivityKey({ taskID, startedAt: task.time.started })
    const earlier = { task, taskID, active: false, activityAt: 11_000, runStartedAt: 1_000, events: events.slice(0, 2) }
    recordSelectedTaskSseSnapshot(earlier)
    expect(selectedTaskSseActiveElapsedMs(key)).toBe(10_000)
    recordSelectedTaskSseSnapshot({ task, taskID, active: false, activityAt: 21_000, runStartedAt: 20_000, events })
    recordSelectedTaskSseSnapshot(earlier)
    expect(selectedTaskSseActiveElapsedMs(key)).toBe(1_000)
    recordSelectedTaskSseSnapshot({ task, taskID, active: true, activityAt: 30_000, runStartedAt: 30_000, events })
    expect(selectedTaskSseActiveElapsedMs(key)).toBe(0)
    recordSelectedTaskSseEventActivity({ task, taskID, event: events[3]! })
    recordSelectedTaskSseEventActivity({ task, taskID, event: { taskID, type: "task.settled", emittedAt: 30_250 } })
    expect(selectedTaskSseActiveElapsedMs(key)).toBe(250)
  })
})

describe("channel validation attribution", () => {
  const fields = [{ key: "token" }, { key: "enabled" }]
  const extract = (body: unknown) =>
    extractChannelFieldErrors(new ApiError(400, "config", body, {}, "PATCH"), "slack", fields)

  test("prose diagnostics belong to the form", () => {
    expect(extract({ message: "token expired", data: { message: "logging enabled" } })).toEqual({})
  })

  test("only matching channel field paths in either structured issue list own diagnostics", () => {
    expect(extract({
      error: [
        { path: ["channel", "telegram", "token"], message: "other token" },
        { path: ["token"], message: "token in another section" },
        { path: ["channel", "slack", "unknown"], message: "enabled" },
        { message: "token missing" },
        { path: ["channel", "slack", "token"], message: "  Invalid credential  " },
      ],
      data: { issues: [{ path: ["channel", "slack", "enabled"], message: "Expected a boolean" }] },
    })).toEqual({ token: "Invalid credential", enabled: "Expected a boolean" })
  })
})
