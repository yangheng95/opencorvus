import { afterEach, describe, expect, test } from "bun:test"
import { EngineTaskTable } from "@/engine/engine.sql"
import { EngineInteractionRequestTable } from "@/engine/engine.sql"
import { insertEngineInteractionRequest, resolveEngineInteractionRequest } from "@/engine/interaction-request"
import { projectInteractionRowInTransaction } from "@/engine/store"
import {
  acceptTaskRootIngressInTransaction,
  acquireTaskRootIngressLease,
  assertTaskRootActivationLeaseFenceInTransaction,
  listTaskRootIngresses,
  projectTaskRootIngress,
} from "@/engine/task-root-fact-store"
import { persistTaskRootIngressInTransaction } from "@/engine/task-root-ingress-delivery"
import { Identifier } from "@/id/id"
import { ProtocolStore } from "@/protocol/store"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Task-root fact persistence", () => {
  test("projects one immutable Interaction request and outcome", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = await Session.create({ kind: "root", title: "Interaction root" })
        const now = Date.now()
        const interactionID = Database.transaction((db) => {
          db.insert(EngineTaskTable).values({
            id: taskID,
            project_id: Instance.project.id,
            session_id: root.id,
            source: "test",
            product_pillar: "code",
            title: "Interaction root",
            request: "Answer exactly once",
            time_created: now,
          }).run()
          return insertEngineInteractionRequest(db, {
            taskID,
            sessionID: root.id,
            externalID: "question-1",
            requestType: "question",
            title: "Question",
            body: "Choose",
            payload: {},
            timeCreated: now + 1,
            eventSource: "test",
            eventSummary: "Choose exactly once",
          })
        })

        expect(Database.use((db) => projectInteractionRowInTransaction(db, db.select().from(EngineInteractionRequestTable).get()!))).toMatchObject({
          id: interactionID,
          task_id: taskID,
          session_id: root.id,
          status: "pending",
          response: null,
          time_resolved: null,
          time_updated: now + 1,
        })

        Database.transaction((db) => resolveEngineInteractionRequest(db, {
          row: projectInteractionRowInTransaction(db, db.select().from(EngineInteractionRequestTable).get()!),
          status: "answered",
          response: { answer: "yes" },
          timeResolved: now + 2,
          eventSource: "test",
        }))
        expect(Database.use((db) => projectInteractionRowInTransaction(db, db.select().from(EngineInteractionRequestTable).get()!))).toMatchObject({
          status: "answered",
          response: { answer: "yes" },
          time_resolved: now + 2,
          time_updated: now + 2,
        })
        expect(Database.use((db) => db.select().from(ProtocolEventTable)
          .where(eq(ProtocolEventTable.interaction_id, interactionID)).all())
          .map((event) => ({ type: event.type, owner: event.aggregate_id, aggregate: event.aggregate_type })))
          .toEqual([
            { type: "interaction.requested", owner: taskID, aggregate: "task" },
            { type: "interaction.resolved", owner: taskID, aggregate: "task" },
          ])
      },
    })
  })

  test("accepts one source across epochs and fences stale activations", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = await Session.create({ kind: "root", title: "Fact root" })
        const now = Date.now()
        Database.transaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              source: "test",
              product_pillar: "code",
              title: "Fact root",
              request: "Prove facts",
              time_created: now,
            })
            .run()
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "task.execution.opened",
            aggregate: "task",
            aggregate_id: taskID,
            task_id: taskID,
            session_id: root.id,
            source: "test",
            emitted_at: now,
            payload: { execution_epoch: 1 },
          })
        })

        const first = Database.immediateTransaction((db) =>
          acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "source-1",
            inlinePayload: { command: "continue" },
            semanticTurnLimit: 3,
            activationLimit: 2,
            now: now + 1,
          }),
        )
        const replay = Database.immediateTransaction((db) =>
          acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "source-1",
            inlinePayload: { command: "continue" },
            semanticTurnLimit: 3,
            activationLimit: 2,
            now: now + 2,
          }),
        )
        expect({ id: replay.id, sequence: replay.sequence }).toEqual({ id: first.id, sequence: 1 })

        const lease = acquireTaskRootIngressLease({
          ingressID: first.id,
          ownerOccurrenceID: "owner-1",
          now: now + 3,
          leaseMilliseconds: 100,
          assertControlOwnerInTransaction: () => undefined,
        })
        expect(lease).toMatchObject({ acquired: true })
        if (!lease.acquired) throw new Error("Expected Task-root lease")
        expect(projectTaskRootIngress(first.id, now + 4)).toMatchObject({
          state: "leased",
          activationID: lease.activationID,
        })
        const second = Database.immediateTransaction((db) =>
          acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "source-2",
            inlinePayload: { command: "follow-up" },
            semanticTurnLimit: 3,
            activationLimit: 2,
            now: now + 4,
          }),
        )
        expect(
          acquireTaskRootIngressLease({
            ingressID: second.id,
            ownerOccurrenceID: "owner-2",
            now: now + 5,
            leaseMilliseconds: 100,
            assertControlOwnerInTransaction: () => undefined,
          }),
        ).toEqual({
          acquired: false,
          projection: { state: "ready" },
          blockedByIngressID: first.id,
        })
        expect(
          Database.immediateTransaction((db) =>
            assertTaskRootActivationLeaseFenceInTransaction(db, {
              activationID: lease.activationID,
              now: now + 4,
            }),
          ),
        ).toEqual({ ingressID: first.id, taskID, ownerOccurrenceID: "owner-1", expiresAt: lease.expiresAt })
        expect(() =>
          Database.immediateTransaction((db) =>
            acceptTaskRootIngressInTransaction(db, {
              taskID,
              executionEpoch: 2,
              source: "inline",
              sourceID: "source-1",
              inlinePayload: { command: "continue" },
              semanticTurnLimit: 3,
              activationLimit: 2,
              now: now + 6,
            }),
          ),
        ).toThrow("already accepted in epoch 1")

        const task = { id: taskID, session_id: root.id }
        const activity = { source: "wait", detail: "settled", jobIDs: ["job-a"] }
        const inline = Database.immediateTransaction((db) =>
          persistTaskRootIngressInTransaction(db, task, { note: "activity", taskWaitActivity: activity }, {}, now + 7),
        )
        const repeated = Database.immediateTransaction((db) =>
          persistTaskRootIngressInTransaction(db, task, {
            taskWaitActivity: { jobIDs: ["job-a"], detail: "settled", source: "wait" }, note: "activity",
          }, {}, now + 8),
        )
        expect(repeated).toBe(inline)
        expect(listTaskRootIngresses(taskID, 1)).toEqual([
          first,
          second,
          expect.objectContaining({
            id: inline, execution_epoch: 1, sequence: 3, time_accepted: now + 7,
            inline_payload: { note: "activity", taskWaitActivity: activity },
          }),
        ])
      },
    })
  })
})
