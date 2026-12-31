import { afterEach, describe, expect, test } from "bun:test"
import { Hono } from "hono"
import { randomUUID } from "node:crypto"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { longPausedGoal, missionOwner, taskOwner } from "./fixture/continuous-goal-owner"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { SessionEventLog } from "@/session/event-log"
import { SessionPrompt } from "@/session/prompt"
import { readFile } from "node:fs/promises"
import { ProtocolStore } from "@/protocol/store"
import { Identifier } from "@/id/id"
import { UsageLedger } from "@/usage"
import { project as projectGoal } from "@/continuous-goal/projection"
import { type ContinuousGoalOwner, type ContinuousGoalView } from "@/continuous-goal/schema"
import {
  captureContinuousGoalUsage,
  continuousGoalSystem,
  createContinuousGoal,
  goalOwnerForAgent,
  goalScopeSessionIDs,
  inheritedContinuousGoal,
  readContinuousGoal,
  resolveGoalOwner,
  updateContinuousGoal,
  type GoalOwner,
} from "@/continuous-goal/store"
import { ContinuousGoalRoutes } from "@/server/routes/continuous-goal"
import { serverErrorResponse } from "@/server/error-handler"
import { ContinuousGoalTools } from "@/tool/continuous-goal"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

async function ownerFixture(kind: ContinuousGoalOwner["kind"], mission?: GoalOwner) {
  if (kind === "task") {
    const { owner, root: session } = await taskOwner(mission)
    const agent = await Session.create({ kind: "orchestrator", parentID: session.id })
    return { owner, session, agent }
  }
  if (kind === "mission") {
    const { owner, session } = await missionOwner()
    return { owner, session, agent: session }
  }
  const session = await Session.create({ kind: "assistant", title: "Independent Chat goal audit" })
  return { owner: resolveGoalOwner({ kind, id: session.id }), session, agent: session }
}

function goalApp() {
  return new Hono().onError(serverErrorResponse).route("/continuous-goal", ContinuousGoalRoutes())
}

function goalRequest(app: ReturnType<typeof goalApp>, owner: ContinuousGoalOwner, method: string, body?: unknown) {
  return app.request(`/continuous-goal/${owner.kind}/${owner.id}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function recordUsage(sessionID: string, total: number, onRecorded?: (id: string) => void) {
  UsageLedger.record({
    providerID: "audit-provider",
    modelID: "audit-model",
    sessionID,
    purpose: "session",
    tokens: { total, input: total - 7, output: 2, reasoning: 1, cache: { read: 3, write: 1 } },
    costUSD: 0,
    billing: { status: "unpriced" },
    onRecorded,
  })
}

async function toolExecute(id: string, sessionID: string, args: unknown, toolPartID?: string, init?: Tool.InitContext) {
  const tool = await ContinuousGoalTools.find((candidate) => candidate.id === id)!.init(init)
  return tool.execute(args as never, {
    sessionID,
    messageID: Identifier.ascending("message"),
    agent: "audit",
    callID: "provider_" + randomUUID().repeat(6),
    extra: { toolPartID },
    abort: new AbortController().signal,
    messages: [],
    executionSurface: Tool.executionSurface([id], []),
    metadata() {},
  })
}

describe("independent continuous goal persistence and authority audit", () => {
  test("a long goal receipt keeps its revision through model delivery, reopening and import", async () => {
    await using project = await memoryProject("long-goal")
    const directory = project.path
    const model = { providerID: "local-goal", modelID: "session-prompt-owner-model" }
    const id = "get_continuous_goal"
    const provider = startControlledStreamingProvider({
      autoRelease: true, promptToolCalls: [{ id: "get_status", name: id, arguments: {} }],
    })
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const goal = await Instance.provide({ directory, fn: async () => {
        const { session, owner } = await ownerFixture("chat")
        const goal = longPausedGoal(owner)
        await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "coding", model,
          parts: [{ type: "text", text: "Report the current goal and its status." }],
        })
        return goal
      } })
      const body = provider.promptRequests()[1]!.body as { messages: { role: string; content: string }[] }
      const received = body.messages.findLast(message => message.role === "tool")!.content
      const preview = {
        id: goal.id, revision: goal.revision, owner: goal.owner, status: "paused", reason: goal.reason,
        turnBudget: 3, turnsAccepted: 0, truncated: true, objective_preview: expect.stringMatching(/^核对收据。.*列出差异。$/s),
      }
      expect(JSON.parse(received)).toMatchObject({ ...preview, full_output_path: expect.any(String) })
      await Instance.disposeAll()
      await Instance.provide({ directory, fn: async () => {
        const imported = await Session.create({ kind: "assistant", title: "Imported goal history" })
        const archive = await SessionEventLog.exportJsonl(goal.sessionID)
        const mismatched = JSON.stringify({ ...JSON.parse(received), full_output_path: "other-goal.txt" })
        await expect(SessionEventLog.importJsonl(imported.id, archive.replace(JSON.stringify(received), JSON.stringify(mismatched))))
          .rejects.toMatchObject({
            name: "SessionRolloutImportError",
            data: { code: "invalid_bundle", message: "Goal result path does not match the tool output binding" },
          })
        await SessionEventLog.importJsonl(imported.id, archive)
        for (const sessionID of [goal.sessionID, imported.id]) {
          const part = (await Session.messages({ sessionID })).flatMap(m => m.parts).find(p => p.type === "tool" && p.tool === id)
          if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("Expected completed goal receipt")
          const file = part.state.metadata.outputPath
          if (typeof file !== "string") throw new Error("Expected recoverable goal output")
          expect(JSON.parse(part.state.output)).toMatchObject({ ...preview, full_output_path: file })
          expect(JSON.parse(await readFile(file, "utf8"))).toEqual(part.state.metadata.continuousGoal)
          expect(part.state.metadata.continuousGoal).toMatchObject({ objective: goal.objective, revision: goal.revision })
        }
        const limited = await toolExecute(id, goal.sessionID, {})
        expect(JSON.parse(limited.output)).toMatchObject({ ...preview, full_output_path: null })
        const script = await toolExecute(id, goal.sessionID, {}, undefined, { resultConsumer: "script" })
        expect(JSON.parse(script.output)).toEqual(readContinuousGoal(resolveGoalOwner(goal.owner)))
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test.each(["chat", "mission"] as const)("%s: long provider call IDs replay mutations by the tool part identity", async (kind) => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { owner, agent } = await ownerFixture(kind)
      const createID = Identifier.ascending("part")
      const input = { objective: "Inspect the latest document", turnBudget: 2 }
      const create = await toolExecute("create_continuous_goal", agent.id, input, createID)
      const goal = readContinuousGoal(owner)!
      expect(goal).toMatchObject({ ...input, status: "active" })
      expect(JSON.parse(create.output)).toEqual(goal)
      expect(createContinuousGoal(owner, { ...input, requestID: createID }, agent.id)).toEqual(goal)

      const updateID = Identifier.ascending("part")
      const update = {
        goalID: goal.id, expectedRevision: goal.revision, status: "paused" as const, reason: "User requested a pause",
      }
      const pause = await toolExecute("update_continuous_goal", agent.id, { ...update, turnBudget: undefined }, updateID)
      await Database.awaitEffectIdle(30_000)
      Database.close()
      const replay = await toolExecute("update_continuous_goal", agent.id, { ...update, turnBudget: undefined }, updateID)
      expect(JSON.parse(pause.output)).toMatchObject({ id: goal.id, status: "paused", reason: update.reason })
      expect(JSON.parse(replay.output)).toEqual(JSON.parse(pause.output))
      const created = await toolExecute("create_continuous_goal", agent.id, { ...input, tokenBudget: undefined }, createID)
      expect(JSON.parse(created.output)).toEqual(JSON.parse(pause.output))
      expect(readContinuousGoal(owner)).toEqual(JSON.parse(pause.output))
      await expect(toolExecute("update_continuous_goal", agent.id, { ...update, turnBudget: 3 }, updateID))
        .rejects.toMatchObject({ name: "ContinuousGoalError", data: { code: "conflict" } })
      await expect(toolExecute("update_continuous_goal", agent.id, update, Identifier.ascending("part")))
        .rejects.toMatchObject({ name: "ContinuousGoalError", data: { code: "revision_conflict" } })
    } })
  }, 30_000)

  for (const kind of ["chat", "task", "mission"] as const) {
    test(`${kind}: real HTTP mutation, native Tool read, replay and revision error share persisted state`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const { owner, agent } = await ownerFixture(kind)
          const app = goalApp()
          const input = {
            requestID: "http-create",
            objective: "  Verify one objective  ",
            tokenBudget: 80,
            turnBudget: 3,
          }
          const created = await goalRequest(app, owner, "POST", input)
          expect(created.status).toBe(200)
          const goal = await created.json()
          expect(goal).toMatchObject({
            objective: "Verify one objective",
            owner: { kind, id: owner.id },
            status: "active",
            tokensUsed: 0,
            turnsAccepted: 0,
          })
          expect(goalOwnerForAgent(agent.id)).toEqual(owner)
          const [instruction] = continuousGoalSystem(agent.id, ["get_continuous_goal", "update_continuous_goal"])
          expect(instruction).toContain("Continue the active objective")
          expect(instruction).toContain("Use update_continuous_goal with the current revision")
          expect(JSON.parse((await toolExecute("get_continuous_goal", agent.id, {})).output)).toEqual(goal)
          const replay = await goalRequest(app, owner, "POST", input)
          expect(await replay.json()).toEqual(goal)
          const wrongInput = await goalRequest(app, owner, "POST", { ...input, objective: "Another objective" })
          expect(wrongInput.status).toBe(409)
          expect(await wrongInput.json()).toMatchObject({ name: "ContinuousGoalError", data: { code: "conflict" } })
          const update = {
            requestID: "http-pause",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "paused",
            reason: "User requested pause",
          }
          const reused = await goalRequest(app, owner, "PATCH", { ...update, requestID: input.requestID })
          expect(reused.status).toBe(409)
          expect(await reused.json()).toMatchObject({ name: "ContinuousGoalError", data: { code: "conflict" } })
          expect(await (await goalRequest(app, owner, "GET")).json()).toEqual(goal)
          const paused = await goalRequest(app, owner, "PATCH", update)
          expect(paused.status).toBe(200)
          const current = await paused.json()
          expect(current).toMatchObject({ id: goal.id, status: "paused", tokenBudget: 80, turnBudget: 3 })
          expect(await (await goalRequest(app, owner, "PATCH", update)).json()).toEqual(current)
          const stale = await goalRequest(app, owner, "PATCH", { ...update, requestID: "stale", status: "active" })
          expect(stale.status).toBe(409)
          expect(await stale.json()).toMatchObject({ name: "ContinuousGoalError", data: { code: "revision_conflict" } })
          expect(await (await goalRequest(app, owner, "GET")).json()).toEqual(current)
          const finish = {
            ...update, requestID: "http-close", expectedRevision: current.revision,
            status: "complete", reason: "Verified the submitted document",
          }
          const completed = await goalRequest(app, owner, "PATCH", finish)
          expect(completed.status).toBe(200)
          const final = await completed.json()
          expect(final).toMatchObject({ id: goal.id, status: "complete" })
          const replacement = await goalRequest(app, owner, "POST", { ...input, requestID: finish.requestID })
          expect(replacement.status).toBe(409)
          expect(await replacement.json()).toMatchObject({ name: "ContinuousGoalError", data: { code: "conflict" } })
          expect(await (await goalRequest(app, owner, "GET")).json()).toEqual(final)
        },
      })
    })

    test(`${kind}: late descendant settlement retains its original goal across completion and archive`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const { owner, session, agent } = await ownerFixture(kind)
          const child = await Session.create({ kind: "build", parentID: agent.id })
          const input = { requestID: "first", objective: "First exact settlement", tokenBudget: 100 }
          const first = createContinuousGoal(owner, input, "user")
          const firstCapture = captureContinuousGoalUsage(child.id)
          expect(typeof firstCapture).toBe("function")
          updateContinuousGoal(
            owner,
            {
              requestID: "first-done",
              goalID: first.id,
              expectedRevision: first.revision,
              status: "complete",
              reason: "Result verified",
            },
            agent.id,
          )
          const second = createContinuousGoal(
            owner,
            { requestID: "second", objective: "Second exact settlement", tokenBudget: 100 },
            "user",
          )
          const secondCapture = captureContinuousGoalUsage(child.id)
          expect(typeof secondCapture).toBe("function")
          await Session.setArchived({ sessionID: session.id, time: 0 })
          const archivedRead = await goalRequest(goalApp(), owner, "GET")
          expect(archivedRead.status).toBe(200)
          expect(await archivedRead.json()).toMatchObject({
            id: second.id,
            objective: second.objective,
            status: "paused",
            reason: "owner_archived",
          })
          recordUsage(child.id, 17, firstCapture)
          recordUsage(child.id, 31, secondCapture)
          await Session.setArchived({ sessionID: session.id, time: null })
          expect(Database.readSnapshot(db => projectGoal(db, owner, first.id)?.goal)).toMatchObject({
            id: first.id,
            status: "complete",
            tokensUsed: 17,
          })
          expect(readContinuousGoal(owner)).toMatchObject({
            id: second.id,
            status: "paused",
            reason: "owner_archived",
            tokensUsed: 31,
            tokenBudget: 100,
          })
          expect(goalScopeSessionIDs(owner).includes(child.id)).toBe(true)
        },
      })
    })

    test(`${kind}: descendant inherits exact accounting scope and gets a typed mutation refusal`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const { owner, agent } = await ownerFixture(kind)
          const child = await Session.create({ kind: "build", parentID: agent.id })
          const goal = createContinuousGoal(owner, { requestID: "owner-goal", objective: "Shared evidence" }, "user")
          expect(inheritedContinuousGoal(child.id)).toEqual(goal)
          expect(continuousGoalSystem(child.id)[0]).toContain("Work only on the delegated scope")
          await expect(
            toolExecute("create_continuous_goal", child.id, { objective: "Parallel child goal" }),
          ).rejects.toMatchObject({ name: "ContinuousGoalError", data: { code: "owner_forbidden" } })
          await expect(
            toolExecute("update_continuous_goal", child.id, {
              goalID: goal.id,
              expectedRevision: goal.revision,
              status: "complete",
              reason: "Child claim",
            }),
          ).rejects.toMatchObject({ name: "ContinuousGoalError", data: { code: "owner_forbidden" } })
          recordUsage(child.id, 23, captureContinuousGoalUsage(child.id))
          expect(readContinuousGoal(owner)).toMatchObject({ id: goal.id, status: "active", tokensUsed: 23 })
        },
      })
    })

    test(`${kind}: retained owner deletion returns unavailable while preserving exact late usage`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const { owner, session } = await ownerFixture(kind)
          if (kind === "chat")
            await Session.mergeMetadata({
              sessionID: session.id,
              patch: { globalChatStart: { requestID: "audit-retained-chat" } },
            })
          const goal = createContinuousGoal(owner, { requestID: "delete", objective: "Retain audit evidence" }, "user")
          const captured = captureContinuousGoalUsage(session.id)
          if (kind === "task")
            Database.immediateTransaction(() =>
              ProtocolStore.appendEventInTransaction({
                kind: "event",
                type: "task.settled",
                aggregate: "task",
                aggregate_id: owner.id,
                session_id: session.id,
                source: "test",
                payload: { ingressID: Identifier.ascending("artifact"), dispositionID: Identifier.ascending("artifact"), summary: "Task ingress settled" },
              }),
            )
          const { EngineService } = await import("@/task-api")
          const result = await EngineService.deleteSession(session.id, {
            projectID: owner.projectID,
            deleteTasks: kind === "task",
          })
          expect(result).toMatchObject({ status: "tombstoned", sessionHistoryRetained: true })
          recordUsage(session.id, 37, captured)
          expect(readContinuousGoal(owner)).toMatchObject({
            id: goal.id,
            status: "paused",
            reason: "owner_unavailable",
            tokensUsed: 37,
          })
          for (const method of ["GET", "PATCH"]) {
            const response = await goalRequest(
              goalApp(),
              owner,
              method,
              method === "PATCH"
                ? {
                    requestID: "deleted-complete",
                    goalID: goal.id,
                    expectedRevision: goal.revision,
                    status: "complete",
                    reason: "Attempt after retained deletion",
                  }
                : undefined,
            )
            expect(response.status).toBe(409)
            expect(await response.json()).toMatchObject({
              name: "ContinuousGoalError",
              data: { code: "owner_unavailable" },
            })
          }
        },
      })
    })
  }

  test("nested sessions charge their own Mission and Task under independent live objectives", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const mission = await ownerFixture("mission")
      const linked = await ownerFixture("task", mission.owner)
      const standalone = await ownerFixture("task")
      const chat = await ownerFixture("chat")
      const branches = [
        { parent: linked.agent, owner: mission.owner, tokens: 31 },
        { parent: standalone.agent, owner: standalone.owner, tokens: 47 },
        { parent: chat.session, owner: chat.owner, tokens: 53 },
      ]
      const active: Array<{ owner: GoalOwner; goal: ContinuousGoalView; leaf: Session.Info; tokens: number }> = []
      for (const { parent, owner, tokens } of branches) {
        const goal = createContinuousGoal(owner, { requestID: "start", objective: "Track " + owner.kind }, "user")
        const child = await Session.create({ kind: "assistant", parentID: parent.id })
        const leaf = await Session.create({ kind: "assistant", parentID: child.id })
        active.push({ goal, leaf, owner, tokens })
      }
      expect(continuousGoalSystem(linked.agent.id, ["update_continuous_goal"])[0])
        .toContain("Work only on the delegated scope")
      for (const { goal, leaf, tokens } of active) {
        expect(inheritedContinuousGoal(leaf.id)).toEqual(goal)
        recordUsage(leaf.id, tokens, captureContinuousGoalUsage(leaf.id))
      }
      for (const { goal, owner, tokens } of active) {
        expect(readContinuousGoal(owner)).toMatchObject({ id: goal.id, tokensUsed: tokens })
      }
    } })
  }, 30_000)

  test("archived Mission retains unresolved scope ownership over its child Task", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ownerFixture("mission")
        const task = await ownerFixture("task", mission.owner)
        const goal = createContinuousGoal(
          mission.owner,
          { requestID: "mission", objective: "One Mission objective" },
          "user",
        )
        const inFlight = captureContinuousGoalUsage(task.agent.id)
        await Session.setArchived({ sessionID: mission.session.id, time: Date.now() })
        const response = await goalRequest(goalApp(), task.owner, "POST", {
          requestID: "task",
          objective: "Overlapping Task objective",
        })
        expect(response.status).toBe(409)
        expect(await response.json()).toMatchObject({
          name: "ContinuousGoalError",
          data: { code: "overlapping_owner" },
        })
        expect(inheritedContinuousGoal(task.agent.id)).toMatchObject({
          id: goal.id,
          status: "paused",
          reason: "owner_archived",
        })
        recordUsage(task.agent.id, 41, inFlight)
        await Session.setArchived({ sessionID: mission.session.id, time: null })
        const restored = readContinuousGoal(mission.owner)!
        expect(restored).toMatchObject({ id: goal.id, status: "paused", reason: "owner_archived", tokensUsed: 41 })
        expect(
          updateContinuousGoal(
            mission.owner,
            {
              requestID: "resume",
              goalID: goal.id,
              expectedRevision: restored.revision,
              status: "active",
              reason: "User explicitly resumed",
            },
            "user",
          ),
        ).toMatchObject({ id: goal.id, status: "active" })
        expect(inheritedContinuousGoal(task.agent.id)?.id).toBe(goal.id)
      },
    })
  })

  test("archived child Task retains unresolved scope ownership when Mission requests a goal", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ownerFixture("mission")
        const task = await ownerFixture("task", mission.owner)
        const goal = createContinuousGoal(task.owner, { requestID: "task", objective: "One Task objective" }, "user")
        Database.immediateTransaction(() =>
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "task.settled",
            aggregate: "task",
            aggregate_id: task.owner.id,
            session_id: task.session.id,
            source: "test",
            payload: { ingressID: Identifier.ascending("artifact"), dispositionID: Identifier.ascending("artifact"), summary: "Task ingress settled" },
          }),
        )
        const { EngineService } = await import("@/task-api")
        await EngineService.setTaskArchived(task.owner.id, true)
        const response = await goalRequest(goalApp(), mission.owner, "POST", {
          requestID: "mission",
          objective: "Overlapping Mission objective",
        })
        expect(response.status).toBe(409)
        expect(await response.json()).toMatchObject({
          name: "ContinuousGoalError",
          data: { code: "overlapping_owner" },
        })
        await EngineService.setTaskArchived(task.owner.id, false)
        const restored = readContinuousGoal(task.owner)!
        expect(restored).toMatchObject({ id: goal.id, status: "paused", reason: "owner_archived" })
        expect(
          updateContinuousGoal(
            task.owner,
            {
              requestID: "resume",
              goalID: goal.id,
              expectedRevision: restored.revision,
              status: "active",
              reason: "User explicitly resumed",
            },
            "user",
          ),
        ).toMatchObject({ id: goal.id, status: "active" })
        expect(inheritedContinuousGoal(task.agent.id)?.id).toBe(goal.id)
      },
    })
  })

  test("public routes resolve Project ownership before reading or mutating a foreign goal", async () => {
    await using first = await memoryProject("independent-goal-first")
    await using second = await memoryProject("independent-goal-second")
    const owners = await Instance.provide({
      directory: first.path,
      fn: async () => {
        const result: Array<{ owner: GoalOwner; goal: ContinuousGoalView }> = []
        for (const kind of ["chat", "task", "mission"] as const) {
          const { owner } = await ownerFixture(kind)
          const goal = createContinuousGoal(owner, { requestID: "local", objective: "Current Project goal" }, "user")
          result.push({ owner, goal })
        }
        return result
      },
    })
    await Instance.provide({
      directory: second.path,
      fn: async () => {
        for (const { owner, goal } of owners) {
          for (const method of ["GET", "POST", "PATCH"]) {
            const response = await goalRequest(
              goalApp(),
              owner,
              method,
              method === "POST"
                ? { requestID: "foreign", objective: "Different Project" }
                : method === "PATCH"
                  ? {
                      requestID: "foreign",
                      goalID: goal.id,
                      expectedRevision: goal.revision,
                      status: "complete",
                      reason: "Different Project",
                    }
                  : undefined,
            )
            expect(response.status).toBe(409)
            expect(await response.json()).toMatchObject({
              name: "ContinuousGoalError",
              data: { code: "owner_unavailable" },
            })
          }
        }
      },
    })
  })
})
