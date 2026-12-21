import { expect, test } from "bun:test"
import { renewApiAuthority } from "../src/services/api-state"
import {
  eventTaskID,
  recordSelectedTaskSseEventActivity,
  selectedTaskSseActiveElapsedMs,
  taskRuntimeActivityKey,
} from "../src/services/task-runtime-activity"

test("task ownership validates envelope, properties and payload", () => {
  expect(() => eventTaskID({ task_id: "outer", properties: { taskID: "inner" } })).toThrow("task identity conflict")
  expect(eventTaskID({ properties: { task_id: "inner" }, payload: { taskID: "inner" } })).toBe("inner")
  expect(eventTaskID({ properties: {}, payload: { task_id: "payload" } })).toBe("payload")
})

test("same task and start time accrue elapsed time under each connection", () => {
  const task = { id: "task", time: { started: 100 } }
  const key = () => taskRuntimeActivityKey({ taskID: task.id, startedAt: task.time.started })
  const record = (emittedAt: number) => recordSelectedTaskSseEventActivity({
    active: true, task, taskID: task.id, event: { emittedAt, payload: { taskID: task.id } },
  })
  const first = key()
  record(300)
  expect(selectedTaskSseActiveElapsedMs(first)).toBe(200)
  renewApiAuthority()
  record(150)
  expect([selectedTaskSseActiveElapsedMs(first), selectedTaskSseActiveElapsedMs(key())]).toEqual([0, 50])
})
