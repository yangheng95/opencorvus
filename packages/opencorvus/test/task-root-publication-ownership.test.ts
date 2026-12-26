import { afterEach, expect, spyOn, test } from "bun:test"
import { ControlLeaseFenceLostError } from "@/engine/control-lease"
import * as facts from "@/engine/task-root-fact-store"
import { TestHooks, waitForIngressDeliveryHooksForTest } from "@/engine/task-root-ingress-delivery"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { SessionPromptState } from "@/session/prompt/state"
import { EngineService } from "@/task-api"
import { registerFixtureModel } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("a destructive scope cancels queued publications and joins a running occurrence through settlement", async () => {
  const rootSessionID = "mission-1"
  const started = Promise.withResolvers<void>()
  const publication = Promise.withResolvers<string>()
  const active = SessionPromptState.runTaskRootIngress({
    rootSessionID, wakeID: "active",
    run: () => {
      started.resolve()
      return publication.promise
    },
  })
  await started.promise
  const joined = SessionPromptState.runTaskRootIngress({ rootSessionID, wakeID: "active", run: async () => "duplicate" })
  const queued = SessionPromptState.runTaskRootIngress({ rootSessionID, wakeID: "queued", run: async () => "queued" })
  const origin = {
    actor: "mission", source: "mission.archive", surface: "archive", requestID: "archive-1", reason: "archive",
  } as const
  const scope = SessionPromptState.beginRootSessionDestructiveScope(rootSessionID, origin)
  try {
    const repeated = SessionPromptState.cancelTaskRootIngresses(rootSessionID, origin)
    const peer = await SessionPromptState.runTaskRootIngress({
      rootSessionID: "mission-2", wakeID: "queued", run: async () => "independent",
    })
    publication.resolve("committed")
    expect(await Promise.all([active, joined])).toEqual(["committed", "committed"])
    await expect(queued).rejects.toMatchObject({
      name: "ExecutionCancellationError", origin: { ...origin, targetSessionID: rootSessionID, wakeID: "queued" },
    })
    await SessionPromptState.waitForTaskRootIngressIdle(rootSessionID, 1000)
    expect({ cancelled: scope.cancelledWakes, repeated, peer }).toEqual({ cancelled: 1, repeated: 0, peer: "independent" })
  } finally {
    publication.resolve("committed")
    scope.close()
  }
})

test("Task activation retries a busy writer then cancels at the first lost lease fence", async () => {
  await using project = await memoryProject("task-renewal")
  const model = { providerID: "renewal", modelID: "local" }
  await registerFixtureModel(project.path, model)
  await Instance.provide({ directory: project.path, fn: async () => {
    using timing = TestHooks.replaceLeaseTiming({ leaseMilliseconds: 30000, renewalMilliseconds: 50 })
    const lost = new ControlLeaseFenceLostError("ownership transferred")
    const attempts: string[] = []
    const stopped = Promise.withResolvers<unknown>()
    const renew = facts.renewTaskRootIngressLease
    using renewal = spyOn(facts, "renewTaskRootIngressLease").mockImplementation(input => {
      attempts.push(input.activationID)
      if (attempts.length === 1) throw Object.assign(new Error("writer busy"), { code: "SQLITE_BUSY" })
      if (attempts.length === 2) return renew(input)
      throw lost
    })
    using runner = TestHooks.replaceTaskIngressRunner({
      runner: async ({ signal }) => {
        if (!signal) throw Error("Task must own its activation")
        const expiry = AbortSignal.timeout(5000)
        const end = AbortSignal.any([signal, expiry])
        if (!end.aborted) await new Promise<void>(resolve => end.addEventListener("abort", () => resolve(), { once: true }))
        stopped.resolve(end.reason)
      },
    })
    await EngineService.createTask({
      requestID: Identifier.ascending("artifact"), title: "Lease renewal", request: "Run a bounded activation",
      productPillar: "work", model: "renewal/local", promptProfile: "base",
    }, { actor: "user" })
    await waitForIngressDeliveryHooksForTest()
    expect(await stopped.promise).toBe(lost)
    expect(attempts).toEqual(Array(3).fill(attempts[0]))
  } })
}, 30000)
