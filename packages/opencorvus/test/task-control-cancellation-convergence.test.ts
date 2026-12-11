import { afterEach, describe, expect, test } from "bun:test"
import { EngineControlActivationLeaseTable, EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { acceptTaskRootIngressInTransaction, projectTaskRootIngress } from "@/engine/task-root-fact-store"
import { findPendingTaskStopWaveInTransaction } from "@/engine/task-stop-fence"
import {
  configureTaskCancellationReconciler,
  reconcileTaskControlPlane,
  readTaskRootIngressEvidence,
  taskControlDriverSnapshot,
  TestHooks as TaskControlTestHooks,
} from "@/engine/task-root-ingress-delivery"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { TaskControlDriver } from "@/engine/task-control-driver"
import { restartTaskControlProjectFrontier } from "@/engine/task-root-ingress-disposition"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

/** A Task whose cancellation was requested but never converged — the state a
 * failed cancellation leaves behind. */
function seedCancellingTask(rootSessionID: string) {
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  const ingress = Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: rootSessionID,
        source: "test",
        product_pillar: "code",
        title: "Stalled cancellation",
        request: "Converge a cancellation without restarting the project",
        time_created: now,
      })
      .run()
    const accepted = acceptTaskRootIngressInTransaction(db, {
      taskID,
      executionEpoch: 1,
      source: "inline",
      sourceID: "cancelling-head",
      inlinePayload: { note: "work in flight when cancellation arrived" },
      semanticTurnLimit: 3,
      activationLimit: 4,
      now: now + 1,
    })
    EngineProtocol.emitInTransaction(
      Event.TaskStopRequested,
      {
        taskID,
        stopped_through_epoch: 1,
        stopped_through_sequence: accepted.sequence,
        actor: "user",
        surface: "api",
        reason: "stalled stop",
        summary: "Stop requested: stalled stop",
      },
      { source: "task.cancel", taskID, correlationID: `cancel:${taskID}`, emittedAt: now + 2 },
    )
    return accepted
  })
  return { taskID, ingressID: ingress.id, rootSessionID }
}

function settleCancellation(taskID: string, _rootSessionID: string) {
  Database.immediateTransaction((db) => {
    const pending = findPendingTaskStopWaveInTransaction(db, taskID)
    if (!pending) return
    EngineProtocol.emitInTransaction(
      Event.TaskStopSettled,
      {
        taskID,
        stopped_through_epoch: pending.stoppedThroughEpoch,
        stopped_through_sequence: pending.stoppedThroughSequence,
        reason: "stalled stop",
        summary: "Task stopped",
      },
      {
        source: "task.cancel",
        taskID,
        causationID: pending.requestEventID,
        correlationID: `cancel:${taskID}`,
        emittedAt: Date.now(),
      },
    )
  })
}

describe("cancellation convergence from the control-plane scan", () => {
  test("a cancellation coalesced after pass zero is converged by the fresh revision", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "Late cancellation root" })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              source: "test",
              product_pillar: "code",
              title: "Late coalesced cancellation",
              request: "Observe a cancellation appended after pass zero crossed its lifecycle check",
              time_created: now,
            })
            .run()
        })
        const seedTaskID = Identifier.ascending("task")
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: seedTaskID,
              project_id: Instance.project.id,
              session_id: root.id,
              source: "test",
              product_pillar: "code",
              title: "Cancellation physical tail seed",
              request: "Establish the prior Project cancellation cursor",
              time_created: now,
            })
            .run()
          EngineProtocol.emitInTransaction(
            Event.TaskStopRequested,
            {
              taskID: seedTaskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: 0,
              actor: "user",
              surface: "api",
              reason: "seed cursor",
              summary: "Stop requested: seed cursor",
            },
            { source: "task.cancel", taskID: seedTaskID, correlationID: `seed:${seedTaskID}`, emittedAt: now + 1_000 },
          )
        })
        let projectFrontier = TaskControlTestHooks.currentProjectFrontierSlice()
        while (projectFrontier.next) {
          projectFrontier = TaskControlTestHooks.currentProjectFrontierSlice(projectFrontier.next)
        }
        const projectCheckpoint = restartTaskControlProjectFrontier(projectFrontier.checkpoint)
        let attempts = 0
        configureTaskCancellationReconciler(async (requestedTaskID) => {
          expect(requestedTaskID).toBe(taskID)
          attempts += 1
          settleCancellation(taskID, root.id)
        })
        const scanPasses: number[] = []
        const productionDriver = new TaskControlDriver({
          scan: (requestedTaskID, context) => {
            scanPasses.push(context.pass)
            return TaskControlTestHooks.scanTaskControlPlane(requestedTaskID, context)
          },
        })
        using _driver = { [Symbol.dispose]: () => productionDriver.dispose() }
        const coalescedRequests: number[] = []
        let lateCancellationProjectDiscovery = false
        let appended = false
        using _interleaving = TaskControlTestHooks.replaceAfterSourceReconciliation(
          async ({ taskID: scannedTaskID, pass }) => {
            if (scannedTaskID !== taskID) return
            if (pass !== 0 || appended) return
            appended = true
            Database.immediateTransaction(() => {
              EngineProtocol.emitInTransaction(
                Event.TaskStopRequested,
                {
                  taskID,
                  stopped_through_epoch: 1,
                  stopped_through_sequence: 0,
                  actor: "user",
                  surface: "api",
                  reason: "late coalesced stop",
                  summary: "Stop requested: late coalesced stop",
                },
                { source: "task.cancel", taskID, correlationID: `cancel:${taskID}`, emittedAt: now - 1_000 },
              )
            })
            lateCancellationProjectDiscovery = TaskControlTestHooks.currentProjectFrontierSlice(
              projectCheckpoint,
            ).taskIDs.includes(taskID)
            coalescedRequests.push(await productionDriver.request(taskID))
          },
        )

        await productionDriver.request(taskID, { propagateFailure: true })
        expect({
          attempts,
          coalescedRequests,
          freshPassObserved: scanPasses.includes(1),
          lateCancellationProjectDiscovery,
        }).toEqual({
          attempts: 1,
          coalescedRequests: [0],
          freshPassObserved: true,
          lateCancellationProjectDiscovery: true,
        })
      },
    })
  })

  test("re-attempts a stalled cancellation and keeps a finite wake until it converges", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "Cancel root" })
        const { taskID, ingressID, rootSessionID } = seedCancellingTask(root.id)
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
          runner: async () => {
            throw new Error("A cancelling Task must not start an Orchestrator Turn")
          },
        })

        let attempts = 0
        configureTaskCancellationReconciler(async () => {
          attempts += 1
        })

        await reconcileTaskControlPlane(taskID)
        const stalled = {
          attempts,
          projection: projectTaskRootIngress(ingressID, Date.now(), readTaskRootIngressEvidence).state,
          // Before this repair a stalled cancellation armed no timer at all,
          // so only a restart could ever move it.
          armed: taskControlDriverSnapshot().find((entry) => entry.taskID === taskID)?.wakeAt !== undefined,
        }

        // The reconciler's own convergence, on a later attempt.
        settleCancellation(taskID, rootSessionID)
        await reconcileTaskControlPlane(taskID)

        expect({
          stalled,
          converged: projectTaskRootIngress(ingressID, Date.now(), readTaskRootIngressEvidence).state,
        }).toEqual({
          stalled: { attempts: 1, projection: "cancelling", armed: true },
          converged: "terminal_inapplicable",
        })
      },
    })
  })
})
