import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { MessageTable } from "@/session/session.sql"
import { Hono } from "hono"
import { randomUUID } from "node:crypto"
import { Instance } from "@/project/instance"
import { Config } from "@/config/config"
import { Session } from "@/session"
import { requireTask } from "@/engine/store"
import { Message } from "@/session/message"
import { operatorInputStop } from "@/session/completed-reply"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { MessageStore } from "@/session/message-store"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionWake } from "@/session/wake"
import { configurePermissionProject, controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database, eq } from "@/storage/db"
import { AttachmentStore } from "@/storage/attachment-store"
import { missionOwner, taskOwner } from "./fixture/continuous-goal-owner"
import { EngineTaskRootIngressTable, EngineTaskTable } from "@/engine/engine.sql"
import { taskRootIngressID } from "@/engine/task-root-ingress-identity"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { ProtocolStore } from "@/protocol/store"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import {
  hasActiveTaskControlRuntime,
  persistTaskRootMessageIngressInTransaction,
} from "@/engine/task-root-ingress-delivery"
import { currentOrchestratorControlMessage } from "@/orchestrator/agent"
import { createTaskWait } from "@/engine/task-wait"
import { acceptTaskRootIngressInTransaction, acquireTaskRootIngressLease } from "@/engine/task-root-fact-store"
import { recordTaskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { Identifier } from "@/id/id"
import { SessionStatus } from "@/session/status"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { listConversationAgentSessionsForSessionTree } from "@/orchestrator/task-event"
import { UsageLedger } from "@/usage"
import { ContinuousGoalError } from "@/continuous-goal/schema"
import {
  createContinuousGoal,
  goalContinuationIdentity,
  readContinuousGoal,
  readGoalExecutionState,
  updateContinuousGoal,
  resolveGoalOwner,
  goalOwnerForAgent,
  goalOwnerBoundary,
  captureContinuousGoalUsage,
  continuousGoalPromptContext,
  continuousGoalSystem,
  inheritedContinuousGoal,
  goalScope,
  goalScopeCandidates,
  goalScopeSessionIDs,
  planGoalContinuation,
  requestGoalContinuation,
  projectGoalOwners,
} from "@/continuous-goal/store"
import { ContinuousGoalRoutes } from "@/server/routes/continuous-goal"
import {
  admitGoalContinuation,
  BACKGROUND_PROCESS_GOAL_SUPERVISION_INTERVAL_MS,
  goalContinuationFrontier,
  initializeContinuousGoals,
  MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES,
  projectGoalExecutionCandidates,
  reconcileContinuousGoal,
  TRANSIENT_API_ERROR_GOAL_RECOVERY_BASE_MS,
  transientApiErrorGoalBackoffMs,
} from "@/continuous-goal/controller"
import { Scheduler } from "@/scheduler"
import { AutomationService } from "@/scheduler/automation-service"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { serverErrorResponse } from "@/server/error-handler"
import { ContinuousGoalTools } from "@/tool/continuous-goal"
import { Tool } from "@/tool/tool"
import { holdPromptOwner } from "./fixture/session-prompt-owner"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

function errorCode(run: () => unknown) {
  try {
    run()
  } catch (error) {
    if (ContinuousGoalError.isInstance(error as Error))
      return (error as InstanceType<typeof ContinuousGoalError>).data.code
    throw error
  }
  throw new Error("Expected a typed goal contract error.")
}

function recordUsage(sessionID: string, total: number, onRecorded?: (id: string) => void) {
  UsageLedger.record({
    providerID: "contract-provider",
    modelID: "contract-model",
    sessionID,
    purpose: "session",
    tokens: { total, input: total - 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    costUSD: 0,
    billing: { status: "unpriced" },
    onRecorded,
  })
}

describe("durable continuous goal contracts", () => {
  test("an idle goal ancestor observes an executing grandchild and yields to its parked input", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "assistant" })
        const child = await Session.create({ kind: "assistant", parentID: root.id })
        const leaf = await Session.create({ kind: "assistant", parentID: child.id })
        const other = await Session.create({ kind: "assistant" })
        const owner = goalOwnerForAgent(root.id)
        createContinuousGoal(owner, { requestID: "create", objective: "Continue after the child settles" }, "user")
        SessionInbox.enqueue({ sessionID: other.id, parts: [{ type: "text", text: "Independent input" }] })
        const expected = [root.id, child.id, leaf.id].sort()
        expect(goalScopeSessionIDs(owner).sort()).toEqual(expected)
        const ledger = listConversationAgentSessionsForSessionTree({ projectID: root.projectID, sessionID: root.id })
        expect(ledger.map(row => row.sessionID).sort()).toEqual(expected)
        expect(goalScopeCandidates(goalScope(owner), new Set([other.id, leaf.id]))).toEqual([{ id: leaf.id, execution: 0, inbox: 0 }])

        const hold = SessionPromptOwner.acquire({ sessionID: leaf.id, projectID: leaf.projectID, directory: project.path })
        if (!hold.acquired) throw new Error("Could not acquire the grandchild")
        try {
          expect(goalContinuationFrontier(owner)).toBe("start")
          const model = { providerID: "contract-provider", modelID: "contract-model" }
          const input = await Session.updateMessage({
            id: Identifier.ascending("message"), role: "user", sessionID: leaf.id,
            author: "user", time: { created: Date.now() }, agent: "chat", model,
          })
          const assistant = Message.Assistant.parse(await Session.beginAssistantReply({
            id: Identifier.ascending("message"), sessionID: leaf.id, role: "assistant",
            author: "chat", agent: "chat", parentID: input.id, acceptedInputMessageIDs: [input.id],
            ...model, path: { cwd: project.path, root: project.path }, time: { created: Date.now() }, cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          }))
          expect(goalScopeCandidates(goalScope(owner), new Set())).toEqual([{ id: leaf.id, execution: 1, inbox: 0 }])
          expect(await reconcileContinuousGoal(owner)).toBe("waiting")
          await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: Date.now() } })
          expect(goalContinuationFrontier(owner)).toBe("start")
        } finally {
          SessionPromptOwner.release(hold.authority)
        }

        SessionInbox.enqueue({ sessionID: leaf.id, parts: [{ type: "text", text: "Child follow-up" }] })
        expect(goalScopeCandidates(goalScope(owner), new Set())).toEqual([{ id: leaf.id, execution: 0, inbox: 1 }])
        expect(await reconcileContinuousGoal(owner)).toBe("waiting")
        expect(SessionInbox.clear({ sessionID: leaf.id }).removedCount).toBe(1)
        expect(goalContinuationFrontier(owner)).toBe("start")
      },
    })
  })

  test("reopening a deleted child's old handoff gives the goal and the next operator their own turn", async () => {
    await using project = await memoryProject()
    const saved = await Instance.provide({ directory: project.path, fn: async () => {
      const root = await Session.create({ kind: "assistant" })
      const child = await Session.create({ kind: "assistant", parentID: root.id })
      const owner = goalOwnerForAgent(root.id)
      createContinuousGoal(owner, { requestID: "goal", objective: "Finish the review" }, "user")
      const input = {
        sessionID: root.id, sourceKind: "subagent", author: "subagent", agent: "coding", lane: "next_turn",
        requestID: "subagent-settled:" + child.id + ":previous",
        parts: [{ type: "text", text: "Earlier handoff" }],
        metadata: { backgroundWakeup: { kind: "subagent", childSessionID: child.id, status: "completed" } },
      } satisfies SessionInbox.EnqueueInput
      const queued = SessionInbox.enqueue(input, { wakeup: false })
      expect(await reconcileContinuousGoal(owner)).toBe("waiting")
      // Simulate a prior writer that committed a deletion without the parent inbox retirement.
      Database.immediateTransaction(() => ProtocolStore.appendEventInTransaction({
        kind: "event", type: "session.deleted", aggregate: "session", aggregate_id: child.id,
        source: "session.delete", payload: null,
      }))
      return { input, itemID: queued.item.id, revision: queued.view.revision }
    } })
    await Instance.disposeAll()
    await Database.awaitEffectIdle(30_000)
    Database.close()
    await Instance.provide({ directory: project.path, fn: async () => {
      const sessionID = saved.input.sessionID
      const owner = goalOwnerForAgent(sessionID)
      const frontier = goalContinuationFrontier(owner)
      const replay = SessionInbox.enqueue(saved.input, { wakeup: false })
      const next = SessionInbox.enqueue({
        sessionID, requestID: "current", parts: [{ type: "text", text: "One more correction." }],
      }, { wakeup: false })
      const urgent = SessionInbox.enqueue({
        sessionID, requestID: "urgent", parts: [{ type: "text", text: "Check the total first." }],
      }, { wakeup: false })
      const moved = SessionInbox.move({ sessionID, itemID: next.item.id, toIndex: 1, expectedNeighborID: urgent.item.id })
      expect(moved.view.nextTurn.map(item => item.id)).toEqual([urgent.item.id, next.item.id])
      using lease = holdPromptOwner(sessionID)
      const taken = SessionInbox.claim({ sessionID, ownerGeneration: lease.generation, target: "next_turn" })!
      expect({
        frontier, replay: [replay.item.id, replay.position, replay.view.revision],
        position: next.position, claimed: taken.claim.items.map(item => item.id),
      }).toEqual({
        frontier: "start", replay: [saved.itemID, -1, saved.revision + 1], position: 0, claimed: [urgent.item.id],
      })
      expect(await reconcileContinuousGoal(owner)).toBe("waiting")
    } })
  }, 90_000)

  test.each(["owner", "descendant"])("a claimed %s input makes a preplanned goal turn wait", async (scope) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "assistant" })
        const child = scope === "owner" ? root : await Session.create({ kind: "assistant", parentID: root.id })
        const other = await Session.create({ kind: "assistant" })
        const owner = goalOwnerForAgent(root.id)
        const goal = createContinuousGoal(owner, { requestID: "create", objective: "Respect human input" }, "user")
        const planned = planGoalContinuation(goal, goalContinuationFrontier(owner)!)
        using lease = holdPromptOwner(child.id)
        const queued = SessionInbox.enqueue({ sessionID: child.id, parts: [{ type: "text", text: "User correction" }] })
        const claimed = SessionInbox.claim({ sessionID: child.id, ownerGeneration: lease.generation, target: "next_turn" })!
        expect(claimed.claim.items.map((item) => item.id)).toEqual([queued.item.id])
        const sibling = await Session.create({ kind: "assistant", parentID: root.id })
        for (const sessionID of [child.id, sibling.id]) {
          SessionInbox.enqueue({ sessionID, parts: [{ type: "text", text: "Withdrawn" }] }, { wakeup: false })
          expect(SessionInbox.clear({ sessionID }).removedCount).toBe(1)
        }
        expect(SessionInbox.hasPending([sibling.id, child.id], { includeClaim: true })).toBe(true)
        expect(errorCode(() => Database.immediateTransaction(() => admitGoalContinuation(owner, goal, planned))))
          .toBe("revision_conflict")
        expect(await reconcileContinuousGoal(owner)).toBe("waiting")
        expect(goalContinuationFrontier(goalOwnerForAgent(other.id))).toBe("start")
        SessionInbox.returnClaim({ sessionID: child.id, claimID: claimed.claim.claimID, reason: "interrupted" })
        expect(await reconcileContinuousGoal(owner)).toBe("waiting")
        SessionInbox.remove({ sessionID: child.id, itemID: queued.item.id })
        expect(goalContinuationFrontier(owner)).toBe(planned.frontier)
      },
    })
  })

  test("a reopened Mission goal checks its Mission identity at the execution boundary", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { owner } = await missionOwner()
      const other = await missionOwner()
      const goal = createContinuousGoal(owner, { requestID: "start", objective: "Collect evidence" }, "user")
      await Database.awaitEffectIdle(30_000)
      Database.close()
      const stale = { ...owner, missionID: other.missionID }
      expect(errorCode(() => resolveGoalOwner(stale))).toBe("owner_unavailable")
      expect(goalOwnerBoundary(stale)).toBe("owner_unavailable")
      expect(readContinuousGoal(stale)).toMatchObject({ id: goal.id, status: "paused", reason: "owner_unavailable" })
      expect(readContinuousGoal(resolveGoalOwner(owner))).toEqual(goal)
    } })
  })

  test("goal writes and retries use the session currently bound to the owner", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const first = await Session.create({ kind: "assistant", title: "First" })
        const second = await Session.create({ kind: "assistant", title: "Other" })
        const owner = goalOwnerForAgent(first.id)
        const stale = { ...owner, sessionID: second.id }
        const create = { requestID: "bind", objective: "Preserve the original session" }
        expect(goalOwnerBoundary(stale)).toBe("owner_unavailable")
        expect(goalOwnerBoundary({ ...owner, projectID: "other-project" })).toBe("owner_unavailable")
        expect(errorCode(() => createContinuousGoal(stale, create, "user"))).toBe("owner_unavailable")
        const goal = createContinuousGoal({ ...owner, directory: "outdated" }, create, "user")
        expect(goal).toMatchObject({ sessionID: first.id, projectID: first.projectID, directory: first.directory })
        expect(createContinuousGoal(owner, create, "user")).toEqual(goal)
        expect(errorCode(() => createContinuousGoal(stale, create, "user"))).toBe("owner_unavailable")
        const update = {
          requestID: "pause", goalID: goal.id, expectedRevision: goal.revision,
          status: "paused" as const, reason: "Pause the original session",
        }
        expect(errorCode(() => updateContinuousGoal(stale, update, "user"))).toBe("owner_unavailable")
        expect(errorCode(() => requestGoalContinuation(stale, goal, "next"))).toBe("owner_unavailable")
        expect(errorCode(() => requestGoalContinuation(owner, { ...goal, sessionID: second.id }, "next")))
          .toBe("owner_unavailable")
        const wrongOwner = { ...goal, owner: { kind: "chat" as const, id: second.id } }
        expect(errorCode(() => requestGoalContinuation(owner, wrongOwner, "next"))).toBe("owner_unavailable")
        const paused = updateContinuousGoal(owner, update, "user")
        expect(paused).toMatchObject({ sessionID: first.id, status: "paused", reason: update.reason })
        expect(updateContinuousGoal(owner, update, "user")).toEqual(paused)
      },
    })
  })

  test.each([
    ["chat", "user", "retain"],
    ["mission", "user", "retain"],
    ["chat", "user", "model"],
    ["mission", "user", "model"],
    ["chat", "automation", "variant"],
  ] as const)("%s goal resolves its streamed selection after %s input and %s configuration", async (kind, source, edit) => {
    await using project = await memoryDirectory()
    const directory = project.path
    const model = { providerID: "goal-variant", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    const variant = kind === "chat" ? "review" : "brief"
    const effort = kind === "chat" ? "high" : "low"
    const role = source === "automation" ? "coding" : kind
    const selected = edit === "model" ? "revised" : model.modelID
    const change = edit !== "retain"
    const nextVariant = change ? "balanced" : variant
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const sessionID = await Instance.provide({ directory, fn: async () => {
        const config = controlledProviderDefinition(model.modelID, provider.apiURL)
        Object.assign(config.models![model.modelID]!, {
          reasoning: true, variants: { review: { reasoningEffort: "high" }, brief: { reasoningEffort: "low" } },
        })
        if (change) {
          config.models![selected] = {
            ...config.models![model.modelID]!,
            variants: { balanced: { reasoningEffort: "medium" }, [variant]: { reasoningEffort: effort } },
          }
        }
        await Config.updateProjectPatch({ provider: { [model.providerID]: config } })
        const session = kind === "mission" ? (await missionOwner()).session : await Session.create({ kind: "assistant", title: "Review" })
        if (source === "automation") {
          const job = await AutomationService.create({
            name: "Review", target: { scope: "session", sessionId: session.id },
            recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
            model, reasoningEffort: variant, prompt: "Review the changes.",
          })
          const runs = await AutomationService.runNow(job.id)
          expect(runs.map(run => [run.outcome, run.error])).toEqual([["succeeded", null]])
        } else {
          await SessionHarnessDriver.open(session.id).submit({
            type: "user_turn", text: "Review the changes.", agent: kind, model, variant, wait: true,
          })
        }
        await SessionPromptState.release(session.id, directory)
        if (change) await Session.mergeConfigOverlay({
          sessionID: session.id,
          patch: { agent: { [role]: { model: model.providerID + "/" + selected, variant: nextVariant } } },
        })
        return session.id
      } })
      await Instance.disposeAll()
      Database.close()
      await Instance.provide({ directory, fn: async () => {
        const owner = resolveGoalOwner({ kind, id: sessionID })
        createContinuousGoal(owner, {
          requestID: "review", objective: "Finish the review.", turnBudget: 1,
        }, "user")
        try {
          expect(await reconcileContinuousGoal(owner)).toBe("accepted")
          const state = readGoalExecutionState(owner)!
          const { messageID } = goalContinuationIdentity(state.previous!)
          const reply = await SessionPrompt.loop({ sessionID, reply_to_message_id: messageID })
          expect(reply.info).toMatchObject({ parentID: messageID, finish: "stop" })
          expect(state.goal).toMatchObject({ status: "budget_limited", turnsAccepted: 1 })
          const history = await Session.messages({ sessionID })
          expect({
            agents: history.map(({ info }) => info.agent),
            selection: history.map(({ info }) => [info.role, info.role === "user" ? info.model.modelID : info.modelID, info.variant]),
            requests: provider.promptRequests().map(({ body }) => {
              const { model, reasoning_effort, stream } = body as { model: string; reasoning_effort?: string; stream: boolean }
              return [model, reasoning_effort, stream]
            }),
          }).toEqual({
            agents: [role, role, role, role],
            selection: [
              ["user", model.modelID, variant], ["assistant", model.modelID, variant],
              ["user", selected, nextVariant], ["assistant", selected, nextVariant],
            ],
            requests: [[model.modelID, effort, true], [selected, change ? "medium" : effort, true]],
          })
        } finally {
          await SessionPromptState.release(sessionID, directory)
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test.each(["chat", "mission"] as const)("%s goal waits for the newest input after a long history reopens", async kind => {
    await using project = await memoryProject()
    const saved = await Instance.provide({ directory: project.path, fn: async () => {
      const owner = kind === "mission" ? (await missionOwner()).owner
        : resolveGoalOwner({ kind, id: (await Session.create({ kind: "assistant" })).id })
      const sessionID = owner.sessionID
      const stamp = Date.now()
      const model = { providerID: "test", modelID: "test" }
      const rows = Array.from({ length: 2048 }, (_, index) => {
        const created = stamp - 2048 + index
        return {
          id: Identifier.ascending("message"), session_id: sessionID, time_created: created, time_updated: created,
          data: { role: "user" as const, author: "user" as const, agent: kind, model, time: { created } },
        }
      })
      Database.immediateTransaction(db => db.insert(MessageTable).values(rows).run())
      const input = await Session.updateMessage({
        id: Identifier.ascending("message"), role: "user", author: "user", sessionID, agent: kind, model,
        time: { created: stamp },
      })
      createContinuousGoal(owner, { requestID: "long-history", objective: "Finish the current review" }, "user")
      return { id: owner.id, input }
    } })
    await Database.awaitEffectIdle(10_000)
    await Instance.disposeAll()
    Database.close()
    await Instance.provide({ directory: project.path, fn: async () => {
      const owner = resolveGoalOwner({ kind, id: saved.id })
      const goal = readContinuousGoal(owner)!
      expect(await reconcileContinuousGoal(owner)).toBe("waiting")
      const at = Date.now()
      const reply = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID: owner.sessionID, role: "assistant", author: kind, agent: kind,
        parentID: saved.input.id, acceptedInputMessageIDs: [saved.input.id], finish: "stop",
        time: { created: at, completed: at }, providerID: "test", modelID: "test",
        path: { cwd: project.path, root: project.path }, cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      expect(goalContinuationFrontier(owner, goal)).toBe(reply.id)
    } })
  }, 90_000)

  test("an attachment-only fork keeps copied history visible and gives its goal a fresh start", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const source = await Session.create({ kind: "assistant" })
      const messageID = Identifier.ascending("message")
      const file = await AttachmentStore.write(source.projectID, Buffer.from("Rail receipt"), "text/plain", "trip.txt")
      const partID = Identifier.ascending("part")
      await Session.persistMessage({
        info: {
          id: messageID, sessionID: source.id, role: "user", author: "user", agent: "chat",
          time: { created: Date.now() }, model: { providerID: "goal-copy", modelID: "previous" },
        },
        parts: [{
          id: partID, messageID, sessionID: source.id, type: "file",
          mime: file.mime, url: file.url, filename: "trip.txt", presentation: "attachment-index",
        }],
      })
      const { id: sessionID } = await Session.fork({ sessionID: source.id, throughMessageID: messageID })
      const [copy] = await Session.messages({ sessionID })
      expect(copy).toMatchObject({
        info: {
          role: "user",
          copySources: [{ partID: copy!.parts[0]!.id, sources: [{ sessionID: source.id, messageID, partID }] }],
        },
        parts: [{ type: "file", filename: "trip.txt" }],
      })
      expect(MessageStore.latestPosition(sessionID, "user")?.id).toBe(copy!.info.id)
      expect(goalContinuationFrontier(goalOwnerForAgent(sessionID))).toBe("start")
    } })
  }, 90_000)

  test.each(["fork", "side-chat"] as const)("a reopened %s starts its first goal from its own model and input", async purpose => {
    await using project = await memoryProject()
    const directory = project.path
    const sourceModel = { providerID: "goal-copy", modelID: "original" }
    const selected = { ...sourceModel, modelID: "selected" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(directory, sourceModel, provider.apiURL)
      const inputID = Identifier.ascending("message")
      const branch = await Instance.provide({ directory, fn: async () => {
        ensureTaskMessageProtocolBridge()
        const source = await Session.create({ kind: "assistant", title: "Original review" })
        const reply = await SessionPrompt.prompt({
          sessionID: source.id, messageID: inputID, author: "user", agent: "chat", model: sourceModel,
          parts: [{ type: "text", text: "Read the previous review." }],
        })
        expect(reply.info).toMatchObject({ parentID: inputID, modelID: "original", finish: "stop" })
        await SessionPromptState.release(source.id, directory)
        await Config.updateProjectPatch({
          provider: { [selected.providerID]: controlledProviderDefinition(selected.modelID, provider.apiURL) },
        })
        const copy = await Session.fork({
          sessionID: source.id, purpose, ...(purpose === "fork" ? { throughMessageID: inputID } : {}),
        })
        await Session.mergeConfigOverlay({
          sessionID: copy.id, patch: { model: selected.providerID + "/" + selected.modelID },
        })
        return { sessionID: copy.id, sourceID: source.id }
      } })
      await Instance.disposeAll()
      await Database.awaitEffectIdle(30_000)
      Database.close()
      await Instance.provide({ directory, fn: async () => {
        ensureTaskMessageProtocolBridge()
        const { sessionID, sourceID } = branch
        const firstRequest = provider.promptRequests().length
        const owner = goalOwnerForAgent(sessionID)
        const goal = createContinuousGoal(owner, { requestID: "start", objective: "Finish this review.", turnBudget: 1 }, "user")
        const history = await Session.messages({ sessionID })
        expect(history[0]?.info).toMatchObject({ role: "user", model: sourceModel, sessionID })
        expect(history[0]!.info.copySources?.[0]?.sources[0]?.sessionID).toBe(sourceID)
        try {
          const frontier = goalContinuationFrontier(owner, goal)
          const result = await reconcileContinuousGoal(owner)
          const current = readGoalExecutionState(owner)!
          const id = current.previous && goalContinuationIdentity(current.previous).messageID
          const reply = id && await SessionPrompt.loop({ sessionID, reply_to_message_id: id })
          const wire = provider.promptRequests().slice(firstRequest).map(({ body }) => {
            const { model, stream } = body as { model: string; stream: boolean }
            return { model, stream }
          })
          expect({ result, frontier, wire }).toEqual({
            result: "accepted", frontier: "start", wire: [{ model: "selected", stream: true }],
          })
          expect(current.goal).toMatchObject({ id: goal.id, turnsAccepted: 1, status: "budget_limited" })
          expect(reply && reply.info).toMatchObject({
            role: "assistant", modelID: selected.modelID, parentID: id, acceptedInputMessageIDs: [id], finish: "stop",
          })
        } finally {
          await SessionPromptState.release(sessionID, directory)
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 180_000)

  test("resuming an operator-stopped goal starts a fresh budgeted turn after reopening", async () => {
    await using project = await memoryProject()
    const controls = { autoRelease: false }
    const provider = startControlledStreamingProvider(controls)
    const directory = project.path
    try {
      await configurePermissionProject(directory, { providerID: "goal-stop", modelID: "controlled" }, provider.apiURL)
      const stopped = await Instance.provide({ directory, fn: async () => {
        ensureTaskMessageProtocolBridge()
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Review itinerary" })
        const owner = resolveGoalOwner({ kind: "chat", id: sessionID })
        const goal = createContinuousGoal(owner, {
          requestID: "begin", objective: "Collect the itinerary reviews.", turnBudget: 2,
        }, "user")
        expect(await reconcileContinuousGoal(owner)).toBe("accepted")
        const first = goalContinuationIdentity(readGoalExecutionState(owner)!.previous!)
        const limit = AbortSignal.timeout(45_000)
        while (!provider.promptRequests().length) {
          limit.throwIfAborted()
          await Bun.sleep(25)
        }
        expect(await reconcileContinuousGoal(owner)).toBe("running")
        const stop = await SessionHarnessDriver.open(sessionID).submit({ type: "interrupt", reason: "Stop for review" })
        await SessionPromptState.release(sessionID, directory)
        expect(operatorInputStop(sessionID, first.messageID)).toMatchObject({ requestID: stop.submissionID, actor: "user" })
        expect(readContinuousGoal(owner)).toMatchObject({ status: "paused", reason: "owner_cancelled", turnsAccepted: 1 })
        expect(await reconcileContinuousGoal(owner)).toBe("paused")
        return { sessionID, goal, first, stop }
      } })
      await Instance.disposeAll()
      controls.autoRelease = true
      await Instance.provide({ directory, fn: async () => {
        const { sessionID, goal, first, stop } = stopped
        const owner = resolveGoalOwner({ kind: "chat", id: sessionID })
        expect(await reconcileContinuousGoal(owner)).toBe("paused")
        const aborted = ProtocolStore.latestSessionOccurrenceEvent(sessionID, "agent.execution.lifecycle", first.messageID)
        expect(aborted?.payload?.status).toMatchObject({ type: "terminal", reason: "aborted" })
        const stale = planGoalContinuation(goal, aborted!.id)
        expect(errorCode(() => admitGoalContinuation(owner, goal, stale))).toBe("revision_conflict")
        const paused = readContinuousGoal(owner)!
        const resumed = updateContinuousGoal(owner, {
          requestID: "continue", goalID: goal.id, expectedRevision: paused.revision,
          status: "active", reason: "Review complete, continue",
        }, "user")
        expect(resumed).toMatchObject({ status: "active", turnsAccepted: 1 })
        expect(await projectGoalExecutionCandidates()).toEqual([{ kind: "chat", id: sessionID }])
        try {
          expect(await reconcileContinuousGoal(owner)).toBe("accepted")
          const current = readGoalExecutionState(owner)!
          const next = goalContinuationIdentity(current.previous!)
          const reply = await SessionPrompt.loop({ sessionID, reply_to_message_id: next.messageID })
          expect(reply.info).toMatchObject({ parentID: next.messageID, acceptedInputMessageIDs: [next.messageID], finish: "stop" })
          expect(current.goal).toMatchObject({ id: goal.id, status: "budget_limited", turnsAccepted: 2 })
          expect(current.previous).toMatchObject({ revision: resumed.revision, number: 2, frontier: aborted!.id })
          expect(operatorInputStop(sessionID, first.messageID)).toMatchObject({ requestID: stop.submissionID })
          const replies = (await Session.messages({ sessionID })).filter(row => row.info.role === "assistant")
          expect(replies.map(row => row.info)).toMatchObject([
            { parentID: first.messageID, error: { name: "MessageAbortedError" } },
            { parentID: next.messageID, finish: "stop" },
          ])
          expect(provider.promptRequests()).toHaveLength(2)
        } finally {
          await SessionPromptState.release(sessionID, directory)
        }
      } })
    } finally {
      controls.autoRelease = true
      for (const request of provider.requests) request.release()
      await provider.server.stop(true)
    }
  }, 180_000)

  test("replacing a queued goal keeps the old input and concurrent reconcilers admit one new turn", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, { providerID: "goal-replacement", modelID: "controlled" }, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Replacement" })
        const owner = resolveGoalOwner({ kind: "chat", id: sessionID })
        const first = createContinuousGoal(owner, { requestID: "first", objective: "Verify first report", turnBudget: 1 }, "user")
        const standby = SessionPromptOwner.acquire({ sessionID, directory: project.path, projectID: owner.projectID })
        if (!standby.acquired) throw new Error("Expected the initial standby owner")
        try {
          using held = SessionWake.TestHooks.installWakeLoopExecutor(async () => {})
          expect(await reconcileContinuousGoal(owner)).toBe("accepted")
        } finally {
          SessionPromptOwner.release(standby.authority)
        }
        const prior = goalContinuationIdentity(readGoalExecutionState(owner)!.previous!)
        expect(MessageStore.pendingInputCount(sessionID)).toBe(1)
        {
          using change = SessionWake.TestHooks.installBeforeWakeLoopActivation(async () => {
            updateContinuousGoal(owner, {
              requestID: "finish", goalID: first.id, expectedRevision: first.revision,
              status: "complete", reason: "Operator verified the first report",
            }, "user")
            createContinuousGoal(owner, { requestID: "next", objective: "Review next report", turnBudget: 1 }, "user")
          })
          await expect(reconcileContinuousGoal(owner)).rejects.toMatchObject({
            name: "ContinuousGoalError", data: { code: "revision_conflict" },
          })
        }
        expect(await projectGoalExecutionCandidates()).toEqual([{ kind: "chat", id: sessionID }])
        const deliveries = await Promise.allSettled([reconcileContinuousGoal(owner), reconcileContinuousGoal(owner)])
        const current = readGoalExecutionState(owner)!
        const next = goalContinuationIdentity(current.previous!)
        try {
          const reply = await SessionPrompt.loop({ sessionID, reply_to_message_id: next.messageID })
          expect(reply.info).toMatchObject({ parentID: next.messageID, acceptedInputMessageIDs: [next.messageID], finish: "stop" })
          expect(current.goal).toMatchObject({ objective: "Review next report", status: "budget_limited", turnsAccepted: 1 })
          const history = await Session.messages({ sessionID })
          expect(history.filter((row) => row.info.role === "user").map((row) => row.info.id)).toEqual([
            prior.messageID, next.messageID,
          ])
          expect(MessageStore.pendingInputCount(sessionID)).toBe(0)
          expect(provider.promptRequests()).toHaveLength(1)
          expect(provider.promptRequests()[0]?.body).toMatchObject({ model: "controlled", stream: true })
          expect(deliveries).toEqual([
            { status: "fulfilled", value: "accepted" },
            { status: "fulfilled", value: "accepted" },
          ])
        } finally {
          await SessionPromptState.release(sessionID, project.path)
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 60_000)

  test.each(["task", "mission"] as const)("%s concurrent goal delivery acknowledges one committed continuation", async kind => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, { providerID: "goal-admission", modelID: "controlled" }, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { owner } = kind === "task" ? await taskOwner() : await missionOwner()
        const goal = createContinuousGoal(owner, {
          requestID: "first", objective: "Check the current report", turnBudget: 1,
        }, "user")
        const deliveries = await Promise.allSettled([reconcileContinuousGoal(owner), reconcileContinuousGoal(owner)])
        try {
          const state = readGoalExecutionState(owner)!
          expect(state.goal).toMatchObject({ id: goal.id, turnsAccepted: 1, status: "budget_limited" })
          const { messageID } = goalContinuationIdentity(state.previous!)
          if (kind === "task") {
            const ingress = Database.use(db => db.select({ input: EngineTaskRootIngressTable.source_id })
              .from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.task_id, owner.id)).all())
            expect(ingress).toEqual([{ input: messageID }])
          } else {
            const reply = await SessionPrompt.loop({ sessionID: owner.sessionID, reply_to_message_id: messageID })
            expect(reply.info).toMatchObject({ parentID: messageID, finish: "stop" })
          }
          const history = await Session.messages({ sessionID: owner.sessionID })
          expect(history.filter(row => row.info.role === "user").map(row => row.info.id)).toEqual([messageID])
          expect(deliveries).toEqual([
            { status: "fulfilled", value: "accepted" },
            { status: "fulfilled", value: "accepted" },
          ])
        } finally {
          await SessionPromptState.release(owner.sessionID, project.path)
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("goal recovery reports a conflicting user message at the continuation identity", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      const owner = resolveGoalOwner({ kind: "chat", id: sessionID })
      const goal = createContinuousGoal(owner, { requestID: "new", objective: "Review draft", turnBudget: 1 }, "user")
      const { messageID } = goalContinuationIdentity(requestGoalContinuation(owner, goal, "start"))
      await Session.persistMessage({
        info: {
          id: messageID, sessionID, role: "user", author: "user", agent: "chat",
          time: { created: Date.now() }, model: { providerID: "contract-provider", modelID: "contract-model" },
        },
        parts: [{ type: "text", id: Identifier.ascending("part"), sessionID, messageID, text: "My own draft" }],
      })
      await expect(reconcileContinuousGoal(owner)).rejects.toMatchObject({
        name: "ContinuousGoalError", data: { code: "conflict", message: "Queued goal input identity changed." },
      })
      expect(await MessageStore.get({ sessionID, messageID })).toMatchObject({
        info: { author: "user" }, parts: [{ type: "text", text: "My own draft" }],
      })
    } })
  })

  test("recovery follows the latest goal and its own continuation when a session is reused", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant" })
      const owner = resolveGoalOwner({ kind: "chat", id: session.id })
      const initial = createContinuousGoal(owner, { requestID: "first", objective: "First request" }, "user")
      const first = requestGoalContinuation(owner, initial, "start")
      expect(readGoalExecutionState(owner)).toMatchObject({ goal: { id: initial.id, turnsAccepted: 1 }, previous: first })
      const complete = {
        requestID: "complete", goalID: initial.id, expectedRevision: initial.revision,
        status: "complete" as const, reason: "First request delivered",
      }
      const completed = updateContinuousGoal(owner, complete, "user")
      expect(updateContinuousGoal(owner, complete, "user")).toEqual(completed)
      const replacement = createContinuousGoal(owner, { requestID: "next", objective: "New request" }, "user")
      expect(readGoalExecutionState(owner)).toEqual({ goal: replacement })
      expect(await projectGoalExecutionCandidates()).toEqual([replacement.owner])
      const second = requestGoalContinuation(owner, replacement, "start")
      expect(second).toMatchObject({ goalID: replacement.id, number: 1 })
      expect(readGoalExecutionState(owner)).toMatchObject({ goal: { turnsAccepted: 1 }, previous: second })
      expect(requestGoalContinuation(owner, replacement, "start")).toEqual(second)
      const last = requestGoalContinuation(owner, replacement, "second step")
      await Database.awaitEffectIdle(30_000)
      Database.close()
      expect(errorCode(() => updateContinuousGoal(owner, complete, "user"))).toBe("revision_conflict")
      expect(errorCode(() => createContinuousGoal(owner, { requestID: "first", objective: "First request" }, "user")))
        .toBe("revision_conflict")
      const payload = ProtocolEventTable.payload
      const decode = payload.mapFromDriverValue.bind(payload)
      const decoded: unknown[] = []
      using read = spyOn(payload, "mapFromDriverValue").mockImplementation(value => {
        const data = decode(value)
        decoded.push(data)
        return data
      })
      expect(readGoalExecutionState(owner)).toEqual({
        goal: { ...replacement, turnsAccepted: 2 }, previous: last,
      })
      expect(decoded).toMatchObject([
        { request_id: "next" },
        { goal_id: replacement.id, frontier: "second step", number: 2 },
      ])
      const pause = {
        requestID: "hold", goalID: replacement.id, expectedRevision: replacement.revision,
        status: "paused" as const, reason: "Wait for a decision", turnBudget: 9, tokenBudget: 100,
      }
      const held = updateContinuousGoal(owner, pause, "user")
      const tokens = updateContinuousGoal(owner, {
        ...pause, requestID: "tokens", expectedRevision: held.revision, tokenBudget: 60, turnBudget: undefined,
      }, "user")
      const turns = updateContinuousGoal(owner, {
        ...pause, requestID: "turns", expectedRevision: tokens.revision, turnBudget: 3, tokenBudget: undefined,
      }, "user")
      const final = updateContinuousGoal(owner, {
        goalID: replacement.id, requestID: "resume", expectedRevision: turns.revision,
        status: "active", reason: "Continue within the revised limits",
      }, "user")
      await Database.awaitEffectIdle(30_000)
      Database.close()
      expect(updateContinuousGoal(owner, pause, "user")).toEqual(final)
      decoded.length = 0
      expect(readGoalExecutionState(owner)).toEqual({
        goal: { ...final, status: "active", tokenBudget: 60, turnBudget: 3, turnsAccepted: 2 }, previous: last,
      })
      const activeEvents = [
        { request_id: "next" },
        { request_id: "tokens" },
        { request_id: "turns" },
        { request_id: "resume" },
        { goal_id: replacement.id, frontier: "second step", number: 2 },
      ]
      expect(decoded).toMatchObject(activeEvents)
      decoded.length = 0
      expect(projectGoalOwners()).toEqual([replacement.owner])
      expect(inheritedContinuousGoal(session.id)).toEqual(final)
      expect(decoded).toMatchObject(activeEvents)
    } })
  })


  for (const kind of ["chat", "task", "mission"] as const) {
    test(`${kind} execution candidates preserve accepted recovery across the budget boundary`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const owner =
            kind === "task"
              ? (await taskOwner()).owner
              : kind === "mission"
                ? (await missionOwner()).owner
                : resolveGoalOwner({ kind, id: (await Session.create({ kind: "assistant" })).id })
          const goal = createContinuousGoal(
            owner,
            {
              requestID: "create",
              objective: "Finish the already accepted work",
              turnBudget: 1,
            },
            "user",
          )
          const anchor = resolveGoalOwner({ kind: "chat", id: (await Session.create({ kind: "assistant" })).id })
          createContinuousGoal(anchor, { requestID: "anchor", objective: "Another ready owner" }, "user")
          const selected = async () =>
            (await projectGoalExecutionCandidates()).map(({ kind, id }) => `${kind}:${id}`).sort()
          const ready = [`${owner.kind}:${owner.id}`, `${anchor.kind}:${anchor.id}`].sort()
          expect(await selected()).toEqual(ready)
          const request = requestGoalContinuation(owner, goal, goalContinuationFrontier(owner)!)
          expect(readContinuousGoal(owner)).toMatchObject({
            status: "budget_limited",
            reason: "turn_budget",
            turnsAccepted: 1,
          })
          expect(await selected()).toEqual([`${anchor.kind}:${anchor.id}`])
          const identity = goalContinuationIdentity(request)
          const now = Date.now()
          await Session.updateMessage({
            id: identity.messageID,
            sessionID: owner.sessionID,
            role: "user",
            author: "goal-controller",
            agent: kind === "task" ? "orchestrator" : kind,
            ...(kind === "task" ? { extra: { task_root_message: {
              protocol: "task-root-message", kind: "goal-controller", taskID: owner.id, source: "continuous_goal",
            } } } : {}),
            model: { providerID: "contract-provider", modelID: "contract-model" },
            time: { created: now },
          })
          if (kind === "task")
            Database.immediateTransaction((db) => {
              persistTaskRootMessageIngressInTransaction(db, {
                task: requireTask(owner.id),
                messageID: identity.messageID,
                kind: "goal-controller",
                now,
              })
            })
          {
            using positions = spyOn(MessageStore, "latestPosition")
            expect(await selected()).toEqual(ready)
            const lookups = positions.mock.calls.filter(([id]) => id === owner.sessionID)
            expect(lookups).toEqual([[owner.sessionID, "user", { localOnly: true }]])
          }
          const child = await Session.create({ kind: "assistant", parentID: owner.sessionID })
          const input = await Session.updateMessage({
            id: Identifier.ascending("message"), sessionID: child.id, role: "user", author: "user",
            agent: "chat", time: { created: Date.now() }, model: { providerID: "contract-provider", modelID: "contract-model" },
          })
          const queued = SessionInbox.enqueue({
            sessionID: owner.sessionID, parts: [{ type: "text", text: "A new decision" }],
          }, { wakeup: false })
          const signal = SessionPromptState.start(child.id, project.path)!
          try {
            SessionPromptState.beginExecutionOccurrence(child.id, input.id, signal)
            expect(await reconcileContinuousGoal(owner)).toBe("running")
            expect(await selected()).toEqual([`${anchor.kind}:${anchor.id}`])
          } finally {
            await SessionPromptState.release(child.id, project.path)
          }
          expect(await reconcileContinuousGoal(owner)).toBe("waiting")
          expect(await selected()).toEqual([`${anchor.kind}:${anchor.id}`])
          SessionInbox.remove({ sessionID: owner.sessionID, itemID: queued.item.id })
          expect(await selected()).toEqual(ready)
          if (kind === "task") {
            const ingressID = taskRootIngressID({ taskID: owner.id, source: "message", sourceID: identity.messageID })
            const lease = acquireTaskRootIngressLease({
              ingressID, ownerOccurrenceID: "waiting-goal", now: Date.now(), leaseMilliseconds: 60_000,
              assertControlOwnerInTransaction: () => undefined,
            })
            if (!lease.acquired) throw new Error("Expected an actionable goal input")
            const messageID = Identifier.ascending("message")
            const { id: sessionID } = await Session.create({ kind: "orchestrator", parentID: owner.sessionID, title: "Goal wait" })
            const control = currentOrchestratorControlMessage({
              rootMessage: { messageID: identity.messageID, kind: "goal-controller" },
            }, owner.id, ingressID, lease.predecessorID)!
            await Session.persistMessage({
              info: {
                id: control.messageID, sessionID, role: "user", author: "orchestrator", agent: "orchestrator",
                model: { providerID: "contract-provider", modelID: "contract-model" },
                time: { created: Date.now() }, extra: control.extra,
              },
              parts: [{ id: control.partID, sessionID, messageID: control.messageID, type: "text",
                text: control.text, kind: "control", source: "system" }],
            })
            await Session.updateMessage({
              id: messageID, sessionID, parentID: control.messageID, role: "assistant",
              agent: "orchestrator", author: "orchestrator", activationID: lease.activationID,
              providerID: "contract-provider", modelID: "contract-model",
              path: { cwd: project.path, root: project.path }, cost: 0, time: { created: Date.now() },
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            })
            const toolPartID = Identifier.ascending("part"), toolCallID = Identifier.ascending("call")
            const reason = "await response"
            await Session.updatePart({
              id: toolPartID, sessionID, messageID, type: "tool", callID: toolCallID, tool: "wait",
              state: { status: "running", input: { duration_ms: 60000, reason }, time: { start: Date.now() } },
            })
            expect(createTaskWait({
              taskID: owner.id, projectID: owner.projectID, durationMs: 60000, reason,
              occurrence: { sessionID, messageID, toolPartID, toolCallID },
            })).toMatchObject({ status: "scheduled", taskID: owner.id })
            expect(await reconcileContinuousGoal(owner)).toBe("waiting")
            expect(await selected()).toEqual([`${anchor.kind}:${anchor.id}`])
            expect(readContinuousGoal(owner)).toMatchObject({ turnsAccepted: 1, status: "budget_limited" })
          }
          if (kind !== "task") {
            const reply = {
              sessionID: owner.sessionID,
              role: "assistant" as const,
              author: kind,
              agent: kind,
              parentID: identity.messageID,
              modelID: "contract-model",
              providerID: "contract-provider",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { total: 5, input: 3, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
            }
            await Session.updateMessage({
              ...reply, id: Identifier.ascending("message"),
              time: { created: now + 1, completed: now + 2 },
              finish: "error",
              error: { name: "ProcessExecutionInterruptedError", data: { message: "Prior process exited" } },
            })
            expect(await selected()).toEqual(ready)
            await Session.updateMessage({
              ...reply, id: Identifier.ascending("message"),
              time: { created: now + 3, completed: now + 4 },
              finish: "stop",
            })
            expect(await reconcileContinuousGoal(owner)).toBe("budget_limited")
            expect(await selected()).toEqual([`${anchor.kind}:${anchor.id}`])
          }
          const paused = updateContinuousGoal(
            owner,
            {
              requestID: "pause",
              goalID: goal.id,
              expectedRevision: goal.revision,
              status: "paused",
              reason: "Operator pauses while accepted work is retained",
            },
            "user",
          )
          expect(readContinuousGoal(owner)).toMatchObject({ status: "paused", turnsAccepted: 1 })
          expect(await selected()).toEqual([`${anchor.kind}:${anchor.id}`])
          const resumed = updateContinuousGoal(
            owner,
            {
              requestID: "resume",
              goalID: goal.id,
              expectedRevision: paused.revision,
              status: "active",
              turnBudget: 2,
              reason: "Operator explicitly raises the allowance and resumes",
            },
            "user",
          )
          // Raising the budget leaves an accepted Task wait with its original owner.
          expect(await selected()).toEqual(kind === "task" ? [`${anchor.kind}:${anchor.id}`] : ready)
          const blocked = updateContinuousGoal(
            owner,
            {
              requestID: "block",
              goalID: goal.id,
              expectedRevision: resumed.revision,
              status: "blocked",
              reason: "External contract blocker",
            },
            "user",
          )
          expect(readContinuousGoal(owner)).toMatchObject({
            status: "blocked",
            reason: "External contract blocker",
            turnsAccepted: 1,
          })
          expect(await selected()).toEqual([`${anchor.kind}:${anchor.id}`])
          updateContinuousGoal(
            owner,
            {
              requestID: "complete",
              goalID: goal.id,
              expectedRevision: blocked.revision,
              status: "complete",
              reason: "Evidence reviewed",
            },
            "user",
          )
          expect(readContinuousGoal(owner)).toMatchObject({
            status: "complete",
            reason: "Evidence reviewed",
            turnsAccepted: 1,
          })
          expect(await selected()).toEqual([`${anchor.kind}:${anchor.id}`])
        },
      })
    })

    test(`${kind} token usage selects the ready peer under the canonical budget projection`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const owner =
            kind === "task"
              ? (await taskOwner()).owner
              : kind === "mission"
                ? (await missionOwner()).owner
                : resolveGoalOwner({ kind, id: (await Session.create({ kind: "assistant" })).id })
          createContinuousGoal(
            owner,
            { requestID: "create", objective: "Observe the token allowance", tokenBudget: 20 },
            "user",
          )
          recordUsage(owner.sessionID, 23, captureContinuousGoalUsage(owner.sessionID))
          const anchor = resolveGoalOwner({ kind: "chat", id: (await Session.create({ kind: "assistant" })).id })
          createContinuousGoal(anchor, { requestID: "anchor", objective: "Continue the ready peer" }, "user")
          expect(readContinuousGoal(owner)).toMatchObject({
            status: "budget_limited",
            reason: "token_budget",
            tokensUsed: 23,
            turnsAccepted: 0,
          })
          expect(await projectGoalExecutionCandidates()).toEqual([{ kind: anchor.kind, id: anchor.id }])
        },
      })
    })
  }

  test("Chat creation, exact replay, pause, resume and completion persist real revisions", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const input = { requestID: "create", objective: "Produce and verify a result", tokenBudget: 50, turnBudget: 3 }
        const goal = createContinuousGoal(owner, input, "user")
        expect(createContinuousGoal(owner, input, "user")).toEqual(goal)
        expect(errorCode(() => createContinuousGoal(owner, { ...input, objective: "different" }, "user"))).toBe(
          "conflict",
        )
        expect(projectGoalOwners()).toEqual([{ kind: "chat", id: session.id }])
        const paused = updateContinuousGoal(
          owner,
          {
            requestID: "pause",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "paused",
            reason: "User requested pause",
          },
          "user",
        )
        expect(paused.status).toBe("paused")
        expect(await reconcileContinuousGoal(owner)).toBe("paused")
        expect(errorCode(() => requestGoalContinuation(owner, paused, "settled"))).toBe("inactive")
        const resumed = updateContinuousGoal(
          owner,
          {
            requestID: "resume",
            goalID: goal.id,
            expectedRevision: paused.revision,
            status: "active",
            reason: "User requested resume",
          },
          "user",
        )
        expect(resumed).toMatchObject({ id: goal.id, status: "active", tokensUsed: 0, turnsAccepted: 0 })
        const done = updateContinuousGoal(
          owner,
          {
            requestID: "complete",
            goalID: goal.id,
            expectedRevision: resumed.revision,
            status: "complete",
            reason: "Verified output",
          },
          session.id,
        )
        expect(readContinuousGoal(owner)).toEqual(done)
        expect(done.status).toBe("complete")
        expect(await reconcileContinuousGoal(owner)).toBe("complete")
      },
    })
  })

  test("one exact continuation reserves one turn and reports the explicit budget terminal", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const goal = createContinuousGoal(
          owner,
          { requestID: "create", objective: "Bounded continuation", turnBudget: 1 },
          "user",
        )
        const results = await Promise.all(
          Array.from({ length: 6 }, async () => requestGoalContinuation(owner, goal, "reply-1")),
        )
        expect(new Set(results.map((row) => row.id)).size).toBe(1)
        expect(readContinuousGoal(owner)).toMatchObject({
          turnsAccepted: 1,
          status: "budget_limited",
          reason: "turn_budget",
        })
        expect(results[0]!.goalID).toBe(goal.id)
        expect(continuousGoalSystem(session.id)[0]).toContain(
          "The budget stops new automatic turns. An accepted turn can finish within its original scope, including after recovery.",
        )
        expect(errorCode(() => requestGoalContinuation(owner, goal, "reply-2"))).toBe("inactive")
        const paused = updateContinuousGoal(
          owner,
          {
            requestID: "pause",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "paused",
            reason: "User pause",
          },
          "user",
        )
        expect(errorCode(() => requestGoalContinuation(owner, goal, "reply-after-pause"))).toBe("revision_conflict")
        expect(await reconcileContinuousGoal(owner)).toBe("paused")
        expect(paused).toMatchObject({ status: "paused", reason: "User pause", turnsAccepted: 1 })
        const resumed = updateContinuousGoal(
          owner,
          {
            requestID: "resume",
            goalID: goal.id,
            expectedRevision: paused.revision,
            status: "active",
            turnBudget: 2,
            reason: "User increased automatic turn budget",
          },
          "user",
        )
        expect(resumed).toMatchObject({ status: "active", turnsAccepted: 1, turnBudget: 2 })
        expect(requestGoalContinuation(owner, resumed, "reply-2").number).toBe(2)
      },
    })
  })

  test("usage references count descendant requests and their late completion exactly once", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const child = await Session.create({ kind: "assistant", parentID: session.id })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        recordUsage(session.id, 100)
        const goal = createContinuousGoal(
          owner,
          { requestID: "create", objective: "Meter exact requests", tokenBudget: 35 },
          "user",
        )
        const parentUsage = captureContinuousGoalUsage(session.id)
        const childUsage = captureContinuousGoalUsage(child.id)
        recordUsage(session.id, 20, parentUsage)
        recordUsage(child.id, 17, childUsage)
        expect(readContinuousGoal(owner)).toMatchObject({
          tokensUsed: 37,
          status: "budget_limited",
          reason: "token_budget",
        })
        const lateUsage = captureContinuousGoalUsage(child.id)
        updateContinuousGoal(
          owner,
          {
            requestID: "complete",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "complete",
            reason: "Result verified",
          },
          session.id,
        )
        recordUsage(child.id, 8, lateUsage)
        recordUsage(session.id, 200)
        expect(readContinuousGoal(owner)).toMatchObject({ tokensUsed: 45, status: "complete" })
        const next = createContinuousGoal(owner, { requestID: "next", objective: "Another result" }, "user")
        expect(next).toMatchObject({ tokensUsed: 0, turnsAccepted: 0, status: "active" })
      },
    })
  })

  test("Task goal resolution and archive checks each read one binding and its Session", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { owner, root } = await taskOwner()
      Database.immediateTransaction(db => {
        db.update(EngineTaskTable).set({ request: "x".repeat(256 * 1024), time_archived: Date.now() })
          .where(eq(EngineTaskTable.id, owner.id)).run()
      })
      await Database.awaitEffectIdle(30_000)
      Database.close()
      Database.readSnapshot(db => {
        using reads = spyOn(db, "select")
        expect(resolveGoalOwner(owner, { includeArchived: true })).toEqual(owner)
        expect(goalOwnerBoundary(owner)).toBe("owner_archived")
        expect(reads.mock.calls).toHaveLength(4)
      })
      expect(errorCode(() => resolveGoalOwner(owner))).toBe("owner_unavailable")
      Database.immediateTransaction(() => {
        ProtocolStore.appendEventInTransaction({
          kind: "event", type: "task.deleted", aggregate: "task", aggregate_id: owner.id,
          task_id: null, session_id: root.id, source: "test.goal-scope", payload: {},
        })
      })
      expect(goalOwnerBoundary(owner)).toBe("owner_unavailable")
      expect(errorCode(() => resolveGoalOwner(owner, { includeArchived: true }))).toBe("owner_unavailable")
    } })
  })

  test("Task owner identity and cancellation project distinct goal facts", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { owner, root } = await taskOwner()
        const scheduler = await Session.create({ kind: "orchestrator", parentID: root.id })
        const worker = await Session.create({ kind: "build", parentID: scheduler.id })
        const goal = createContinuousGoal(owner, { requestID: "create", objective: "Complete Task outcome" }, "user")
        expect(goalOwnerForAgent(scheduler.id)).toEqual(owner)
        expect(inheritedContinuousGoal(worker.id)?.id).toBe(goal.id)
        expect(errorCode(() => goalOwnerForAgent(worker.id))).toBe("owner_forbidden")
        expect(goalContinuationFrontier(owner)).toBe("start")
        const accept = (executionEpoch: number, sourceID: string) =>
          Database.immediateTransaction((db) => acceptTaskRootIngressInTransaction(db, {
            taskID: owner.id, executionEpoch, source: "inline", sourceID, inlinePayload: { note: sourceID },
            semanticTurnLimit: 2, activationLimit: 2, now: Date.now(),
          }))
        const first = accept(1, "previous")
        accept(1, "previous-follow-up")
        // Higher epochs are retained history. Fresh acceptance stays in the current epoch.
        const sourceID = "retained-epoch"
        const last = Database.immediateTransaction((db) =>
          db.insert(EngineTaskRootIngressTable).values({
            ...first, id: taskRootIngressID({ taskID: owner.id, source: "inline", sourceID }),
            execution_epoch: 2, sequence: 1, source_id: sourceID, inline_payload: { note: sourceID },
          }).returning().get(),
        )
        const stopped = Database.immediateTransaction(() => {
          const requested = EngineProtocol.emitInTransaction(
            Event.TaskStopRequested,
            {
              taskID: owner.id,
              stopped_through_epoch: last.execution_epoch,
              stopped_through_sequence: last.sequence,
              actor: "user",
              surface: "api",
              reason: "operator stopped task",
              summary: "Stop requested: operator stopped task",
            },
            { source: "task.cancel", correlationID: "cg-stop-1" },
          )
          return EngineProtocol.emitInTransaction(
            Event.TaskStopSettled,
            {
              taskID: owner.id,
              stopped_through_epoch: last.execution_epoch,
              stopped_through_sequence: last.sequence,
              reason: "operator stopped task",
              summary: "Task stopped",
            },
            { source: "task.cancel", causationID: requested.id, correlationID: "cg-stop-1" },
          )
        })
        expect(readContinuousGoal(owner)).toMatchObject({ id: goal.id, status: "paused", reason: "owner_cancelled" })
        expect(await reconcileContinuousGoal(owner)).toBe("paused")
        const resumed = updateContinuousGoal(
          owner,
          {
            requestID: "resume",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "active",
            reason: "User explicitly resumed the goal after reopening the Task",
          },
          "user",
        )
        expect(resumed).toMatchObject({ id: goal.id, status: "active" })
        expect(goalContinuationFrontier(owner)).toBe(last.id)
        Database.immediateTransaction((db) => recordTaskRootIngressDispositionInTransaction(db, {
          taskID: owner.id, ingressID: last.id, executionEpoch: last.execution_epoch,
          disposition: "terminal_inapplicable", evidenceIDs: [stopped.id], now: Date.now(),
        }))
        expect(goalContinuationFrontier(owner)).toBe(last.id)
        accept(2, "pending-after-resume")
        expect(await reconcileContinuousGoal(owner)).toBe("waiting")
      },
    })
  })

  test("goal admission decodes the new objective while a replaced Task retains its blocked scope", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const mission = await missionOwner()
      const { owner } = await taskOwner({ id: mission.session.id, missionID: mission.missionID })
      const first = createContinuousGoal(owner, { requestID: "initial", objective: "Verify" }, "user")
      updateContinuousGoal(owner, {
        requestID: "done", goalID: first.id, expectedRevision: first.revision, status: "complete", reason: "Verified",
      }, "user")
      const next = createContinuousGoal(owner, { requestID: "next", objective: "Compare".repeat(2000) }, "user")
      const blocked = updateContinuousGoal(owner, {
        requestID: "hold", goalID: next.id, expectedRevision: next.revision, status: "blocked", reason: "Waiting for a file",
      }, "user")
      const independent = (await taskOwner()).owner
      await Database.awaitEffectIdle(30_000)
      Database.close()
      const input = { requestID: "start", objective: "Inspect the receipt" }
      {
        const payload = ProtocolEventTable.payload
        const decode = payload.mapFromDriverValue.bind(payload)
        const objectives: string[] = []
        using reads = spyOn(payload, "mapFromDriverValue").mockImplementation(raw => {
          const data = decode(raw)
          const value = (data as { input?: { objective?: string } } | null)?.input?.objective
          if (value) objectives.push(value)
          return data
        })
        expect(createContinuousGoal(independent, input, "user")).toMatchObject({ objective: input.objective, status: "active" })
        expect(objectives).toEqual([input.objective])
      }
      expect(errorCode(() => createContinuousGoal(mission.owner, input, "user"))).toBe("overlapping_owner")
      updateContinuousGoal(owner, {
        requestID: "finish", goalID: next.id, expectedRevision: blocked.revision, status: "complete", reason: "Delivered",
      }, "user")
      expect(createContinuousGoal(mission.owner, input, "user")).toMatchObject({ status: "active" })
      expect(projectGoalOwners()).toContainEqual(first.owner)
    } })
  })

  test("Mission includes its exact child Tasks and returns a typed overlapping-owner error", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { owner, session, missionID } = await missionOwner()
        const task = await taskOwner({ id: session.id, missionID })
        const worker = await Session.create({ kind: "build", parentID: task.root.id })
        const goal = createContinuousGoal(
          owner,
          { requestID: "create", objective: "Coordinate accepted deliveries" },
          "user",
        )
        const archived = await taskOwner({ id: session.id, missionID })
        const removed = await taskOwner({ id: session.id, missionID })
        const other = await missionOwner()
        await taskOwner({ id: other.session.id, missionID: other.missionID })
        Database.immediateTransaction((db) => {
          db.update(EngineTaskTable).set({
            time_archived: Date.now(),
            metadata: { actor: "mission", mission: { id: missionID, session_id: session.id }, notes: "x".repeat(256 * 1024) },
          }).where(eq(EngineTaskTable.id, archived.owner.id)).run()
          ProtocolStore.appendEventInTransaction({
            kind: "event", type: "task.deleted", aggregate: "task", aggregate_id: removed.owner.id,
            task_id: null, session_id: removed.root.id, source: "test.goal-scope", payload: {},
          })
        })
        const expected = [session.id, task.root.id, worker.id, archived.root.id]
        for (let i = 0; i < 12; i++) {
          const sibling = await taskOwner({ id: session.id, missionID })
          expected.push(sibling.root.id)
        }
        Database.readSnapshot(db => {
          using reads = spyOn(db, "all")
          expect(goalScopeSessionIDs(owner).sort()).toEqual(expected.sort())
          using roots = spyOn(EngineTaskTable.session_id, "mapFromDriverValue")
          using metadata = spyOn(EngineTaskTable.metadata, "mapFromDriverValue")
          expect(inheritedContinuousGoal(worker.id)).toEqual(goal)
          expect(inheritedContinuousGoal(archived.root.id)).toEqual(goal)
          expect(inheritedContinuousGoal(session.id)).toEqual(goal)
          expect(roots.mock.calls).toEqual([[task.root.id], [archived.root.id]])
          const widths = metadata.mock.calls.map(([raw]) => Buffer.byteLength(String(raw)))
          expect(widths).toHaveLength(2)
          expect(widths[1]).toBe(widths[0]!)
          const trees = reads.mock.results.flatMap(result => {
            if (result.type !== "return" || !Array.isArray(result.value)) return []
            const ids = result.value.flatMap(row =>
              row && typeof row === "object" && "id" in row && typeof row.id === "string" ? [row.id] : [])
            return ids.includes(worker.id) ? [ids.sort()] : []
          })
          expect(trees).toEqual([expected])
        })
        const ready = resolveGoalOwner({ kind: "chat", id: (await Session.create({ kind: "assistant" })).id })
        createContinuousGoal(ready, { requestID: "ready", objective: "Start independent review" }, "user")
        await Session.updateMessage({
          id: Identifier.ascending("message"), role: "user", author: "user", sessionID: session.id, agent: "mission",
          time: { created: Date.now() }, model: { providerID: "test", modelID: "test" },
        })
        expect(await projectGoalExecutionCandidates()).toEqual([{ kind: "chat", id: ready.id }])
        recordUsage(worker.id, 61, captureContinuousGoalUsage(worker.id))
        expect(readContinuousGoal(owner)).toMatchObject({ tokensUsed: 61, status: "active" })
        expect(
          errorCode(() =>
            createContinuousGoal(
              task.owner,
              {
                requestID: "nested",
                objective: "Overlap",
              },
              "user",
            ),
          ),
        ).toBe("overlapping_owner")
        expect(inheritedContinuousGoal(worker.id)?.id).toBe(goal.id)
      },
    })
  })

  test("public route and native Tool share one exact durable goal", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const app = new Hono().onError(serverErrorResponse).route("/continuous-goal", ContinuousGoalRoutes())
        const url = "/continuous-goal/chat/" + session.id
        const response = await app.request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestID: "http-create", objective: "One source", turnBudget: 2 }),
        })
        expect(response.status).toBe(200)
        const body = await response.json()
        const tool = await ContinuousGoalTools.find((tool) => tool.id === "get_continuous_goal")!.init()
        const result = await tool.execute(
          {},
          {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            agent: "chat",
            callID: "read",
            abort: new AbortController().signal,
            messages: [],
            executionSurface: Tool.executionSurface(["get_continuous_goal"], []),
            metadata() {},
          },
        )
        expect(JSON.parse(result.output)).toEqual(body)
        const conflict = await app.request(url, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            requestID: "wrong",
            goalID: body.id,
            expectedRevision: "stale",
            status: "paused",
            reason: "Pause",
          }),
        })
        expect(conflict.status).toBe(409)
        expect(await conflict.json()).toMatchObject({
          name: "ContinuousGoalError",
          data: { code: "revision_conflict" },
        })
      },
    })
  })

  test("explicit blocking wins over quota and resuming preserves settled usage", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const goal = createContinuousGoal(
          owner,
          { requestID: "create", objective: "Await an external decision", tokenBudget: 10 },
          "user",
        )
        recordUsage(session.id, 12, captureContinuousGoalUsage(session.id))
        const blocked = updateContinuousGoal(
          owner,
          {
            requestID: "block",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "blocked",
            reason: "External decision required",
          },
          session.id,
        )
        expect(blocked).toMatchObject({ status: "blocked", tokensUsed: 12, reason: "External decision required" })
        expect(await reconcileContinuousGoal(owner)).toBe("blocked")
        const resumed = updateContinuousGoal(
          owner,
          {
            requestID: "resume",
            goalID: goal.id,
            expectedRevision: blocked.revision,
            status: "active",
            reason: "User supplied decision",
          },
          "user",
        )
        expect(resumed).toMatchObject({ status: "budget_limited", tokensUsed: 12, reason: "token_budget" })
        expect(await reconcileContinuousGoal(owner)).toBe("budget_limited")
      },
    })
  })

  test("different Projects retain exact independent owners and metering", async () => {
    await using first = await memoryProject("goal-first-project")
    await using second = await memoryProject("goal-second-project")
    const firstOwner = await Instance.provide({
      directory: first.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Same title" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        createContinuousGoal(owner, { requestID: "create", objective: "Same objective" }, "user")
        recordUsage(session.id, 17, captureContinuousGoalUsage(session.id))
        expect(await projectGoalExecutionCandidates()).toEqual([{ kind: owner.kind, id: owner.id }])
        return owner
      },
    })
    await Instance.provide({
      directory: second.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Same title" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        createContinuousGoal(owner, { requestID: "create", objective: "Same objective" }, "user")
        recordUsage(session.id, 29, captureContinuousGoalUsage(session.id))
        expect(projectGoalOwners()).toEqual([{ kind: "chat", id: session.id }])
        expect(await projectGoalExecutionCandidates()).toEqual([{ kind: owner.kind, id: owner.id }])
        expect(readContinuousGoal(owner)).toMatchObject({
          status: "active",
          tokensUsed: 29,
          projectID: owner.projectID,
        })
        expect(errorCode(() => resolveGoalOwner(firstOwner))).toBe("owner_unavailable")
      },
    })
    await Instance.provide({
      directory: first.path,
      fn: async () => {
        expect(await projectGoalExecutionCandidates()).toEqual([{ kind: firstOwner.kind, id: firstOwner.id }])
        expect(readContinuousGoal(firstOwner)).toMatchObject({
          status: "active",
          tokensUsed: 17,
          projectID: firstOwner.projectID,
        })
      },
    })
  })

  test("goal scans decode a stable reply size across structured answer sizes after reopen", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      const owner = resolveGoalOwner({ kind: "chat", id: sessionID })
      const goal = createContinuousGoal(owner, { requestID: "scan", objective: "Review the last result" }, "user")
      const model = { providerID: "contract-provider", modelID: "contract-model" }
      const sizes: number[] = []
      let now = Date.now()
      for (const length of [1, 256 * 1024]) {
        const parentID = Identifier.ascending("message")
        const messageID = Identifier.ascending("message")
        await Session.updateMessage({
          id: parentID, sessionID, role: "user", author: "user", agent: "chat", model, time: { created: now++ },
        })
        const structured = { result: "x".repeat(length) }
        await Session.updateMessage({
          id: messageID, sessionID, role: "assistant", author: "chat", agent: "chat", parentID,
          ...model, structured, path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { total: 5, input: 3, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now++, completed: now++ }, finish: "stop",
        })
        await Database.awaitEffectIdle(10_000)
        Database.close()
        {
          using reads = spyOn(MessageTable.data, "mapFromDriverValue")
          expect(goalContinuationFrontier(owner, goal)).toBe(messageID)
          expect(reads.mock.calls).toHaveLength(1)
          sizes.push(Buffer.byteLength(String(reads.mock.calls[0]![0])))
        }
        expect(MessageStore.info({ sessionID, messageID })).toMatchObject({ id: messageID, structured })
      }
      expect(sizes[1]).toBe(sizes[0]!)
    } })
  })

  test("a settled assistant batch advances the exact latest input frontier", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const first = Identifier.ascending("message")
        const second = Identifier.ascending("message")
        const reply = Identifier.ascending("message")
        const now = Date.now()
        for (const [index, id] of [first, second].entries())
          await Session.updateMessage({
            id,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: { providerID: "contract-provider", modelID: "contract-model" },
            time: { created: now + index },
          })
        await Session.updateMessage({
          id: reply,
          sessionID: session.id,
          role: "assistant",
          author: "chat",
          agent: "chat",
          parentID: second,
          acceptedInputMessageIDs: [first, second],
          modelID: "contract-model",
          providerID: "contract-provider",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 5, input: 3, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 2, completed: now + 3 },
          finish: "stop",
        })
        expect(goalContinuationFrontier(owner)).toBe(reply)
        const goal = createContinuousGoal(
          owner,
          { requestID: "create", objective: "Continue the settled batch" },
          "user",
        )
        expect(requestGoalContinuation(owner, goal, goalContinuationFrontier(owner)!)).toMatchObject({
          goalID: goal.id,
          frontier: reply,
          number: 1,
        })
      },
    })
  })

  for (const kind of ["chat", "mission"] as const)
    test(`${kind} reopening preserves cancellation until an explicit goal revision`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const selected =
            kind === "mission"
              ? await missionOwner()
              : await (async () => {
                  const session = await Session.create({ kind: "assistant" })
                  return { session, owner: resolveGoalOwner({ kind: "chat", id: session.id }), missionID: undefined }
                })()
          const { owner, session, missionID } = selected
          const goal = createContinuousGoal(
            owner,
            { requestID: "create", objective: "Remain paused until the user resumes this objective" },
            "user",
          )
          if (kind === "chat") {
            ensureTaskMessageProtocolBridge()
            for (const status of [{ type: "terminal", reason: "aborted" }, { type: "idle" }] as const) {
              const inputMessageID = Identifier.ascending("message")
              await Session.updateMessage({
                id: inputMessageID,
                sessionID: session.id,
                role: "user",
                author: "user",
                agent: "chat",
                model: { providerID: "contract-provider", modelID: "contract-model" },
                time: { created: Date.now() },
              })
              await SessionStatus.set(session.id, status, { inputMessageID })
            }
          } else
            Database.immediateTransaction(() => {
              const append = (type: string, payload: Record<string, unknown>, source: string) =>
                ProtocolStore.appendEventInTransaction({
                  kind: "event",
                  type,
                  aggregate: "session",
                  aggregate_id: session.id,
                  source,
                  correlation_id: randomUUID(),
                  emitted_at: goal.createdAt,
                  payload,
                })
              append(
                "mission.execution.closed",
                {
                  missionID,
                  requestID: "close",
                  provenance: { kind: "request", surface: "api", reason: "User cancelled" },
                },
                "mission.abort",
              )
              append(
                "mission.execution.opened",
                { missionID, requestID: "reopen", requestFingerprint: "b".repeat(64) },
                "mission.wake",
              )
            })
          await Database.awaitEffectIdle(30_000)
          Database.close()
          {
            using decoded = spyOn(ProtocolEventTable.payload, "mapFromDriverValue")
            expect(readContinuousGoal(owner)).toMatchObject({
              id: goal.id,
              status: "paused",
              reason: kind === "chat" ? "owner_cancelled" : "mission_closed",
            })
            expect(decoded.mock.results.map(result => result.value)).toEqual([
              expect.objectContaining({ request_id: "create" }),
            ])
          }
          expect(await reconcileContinuousGoal(owner)).toBe("paused")
          const resumed = updateContinuousGoal(
            owner,
            {
              requestID: "resume",
              goalID: goal.id,
              expectedRevision: goal.revision,
              status: "active",
              reason: "User explicitly resumed the continuous goal",
            },
            "user",
          )
          expect(resumed).toMatchObject({ id: goal.id, status: "active", turnsAccepted: 0, tokensUsed: 0 })
        },
      })
    })

  test("archive and restore retain one paused goal on the exact owner", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const child = await Session.create({ kind: "assistant", parentID: session.id })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const goal = createContinuousGoal(
          owner,
          { requestID: "create", objective: "Resume only explicitly after archive" },
          "user",
        )
        await Session.setArchived({ sessionID: child.id, time: Date.now() })
        expect(readContinuousGoal(owner)).toMatchObject({ id: goal.id, status: "active", revision: goal.revision })
        await Session.setArchived({ sessionID: session.id, time: Date.now() })
        await Session.setArchived({ sessionID: session.id, time: Date.now() })
        await Session.setArchived({ sessionID: session.id, time: null })
        const restored = readContinuousGoal(owner)!
        expect(restored).toMatchObject({ id: goal.id, status: "paused", reason: "owner_archived" })
        expect(await reconcileContinuousGoal(owner)).toBe("paused")
        expect(
          updateContinuousGoal(
            owner,
            {
              requestID: "resume",
              goalID: goal.id,
              expectedRevision: restored.revision,
              status: "active",
              reason: "User resumed the archived objective",
            },
            "user",
          ),
        ).toMatchObject({ status: "active", id: goal.id })
      },
    })
  })

  test("archiving a Task root resolves the matching binding among independent goals", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const first = await taskOwner()
      const other = await taskOwner()
      const input = { requestID: "start", objective: "Check my report" }
      const archived = createContinuousGoal(first.owner, input, "user")
      const ongoing = createContinuousGoal(other.owner, input, "user")
      await Database.awaitEffectIdle(30_000)
      {
        using bindings = spyOn(EngineTaskTable.session_id, "mapFromDriverValue")
        await Session.setArchived({ sessionID: first.root.id, time: Date.now() })
        expect([...new Set(bindings.mock.calls.map(([sessionID]) => sessionID))]).toEqual([first.root.id])
      }
      await Session.setArchived({ sessionID: first.root.id, time: null })
      expect(readContinuousGoal(first.owner)).toMatchObject({
        id: archived.id, status: "paused", reason: "owner_archived",
      })
      expect(readContinuousGoal(other.owner)).toEqual(ongoing)
    } })
  })

  test("the production Task archive entry retains pause when a completed Task is restored", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { owner, root } = await taskOwner()
        const goal = createContinuousGoal(
          owner,
          { requestID: "create", objective: "Continue only after explicit resume" },
          "user",
        )
        Database.immediateTransaction(() =>
          ProtocolStore.appendEventInTransaction({
            kind: "event",
            type: "task.settled",
            aggregate: "task",
            aggregate_id: owner.id,
            session_id: root.id,
            source: "test",
            payload: { ingressID: Identifier.ascending("artifact"), dispositionID: Identifier.ascending("artifact"), summary: "Task ingress settled" },
          }),
        )
        const { EngineService } = await import("@/task-api")
        await EngineService.setTaskArchived(owner.id, true)
        await EngineService.setTaskArchived(owner.id, false)
        expect(readContinuousGoal(owner)).toMatchObject({ id: goal.id, status: "paused", reason: "owner_archived" })
        expect(await reconcileContinuousGoal(owner)).toBe("paused")
      },
    })
  }, 20_000)

  test("continuousGoalSystem stays byte-identical across token and turn usage increments and updates when goal contract changes", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Stable goal system prompt" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const created = createContinuousGoal(
          owner,
          { requestID: "create", objective: "Keep prompt prefix cacheable", tokenBudget: 100_000, turnBudget: 10 },
          "user",
        )

        const visible = ["get_continuous_goal", "update_continuous_goal"]
        const beforePrompt = continuousGoalSystem(session.id, visible)
        expect(beforePrompt).toHaveLength(1)
        const parsedBefore = JSON.parse(beforePrompt[0]!.split("\n")[1]!)
        expect(parsedBefore).toEqual({
          id: created.id,
          revision: created.revision,
          owner: created.owner,
          objective: "Keep prompt prefix cacheable",
          status: "active",
          tokenBudget: 100_000,
          turnBudget: 10,
          createdAt: created.createdAt,
          sessionID: created.sessionID,
          projectID: created.projectID,
          directory: created.directory,
        })
        expect(beforePrompt[0]).toContain("get_continuous_goal")

        const linkUsage = captureContinuousGoalUsage(session.id)
        recordUsage(session.id, 1_250, linkUsage)
        requestGoalContinuation(owner, created, "reply-1")

        expect(readContinuousGoal(owner)).toMatchObject({
          id: created.id,
          tokensUsed: 1_250,
          turnsAccepted: 1,
        })
        expect(continuousGoalSystem(session.id, visible)).toEqual(beforePrompt)

        const paused = updateContinuousGoal(
          owner,
          {
            requestID: "pause-1",
            goalID: created.id,
            expectedRevision: created.revision,
            status: "paused",
            reason: "user_pause",
          },
          "user",
        )
        const afterPausePrompt = continuousGoalSystem(session.id)
        expect(afterPausePrompt[0]!.split("\n")[2]).toBe("Paused. Keep this objective as background only. Wait for explicit user authorization to resume.")
        const parsedAfterPause = JSON.parse(afterPausePrompt[0]!.split("\n")[1]!)
        expect(parsedAfterPause).toMatchObject({
          id: paused.id,
          revision: paused.revision,
          status: "paused",
          reason: "user_pause",
        })

        expect(continuousGoalPromptContext(session.id).hasConversationContinuousGoal).toBe(true)
        const completed = updateContinuousGoal(
          owner,
          {
            requestID: "complete-1",
            goalID: created.id,
            expectedRevision: paused.revision,
            status: "complete",
            reason: "All milestones verified on disk",
          },
          "user",
        )
        expect(completed.status).toBe("complete")
        expect(continuousGoalPromptContext(session.id)).toEqual({
          blocks: [],
          hasConversationContinuousGoal: false,
        })
      },
    })
  })

  test("goalContinuationFrontier yields to active in-memory background processes up to the bounded supervision interval and resumes immediately on exit or explicit goal resume", async () => {
    await using project = await memoryProject("goal-bg-supervision-a")
    await using siblingProject = await memoryProject("goal-bg-supervision-b")

    const siblingFrontier = await Instance.provide({
      directory: siblingProject.path,
      fn: async () => {
        const peer = await Session.create({ kind: "assistant" })
        const peerOwner = resolveGoalOwner({ kind: "chat", id: peer.id })
        createContinuousGoal(peerOwner, { requestID: "peer-create", objective: "Independent project goal" }, "user")
        return peerOwner
      },
    })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "GPU training session" })
        const child = await Session.create({ kind: "assistant", parentID: session.id, title: "Delegated helper" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const goal = createContinuousGoal(
          owner,
          { requestID: "create-bg-goal", objective: "Run long CUDA matrix and verify receipts" },
          "user",
        )

        const userID = Identifier.ascending("message")
        const replyID = Identifier.ascending("message")
        const completedAt = goal.updatedAt
        await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "chat",
          model: { providerID: "contract-provider", modelID: "contract-model" },
          time: { created: completedAt - 20 },
        })
        const reply: Message.Assistant = {
          id: replyID,
          sessionID: session.id,
          role: "assistant",
          author: "chat",
          agent: "chat",
          parentID: userID,
          acceptedInputMessageIDs: [userID],
          modelID: "contract-model",
          providerID: "contract-provider",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 10, input: 6, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: completedAt - 10, completed: completedAt },
          finish: "stop",
        }
        await Session.updateMessage(reply)

        // Without a running background process, continuation is immediately eligible.
        expect(goalContinuationFrontier(owner, goal, { now: completedAt + 500 })).toBe(replyID)

        // Register a live background process on the descendant session inside the goal scope.
        const bg = BackgroundProcessRegistry.register({
          id: "bg_cuda_track_a",
          sessionID: child.id,
          pid: 21612,
          command: "python run_study.py --track a --device cuda",
          description: "Run 41k CUDA PINN optimization",
          cwd: project.path,
          stop: async () => 0,
        })

        try {
          // Within the 3-minute supervision window, continuation yields to reactive exit wakeup.
          expect(await reconcileContinuousGoal(owner)).toBe("waiting")

          // At the bounded 3-minute supervision interval, supervisory continuation becomes eligible (no daemon deadlock).
          expect(
            goalContinuationFrontier(owner, goal, {
              now: completedAt + BACKGROUND_PROCESS_GOAL_SUPERVISION_INTERVAL_MS,
            }),
          ).toBe(replyID)

          // A reply can start before resumption and settle after it in the same millisecond.
          const inFlight = { ...reply, id: Identifier.ascending("message"), time: { created: completedAt }, finish: undefined }
          await Session.updateMessage(inFlight)
          using clock = spyOn(Date, "now").mockReturnValue(completedAt)
          const paused = updateContinuousGoal(
            owner,
            {
              requestID: "pause-bg",
              goalID: goal.id,
              expectedRevision: goal.revision,
              status: "paused",
              reason: "user_paused",
            },
            "user",
          )
          const resumed = updateContinuousGoal(
            owner,
            {
              requestID: "resume-bg",
              goalID: goal.id,
              expectedRevision: paused.revision,
              status: "active",
              reason: "user_resumed",
            },
            "user",
          )
          clock.mockRestore()
          expect(resumed.updatedAt).toBe(completedAt)
          expect(goalContinuationFrontier(owner, resumed, { now: resumed.updatedAt + 10 })).toBe(replyID)

          await Session.updateMessage({ ...inFlight, time: { created: completedAt, completed: completedAt }, finish: "stop" })
          expect(await reconcileContinuousGoal(owner)).toBe("waiting")
          bg.markExited(0)
          expect(goalContinuationFrontier(owner, resumed, { now: completedAt + 1_000 })).toBe(inFlight.id)
        } finally {
          await BackgroundProcessRegistry.disposeAll("goal-bg-test-cleanup")
        }
      },
    })

    await Instance.provide({
      directory: siblingProject.path,
      fn: async () => {
        expect(goalContinuationFrontier(siblingFrontier)).toBe("start")
      },
    })
  })

  test("goalContinuationFrontier recovers retryable transient APIError frontiers after bounded exponential backoff while settling deterministic errors and capping outage streaks", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Long-horizon network resilience" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        let goal = createContinuousGoal(
          owner,
          { requestID: "create-net-goal", objective: "Survive transient network resets over 24 hours" },
          "user",
        )

        // Keep the entire failure and revision sequence in one millisecond.
        // Aggregate event times cannot move backwards after settlement.
        using clock = spyOn(Date, "now").mockReturnValue(goal.createdAt)
        const appendFailedTurn = async (index: number, isRetryable: boolean) => {
          const atTime = goal.createdAt
          const userID = Identifier.ascending("message")
          const stepID = Identifier.ascending("message")
          await Session.updateMessage({
            id: userID,
            sessionID: session.id,
            role: "user",
            author: "goal-controller",
            agent: "chat",
            model: { providerID: "contract-provider", modelID: "contract-model" },
            time: { created: atTime - 1 },
          })
          const assistant = {
            sessionID: session.id,
            role: "assistant" as const,
            author: "chat",
            agent: "chat",
            parentID: userID,
            acceptedInputMessageIDs: [userID],
            modelID: "contract-model",
            providerID: "contract-provider",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: atTime, completed: atTime },
          }
          await Session.persistMessage({
            info: { ...assistant, id: stepID, time: { created: atTime - 1, completed: atTime }, finish: "tool-calls" },
            parts: [{
              id: Identifier.ascending("part"), messageID: stepID, sessionID: session.id,
              type: "tool", tool: "read", callID: `read-${index}`,
              state: {
                status: "completed", title: "progress.txt", input: { filePath: "progress.txt" },
                output: "Progress saved", metadata: {}, time: { start: atTime - 1, end: atTime },
              },
            }],
          })
          if (index === 2) {
            await Session.updateMessage({ ...assistant, id: Identifier.ascending("message"), summary: true, finish: "stop" })
            await Session.updateMessage({
              ...assistant, id: Identifier.ascending("message"), finish: "error",
              error: { name: "ProcessExecutionInterruptedError", data: { message: "Prior process exited" } },
            })
          }
          const replyID = Identifier.ascending("message")
          await Session.updateMessage({
            ...assistant,
            id: replyID,
            finish: "error",
            error: {
              name: "APIError",
              data: {
                message: isRetryable
                  ? `Cannot connect to API: ECONNRESET (#${index})`
                  : "Quota exceeded. Check your plan and billing details.",
                isRetryable,
              },
            },
          })
          return { atTime, replyID }
        }

        const firstReady = (atTime: number, active = goal) => {
          for (const delay of [5_000, 29_999, 30_000, 45_000, 59_999, 60_000]) {
            const id = goalContinuationFrontier(owner, active, { now: atTime + delay })
            if (id) return { delay, id }
          }
        }
        const first = await appendFailedTurn(1, true)
        expect(firstReady(first.atTime)).toEqual({ delay: 30_000, id: first.replyID })
        const second = await appendFailedTurn(2, true)
        await Database.awaitEffectIdle(30_000)
        Database.close()
        const secondReady = firstReady(second.atTime)
        expect(transientApiErrorGoalBackoffMs(2)).toBe(TRANSIENT_API_ERROR_GOAL_RECOVERY_BASE_MS * 2)
        await appendFailedTurn(3, false)
        expect(await projectGoalExecutionCandidates()).toContainEqual({ kind: "chat", id: session.id })
        expect(await reconcileContinuousGoal(owner)).toBe("blocked")
        const blocked = readContinuousGoal(owner)!
        expect(blocked.status).toBe("blocked")
        goal = updateContinuousGoal(owner, {
          requestID: "resume-after-provider-repair", goalID: goal.id, expectedRevision: blocked.revision,
          status: "active", reason: "user_resumed",
        }, "user")

        const decodedErrors = (active: typeof goal, now: number) => {
          const messages: string[] = []
          const column = MessageTable.data
          const decode = column.mapFromDriverValue.bind(column)
          using read = spyOn(column, "mapFromDriverValue").mockImplementation(raw => {
            const data = decode(raw)
            if (data && typeof data === "object" && "error" in data) {
              const error = Message.APIError.Schema.safeParse(data.error)
              if (error.success) messages.push(error.data.data.message)
            }
            return data
          })
          goalContinuationFrontier(owner, active, { now })
          return messages
        }
        const failures: Array<Awaited<ReturnType<typeof appendFailedTurn>>> = []
        const eligible: string[] = []
        for (let i = 1; i <= MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES + 1; i++) {
          const turn = await appendFailedTurn(10 + i, true)
          failures.push(turn)
          const id = goalContinuationFrontier(owner, goal, { now: turn.atTime + 600_000 })
          if (id) eligible.push(id)
          if (i >= MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES) {
            expect(decodedErrors(goal, turn.atTime + 600_000)).toEqual([`Cannot connect to API: ECONNRESET (#${10 + i})`])
          }
        }
        expect({ secondReady, eligible }).toEqual({
          secondReady: { delay: 60_000, id: second.replyID },
          eligible: failures.slice(0, MAX_CONSECUTIVE_TRANSIENT_GOAL_RECOVERIES).map((turn) => turn.replyID),
        })

        const latest = failures.at(-1)!
        const paused = updateContinuousGoal(
          owner,
          {
            requestID: "pause-after-outage",
            goalID: goal.id,
            expectedRevision: goal.revision,
            status: "paused",
            reason: "user_paused",
          },
          "user",
        )
        const resumed = updateContinuousGoal(
          owner,
          {
            requestID: "resume-after-outage",
            goalID: goal.id,
            expectedRevision: paused.revision,
            status: "active",
            reason: "user_resumed",
          },
          "user",
        )
        clock.mockRestore()
        expect(resumed.updatedAt).toBe(latest.atTime)
        await Database.awaitEffectIdle(30_000)
        Database.close()
        expect(goalContinuationFrontier(owner, resumed, { now: resumed.updatedAt + 10 })).toBe(latest.replyID)
        const next = await appendFailedTurn(100, true)
        expect(firstReady(next.atTime, resumed)).toEqual({ delay: 30_000, id: next.replyID })
        expect(decodedErrors(resumed, next.atTime + 30_000)).toEqual(["Cannot connect to API: ECONNRESET (#100)"])
      },
    })
  })

  test.each(["Task", "Mission"])("continuous-goal reconciler automatically initializes an inactive Task-control runtime for a running %s scope", async kind => {
    await using project = await memoryProject("goal-task-runtime-heal")

    const fixture = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: async () => {
        const mission = kind === "Mission" ? await missionOwner() : undefined
        const task = await taskOwner(mission?.owner)
        const owner = mission?.owner ?? task.owner
        const goal = createContinuousGoal(
          owner,
          { requestID: "create-goal", objective: "Complete pending work across restarts" },
          "user",
        )
        Database.immediateTransaction((db) =>
          acceptTaskRootIngressInTransaction(db, {
            taskID: task.owner.id,
            executionEpoch: 1,
            source: "inline",
            sourceID: "pending-child-work",
            inlinePayload: { note: "Run Registered Track A Study" },
            semanticTurnLimit: 2,
            activationLimit: 2,
            now: Date.now(),
          }),
        )
        expect(await projectGoalExecutionCandidates()).toEqual([])
        expect(goalScope(owner).hasRunningTasks()).toBe(true)
        return { owner, goal }
      },
    })

    await Instance.disposeAll()
    expect(hasActiveTaskControlRuntime(project.path)).toBe(false)

    initializeContinuousGoals()
    try {
      const deadline = Date.now() + 90_000
      while (!hasActiveTaskControlRuntime(project.path)) {
        if (Date.now() > deadline) {
          throw new Error(`Task-control runtime did not self-initialize for ${project.path}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(hasActiveTaskControlRuntime(project.path)).toBe(true)
      const currentGoal = await Instance.provideProjectIdentity({
        directory: project.path,
        fn: () => readContinuousGoal(fixture.owner),
      })
      expect(currentGoal).toMatchObject({
        id: fixture.goal.id,
        status: "active",
      })
    } finally {
      await Scheduler.disposeGlobal()
      await Instance.disposeAll()
    }
  }, 180_000)
})
