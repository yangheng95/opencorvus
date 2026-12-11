import { expect, test } from "bun:test"
import {
  createExecutionCancellationOrigin,
  ExecutionCancellationError,
  isTaskWideCancellationReason,
} from "@/session/prompt/cancellation"

test("isTaskWideCancellationReason distinguishes Task/Mission/Process cancellation from wake-scoped aborts", () => {
  const makeError = (source: Parameters<typeof createExecutionCancellationOrigin>[0]["source"]) =>
    new ExecutionCancellationError({
      source: "session_prompt",
      message: `cancelled via ${source}`,
      origin: createExecutionCancellationOrigin({
        actor: "runtime",
        source,
        surface: "test",
        reason: `reason:${source}`,
      }),
    })

  for (const source of [
    "task.cancel",
    "task.delete",
    "task.archive",
    "panel.cancel_task",
    "orchestrator.cancel_task",
    "mission.abort",
    "mission.archive",
    "mission.delete",
    "project.delete",
    "process.shutdown",
  ] as const) {
    expect(isTaskWideCancellationReason(makeError(source))).toBe(true)
  }

  for (const source of [
    "orchestrator.inactivity",
    "orchestrator.abort_cascade",
    "session.abort",
    "runtime.prompt_owner",
  ] as const) {
    expect(isTaskWideCancellationReason(makeError(source))).toBe(false)
  }
  expect(isTaskWideCancellationReason(new Error("generic wake abort"))).toBe(false)
  expect(isTaskWideCancellationReason(undefined)).toBe(false)
})
