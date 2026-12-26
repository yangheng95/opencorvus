import { ProviderPacket } from "./fixture/provider-packet"
import { afterEach, describe, expect, test } from "bun:test"
import { Auth } from "@/auth"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { Config } from "@/config/config"
import { readTaskDurableActivityScope } from "@/engine/durable-activity"
import { EngineTaskRootIngressTable, EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { listRecoverableTaskIDs, requireTask } from "@/engine/store"
import { currentTaskObservationAnchor } from "@/engine/task-observation"
import {
  reconcileTaskControlPlane,
  taskRootIngressDebugProjection,
  TestHooks as TaskIngressTests,
  waitForIngressDeliveryHooksForTest,
} from "@/engine/task-root-ingress-delivery"
import { latestSettledTaskStopWaveInTransaction } from "@/engine/task-stop-fence"
import { Identifier } from "@/id/id"
import { missionRecord } from "@/mission/projection"
import { ensureMissionSession } from "@/mission/session"
import { waitForDetachedDispatchPipelinesForTest } from "@/orchestrator/dispatch-agent-tool"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Database, and, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { requireMissionTaskCreationOpenedOccurrence } from "@/task-api/task-creator"
import { readWorkLedgerSelection } from "@/work-ledger/projection"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"

function sseChunk(
  id: string,
  model: string,
  delta: Record<string, unknown>,
  finishReason: string | null,
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
): string {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: 1,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  })}\n\n`
}

function sseText(id: string, model: string, content: string): Response {
  return new Response(
    sseChunk(id, model, { role: "assistant", content }, null) +
      sseChunk(id, model, {}, "stop", { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 }) +
      "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  )
}

async function configureScriptedProvider(
  target: { providerID: string; modelID: string },
  port: number,
) {
  await Config.updateProjectPatch({
    model: `${target.providerID}/${target.modelID}`,
    small_model: `${target.providerID}/${target.modelID}`,
    enabled_providers: [target.providerID],
    prompt_profile: { active: "base" },
    permission_mode: "full_access",
    provider: {
      [target.providerID]: {
        name: "Stateless squad test transport",
        npm: "@ai-sdk/openai-compatible",
        api: `http://127.0.0.1:${port}/v1`,
        models: {
          [target.modelID]: {
            name: "Stateless Test Model",
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
            limit: { context: 256_000, output: 16_000 },
          },
        },
      },
    },
  })
  await Auth.set(target.providerID, { type: "api", key: "stateless-test-key" })
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 45_000, diagnose?: () => unknown) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await Bun.sleep(25)
  }
  await waitForIngressDeliveryHooksForTest()
  await waitForDetachedDispatchPipelinesForTest()
  if (predicate()) return
  throw new Error(`Timed out waiting for: ${label}; state=${JSON.stringify(diagnose?.() ?? null)}`)
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Stateless Squad Task architecture contract", () => {
  test("Orchestrator natural prose reply settles ingress to inactive idle and supports seamless multi-turn follow-up without lifecycle tools", async () => {
    await using project = await memoryProject("stateless-natural-multi-turn")
    const target = { providerID: "stateless-natural-provider", modelID: "natural-model" }
    let turn = 0
    const observedToolLists: string[][] = []
    const observedBodies: string[] = []

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const body = ProviderPacket.parse(await request.json())
        const tools = (body.tools ?? []).map((tool) => tool.function.name)
        if (tools.length === 0) return sseText("title", target.modelID, "Natural multi-turn task")
        turn += 1
        observedToolLists.push(tools)
        observedBodies.push(JSON.stringify(body.messages ?? []))
        if (turn === 1) {
          return sseText("turn-1", target.modelID, "Turn 1 natural reply settled cleanly without lifecycle tools.")
        }
        return sseText("turn-2", target.modelID, "Turn 2 follow-up reply completed on the same stateless Task.")
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        init: InstanceBootstrap,
        fn: async () => {
          if (typeof server.port !== "number") throw new Error("Expected a bound provider port")
          await configureScriptedProvider(target, server.port)
          const taskID = await EngineService.createTask(
            {
              requestID: Identifier.ascending("artifact"),
              title: "Stateless natural multi-turn",
              request: "Answer Turn 1 directly.",
              productPillar: "work",
              promptProfile: "base",
              model: `${target.providerID}/${target.modelID}`,
            },
            { actor: "user" },
          )

          await waitUntil(
            () => Boolean(ProtocolStore.latestTaskEvent(taskID, "task.settled")),
            "Turn 1 task.settled",
            15_000,
            () => ({
              turn,
              activity: requireTask(taskID).activity_status,
              events: Database.use((db) =>
                db
                  .select({ id: ProtocolEventTable.id, type: ProtocolEventTable.type, payload: ProtocolEventTable.payload })
                  .from(ProtocolEventTable)
                  .where(eq(ProtocolEventTable.aggregate_id, taskID))
                  .all(),
              ),
              ingresses: Database.use((db) =>
                db
                  .select()
                  .from(EngineTaskRootIngressTable)
                  .where(eq(EngineTaskRootIngressTable.task_id, taskID))
                  .all(),
              ),
            }),
          )
          await Database.awaitEffectIdle(15_000)

          expect(turn).toBe(1)
          const firstSettled = ProtocolStore.latestTaskEvent(taskID, "task.settled")!
          expect(firstSettled).toMatchObject({
            taskID,
            type: "task.settled",
          })
          // Another runtime can have selected this same ingress before the
          // first settlement committed. Its final write rechecks all evidence.
          const entry = taskRootIngressDebugProjection(taskID).find((item) =>
            item.ingressID === firstSettled.payload?.ingressID,
          )
          if (entry?.projection.state !== "resolved") throw new Error("Expected the completed first turn")
          TaskIngressTests.recordAbsorbingTaskRootIngressDisposition({
            taskID, ingressID: entry.ingressID, expected: entry.projection, now: Date.now(),
          })
          expect(ProtocolStore.listTaskEvents(taskID)
            .filter((event) => event.type === "task.settled")
            .map((event) => event.id)).toEqual([firstSettled.id])
          const persistedSettlement = Database.use((db) => ({
            lifecycle: db.select().from(ProtocolEventTable).where(eq(ProtocolEventTable.id, firstSettled.id)).get(),
            delivery: db
              .select({ properties: BusPublicationOutboxTable.properties })
              .from(BusPublicationOutboxTable)
              .where(and(
                eq(BusPublicationOutboxTable.project_id, Instance.project.id),
                eq(BusPublicationOutboxTable.event_type, "task.settled"),
              ))
              .all(),
          }))
          const settlementPayload = {
            ingressID: expect.any(String),
            dispositionID: expect.any(String),
            assistantMessageID: expect.any(String),
            summary: expect.stringContaining(taskID),
          }
          expect(persistedSettlement.lifecycle).toMatchObject({
            aggregate_type: "task",
            aggregate_id: taskID,
            task_id: null,
            payload: settlementPayload,
          })
          expect(persistedSettlement.delivery).toEqual([
            { properties: { taskID, ...persistedSettlement.lifecycle?.payload } },
          ])
          const settledActivity = Database.use((db) =>
            readTaskDurableActivityScope(db, requireTask(taskID)).activity.find((entry) => entry.source === "task"),
          )
          expect(settledActivity).toMatchObject({ id: taskID, time_updated: persistedSettlement.lifecycle?.emitted_at })
          expect(requireTask(taskID).activity_status).toBe("inactive")

          // Work Ledger exposes binary activityStatus + cancellationStatus as its exact Task contract.
          const ledgerRow = await readWorkLedgerSelection({ kind: "task", id: taskID, directory: project.path })
          expect(ledgerRow).toEqual({
            kind: "task",
            id: taskID,
            title: "Stateless natural multi-turn",
            description: "Answer Turn 1 directly.",
            directory: project.path,
            created: expect.any(Number),
            started: expect.any(Number),
            updated: expect.any(Number),
            lastSettledAt: firstSettled.time.emitted,
            archived: undefined,
            pinned: false,
            activityStatus: "inactive",
            cancellationStatus: "none",
            priority: "normal",
            source: "api",
            productPillar: "work",
            pendingInteractions: 0,
          })

          // Verify the real Orchestrator tool list exposes the active scheduling tools.
          expect(observedToolLists[0]).toEqual(
            expect.arrayContaining(["dispatch_agents", "manage_task", "wait", "respond_agent_coordination", "memory"]),
          )

          // Send follow-up directly on the same idle Task (no reopen / epoch bump).
          const followUp = await EngineService.handleTaskMessage(taskID, {
            source: "user",
            text: "Now answer Turn 2 follow-up directly.",
          })
          expect(followUp.wake_status).toBe("accepted")

          await waitUntil(() => {
            const latest = ProtocolStore.latestTaskEvent(taskID, "task.settled")
            return Boolean(latest && latest.id !== firstSettled.id)
          }, "Turn 2 task.settled")
          await Database.awaitEffectIdle(15_000)

          expect(turn).toBe(2)
          expect(observedBodies[1]).toContain("Turn 1 natural reply settled cleanly")
          expect(observedBodies[1]).toContain("Now answer Turn 2 follow-up directly.")
          expect(requireTask(taskID).activity_status).toBe("inactive")

          // Both ingresses live on epoch 1 with consecutive sequences (no epoch reopening).
          const ingresses = Database.use((db) =>
            db
              .select({ epoch: EngineTaskRootIngressTable.execution_epoch, sequence: EngineTaskRootIngressTable.sequence })
              .from(EngineTaskRootIngressTable)
              .where(eq(EngineTaskRootIngressTable.task_id, taskID))
              .all(),
          )
          expect(ingresses).toEqual([
            { epoch: 1, sequence: 1 },
            { epoch: 1, sequence: 2 },
          ])
        },
      })
    } finally {
      server.stop(true)
    }
  }, 90_000)

  test("repeated wave Stop returns Task to inactive idle and automatically runs a follow-up queued during Stop", async () => {
    await using project = await memoryProject("stateless-repeated-stop")
    const target = { providerID: "stateless-stop-provider", modelID: "stop-model" }
    let turn = 0
    const turn1Started = Promise.withResolvers<void>()
    const turn2Started = Promise.withResolvers<void>()

    const holdUntilAborted = (reqID: string, text: string, onStart: () => void, signal: AbortSignal) => {
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(sseChunk(reqID, target.modelID, { role: "assistant", content: text }, null)))
          onStart()
          const close = () => {
            try {
              controller.close()
            } catch {}
          }
          if (signal.aborted) close()
          else signal.addEventListener("abort", close, { once: true })
        },
      })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    }

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const body = ProviderPacket.parse(await request.json())
        const tools = (body.tools ?? []).map((tool) => tool.function.name)
        if (tools.length === 0) return sseText("title", target.modelID, "Repeated stop task")
        turn += 1
        if (turn === 1) {
          return holdUntilAborted("stop-1", "Streaming wave 1...", () => turn1Started.resolve(), request.signal)
        }
        if (turn === 2) {
          return holdUntilAborted("stop-2", "Streaming wave 2...", () => turn2Started.resolve(), request.signal)
        }
        return sseText("turn-3", target.modelID, "Wave 3 follow-up succeeded cleanly after two stops.")
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        init: InstanceBootstrap,
        fn: async () => {
          if (typeof server.port !== "number") throw new Error("Expected a bound provider port")
          await configureScriptedProvider(target, server.port)
          const taskID = await EngineService.createTask(
            {
              requestID: Identifier.ascending("artifact"),
              title: "Repeated wave stop task",
              request: "Start wave 1 work.",
              productPillar: "work",
              promptProfile: "base",
              model: `${target.providerID}/${target.modelID}`,
            },
            { actor: "user" },
          )

          await turn1Started.promise
          expect(requireTask(taskID).activity_status).toBe("running")

          // Stop #1 cancels wave 1 and returns Task cleanly to inactive idle.
          const stop1 = await EngineService.requestTaskCancellation(taskID, {
            origin: { actor: "user", source: "task.cancel", requestID: "stop-wave-1", surface: "api", reason: "First wave stop" },
          })
          expect(stop1).toMatchObject({ reason: "First wave stop" })
          expect(["cancelling", "stopped"]).toContain(stop1.status)
          await waitUntil(
            () => Boolean(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, taskID))?.requestEventID === stop1.requestEventID),
            "Stop wave 1 settled",
          )
          expect(requireTask(taskID).activity_status).toBe("inactive")

          // Follow-up #1 starts wave 2 cleanly on the same Task.
          await EngineService.handleTaskMessage(taskID, { source: "user", text: "Start wave 2 work." })
          await turn2Started.promise
          expect(requireTask(taskID).activity_status).toBe("running")

          // Stop #2 cancels wave 2, and a follow-up queued right after Stop #2 automatically runs once wave 2 settles!
          const stop2 = await EngineService.requestTaskCancellation(taskID, {
            origin: { actor: "user", source: "task.cancel", requestID: "stop-wave-2", surface: "api", reason: "Second wave stop" },
          })
          expect(stop2).toMatchObject({ reason: "Second wave stop" })
          expect(ProtocolStore.listTaskEvents(taskID)
            .filter((event) => event.type === "task.stop.requested")
            .map((event) => event.id)).toEqual([stop1.requestEventID, stop2.requestEventID])

          await EngineService.handleTaskMessage(taskID, { source: "user", text: "Finish wave 3 work." })
          await waitUntil(() => Boolean(ProtocolStore.latestTaskEvent(taskID, "task.settled")), "Wave 3 task.settled")
          await Database.awaitEffectIdle(15_000)

          expect(turn).toBe(3)
          expect(requireTask(taskID).activity_status).toBe("inactive")
          expect(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, taskID))).toMatchObject({
            requestEventID: stop2.requestEventID,
            settledEventID: expect.any(String),
          })
        },
      })
    } finally {
      server.stop(true)
    }
  }, 90_000)

  test("Mission child Task idle convergence enqueues task-settled notification, updates TaskObservationAnchor, and projects stateless Mission Board lanes", async () => {
    await using project = await memoryProject("stateless-mission-child")
    const target = { providerID: "stateless-mission-provider", modelID: "mission-model" }

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const body = ProviderPacket.parse(await request.json())
        const tools = (body.tools ?? []).map((tool) => tool.function.name)
        if (tools.length === 0) return sseText("title", target.modelID, "Mission child task")
        return sseText("child-reply", target.modelID, "Child Task completed its bounded analysis cleanly.")
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        init: InstanceBootstrap,
        fn: async () => {
          const mission = await ensureMissionSession({
            missionID: "mis-stateless-1",
            initialTitle: "Stateless Mission Parent",
            defaultCwd: project.path,
            productPillar: "work",
            heldExpertSquadIDs: ["base"],
          })
          await Auth.set("mission-open-fixture", { type: "api", key: "test-key" })
          await openMissionThroughRealWake({
            missionID: mission.missionID,
            sessionID: mission.id,
            source: "mission.dispatch",
            requestID: "mis-stateless-1:dispatch",
          })
          if (typeof server.port !== "number") throw new Error("Expected a bound provider port")
          await configureScriptedProvider(target, server.port)
          const childTaskID = await EngineService.createTask(
            {
              requestID: Identifier.ascending("artifact"),
              title: "Stateless Mission child",
              request: "Produce bounded analysis for parent Mission.",
              productPillar: "work",
              promptProfile: "base",
              source: "mission",
              model: `${target.providerID}/${target.modelID}`,
            },
            {
              actor: "mission",
              sessionID: mission.id,
              openedOccurrence: requireMissionTaskCreationOpenedOccurrence(mission.id),
            },
          )

          await waitUntil(() => Boolean(ProtocolStore.latestTaskEvent(childTaskID, "task.settled")), "Child task.settled")
          await Database.awaitEffectIdle(15_000)

          const settled = ProtocolStore.latestTaskEvent(childTaskID, "task.settled")!
          const anchor = currentTaskObservationAnchor(childTaskID)
          expect(anchor).toMatchObject({
            taskID: childTaskID,
            settled: true,
          })
          expect(anchor.latestIngressID).toBeTruthy()
          expect(anchor.latestOrchestratorMessageID).toBeTruthy()

          // Verify parent Mission received the durable `task-settled:*` scheduler notification.
          const missionSchedulerEvents = Database.use((db) =>
            db
              .select({
                id: ProtocolEventTable.id,
                type: ProtocolEventTable.type,
                causationID: ProtocolEventTable.causation_id,
                correlationID: ProtocolEventTable.correlation_id,
                payload: ProtocolEventTable.payload,
              })
              .from(ProtocolEventTable)
              .where(
                and(
                  eq(ProtocolEventTable.aggregate_type, "session"),
                  eq(ProtocolEventTable.aggregate_id, mission.id),
                  eq(ProtocolEventTable.type, "scheduler.message"),
                ),
              )
              .all(),
          )
          expect(missionSchedulerEvents).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                causationID: settled.id,
                payload: expect.objectContaining({
                  protocol: "scheduler-message-v4",
                  message_kind: "notification",
                  source_settlement_event_id: settled.id,
                }),
              }),
            ]),
          )

          // Verify Mission Board projects stateless child activity and moves to `review` lane once child is idle.
          const record = missionRecord(mission)
          expect(record.boardLane).toBe("review")
          expect(record.tasks).toEqual([
            expect.objectContaining({
              id: childTaskID,
              activityStatus: "inactive",
              cancellationStatus: "none",
            }),
          ])
        },
      })
    } finally {
      server.stop(true)
    }
  }, 90_000)

  test("startup recovery discovery listRecoverableTaskIDs selects Tasks with durable unsettled work and excludes idle settled Tasks", async () => {
    await using project = await memoryProject("stateless-recovery-discovery")
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        const idleRoot = await Session.create({ kind: "root", title: "Idle task root" })
        const stopRoot = await Session.create({ kind: "root", title: "Stopping task root" })
        const idleTaskID = Identifier.ascending("task")
        const stopTaskID = Identifier.ascending("task")
        const now = Date.now()

        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values([
              {
                id: idleTaskID,
                project_id: Instance.project.id,
                session_id: idleRoot.id,
                source: "user",
                product_pillar: "work",
                title: "Settled idle task",
                request: "Already idle",
                metadata: { actor: "user" },
                time_created: now,
              },
              {
                id: stopTaskID,
                project_id: Instance.project.id,
                session_id: stopRoot.id,
                source: "user",
                product_pillar: "work",
                title: "Task with pending stop fence",
                request: "Pending stop",
                metadata: { actor: "user" },
                time_created: now + 1,
              },
            ])
            .run()
        })

        // Append an unsettled `task.stop.requested` on `stopTaskID` (simulating crash mid-stop).
        Database.immediateTransaction(() => {
          EngineProtocol.emitInTransaction(
            Event.TaskStopRequested,
            {
              taskID: stopTaskID,
              stopped_through_epoch: 1,
              stopped_through_sequence: 0,
              actor: "user",
              surface: "api",
              reason: "Crash mid-stop",
              summary: "Stop requested: Crash mid-stop",
            },
            {
              source: "task.cancel",
              correlationID: "crash-stop-1",
            },
          )
        })

        expect(listRecoverableTaskIDs({ projectID: Instance.project.id })).toEqual([stopTaskID])

        const request = ProtocolStore.latestTaskEvent(stopTaskID, "task.stop.requested")!
        await reconcileTaskControlPlane(stopTaskID)
        expect(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, stopTaskID))).toMatchObject({
          requestEventID: request.id,
          settledEventID: expect.any(String),
        })
      },
    })
  }, 60_000)
})
