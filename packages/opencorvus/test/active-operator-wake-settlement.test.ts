import { afterEach, describe, expect, test } from "bun:test"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { acceptTaskRootIngressInTransaction } from "@/engine/task-root-fact-store"
import { isTaskStopping, latestSettledTaskStopWaveInTransaction } from "@/engine/task-stop-fence"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { MessageTable, PartTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("active operator immutable ingress", () => {
  test("freezes the exact accepted root Message bundle as the recoverable input fact", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const taskID = Identifier.ascending("task")
      const root = await Session.create({ kind: "root", title: "Operator input" })
      const now = Date.now()
      Database.immediateTransaction((db) => {
        db.insert(EngineTaskTable).values({
          id: taskID, project_id: Instance.project.id, session_id: root.id, source: "test",
          product_pillar: "code", title: "Operator input", request: "Keep this exact input", time_created: now,
        }).run()
      })
      const messageID = Identifier.ascending("message")
      const partID = Identifier.ascending("part")
      await Session.persistMessage({
        info: {
          id: messageID, sessionID: root.id, role: "user", author: "user", time: { created: now + 1 },
          agent: "orchestrator", model: { providerID: "openai", modelID: "gpt-5.6-terra" },
        },
        parts: [{ id: partID, sessionID: root.id, messageID, type: "text", text: "Canonical operator input" }],
      })
      const ingress = Database.immediateTransaction((db) => acceptTaskRootIngressInTransaction(db, {
        taskID, executionEpoch: 1, source: "message", sourceID: messageID,
        semanticTurnLimit: 3, activationLimit: 4, now: now + 2,
      }))
      expect(ingress).toMatchObject({ source: "message", source_id: messageID, inline_payload: null })
      expect(() => Database.use((db) => db.update(MessageTable).set({ time_updated: now + 9 }).where(eq(MessageTable.id, messageID)).run()))
        .toThrow("accepted Task-root causal facts are immutable")
      expect(() => Database.use((db) => db.delete(PartTable).where(eq(PartTable.id, partID)).run()))
        .toThrow("Task-root causal facts are immutable")
      expect(Database.use((db) => ({
        message: db.select({ id: MessageTable.id }).from(MessageTable).where(eq(MessageTable.id, messageID)).get(),
        part: db.select({ id: PartTable.id, data: PartTable.data }).from(PartTable).where(eq(PartTable.id, partID)).get(),
      }))).toEqual({ message: { id: messageID }, part: { id: partID, data: { type: "text", text: "Canonical operator input" } } })
    } })
  })

  test("reduces stop request and settled wave outcome from one stop-fence fact stream", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const taskID = Identifier.ascending("task")
      const root = await Session.create({ kind: "root", title: "Cancellation facts" })
      const now = Date.now()
      const request = Database.immediateTransaction((db) => {
        db.insert(EngineTaskTable).values({ id: taskID, project_id: Instance.project.id, session_id: root.id, source: "test", product_pillar: "code", title: "Cancellation facts", request: "Cancel once", time_created: now }).run()
        return EngineProtocol.emitInTransaction(
          Event.TaskStopRequested,
          {
            taskID,
            stopped_through_epoch: 1,
            stopped_through_sequence: 0,
            actor: "user",
            surface: "api",
            reason: "operator requested",
            summary: "Stop requested: operator requested",
          },
          { source: "task.cancel", taskID, correlationID: "cancel-once", emittedAt: now + 1 },
        )
      })
      expect(isTaskStopping(taskID)).toBe(true)
      Database.immediateTransaction(() =>
        EngineProtocol.emitInTransaction(
          Event.TaskStopSettled,
          {
            taskID,
            stopped_through_epoch: 1,
            stopped_through_sequence: 0,
            reason: "operator requested",
            summary: "Task stopped",
          },
          { source: "task.cancel", taskID, causationID: request.id, correlationID: "cancel-once", emittedAt: now + 2 },
        ),
      )
      expect(isTaskStopping(taskID)).toBe(false)
      expect(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, taskID))).toMatchObject({
        requestEventID: request.id,
        settledAt: now + 2,
      })
    } })
  })
})
