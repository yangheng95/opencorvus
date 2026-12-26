import { registerFixtureModel } from "./fixture/controlled-streaming-provider"
import { afterEach, expect, test } from "bun:test"
import { EngineService } from "@/task-api"
import { Instance } from "@/project/instance"
import { InstanceBootstrap } from "@/project/bootstrap"
import { requireTask } from "@/engine/store"
import { acquireTaskRootIngressLease, projectTaskRootIngress } from "@/engine/task-root-fact-store"
import { readTaskRootIngressEvidence, reconcileTaskControlPlane, TestHooks } from "@/engine/task-root-ingress-delivery"
import { latestSettledTaskStopWaveInTransaction } from "@/engine/task-stop-fence"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { withTimeout } from "@/util/await-with-timeout"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { persistNaturalTaskReply } from "./fixture/task-root-reply"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

// The scripted reply uses the same Message and activation authority as the real runner.
test("public inputs queue behind a real activation and advance after its persisted reply", async () => {
  await using project = await memoryProject()
  await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
  await Instance.provide({
    directory: project.path,
    init: InstanceBootstrap,
    fn: async () => {
      const firstStarted = Promise.withResolvers<string>()
      const releaseFirst = Promise.withResolvers<void>()
      const secondFinished = Promise.withResolvers<void>()
      const activated: string[] = []
      const finalMessageIDs: string[] = []
      let orchestratorSessionID: string | undefined
      using _runner = TestHooks.replaceTaskIngressRunner({
        runner: async (input) => {
          const { taskID, event, wakeID, activationID, predecessorID } = input
          if (!event || !wakeID || !activationID || !predecessorID)
            throw new Error("Expected durable activation identity")
          activated.push(wakeID)
          if (activated.length === 1) {
            firstStarted.resolve(wakeID)
            await releaseFirst.promise
          }
          const rootSessionID = requireTask(taskID).session_id
          if (!rootSessionID) throw new Error(`Task ${taskID} has no root Session`)
          orchestratorSessionID ??= (await Session.create({ kind: "orchestrator", parentID: rootSessionID })).id
          const result = await persistNaturalTaskReply({
            taskID,
            wakeID,
            activationID,
            predecessorID,
            projectPath: project.path,
            orchestratorSessionID,
          })
          finalMessageIDs.push(result.finalMessageID)
          if (activated.length === 2) secondFinished.resolve()
          return result
        },
      })
      let taskID: string | undefined
      try {
        taskID = await EngineService.createTask(
          {
            requestID: Identifier.ascending("artifact"),
            title: "Local input lease contract",
            request: "LOCAL PROTOCOL TEST: report the current lifecycle status.",
            productPillar: "code",
            model: "firmware/gpt-5",
            promptProfile: "base",
          },
          { actor: "user" },
        )
        const firstID = await withTimeout(firstStarted.promise, 20_000, "first Task input activation")
        const followup = await EngineService.handleTaskMessage(taskID, {
          text: "LOCAL PROTOCOL TEST: report status for this second input.",
          source: "api",
        })
        if (!followup.ingress_id) throw new Error("Expected the public input acceptance receipt")
        const secondID = followup.ingress_id
        expect({ wake_status: followup.wake_status, ingress_id: secondID }).toMatchObject({
          wake_status: "accepted",
          ingress_id: expect.any(String),
        })
        expect(
          acquireTaskRootIngressLease({
            ingressID: secondID,
            ownerOccurrenceID: "local-competitor-driver",
            now: Date.now(),
            leaseMilliseconds: 1000,
            readEvidence: readTaskRootIngressEvidence,
            assertControlOwnerInTransaction: () => undefined,
          }),
        ).toMatchObject({ acquired: false, blockedByIngressID: firstID, projection: { state: "ready" } })
        expect(projectTaskRootIngress(firstID, Date.now(), readTaskRootIngressEvidence)).toMatchObject({
          state: "leased",
        })
        releaseFirst.resolve()
        await withTimeout(secondFinished.promise, 20_000, "queued Task input settlement")
        await reconcileTaskControlPlane(taskID)
        expect(activated).toEqual([firstID, secondID])
        expect(
          [firstID, secondID].map((id) => projectTaskRootIngress(id, Date.now(), readTaskRootIngressEvidence)),
        ).toEqual(finalMessageIDs.map((id) => ({ state: "resolved", decisionIDs: [id] })))
        expect(requireTask(taskID).activity_status).toBe("inactive")
      } finally {
        releaseFirst.resolve()
        if (taskID)
          await EngineService.cancelTask(taskID, {
            origin: {
              actor: "user",
              source: "task.cancel",
              surface: "api",
              requestID: "local-input-lease-cleanup",
              reason: "Finish isolated input-order test",
            },
          })
      }
      expect(requireTask(taskID!).activity_status).toBe("inactive")
      expect(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, taskID!)?.settledEventID)).toBeTruthy()
    },
  })
}, 60_000)
