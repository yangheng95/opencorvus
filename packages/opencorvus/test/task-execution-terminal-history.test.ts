import { afterEach, expect, test } from "bun:test"
import { EngineTaskTable } from "@/engine/engine.sql"
import { appendTaskOpenedInTransaction, appendTaskReopenedInTransaction } from "@/engine/task-lifecycle"
import { TaskExecutionProjection } from "@/engine/model"
import { Identifier } from "@/id/id"
import { taskExecutionProjectionForTask } from "@/orchestrator/task-event"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { timelineOrderKey } from "@/timeline/order"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function createTask() {
  const now = Date.now()
  const taskID = Identifier.ascending("task")
  const root = await Session.create({ kind: "root", title: "Task terminal history" })
  const worker = await Session.create({ kind: "orchestrator", parentID: root.id, title: "Reusable execution" })
  Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: root.id,
        source: "test",
        product_pillar: "code",
        title: "Task terminal history",
        request: "Preserve original execution and cancellation facts",
        metadata: { actor: "user" },
        time_created: now,
      })
      .run()
    appendTaskOpenedInTransaction({ db, taskID, sessionID: root.id, now, source: "test.terminal-history" })
  })
  return { taskID, root, worker }
}

async function recordExecution(task: Awaited<ReturnType<typeof createTask>>) {
  const now = Date.now()
  const input = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: task.worker.id,
    role: "user",
    author: "orchestrator",
    agent: "orchestrator",
    model: { providerID: "test", modelID: "terminal-history" },
    time: { created: now },
  })
  const event = Database.immediateTransaction(() =>
    ProtocolStore.appendEventInTransaction({
      kind: "event",
      type: "agent.execution.lifecycle",
      aggregate: "task",
      aggregate_id: task.taskID,
      task_id: null,
      session_id: task.worker.id,
      source: "test.terminal-history",
      emitted_at: now,
      order_key: timelineOrderKey({ domain: "session", time: now, id: input.id }),
      payload: { inputMessageID: input.id, status: { type: "streaming" } },
    }),
  )
  return { input, event }
}

async function cancel(taskID: string) {
  await EngineService.cancelTask(taskID, {
    origin: {
      actor: "user",
      source: "task.cancel",
      surface: "api",
      requestID: Identifier.ascending("message"),
      reason: "user cancelled task",
    },
  })
  const event = ProtocolStore.latestTaskEvent(taskID, "task.cancelled")!
  return {
    epoch: Number(event.payload?.execution_epoch),
    status: "cancelled" as const,
    terminalEventID: event.id,
    terminalAt: event.time.emitted,
    terminalError: String(event.payload?.error),
  }
}

test("projects the real cancellation boundary alongside the original execution fact after repeated cancellation", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const task = await createTask()
      const execution = await recordExecution(task)
      const originalLifecycle = ProtocolStore.requireEvent(execution.event.id)
      const terminal = await cancel(task.taskID)
      expect(await cancel(task.taskID)).toEqual(terminal)
      const projection = TaskExecutionProjection.parse(taskExecutionProjectionForTask(task.taskID))
      expect(projection.terminalOccurrences).toEqual([terminal])
      expect(projection.occurrences).toMatchObject([
        {
          inputMessageID: execution.input.id,
          sessionID: task.worker.id,
          latest: { eventID: execution.event.id, status: { type: "streaming" } },
        },
      ])
      expect(ProtocolStore.requireEvent(execution.event.id)).toEqual(originalLifecycle)
    },
  })
})

test("retains both cancellation epochs when the same Session receives a third execution after reopening", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const task = await createTask()
      const executions = [await recordExecution(task)]
      const terminals = []
      for (let epoch = 1; epoch <= 2; epoch++) {
        terminals.push(await cancel(task.taskID))
        Database.immediateTransaction((db) =>
          appendTaskReopenedInTransaction({
            db,
            taskID: task.taskID,
            sessionID: task.root.id,
            now: Date.now(),
            source: "test.terminal-history",
          }),
        )
        executions.push(await recordExecution(task))
      }
      const projection = TaskExecutionProjection.parse(taskExecutionProjectionForTask(task.taskID))
      expect(projection.terminalOccurrences).toEqual(terminals)
      expect(
        projection.occurrences.map((occurrence) => ({
          inputMessageID: occurrence.inputMessageID,
          sessionID: occurrence.sessionID,
          latest: occurrence.latest?.status,
        })),
      ).toEqual(
        executions.map(({ input }) => ({
          inputMessageID: input.id,
          sessionID: task.worker.id,
          latest: { type: "streaming" },
        })),
      )
      expect(projection.terminalOccurrences.map((terminal) => terminal.epoch)).toEqual([1, 2])
    },
  })
})

test("projects each Project's own terminal identities during concurrent cancellation", async () => {
  await using first = await memoryProject("terminal-history-first")
  await using second = await memoryProject("terminal-history-second")
  const results = await Promise.all(
    [first, second].map((project) =>
      Instance.provide({
        directory: project.path,
        fn: async () => {
          const task = await createTask()
          await recordExecution(task)
          const terminal = await cancel(task.taskID)
          const projection = TaskExecutionProjection.parse(taskExecutionProjectionForTask(task.taskID))
          expect(projection).toMatchObject({ taskID: task.taskID, terminalOccurrences: [terminal] })
          return { taskID: projection.taskID, terminalID: projection.terminalOccurrences[0]!.terminalEventID }
        },
      }),
    ),
  )
  expect(new Set(results.map((result) => result.taskID)).size).toBe(2)
  expect(new Set(results.map((result) => result.terminalID)).size).toBe(2)
})
