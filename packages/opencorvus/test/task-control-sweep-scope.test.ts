import { afterEach, describe, expect, test } from "bun:test"
import { EngineArtifactTable, EngineTaskRootIngressTable, EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { eq } from "@/storage/db"
import { acceptTaskRootIngressInTransaction } from "@/engine/task-root-fact-store"
import { recordTaskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import {
  reconcileTaskControlPlane,
  taskControlDriverSnapshot,
  TestHooks as TaskControlTestHooks,
} from "@/engine/task-root-ingress-delivery"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function waitForRecovery(ready: () => boolean) {
  const deadline = Date.now() + 5000
  while (!ready()) {
    if (Date.now() >= deadline) throw new Error("Task recovery did not reach its expected activation")
    await Bun.sleep(5)
  }
}

function seedTask(input: { rootSessionID: string; title: string; settled?: boolean; stopped?: boolean; followUpIngress?: boolean }) {
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: input.rootSessionID,
        source: "test",
        product_pillar: "code",
        title: input.title,
        request: input.title,
        time_created: now,
      })
      .run()
    const head = acceptTaskRootIngressInTransaction(db, {
      taskID,
      executionEpoch: 1,
      source: "inline",
      sourceID: `head-${taskID}`,
      inlinePayload: { note: input.title },
      semanticTurnLimit: 3,
      activationLimit: 4,
      now: now + 1,
    })
    if (input.settled) {
      const req = EngineProtocol.emitInTransaction(
        Event.TaskStopRequested,
        {
          taskID,
          stopped_through_epoch: 1,
          stopped_through_sequence: head.sequence,
          actor: "user",
          surface: "api",
          reason: "settled idle fixture",
          summary: "Stop requested: settled idle fixture",
        },
        { source: "task.cancel", correlationID: `sweep-idle:${taskID}`, emittedAt: now + 2 },
      )
      const settled = EngineProtocol.emitInTransaction(
        Event.TaskStopSettled,
        {
          taskID,
          stopped_through_epoch: 1,
          stopped_through_sequence: head.sequence,
          reason: "settled idle fixture",
          summary: "Task stopped",
        },
        { source: "task.cancel", causationID: req.id, correlationID: `sweep-idle:${taskID}`, emittedAt: now + 2 },
      )
      recordTaskRootIngressDispositionInTransaction(db, {
        taskID,
        ingressID: head.id,
        executionEpoch: 1,
        disposition: "terminal_inapplicable",
        evidenceIDs: [settled.id],
        now: now + 2,
      })
    }
    if (input.stopped) {
      const req = EngineProtocol.emitInTransaction(
        Event.TaskStopRequested,
        {
          taskID,
          stopped_through_epoch: 1,
          stopped_through_sequence: head.sequence,
          actor: "user",
          surface: "api",
          reason: "stop wave one",
          summary: "Stop requested: stop wave one",
        },
        { source: "task.cancel", correlationID: `sweep-stop:${taskID}`, emittedAt: now + 2 },
      )
      EngineProtocol.emitInTransaction(
        Event.TaskStopSettled,
        {
          taskID,
          stopped_through_epoch: 1,
          stopped_through_sequence: head.sequence,
          reason: "stop wave one",
          summary: "Task stopped",
        },
        { source: "task.cancel", causationID: req.id, correlationID: `sweep-stop:${taskID}`, emittedAt: now + 2 },
      )
    }
    if (input.followUpIngress) {
      acceptTaskRootIngressInTransaction(db, {
        taskID,
        executionEpoch: 1,
        source: "inline",
        sourceID: `follow-up-${taskID}`,
        inlinePayload: { note: `${input.title} follow-up` },
        semanticTurnLimit: 3,
        activationLimit: 4,
        now: now + 3,
      })
    }
  })
  return taskID
}

describe("Task-control sweep scope", () => {
  test("sweeps only Tasks holding unsettled ingress work", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "Sweep root" })
        const open = seedTask({ rootSessionID: root.id, title: "Open Task" })
        seedTask({ rootSessionID: root.id, title: "Settled Idle Task", settled: true })

        const activated: string[] = []
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
          runner: async ({ taskID }) => {
            activated.push(taskID)
          },
        })

        await reconcileTaskControlPlane()
        await waitForRecovery(() => activated.length === 1)

        expect({
          swept: taskControlDriverSnapshot()
            .map((entry) => entry.taskID)
            .toSorted(),
          activated,
        }).toEqual({ swept: [open], activated: [open] })
      },
    })
  })

  test("sweeps a stopped Task that holds an unsettled follow-up ingress past the stop wave", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "Post-stop follow-up root" })
        const stoppedWithFollowUp = seedTask({
          rootSessionID: root.id,
          title: "Stopped Task with follow-up",
          stopped: true,
          followUpIngress: true,
        })

        const activatedIngressSources: string[] = []
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
          runner: async ({ wakeID }) => {
            const source = Database.use((db) =>
              db
                .select({ sourceID: EngineTaskRootIngressTable.source_id })
                .from(EngineTaskRootIngressTable)
                .where(eq(EngineTaskRootIngressTable.id, wakeID!))
                .get(),
            )
            if (source) activatedIngressSources.push(source.sourceID)
          },
        })

        await reconcileTaskControlPlane()
        await waitForRecovery(() => activatedIngressSources.length === 1)

        expect({
          swept: taskControlDriverSnapshot().map((entry) => entry.taskID),
          activatedIngressSources,
        }).toEqual({
          swept: [stoppedWithFollowUp],
          activatedIngressSources: [`follow-up-${stoppedWithFollowUp}`],
        })
      },
    })
  })
})

test("recovery observes the running activation after its simulated expiry", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const root = await Session.create({ kind: "root", title: "Held activation" })
    const taskID = seedTask({ rootSessionID: root.id, title: "Held activation" })
    const entered = Promise.withResolvers<string>()
    const release = Promise.withResolvers<void>()
    using runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async ({ wakeID }) => {
      entered.resolve(wakeID!)
      await release.promise
    } })
    const scan = reconcileTaskControlPlane(taskID)
    const ingress = await entered.promise
    const expired = Date.now() + 3_600_000
    try {
      const observation = await TaskControlTestHooks.recoverTaskRootActivationOwner(ingress, expired)
      expect(observation.wakeAt).toBeGreaterThan(expired)
    } finally {
      release.resolve()
      await scan
    }
    expect(await TaskControlTestHooks.recoverTaskRootActivationOwner(ingress, expired)).toEqual({ changed: true })
  } })
})
