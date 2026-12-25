import { expect, test } from "bun:test"
import {
  advanceBenchmarkActivityWindow,
  auditMissionQuiescence,
  auditTaskOutcome,
  benchmarkActivitySignature,
  missionWorkflowEvidence,
} from "./contract"

function child(id: string, revision = 1, status = "running", sequence = 1, progress = 1) {
  const latest = { sequence, status: { type: "terminal", reason: "completed" } }
  return {
    task_id: id,
    board: {
      task: { id, status },
      executionProjection: {
        taskID: id,
        stopBoundaries: [],
        occurrences: [{ sessionID: id, inputMessageID: "input", latest, events: [latest] }],
      },
      goals: [{ goalID: "goal", revision: progress }],
      artifacts: [
        {
          taskID: id,
          id: "artifact",
          kind: "dispatch_lineage",
          locator: { catalog_revision: revision },
          payload: { dispatch_id: "dispatch", workflow_binding: { kind: "virtual_workflow", workflow_id: "review" } },
        },
      ],
    },
  }
}

function signature(...tasks: ReturnType<typeof child>[]) {
  return benchmarkActivitySignature({
    board: { launch_mode: "mission", tasks },
    transcript: [],
    trace: [],
    benchmarkEventCount: 0,
  })
}

test("Mission inactivity renews on a child artifact revision, occurrence, status, progress or membership", () => {
  const first = child("a")
  const second = child("b")
  const previousSignature = signature(first, second)
  expect(signature(second, first)).toBe(previousSignature)
  for (const observedSignature of [
    signature(first, child("b", 2)),
    signature(first, child("b", 1, "inactive")),
    signature(first, child("b", 1, "running", 2)),
    signature(first, child("b", 1, "running", 1, 2)),
    signature(first),
    signature(first, child("c")),
  ]) {
    expect(
      advanceBenchmarkActivityWindow({
        previousSignature,
        observedSignature,
        now: 100,
        currentDeadline: 120,
        inactivityMs: 50,
      }),
    ).toEqual({ changed: true, signature: observedSignature, deadline: 150 })
  }
})

test("Mission workflow evidence preserves each dispatch identity", () => {
  const task = child("a")
  task.board.artifacts.push({
    ...task.board.artifacts[0]!,
    id: "second",
    payload: { dispatch_id: "second", workflow_binding: { kind: "virtual_workflow", workflow_id: "repair" } },
  })
  expect(missionWorkflowEvidence([task]).selectedWorkflowIDs).toEqual([
    { task_id: "a", dispatch_id: "dispatch", workflow_id: "review" },
    { task_id: "a", dispatch_id: "second", workflow_id: "repair" },
  ])
})

test("Mission settlement reports the exact failed execution", () => {
  const task = child("a", 1, "inactive")
  const execution = task.board.executionProjection
  expect(
    auditMissionQuiescence({
      missionRecord: { interruptible: false, tasks: [{ id: "a" }] },
      missionStatus: {
        status: "inactive",
        tasks: [{ taskID: "a", status: "inactive", executionProjection: execution }],
      },
      taskBoards: [task],
    }),
  ).toMatchObject({ passed: true, task_count: 1 })
  execution.occurrences[0]!.latest.status.reason = "error"
  expect(auditTaskOutcome("inactive", [], execution)).toMatchObject({
    outcome: "invalid_terminal",
    execution_failures: [{ session_id: "a", input_message_id: "input", reason: "error" }],
  })
})

test("a new Mission child turn is scored independently of a settled stop", () => {
  const failed = { type: "terminal", reason: "aborted" }
  const done = { type: "terminal", reason: "completed" }
  const projection = {
    taskID: "a",
    stopBoundaries: [{ eventID: "stop", settledAt: 2 }],
    occurrences: [{ sessionID: "s", inputMessageID: "old", preparedAt: 1, events: [{ status: failed }] }],
  }
  expect(auditTaskOutcome("inactive", [], projection)).toMatchObject({ outcome: "invalid_terminal" })
  projection.occurrences.push({ sessionID: "s", inputMessageID: "new", preparedAt: 2, events: [{ status: done }] })
  expect(auditTaskOutcome("inactive", [], projection)).toMatchObject({ outcome: "completed" })
})
