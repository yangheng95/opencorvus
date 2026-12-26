import { expect, test } from "bun:test"
import { eventProperties } from "../src/services/tree/event-identity"
import { activityHitTime, extractTodoList } from "../src/utils/card-activity"
import { testPartOrderKey } from "./fixtures/timeline-order"

test("runtime events retain the canonical properties and payload identities", () => {
  const properties = { taskID: "tsk_1" }
  const payload = { sessionID: "ses_1" }
  expect(eventProperties({ properties, payload })).toEqual({ taskID: "tsk_1", sessionID: "ses_1" })
  expect(eventProperties({ payload })).toBe(payload)
})

test("a recorded plan part contributes its timeline time and normalized todos", () => {
  const part = {
    id: "prt_1", messageID: "msg_1", sessionID: "ses_1", callID: "call_1",
    type: "tool" as const, tool: "update_plan", orderKey: testPartOrderKey("prt_1", 1234),
    state: {
      status: "completed" as const, input: {}, output: "Saved", title: "Update plan", time: { start: 1234, end: 1235 },
      metadata: { todos: [{ content: " review ", status: "completed", priority: "HIGH" }] },
    },
  }
  expect(activityHitTime(part, "plan")).toBe(1234)
  expect(extractTodoList(part)).toMatchObject([{ content: "review", status: "completed", priority: "high" }])
})
