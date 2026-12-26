import { afterAll, afterEach, describe, expect, test } from "bun:test"
import type { ModelMessage } from "ai"
import { missionOwner } from "./fixture/continuous-goal-owner"
import { Scheduler } from "@/scheduler"
import { initializeContinuousGoals, projectGoalExecutionCandidates } from "@/continuous-goal/controller"
import { createContinuousGoal, readContinuousGoal, resolveGoalOwner } from "@/continuous-goal/store"
import { recordTaskInfrastructureErrorInTransaction } from "@/engine/persist"
import { EngineArtifactTable, EngineTaskRootIngressTable, EngineTaskTable } from "@/engine/engine.sql"
import { acceptTaskRootIngressInTransaction } from "@/engine/task-root-fact-store"
import { recordTaskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { taskDeletedInTransaction, listGlobalTasks, listProjectTasks, projectTaskActivityCounts } from "@/engine/store"
import { Identifier } from "@/id/id"
import { createMissionDraft } from "@/mission/session"
import { settleOrchestratorExecutionFailure } from "@/orchestrator/invocation-failure"
import { Instance } from "@/project/instance"
import type { ProviderModel } from "@/provider/model-schema"
import { normalizeVendorMessages } from "@/provider/vendor-messages"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { MessageTable, PartTable, SessionEventTable } from "@/session/session.sql"
import type { Message } from "@/session/message"
import { Database, and, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

function deepseekThinkingModel(): ProviderModel {
  return {
    id: "deepseek-flash",
    providerID: "deepseek",
    name: "DeepSeek Flash",
    api: {
      id: "deepseek-flash",
      url: "https://api.deepseek.com",
      npm: "@ai-sdk/openai-compatible",
      protocol: "openai-chat",
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: false,
      toolcall: true,
      interleaved: { field: "reasoning_content" },
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128_000, output: 8_192 },
    headers: {},
    options: {},
    status: "active",
    release_date: "2026-01-01",
  }
}

function messageData<T extends Message.Info>(data: Omit<T, "id" | "sessionID">) {
  return data
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

afterAll(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Real-Machine QA Phase 2A positive contract regressions", () => {
  test("R2-08: normalizeVendorMessages injects reasoning_content for text-only diagnostic assistant messages on DeepSeek thinking models", () => {
    const model = deepseekThinkingModel()
    const input: ModelMessage[] = [
      { role: "user", content: "Continue the goal" },
      {
        role: "assistant",
        content: [{ type: "text", text: '<assistant-diagnostics>{"error":{"name":"ProcessExecutionInterruptedError"}}</assistant-diagnostics>' }],
      },
      { role: "assistant", content: "Plain text summary without reasoning parts" },
      { role: "user", content: "Proceed" },
    ]
    const normalized = normalizeVendorMessages(input, model)
    const arrayAssistant = normalized[1] as ModelMessage & {
      providerOptions?: { openaiCompatible?: { reasoning_content?: string } }
    }
    const stringAssistant = normalized[2] as ModelMessage & {
      providerOptions?: { openaiCompatible?: { reasoning_content?: string } }
    }
    expect(arrayAssistant.providerOptions?.openaiCompatible?.reasoning_content).toBe("")
    expect(stringAssistant.providerOptions?.openaiCompatible?.reasoning_content).toBe("")
  })

  test.each(["chat", "mission"] as const)("R2-13: periodic recovery persists a settled provider rejection for %s", async kind => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = kind === "chat"
          ? await Session.create({ kind: "assistant", title: "Goal non-retryable 400" })
          : (await missionOwner()).session
        const owner = resolveGoalOwner({ kind, id: session.id })
        const created = createContinuousGoal(
          owner,
          { requestID: `goal-${crypto.randomUUID()}`, objective: "Verify blocked transition" },
          "user",
        )
        expect(created.status).toBe("active")

        const now = Date.now()
        const userMessageID = Identifier.ascending("message")
        const assistantMessageID = Identifier.ascending("message")
        Database.immediateTransaction((db) => {
          db.insert(MessageTable)
            .values({
              id: userMessageID,
              session_id: session.id,
              time_created: now + 10,
              time_updated: now + 10,
              data: messageData<Message.User>({
                role: "user",
                author: "goal-controller",
                agent: "chat",
                model: { providerID: "deepseek", modelID: "deepseek-flash" },
                time: { created: now + 10 },
              }),
            })
            .run()
          db.insert(MessageTable)
            .values({
              id: assistantMessageID,
              session_id: session.id,
              time_created: now + 20,
              time_updated: now + 20,
              data: messageData<Message.Assistant>({
                role: "assistant",
                author: "chat",
                agent: "chat",
                parentID: userMessageID,
                providerID: "deepseek",
                modelID: "deepseek-flash",
                path: { cwd: project.path, root: project.path },
                cost: 0,
                tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                finish: "error",
                error: {
                  name: "APIError",
                  data: {
                    message: "The reasoning_content in the thinking mode must be passed back to the API",
                    statusCode: 400,
                    isRetryable: false,
                  },
                },
                time: { created: now + 20, completed: now + 25 },
              }),
            })
            .run()
          db.insert(SessionEventTable)
            .values({
              session_id: session.id,
              seq: 99,
              kind: "assistant_turn",
              ref_id: assistantMessageID,
              payload: { phase: "completed" },
              time_created: now + 25,
            })
            .run()
        })

        await Database.awaitEffectIdle(10_000)
        Database.close()
        expect(await projectGoalExecutionCandidates()).toContainEqual({ kind, id: session.id })
        initializeContinuousGoals()
        try {
          const deadline = Date.now() + 30_000
          while (readContinuousGoal(owner)?.status === "active" && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 100))
          }
        } finally {
          await Scheduler.disposeGlobal()
        }
        const updated = readContinuousGoal(owner)
        expect(updated?.status).toBe("blocked")
        expect(updated?.reason).toContain("provider_request_rejected:")
        expect(updated?.reason).toContain("reasoning_content")
      },
    })
  }, 60_000)

  test("R2-14: settleOrchestratorExecutionFailure skips exhausted disposition when ingress is already disposed", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "Fast cancel root" })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        let ingressID = ""
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              title: "Fast cancel task",
              request: "Cancel immediately",
              priority: "normal",
              source: "user",
              product_pillar: "code",
              time_created: now,
            })
            .run()
          const ingress = acceptTaskRootIngressInTransaction(db, {
            taskID,
            source: "inline",
            sourceID: `inline-${crypto.randomUUID()}`,
            inlinePayload: { text: "Run and cancel fast" },
            executionEpoch: "current",
            semanticTurnLimit: 8,
            activationLimit: 8,
            now,
          })
          ingressID = ingress.id
          const stopEvidenceID = Identifier.ascending("artifact")
          recordTaskInfrastructureErrorInTransaction(db, {
            id: stopEvidenceID,
            taskID,
            component: "orchestrator-runtime",
            operation: "surface-operator-gated-ingress",
            reason: "Cancelled by operator before execution",
            errorName: "OperatorCancelledError",
            context: { ingressID: ingress.id, state: "host_fault", gateReason: "operator_cancelled" },
            now: now + 4,
          })
          recordTaskRootIngressDispositionInTransaction(db, {
            taskID,
            ingressID: ingress.id,
            executionEpoch: ingress.execution_epoch,
            disposition: "operator_abandoned",
            evidenceIDs: [stopEvidenceID],
            now: now + 5,
          })
        })

        await settleOrchestratorExecutionFailure({
          taskID,
          wakeID: ingressID,
          envelope: { errorName: "ProcessAbortedError", message: "Cancelled during startup" },
          taskError: "Orchestrator error: Cancelled during startup",
        })

        const dispositions = Database.use((db) =>
          db
            .select({ id: EngineArtifactTable.id, payload: EngineArtifactTable.payload })
            .from(EngineArtifactTable)
            .where(
              and(
                eq(EngineArtifactTable.task_id, taskID),
                eq(EngineArtifactTable.kind, "task_root_ingress_disposition"),
              ),
            )
            .all(),
        )
        expect(dispositions).toHaveLength(1)
        expect((dispositions[0]!.payload as { disposition: string }).disposition).toBe("operator_abandoned")

        const infraErrors = Database.use((db) =>
          db
            .select({ id: EngineArtifactTable.id, payload: EngineArtifactTable.payload })
            .from(EngineArtifactTable)
            .where(
              and(
                eq(EngineArtifactTable.task_id, taskID),
                eq(EngineArtifactTable.kind, "task-infrastructure-error"),
              ),
            )
            .all(),
        )
        expect(infraErrors).toHaveLength(1)
        expect((infraErrors[0]!.payload as { context?: { state?: string } }).context?.state).toBe("host_fault")
        expect(
          Database.use((db) =>
            db.select({ id: EngineTaskRootIngressTable.id }).from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.id, ingressID)).get(),
          )?.id,
        ).toBe(ingressID)
      },
    })
  }, 60_000)

  test("R2-17: DELETE /session/:s/message/:m/part/:p succeeds with HTTP 200 under Instance context", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Part delete contract" })
        const now = Date.now()
        const messageID = Identifier.ascending("message")
        const partID = Identifier.ascending("part")
        const siblingID = Identifier.ascending("part")
        Database.immediateTransaction((db) => {
          db.insert(MessageTable)
            .values({
              id: messageID,
              session_id: session.id,
              time_created: now,
              time_updated: now,
              data: messageData<Message.User>({
                role: "user",
                author: "user",
                agent: "chat",
                model: { providerID: "deepseek", modelID: "deepseek-flash" },
                time: { created: now },
              }),
            })
            .run()
          db.insert(PartTable)
            .values([
              { id: partID, message_id: messageID, time_created: now, time_updated: now,
                data: { type: "text", text: "Removable part content" } },
              { id: siblingID, message_id: messageID, time_created: now, time_updated: now,
                data: { type: "text", text: "Retained part content" } },
            ])
            .run()
        })

        const deleteRes = await Server.App().request(`/session/${session.id}/message/${messageID}/part/${partID}`, {
          method: "DELETE",
          headers: { "x-opencorvus-directory": project.path },
        })
        expect(deleteRes.status).toBe(200)
        expect(await deleteRes.json()).toBe(true)
        const remaining = Database.use((db) =>
          db.select({ id: PartTable.id }).from(PartTable).where(eq(PartTable.message_id, messageID)).all(),
        )
        expect(remaining).toEqual([{ id: siblingID }])
      },
    })
  }, 60_000)

  test("F-21: deleting a Mission excludes its child tasks from /tasks and /global/tasks lists", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectIDs = () => listProjectTasks(Instance.project.id).map((row) => row.id)
        const globalIDs = () => listGlobalTasks().map((row) => row.task.id)
        const count = () => projectTaskActivityCounts(Instance.project.id).total_tasks
        const initialProject = projectIDs()
        const initialGlobal = globalIDs()
        const mission = await createMissionDraft({
          title: "Mission with child task",
          request: "Spawn child task then delete mission",
          productPillar: "code",
          requestID: `req-${crypto.randomUUID()}`,
          resolveExpertSquadIDs: async () => ["dynamic"],
        })
        const root = await Session.create({ kind: "root", title: "Child task root" })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              title: "Mission child task",
              request: "Do subtask",
              priority: "normal",
              source: "mission",
              product_pillar: "code",
              metadata: {
                actor: "mission",
                mission: { id: mission.missionID, session_id: mission.id },
              },
              time_created: now,
            })
            .run()
        })

        expect(projectIDs()).toContain(taskID)
        expect(count()).toBe(projectIDs().length)
        expect(globalIDs()).toContain(taskID)

        const deleteRes = await Server.App().request(`/mission/${mission.missionID}`, {
          method: "DELETE",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-directory": project.path,
          },
          body: JSON.stringify({ surface: "api", reason: "Delete mission for F-21 contract check" }),
        })
        expect(deleteRes.status).toBe(200)

        expect(projectIDs()).toEqual(initialProject)
        expect(count()).toBe(initialProject.length)
        expect(Database.use(db => taskDeletedInTransaction(db, taskID))).toBe(true)
        expect(globalIDs()).toEqual(initialGlobal)
        const retained = Database.use((db) =>
          db.select({ id: EngineTaskTable.id }).from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get(),
        )
        expect(retained).toEqual({ id: taskID })
      },
    })
  }, 60_000)
})
