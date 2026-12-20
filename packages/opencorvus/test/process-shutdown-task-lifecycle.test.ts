import { afterEach, expect, test } from "bun:test"
import { EngineTaskRootIngressTable, EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { requireTask } from "@/engine/store"
import { persistProcessShutdownRecoveryHandoffs, persistTaskRootIngressInTransaction, shutdownFrontierInTransaction } from "@/engine/task-root-ingress-delivery"
import { isTaskStopping } from "@/engine/task-stop-fence"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { Bus } from "@/bus"
import { Question } from "@/question"
import { Database, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

type Status = "running" | "stopping" | "idle"

async function seedTask(status: Status) {
  const root = await Session.create({ kind: "root", title: `Shutdown ${status}` })
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable).values({
      id: taskID, project_id: Instance.project.id, session_id: root.id, source: "test",
      product_pillar: "work", title: root.title, request: "Settle exact physical ownership", time_created: now,
    }).run()
    if (status !== "idle") {
      persistTaskRootIngressInTransaction(db, { id: taskID, session_id: root.id },
        { taskCreation: { taskID } }, { taskCreationID: taskID }, now)
    }
    if (status === "stopping") {
      EngineProtocol.emitInTransaction(
        Event.TaskStopRequested,
        {
          taskID,
          stopped_through_epoch: 1,
          stopped_through_sequence: 1,
          actor: "user",
          surface: "api",
          reason: "exact stop fixture",
          summary: "Stop requested: exact stop fixture",
        },
        { source: "task.cancel", correlationID: `shutdown-stop:${taskID}`, emittedAt: now + 1 },
      )
    }
  })
  return { taskID, root, status, frontierID: Database.use(db => shutdownFrontierInTransaction(db, taskID)) }
}

afterEach(resetMemoryDatabase)

test("hands off running occurrences in a mixed batch across two Projects", async () => {
  await using first = await memoryProject("shutdown-first")
  await using second = await memoryProject("shutdown-second")
  const tasks = [] as Awaited<ReturnType<typeof seedTask>>[]
  for (const [directory, statuses] of [
    [first.path, ["idle", "running", "stopping"]],
    [second.path, ["running", "stopping"]],
  ] as const) {
    await Instance.provide({ directory, fn: async () => {
      for (const status of statuses) tasks.push(await seedTask(status))
    } })
  }
  const before = tasks.map(({ taskID }) => ({ stopping: isTaskStopping(taskID) }))
  const handoffs = persistProcessShutdownRecoveryHandoffs({
    tasks: tasks.map(({ taskID, root, frontierID }) => ({ taskID, frontierID, ownedSessionIDs: [root.id] })),
    reason: "mixed stateless shutdown",
  })
  expect(handoffs.map(({ taskID }) => taskID)).toEqual(tasks.filter((task) => task.status === "running").map((task) => task.taskID))
  expect(Database.use((db) => db.select({
    taskID: EngineTaskRootIngressTable.task_id,
    id: EngineTaskRootIngressTable.id,
    source: EngineTaskRootIngressTable.source,
    sourceID: EngineTaskRootIngressTable.source_id,
    epoch: EngineTaskRootIngressTable.execution_epoch,
  }).from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.source, "engine_artifact")).orderBy(EngineTaskRootIngressTable.task_id).all())).toEqual(
    handoffs.map((handoff) => ({
      taskID: handoff.taskID, id: handoff.wakeID, source: "engine_artifact" as const,
      sourceID: handoff.recoveryFactID, epoch: 1,
    })).sort((a, b) => a.taskID < b.taskID ? -1 : a.taskID > b.taskID ? 1 : 0),
  )
  expect(tasks.map(({ taskID }) => ({ stopping: isTaskStopping(taskID) }))).toEqual(before)
})

test("real listener shutdown settles a stopping Task Prompt tail without admitting a recovery wake", async () => {
  await using project = await memoryProject("stopping-shutdown")
  const task = await Instance.provide({ directory: project.path, fn: () => seedTask("stopping") })
  const before = isTaskStopping(task.taskID)
  const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
  const events: string[] = []
  let finish: Promise<void> | undefined
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      const signal = SessionPromptState.start(task.root.id, task.root.directory)
      if (!signal) throw new Error("Expected an owned stopping Prompt tail")
      events.push("prompt:owned")
      signal.addEventListener("abort", () => {
        events.push("prompt:cancelled")
        finish = SessionPromptState.finish(task.root.id, signal, task.root.directory).then(() => {
          events.push("prompt:finished")
        })
      }, { once: true })
    } })
    await server.stop(true)
    await finish
    events.push("listener:stopped")
    expect(events).toEqual(["prompt:owned", "prompt:cancelled", "prompt:finished", "listener:stopped"])
    expect(isTaskStopping(task.taskID)).toEqual(before)
    expect(Database.use(db => db.select({ source: EngineTaskRootIngressTable.source }).from(EngineTaskRootIngressTable).all()))
      .toEqual([{ source: "task" }])
  } finally {
    await SessionPromptState.release(task.root.id, task.root.directory)
    await server.stop(true)
  }
}, 60_000)

test("real listener shutdown publishes pending Question abandonments across two Projects before protocol admission closes", async () => {
  await using first = await memoryProject("pending-question-first")
  await using second = await memoryProject("pending-question-second")
  const observed: Array<{ requestID: string; origin: string }> = []
  const requestIDs: string[] = []
  const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
  try {
    for (const project of [first, second]) {
      await Instance.provide({ directory: project.path, fn: async () => {
        const root = await Session.create({ kind: "root", title: "Question shutdown" })
        Bus.subscribe(Question.Event.Abandoned, ({ properties }) => {
          observed.push({ requestID: properties.requestID, origin: properties.origin })
        })
        void Question.ask({
          sessionID: root.id,
          questions: [{ header: "Shutdown", question: "Which action?", options: [] }],
          expireOnDeadline: false,
        })
        const pending = await Question.list()
        expect(pending.length).toBe(1)
        requestIDs.push(pending[0]!.id)
      } })
    }
    await server.stop(true)
    expect(observed).toEqual(requestIDs.map((requestID) => ({ requestID, origin: "infrastructure" })))
  } finally {
    await server.stop(true)
  }
}, 60_000)
