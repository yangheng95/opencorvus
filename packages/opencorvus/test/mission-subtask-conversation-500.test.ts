import { afterEach, describe, expect, test } from "bun:test"
import { acquireControlLeaseInTransaction } from "@/engine/control-lease"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { requireTask } from "@/engine/store"
import { orchestratorControlOccurrenceIdentity } from "@/engine/control-message-identity"
import { resolveTaskDispatchMembers } from "@/engine/team-collaboration"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database, desc, eq } from "@/storage/db"
import { materializeTestDispatchCreatorOccurrence, recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Mission child task conversation loading with unsettled dispatch lineage", () => {
  test("GET /task/:taskID/conversation and /conversation/board return 200 for running and stop-settled dispatches", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask({
          projectPath: project.path,
          title: "Mission child task with live dispatch",
        })
        const rootSessionID = requireTask(taskID).session_id!
        await Session.mergeMetadata({
          sessionID: rootSessionID,
          patch: { taskConfigSnapshot: { prompt_profile: { active: "base" } } },
        })

        // Persist a real root user message so transcript readback proves messages load.
        const userMessageID = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: userMessageID,
          sessionID: rootSessionID,
          role: "user",
          author: "user",
          agent: "orchestrator",
          model: { providerID: "test", modelID: "test-model" },
          time: { created: now },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: rootSessionID,
          messageID: userMessageID,
          type: "text",
          text: "Inspect repository health and summarize findings",
        })

        // Create an unsettled dispatch_lineage (no dispatch_settlement) on the task's orchestrator
        // child session — the exact state that previously triggered SQLiteError: no such column:
        // stopped.time_created (HTTP 500).
        const orchestratorSession = await Session.create({
          kind: "orchestrator",
          parentID: rootSessionID,
          title: "Orchestrator",
        })
        const ingress = Database.use((db) =>
          db
            .select()
            .from(EngineTaskRootIngressTable)
            .where(eq(EngineTaskRootIngressTable.task_id, taskID))
            .orderBy(desc(EngineTaskRootIngressTable.execution_epoch), desc(EngineTaskRootIngressTable.sequence))
            .get(),
        )!
        const activationID = Database.immediateTransaction((db) =>
          acquireControlLeaseInTransaction(db, {
            target: "task_root_ingress",
            targetID: ingress.id,
            ownerOccurrenceID: currentRuntimeOccurrenceID(),
            leaseID: Identifier.ascending("artifact"),
            now: now + 1,
            leaseMilliseconds: 60_000,
          }).lease.id,
        )
        const controlIdentity = orchestratorControlOccurrenceIdentity(ingress.id, ingress.id)
        const orchUserMessageID = controlIdentity.messageID
        await Session.updateMessage({
          id: orchUserMessageID,
          sessionID: orchestratorSession.id,
          role: "user",
          author: "orchestrator",
          agent: "orchestrator",
          model: { providerID: "test", modelID: "test-model" },
          time: { created: now + 1 },
          extra: {
            orchestrator_control_ingress: {
              ingress_id: ingress.id,
              predecessor_id: ingress.id,
            },
          },
        })
        await Session.updatePart({
          id: controlIdentity.partID,
          sessionID: orchestratorSession.id,
          messageID: orchUserMessageID,
          type: "text",
          kind: "control",
          source: "system",
          text: "Control context for mission child task",
        })
        const orchAssistantMessageID = Identifier.ascending("message")
        const orchAssistantBase = {
          id: orchAssistantMessageID,
          sessionID: orchestratorSession.id,
          role: "assistant" as const,
          author: "orchestrator",
          parentID: orchUserMessageID,
          agent: "orchestrator",
          providerID: "test",
          modelID: "test-model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          activationID,
        }
        await Session.updateMessage({
          ...orchAssistantBase,
          time: { created: now + 2 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: orchestratorSession.id,
          messageID: orchAssistantMessageID,
          type: "text",
          text: "Dispatching scout worker to inspect the workspace.",
        })

        const target = "goal-workload-analyst"
        const child = await Session.create({ kind: target, parentID: orchestratorSession.id, title: "Scout" })
        const adapterInput = { goal_ids: [], reason: "Inspect mission child workload" }
        const origin = createDispatchLineageOrigin({
          taskID,
          orchestratorSessionID: orchestratorSession.id,
          orchestratorMessageID: orchAssistantMessageID,
          toolPartID: Identifier.ascending("part"),
          toolCallID: Identifier.ascending("call"),
          toolName: "dispatch_agents",
          collectionMemberIndex: 0,
          collectionMemberCount: 1,
          targetAgentID: target,
          projectedWorkerIdentity: {
            agentID: target,
            baseRole: target,
            sessionKind: target,
            dispatchAdapterID: "workload_analysis",
            runtimeTemplateABIVersion: 1,
            dispatchAdapterABIVersion: 1,
            projectionHash: "b".repeat(64),
          },
          workScope: { kind: "task" },
          deliverySliceRevisionIDs: [],
          workflowNodeID: null,
          adapterInput,
          workflowBinding: selectedWorkflowBinding({
            workflowID: null,
            projection: {
              virtualWorkflows: {},
              packageRevision: {
                scope: "built_in",
                projectID: null,
                namespace: "builtin",
                id: "base",
                version: "2026.08.06.1",
                packageDigest: "a".repeat(64),
              },
            },
          }),
        })
        const dispatch = { origin, childSessionID: child.id }
        materializeTestDispatchCreatorOccurrence(dispatch, {
          toolName: "dispatch_agents",
          toolInput: {
            team: [
              {
                name: "scout",
                target,
                responsibility: "Inspect workspace",
                boundary: "Read-only",
                expected_result: "Concise status report",
                depends_on: [],
              },
            ],
            dispatches: [
              {
                dispatch: {
                  target,
                  work_scope: { kind: "task" },
                  turn: { kind: "initial", use_worktree: false, input: adapterInput },
                },
              },
            ],
          },
        })
        recordTestDispatchLineage(dispatch)
        await Session.updateMessage({
          ...orchAssistantBase,
          time: { created: now + 2, completed: now + 3 },
          finish: "stop",
        })

        const headers = { "x-opencorvus-directory": project.path }
        const convRes = await Server.App().request(`/task/${encodeURIComponent(taskID)}/conversation`, { headers })
        if (convRes.status !== 200) throw new Error(`GET /conversation failed (${convRes.status}): ${await convRes.text()}`)
        expect(convRes.status).toBe(200)
        const convBody = (await convRes.json()) as {
          transcript: Array<{ info: { id: string }; parts: Array<{ type: string; text?: string }> }>
        }
        expect(
          convBody.transcript.some(
            (msg) =>
              msg.info.id === userMessageID &&
              msg.parts.some((p) => p.type === "text" && p.text?.includes("Inspect repository health")),
          ),
        ).toBe(true)

        const boardRes = await Server.App().request(`/task/${encodeURIComponent(taskID)}/conversation/board`, {
          headers,
        })
        expect(boardRes.status).toBe(200)
        const runningRoster = resolveTaskDispatchMembers(taskID).roster
        expect(runningRoster).toHaveLength(1)
        expect(runningRoster[0]).toMatchObject({
          memberName: "scout",
          sessionID: child.id,
          status: "running",
        })

        // Emit a covering task.stop.settled event and verify emitted_at is projected onto the stopped member.
        const latestIngress = Database.use((db) =>
          db
            .select()
            .from(EngineTaskRootIngressTable)
            .where(eq(EngineTaskRootIngressTable.task_id, taskID))
            .orderBy(desc(EngineTaskRootIngressTable.execution_epoch), desc(EngineTaskRootIngressTable.sequence))
            .get(),
        )
        expect(latestIngress).toBeDefined()

        const stopRequested = await EngineProtocol.emit(
          Event.TaskStopRequested,
          {
            taskID,
            stopped_through_epoch: latestIngress!.execution_epoch,
            stopped_through_sequence: latestIngress!.sequence,
            actor: "user",
            surface: "api",
            reason: "operator_stop",
            summary: "Stop requested by operator",
          },
          { source: "task.cancel", sessionID: rootSessionID, correlationID: `stop:${taskID}` },
        )
        const stopSettled = await EngineProtocol.emit(
          Event.TaskStopSettled,
          {
            taskID,
            stopped_through_epoch: latestIngress!.execution_epoch,
            stopped_through_sequence: latestIngress!.sequence,
            reason: "operator_stop",
            summary: "Task stopped",
          },
          {
            source: "task.cancel",
            sessionID: rootSessionID,
            causationID: stopRequested.id,
            correlationID: `stop:${taskID}`,
          },
        )

        const stoppedConvRes = await Server.App().request(`/task/${encodeURIComponent(taskID)}/conversation`, {
          headers,
        })
        expect(stoppedConvRes.status).toBe(200)
        const stoppedBoardRes = await Server.App().request(`/task/${encodeURIComponent(taskID)}/conversation/board`, {
          headers,
        })
        expect(stoppedBoardRes.status).toBe(200)

        const settledEvent = Database.use((db) =>
          db
            .select({ id: ProtocolEventTable.id, emittedAt: ProtocolEventTable.emitted_at })
            .from(ProtocolEventTable)
            .where(eq(ProtocolEventTable.id, stopSettled.id))
            .get(),
        )
        expect(settledEvent?.id).toBe(stopSettled.id)
        expect(typeof settledEvent?.emittedAt).toBe("number")
        const cancelledRoster = resolveTaskDispatchMembers(taskID).roster
        expect(cancelledRoster).toHaveLength(1)
        expect(cancelledRoster[0]).toMatchObject({
          memberName: "scout",
          sessionID: child.id,
          status: "cancelled",
          updatedAt: settledEvent!.emittedAt,
        })
      },
    })
  }, 30_000)
})
