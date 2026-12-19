import { expect, test } from "bun:test"
import { eventProperties } from "../src/services/task-runtime-activity"
import { activityHitTime, extractTodoList } from "../src/utils/card-activity"
import { testPartOrderKey } from "./fixtures/timeline-order"

test("runtime events retain the canonical properties and payload identities", () => {
  const properties = { taskID: "tsk_1" }
  const payload = { sessionID: "ses_1" }
  expect(eventProperties({ properties, payload })).toBe(properties)
  expect(eventProperties({ payload })).toBe(payload)
})

test("a recorded plan part contributes its timeline time and normalized todos", () => {
  const part = {
    type: "tool", tool: "update_plan", orderKey: testPartOrderKey("prt_1", 1234),
    state: { metadata: { todos: [{ content: " review ", status: "completed", priority: "HIGH" }] } },
  }
  expect(activityHitTime(part, "plan")).toBe(1234)
  expect(extractTodoList(part)).toMatchObject([{ content: "review", status: "completed", priority: "high" }])
})
