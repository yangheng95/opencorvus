import { afterEach, expect, test } from "bun:test"
import { measureTaskActivity, taskConversationActivity } from "@/conversation/task-activity"
import { requireTask } from "@/engine/store"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { createEngineGitCheckpointTask } from "../fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("the root input clips a crossing segment, parallel starts share time and a paused gap is excluded", () => {
  expect(measureTaskActivity(20_000, [
    { at: 19_000, running: true },
    { at: 20_200, running: true },
    { at: 20_600, running: false },
    { at: 21_000, running: true },
    { at: 21_400, running: false },
  ])).toEqual({ runStartedAt: 20_000, observedAt: 21_400, elapsedMs: 1_000, active: false })
})

test("task timing keeps the current root occurrence across retries, guidance, replay ceilings and rewind", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const id = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Timing" })
    const row = requireTask(id)
    const task = { id, sessionID: row.session_id!, time: { started: row.time_created } }
    const child = await Session.create({ kind: "orchestrator", parentID: task.sessionID, title: "Worker" })
    const origin = row.time_created + 500
    const message = async (sessionID: string, time: number) => {
      const messageID = Identifier.ascending("message")
      await Session.persistMessage({
        info: {
          id: messageID, sessionID, role: "user", author: "user", agent: "coding",
          model: { providerID: "test", modelID: "timing" }, time: { created: origin + time },
        },
        parts: [{ id: Identifier.ascending("part"), sessionID, messageID, type: "text", text: "Continue" }],
      })
      return messageID
    }
    await message(task.sessionID, 0)
    await message(task.sessionID, 20_000)
    const inputMessageID = await message(child.id, 20_300)
    const prior = ProtocolStore.latestTaskSequence(id)
    const edges = [
      [0, "task.message"], [10_000, "task.settled"], [20_000, "task.message"],
      [20_400, "agent.execution.lifecycle"], [21_000, "task.stop.settled"],
    ] as const
    Database.use(db => db.insert(ProtocolEventTable).values(edges.map(([at, type], i) => ({
      id: Identifier.ascending("protocol_event"), aggregate_type: "task" as const, aggregate_id: id,
      project_id: Instance.project.id, session_id: child.id, type, kind: "event" as const,
      seq: prior + i + 1, emitted_at: origin + at, source: "test.activity",
      payload: type === "agent.execution.lifecycle" ? { inputMessageID, status: { type: "retry" } } : {},
    }))).run())
    expect(taskConversationActivity(task, prior + 5, origin + 15_000)).toEqual({
      runStartedAt: origin, observedAt: origin + 10_000, active: false, elapsedMs: 10_000,
    })
    expect(taskConversationActivity(task, prior + 4, null)).toEqual({
      runStartedAt: origin + 20_000, observedAt: origin + 20_400, active: true, elapsedMs: 400,
    })
    expect(taskConversationActivity(task, prior + 5, null)).toEqual({
      runStartedAt: origin + 20_000, observedAt: origin + 21_000, active: false, elapsedMs: 1_000,
    })
  } })
})
