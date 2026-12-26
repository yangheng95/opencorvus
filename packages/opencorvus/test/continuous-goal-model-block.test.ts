import * as ProjectOwners from "@/project/independent-project-execution"
import { afterEach, expect, spyOn, test } from "bun:test"
import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { ConfigPaths } from "@/config/paths"
import { Scheduler } from "@/scheduler"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { EffectiveConfig } from "@/config/effective"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { Session } from "@/session"
import { Database, sql } from "@/storage/db"
import { missionOwner, taskOwner } from "./fixture/continuous-goal-owner"
import { ProtocolStore } from "@/protocol/store"
import { UsageLedger } from "@/usage"
import { ContinuousGoalError, type ContinuousGoalOwner } from "@/continuous-goal/schema"
import { joinAll } from "@/util/queue"
import {
  type GoalOwner,
  captureContinuousGoalUsage,
  createContinuousGoal,
  readContinuousGoal,
  goalRecoveryHints,
  nextGoalDirectory,
  readGoalExecutionState,
  goalContinuationIdentity,
  resolveGoalOwner,
  updateContinuousGoal,
} from "@/continuous-goal/store"
import { initializeContinuousGoals, reconcileContinuousGoal } from "@/continuous-goal/controller"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Scheduler.disposeGlobal()
  await resetMemoryDatabase()
})

async function ownerFor(kind: ContinuousGoalOwner["kind"], model?: string) {
  const metadata = model ? { configOverlay: { model } } : undefined
  if (kind === "task") return (await taskOwner(undefined, model)).owner
  if (kind === "mission") return (await missionOwner(model)).owner
  const session = await Session.create({ kind: "assistant", metadata })
  return resolveGoalOwner({ kind, id: session.id })
}

async function unavailableProjectModel(directory: string) {
  const config = ConfigPaths.projectFile(directory)
  await fs.mkdir(path.dirname(config), { recursive: true })
  await fs.writeFile(config, JSON.stringify({ model: "goal-initialization-unavailable/model" }))
}

async function awaitModelBlock(directory: string, owner: ContinuousGoalOwner) {
  const deadline = Date.now() + 10_000
  let current
  while (Date.now() < deadline) {
    current = await Instance.provideProjectIdentity({ directory, fn: () => readContinuousGoal(resolveGoalOwner(owner)) })
    if (current?.status === "blocked") return current
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`Goal did not settle its actual model blocker: ${JSON.stringify(current)}`)
}

for (const kind of ["chat", "task", "mission"] as const) {
  test(`${kind} records unavailable Project model admission and preserves explicit retries`, async () => {
    await using project = await memoryProject()
    const initial = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
      const owner = await ownerFor(kind)
      const goal = createContinuousGoal(owner, { requestID: "create", objective: "Observe the real model admission", turnBudget: 2 }, "user")
      return { owner, goal }
    } })
    await unavailableProjectModel(project.path)
    await Instance.disposeAll()
    initializeContinuousGoals()
    try {
      const blocked = await awaitModelBlock(project.path, initial.owner)
      expect(blocked).toMatchObject({
        id: initial.goal.id, owner: { kind, id: initial.owner.id }, status: "blocked", reason: "model_unavailable",
        tokensUsed: initial.goal.tokensUsed, turnsAccepted: initial.goal.turnsAccepted, turnBudget: 2,
      })
      await Instance.provideProjectIdentity({ directory: project.path, fn: () => updateContinuousGoal(initial.owner, {
        requestID: "explicit-retry", goalID: blocked.id, expectedRevision: blocked.revision,
        status: "active", reason: "The operator explicitly retries model admission",
      }, "user") })
      expect(await awaitModelBlock(project.path, initial.owner)).toMatchObject({
        id: initial.goal.id, status: "blocked", reason: "model_unavailable",
        tokensUsed: initial.goal.tokensUsed, turnsAccepted: initial.goal.turnsAccepted,
      })
    } finally {
      await Scheduler.disposeGlobal()
    }
  }, 30_000)
}

test("parallel Projects retain their own unavailable-model Goal blockers", async () => {
  await using first = await memoryDirectory()
  await using second = await memoryDirectory()
  const fixtures = await joinAll([first, second].map(async project => {
    const initial = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
      const owner = await ownerFor("chat")
      return { owner, goal: createContinuousGoal(owner, { requestID: "create", objective: project.path }, "user") }
    } })
    await unavailableProjectModel(project.path)
    return { directory: project.path, ...initial }
  }))
  expect(new Set(fixtures.map(fixture => fixture.owner.projectID)).size).toBe(2)
  await Instance.disposeAll()
  const run = ProjectOwners.runWithInitializedIndependentProject
  const waiting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  using initialization = spyOn(ProjectOwners, "runWithInitializedIndependentProject").mockImplementation(<R>(input: Parameters<typeof run<R>>[0]) => {
    if (input.directory === first.path) {
      waiting.resolve()
      return release.promise.then(() => run(input))
    }
    return run(input)
  })
  initializeContinuousGoals()
  try {
    await waiting.promise
    const independent = await awaitModelBlock(second.path, fixtures[1]!.owner)
    expect(independent).toMatchObject({ id: fixtures[1]!.goal.id, status: "blocked", reason: "model_unavailable" })
    release.resolve()
    const blocked = await joinAll(fixtures.map(fixture => awaitModelBlock(fixture.directory, fixture.owner)))
    expect(blocked.map(goal => ({ id: goal.id, projectID: goal.projectID, status: goal.status, reason: goal.reason })))
      .toEqual(fixtures.map(fixture => ({ id: fixture.goal.id, projectID: fixture.owner.projectID, status: "blocked", reason: "model_unavailable" })))
  } finally {
    release.resolve()
    await Scheduler.disposeGlobal()
  }
}, 30_000)

async function expectFirstGoalTurn(
  owner: GoalOwner,
  goalID: string,
  model: { providerID: string; modelID: string },
  provider: ReturnType<typeof startControlledStreamingProvider>,
) {
  expect(await reconcileContinuousGoal(owner)).toBe("accepted")
  const state = readGoalExecutionState(owner)!
  expect(state.goal).toMatchObject({ id: goalID, status: "budget_limited", turnsAccepted: 1 })
  const { messageID } = goalContinuationIdentity(state.previous!)
  const { sessionID } = owner
  if (owner.kind === "task") {
    expect(Database.use(db => db.all(sql`
      SELECT source, source_id FROM engine_task_root_ingress WHERE task_id=${owner.id}
    `))).toEqual([{ source: "message", source_id: messageID }])
    expect((await Session.messages({ sessionID }))[0]?.info).toMatchObject({ id: messageID, author: "goal-controller", model })
    return
  }
  const reply = await SessionPrompt.loop({ sessionID, reply_to_message_id: messageID })
  expect(reply.info).toMatchObject({ parentID: messageID, finish: "stop", ...model })
  expect(provider.promptRequests().map(r => r.body)).toMatchObject([{ model: model.modelID, stream: true }])
}

for (const kind of ["chat", "task", "mission"] as const) {
  test(`${kind} retains its turn when the scheduler withdraws after model lookup`, async () => {
    await using project = await memoryProject()
    const directory = project.path
    const provider = startControlledStreamingProvider({ autoRelease: true })
    const model = { providerID: "goal-cancel", modelID: "review" }
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const { owner, goal, result, reason } = await Instance.provide({ directory, fn: async () => {
        const owner = await ownerFor(kind, model.providerID + "/" + model.modelID)
        const goal = createContinuousGoal(owner, { requestID: "start", objective: "Complete the review", turnBudget: 1 }, "user")
        const scheduler = new AbortController()
        const reason = new Error("Reconciliation cancelled after checking the model")
        const getModel = Provider.getModel
        using lookup = spyOn(Provider, "getModel").mockImplementation(async (...args) => {
          const resolved = await getModel(...args)
          if (resolved.id === model.modelID) scheduler.abort(reason)
          return resolved
        })
        const result = await reconcileContinuousGoal(owner, scheduler.signal).catch(error => error)
        return { owner, goal, result, reason }
      } })
      await Instance.disposeAll()
      Database.close()
      await Instance.provide({ directory, fn: async () => {
        const { sessionID } = owner
        try {
          expect(readContinuousGoal(owner)).toMatchObject({ id: goal.id, status: "active", turnsAccepted: 0 })
          expect(result).toBe(reason)
          await expectFirstGoalTurn(owner, goal.id, model, provider)
        } finally {
          if (kind !== "task") await SessionPromptState.release(sessionID, directory)
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 240_000)

  test(`${kind} blocks a withdrawn session model before spending its first goal turn`, async () => {
    await using project = await memoryProject()
    const directory = project.path
    const provider = startControlledStreamingProvider({ autoRelease: true })
    const prior = { providerID: "prior-goal", modelID: "review" }
    const replacement = { providerID: "active-goal", modelID: "revised" }
    try {
      await configurePermissionProject(directory, prior, provider.apiURL)
      const owner = await Instance.provide({ directory, fn: async () => {
        expect(await Provider.getModel(prior.providerID, prior.modelID)).toMatchObject({ id: prior.modelID })
        return ownerFor(kind, prior.providerID + "/" + prior.modelID)
      } })
      await configurePermissionProject(directory, replacement, provider.apiURL)
      await Instance.disposeAll()
      Database.close()
      await Instance.provide({ directory, fn: async () => {
        const { sessionID } = owner
        const config = await EffectiveConfig.effective({ sessionID })
        await expect(Provider.getModel(prior.providerID, prior.modelID, { config })).rejects.toMatchObject({
          name: "ProviderModelNotFoundError", data: prior,
        })
        const goal = createContinuousGoal(owner, { requestID: "start", objective: "Finish review", turnBudget: 1 }, "user")
        try {
          const outcome = await reconcileContinuousGoal(owner)
          const blocked = readContinuousGoal(owner)!
          expect({ outcome, goal: blocked }).toMatchObject({
            outcome: "blocked",
            goal: { id: goal.id, status: "blocked", reason: "model_unavailable", turnsAccepted: 0, tokensUsed: 0 },
          })
          if (kind === "task") {
            await configurePermissionProject(directory, prior, provider.apiURL)
            const { EngineService } = await import("@/task-api")
            expect(await EngineService.getTaskOperatorModelContext(owner.id)).toEqual({
              taskID: owner.id, sessionID, agent: "orchestrator", model: prior, variant: undefined,
            })
          } else {
            await Session.mergeConfigOverlay({
              sessionID, patch: { model: replacement.providerID + "/" + replacement.modelID },
            })
          }
          updateContinuousGoal(owner, {
            goalID: goal.id, requestID: "resume", expectedRevision: blocked.revision, status: "active", reason: "Model replaced",
          }, "user")
          await expectFirstGoalTurn(owner, goal.id, kind === "task" ? prior : replacement, provider)
        } finally {
          if (kind !== "task") await SessionPromptState.release(sessionID, directory)
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 240_000)

  test(`${kind} records a missing model as a durable blocker and preserves usage across explicit retries`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const owner = await ownerFor(kind)
        const created = createContinuousGoal(
          owner,
          {
            requestID: "create",
            objective: "Verify the configured model",
            turnBudget: 2,
          },
          "user",
        )
        const capture = captureContinuousGoalUsage(owner.sessionID)!
        UsageLedger.record({
          providerID: "contract",
          modelID: "prior-stream",
          sessionID: owner.sessionID,
          purpose: "session",
          tokens: { total: 17, input: 15, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          costUSD: 0,
          billing: { status: "unpriced" },
          onRecorded: capture,
        })
        expect(await reconcileContinuousGoal(owner)).toBe("blocked")
        const blocked = readContinuousGoal(owner)!
        expect(blocked).toMatchObject({
          id: created.id,
          objective: created.objective,
          status: "blocked",
          reason: "model_not_configured",
          tokensUsed: 17,
          turnsAccepted: 0,
          turnBudget: 2,
        })
        expect(await reconcileContinuousGoal(owner)).toBe("blocked")
        expect(readContinuousGoal(owner)).toEqual(blocked)
        const resumed = updateContinuousGoal(
          owner,
          {
            requestID: "resume",
            goalID: blocked.id,
            expectedRevision: blocked.revision,
            status: "active",
            reason: "Operator explicitly retries after reviewing the model requirement",
          },
          "user",
        )
        expect(resumed).toMatchObject({ id: created.id, status: "active", tokensUsed: 17, turnsAccepted: 0 })
        expect(await reconcileContinuousGoal(owner)).toBe("blocked")
        expect(readContinuousGoal(owner)).toMatchObject({
          id: created.id,
          status: "blocked",
          reason: "model_not_configured",
          tokensUsed: 17,
          turnsAccepted: 0,
        })
      },
    })
  })
}

test("concurrent missing-model admissions replay one durable blocker", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const owner = await ownerFor("chat")
      const created = createContinuousGoal(
        owner,
        { requestID: "create", objective: "Review the real model blocker" },
        "user",
      )
      const outcomes = await Promise.allSettled([reconcileContinuousGoal(owner), reconcileContinuousGoal(owner)])
      expect(
        outcomes
          .map((outcome) => {
            if (outcome.status === "fulfilled") return outcome.value
            if (ContinuousGoalError.isInstance(outcome.reason)) return outcome.reason.data.code
            throw outcome.reason
          })
          .sort(),
      ).toEqual(["blocked", "blocked"])
      expect(readContinuousGoal(owner)).toMatchObject({
        id: created.id,
        status: "blocked",
        reason: "model_not_configured",
        turnsAccepted: 0,
      })
      expect(
        Database.use((db) =>
          db.all(sql`SELECT json_extract(payload,'$.author') AS author
      FROM protocol_event WHERE type='continuous_goal.updated'
      AND json_extract(payload,'$.goal_id')=${created.id}`),
        ),
      ).toEqual([{ author: "goal-controller" }])
    },
  })
})

test("a user pause wins over an earlier model admission attempt", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const owner = await ownerFor("chat")
      const created = createContinuousGoal(
        owner,
        { requestID: "create", objective: "Respect the operator decision" },
        "user",
      )
      const pending = reconcileContinuousGoal(owner)
      const paused = updateContinuousGoal(
        owner,
        {
          requestID: "pause",
          goalID: created.id,
          expectedRevision: created.revision,
          status: "paused",
          reason: "Operator paused during model admission",
        },
        "user",
      )
      const outcome = await pending.then(
        (value) => value,
        (error) => {
          if (ContinuousGoalError.isInstance(error)) return error.data.code
          throw error
        },
      )
      expect(outcome).toBe("revision_conflict")
      expect(readContinuousGoal(owner)).toEqual(paused)
      expect(await reconcileContinuousGoal(owner)).toBe("paused")
    },
  })
})

test("a Mission close and reopen retains its Goal pause during model admission", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const owner = await ownerFor("mission")
    const goal = createContinuousGoal(owner, { requestID: "create", objective: "Respect the original cancellation boundary" }, "user")
    const pending = reconcileContinuousGoal(owner)
    const settled = pending.then(value => ({ value }), error => ({ error }))
    try {
      Database.immediateTransaction(() => {
        ProtocolStore.appendEventInTransaction({
          kind: "event", type: "mission.execution.closed", aggregate: "session", aggregate_id: owner.sessionID,
          source: "mission.abort", correlation_id: randomUUID(),
          payload: { missionID: owner.missionID, requestID: "close", provenance: { kind: "request", surface: "api", reason: "Operator cancelled" } },
        })
        ProtocolStore.appendEventInTransaction({
          kind: "event", type: "mission.execution.opened", aggregate: "session", aggregate_id: owner.sessionID,
          source: "mission.wake", correlation_id: randomUUID(),
          payload: { missionID: owner.missionID, requestID: "reopen", requestFingerprint: "b".repeat(64) },
        })
      })
      expect(await settled).toEqual({ value: "paused" })
      expect(readContinuousGoal(owner)).toMatchObject({ id: goal.id, revision: goal.revision, status: "paused", reason: "mission_closed" })
    } finally {
      await settled
    }
  } })
})

test("directory and owner cursors carry discovery through a busy Project and a full owner page", async () => {
  await using first = await memoryDirectory()
  await using second = await memoryDirectory()
  const directories = [first.path, second.path].sort()
  const expected: string[] = []
  for (const directory of directories) {
    await Instance.provideProjectIdentity({ directory, fn: async () => {
      const count = directory === directories[0] ? 17 : 1
      for (let i = 0; i < count; i++) {
        const owner = await ownerFor("chat")
        createContinuousGoal(owner, { requestID: "create-" + i, objective: directory }, "user")
        if (count === 17) expected.push(owner.id)
      }
    } })
  }
  const directory = nextGoalDirectory(undefined, [])!
  expect(directory).toBe(directories[0]!)
  expect(nextGoalDirectory(directory, [directory])).toBe(directories[1]!)
  const page = goalRecoveryHints({ directory })
  const tail = goalRecoveryHints({ directory }, page.next)
  expect([page.owners.length, tail.owners.length]).toEqual([16, 1])
  expect([...page.owners, ...tail.owners].map(owner => owner.id).sort()).toEqual(expected.sort())
}, 30_000)
