import { recordTestProcessIdentity } from "./fixture/process-liveness"
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { Config } from "../src/config/config"
import { DispatchOutcome } from "../src/agent/dispatch-outcome"
import { WorkerTurnDescriptor } from "../src/agent/worker-turn-descriptor"
import { createDispatchLineageOrigin } from "../src/engine/dispatch-lineage"
import { findDispatchSettlementByDispatchID, settleDispatchOrReturnExisting } from "../src/engine/dispatch-settlement"
import { insertEngineArtifact } from "../src/engine/artifact"
import {
  EngineArtifactTable,
  EngineControlActivationLeaseTable,
  EngineTaskRootIngressTable,
} from "../src/engine/engine.sql"

import {
  ProcessLivenessOwnerUnavailableError,
  joinProcessLiveness,
  observeProcessLiveness,
} from "../src/engine/process-liveness"
import { requireTask } from "../src/engine/store"
import { Event } from "../src/engine/model"
import { EngineProtocol } from "../src/engine/protocol"
import { selectedWorkflowBinding } from "../src/engine/workflow-binding"
import { taskRequestSHA256 } from "../src/orchestrator/dispatch-turn-projection"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { reconcileSettledDispatchDelivery, reconcileTaskControlPlane, taskControlDriverSnapshot, TestHooks as TaskControlTestHooks } from "../src/engine/task-root-ingress-delivery"
import { findPendingTaskStopWave, latestTaskIngressFrontierInTransaction } from "../src/engine/task-stop-fence"
import { detachDispatchExecution, waitForDetachedDispatchPipelinesForTest } from "../src/orchestrator/dispatch-agent-tool"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { ProtocolStore } from "../src/protocol/store"
import { currentRuntimeOccurrenceID } from "../src/runtime/process-occurrence"
import { Session } from "../src/session"
import { executionLifecycleOrderKey } from "../src/session/status"
import { Database, eq } from "../src/storage/db"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

setDefaultTimeout(30_000)

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const PEER = currentRuntimeOccurrenceID()

/** One Task with one committed dispatch lineage owned by this fixture's exact
 * process-liveness occurrence. */
async function seedPeerOwnedDispatch(projectPath: string, claimOwner = true) {
  const config = Config.Info.parse({
    prompt_profile: { active: "base" },
  })
  const scheduler = await PromptProfileResolver.resolveSchedulerCapability({ projectDirectory: projectPath, config })
  const worker = await PromptProfileResolver.resolveWorkerCapability({
    projectDirectory: projectPath,
    config,
    packageRevision: scheduler.packageRevision,
    agentID: "base-developer",
  })
  const taskID = Identifier.ascending("task")
  const root = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title: "Cross-process dispatch",
    metadata: { configOverlay: { prompt_profile: { active: scheduler.packageRevision.id } } },
  })
  const now = Date.now()
  persistTask({
    taskID,
    rootSession: root,
    now,
    title: "Cross-process dispatch",
    request: "Prove a peer backend's live worker is never settled as abandoned",
    productPillar: "code",
    source: "test",
    priority: "normal",
    metadata: {},
    projectID: Instance.project.id,
    packageRevision: scheduler.packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: scheduler.packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  const task = requireTask(taskID)
  const child = await Session.create({
    kind: worker.identity.sessionKind,
    parentID: root.id,
    title: "Peer-owned worker",
  })
  const dispatchID = Identifier.ascending("artifact")
  const workflowBinding = selectedWorkflowBinding({
    projection: { packageRevision: scheduler.packageRevision, virtualWorkflows: scheduler.virtualWorkflows },
    workflowID: null,
  })
  const liveness = claimOwner ? joinProcessLiveness(currentRuntimeOccurrenceID()) : undefined
  let lineage: ReturnType<typeof recordTestDispatchLineage>
  try {
    lineage = recordTestDispatchLineage(
      {
        origin: createDispatchLineageOrigin({
          dispatchID,
          taskID,
          orchestratorSessionID: task.session_id!,
          orchestratorMessageID: Identifier.ascending("message"),
          toolPartID: Identifier.ascending("part"),
          toolCallID: Identifier.ascending("call"),
          targetAgentID: worker.identity.agentID,
          projectedWorkerIdentity: worker.identity,
          workScope: { kind: "task" },
          workflowBinding,
          workflowNodeID: null,
          adapterInput: {},
        }),
        childSessionID: child.id,
      },
      { joinLiveness: claimOwner },
    )
  } finally {
    liveness?.release()
  }
  const inputMessage = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: child.id,
    role: "user",
    author: "orchestrator",
    agent: worker.identity.agentID,
    model: { providerID: "test", modelID: "test-model" },
    time: { created: now + 1 },
  })
  const controlText = `Execute dispatch ${dispatchID}`
  const controlPart = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: child.id,
    messageID: inputMessage.id,
    type: "text",
    text: controlText,
  })
  const descriptor = WorkerTurnDescriptor.create({
    sessionID: child.id,
    payload: {
      identity: worker.identity,
      expertSquadID: scheduler.packageRevision.id,
      packageRevision: scheduler.packageRevision,
      model: { selection: "explicit", providerID: "test", modelID: "test-model" },
      prompt: { systemMode: "complete", systemSha256: "c".repeat(64) },
      tools: { enabled: [], stageOwned: [], stageMaterializers: {} },
      output: { format: "text", resultMode: "reply" },
      lifecycle: { taskID, workScope: { kind: "task" } },
      messageAuthority: {
        user_message_id: inputMessage.id,
        control_text_parts: [{ part_id: controlPart.id, text_sha256: taskRequestSHA256(controlText) }],
      },
      dispatchTurn: {
        kind: "initial",
        current_dispatch_id: dispatchID,
        workflow_binding: workflowBinding,
        workflow_node_id: null,
        workflow_occurrence_id: dispatchID,
        delivery_slice_revision_ids: [],
        evidence_locators: [],
        task_authority: {
          task_id: taskID,
          root_session_id: root.id,
          request_sha256: taskRequestSHA256(task.request),
          initial_control_text_parts: [],
        },
      },
    },
  })
  return { taskID, dispatchID, child, descriptor, lineage }
}

function recoveryIngressCount(taskID: string) {
  return Database.use(
    (db) =>
      db
        .select()
        .from(EngineTaskRootIngressTable)
        .where(eq(EngineTaskRootIngressTable.task_id, taskID))
        .all()
        .filter((row) => row.source === "engine_artifact").length,
  )
}

describe("cross-process dispatch abandonment", () => {
  test("settles detached delivery against the exact cancelling Task occurrence", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await seedPeerOwnedDispatch(project.path)
        const { taskID, dispatchID, child, lineage } = fixture
        const outcome = DispatchOutcome.partial({
          sessionID: child.id,
          finalMessageID: Identifier.ascending("message"),
          failedOperation: "persist_domain_artifact",
        })
        const settlement = settleDispatchOrReturnExisting({ taskID, dispatchID, outcome })
        const cancellation = Database.immediateTransaction((db) => {
          const frontier = latestTaskIngressFrontierInTransaction(db, taskID)
          return EngineProtocol.emitInTransaction(Event.TaskStopRequested, {
            taskID,
            stopped_through_epoch: frontier.epoch,
            stopped_through_sequence: frontier.sequence,
            actor: "user",
            surface: "api",
            reason: "Cancel active worker",
            summary: "Cancel active worker",
          }, { source: "task.stop", correlationID: `stop-${taskID}` })
        })
        // Exercise the real transaction-local delivery before supervising it,
        // so the red baseline exposes the precise admission error.
        expect(await reconcileSettledDispatchDelivery({ taskID, dispatchID, sessionID: child.id })).toBe("already_delivered")
        let finish!: () => void
        const execution = new Promise<void>((resolve) => { finish = resolve })
        const deliveries: string[] = []
        expect(await detachDispatchExecution({
          execute: async () => { await execution; return outcome },
          runDetached: (run) => run(),
          runDetachedRecovery: (run) => run(),
          committedLineage: Promise.resolve({ sessionID: child.id, artifactID: lineage.artifactID }),
          deliver: async () => { deliveries.push(await reconcileSettledDispatchDelivery({ taskID, dispatchID, sessionID: child.id })) },
          onDeliveryFailure: ({ error }) => { throw error },
          onPipelineOwnerCleanupFailure: ({ error }) => { throw error },
        })).toMatchObject({ kind: "accepted", session_id: child.id, dispatch_lineage_id: lineage.artifactID })
        finish()
        await waitForDetachedDispatchPipelinesForTest()
        expect(deliveries).toEqual(["already_delivered"])
        expect(findPendingTaskStopWave(taskID)).toMatchObject({ requestEventID: cancellation.id })
        expect(findDispatchSettlementByDispatchID({ taskID, dispatchID })).toEqual(settlement)
      },
    })
  })

  test("keeps a live peer's Task active and schedules its physical-owner recheck", async () => {
    const startedAt = Date.now()
    const trace = (phase: string, details: Record<string, unknown> = {}) =>
      console.log("live-peer-recheck", JSON.stringify({ phase, elapsedMs: Date.now() - startedAt, ...details }))
    trace("project:create")
    {
      await using project = await memoryProject()
      trace("project:created")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          trace("dispatch:prepare")
          const { taskID, dispatchID, lineage } = await seedPeerOwnedDispatch(project.path)
          trace("dispatch:prepared", { taskID, dispatchID })
          recordTestProcessIdentity(PEER, "live")

          using _owner = TaskControlTestHooks.replaceTerminalIngressDeliveryRuntime("runtime:this-backend")
          using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
          trace("reconcile:start")
          await reconcileTaskControlPlane(taskID)
          trace("reconcile:complete", { driver: taskControlDriverSnapshot() })

          // This process holds no pipeline for the peer's dispatch and never
          // will. Reading its own memory would declare a live worker abandoned
          // on every heartbeat — the cross-process kill loop this fences.
          expect({
            deliveryOwner: lineage.payload.delivery_owner,
            taskStatus: requireTask(taskID).activity_status,
            scheduled: taskControlDriverSnapshot().find((entry) => entry.taskID === taskID)?.wakeAt,
          }).toEqual({
            deliveryOwner: { kind: "runtime_process", process_occurrence_id: PEER },
            taskStatus: "running",
            scheduled: expect.any(Number),
          })
          trace("assertion:complete")
        },
      })
      trace("instance:returned")
    }
    trace("project:disposed")
  })

  test("settles the same dispatch once the peer's physical process has exited", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID, dispatchID } = await seedPeerOwnedDispatch(project.path)
        recordTestProcessIdentity(PEER, "dead")

        using _owner = TaskControlTestHooks.replaceTerminalIngressDeliveryRuntime("runtime:this-backend")
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        await reconcileTaskControlPlane(taskID)
        // A second scan must not mint a second outcome or a second wake: the
        // recovery artifact identity is deterministic in the dispatch.
        await reconcileTaskControlPlane(taskID)

        const settlement = findDispatchSettlementByDispatchID({ taskID, dispatchID })
        expect({
          outcome: settlement?.payload.outcome.kind,
          recoveryIngresses: recoveryIngressCount(taskID),
        }).toEqual({ outcome: "infrastructure_failure", recoveryIngresses: 1 })
      },
    })
  })

  test("recovers exact error and aborted terminal occurrences that ended before a final Message", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixtures: Array<{
          reason: "error" | "aborted"
          fixture: Awaited<ReturnType<typeof seedPeerOwnedDispatch>>
        }> = []
        for (const reason of ["error", "aborted"] as const) {
          const fixture = await seedPeerOwnedDispatch(project.path)
          fixtures.push({ reason, fixture })
        }
        recordTestProcessIdentity(PEER, "dead")
        using _owner = TaskControlTestHooks.replaceTerminalIngressDeliveryRuntime("runtime:this-backend")
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })

        for (const { reason, fixture } of fixtures) {
          const error = reason === "error" ? "provider stream failed" : "caller cancelled worker"
          await ProtocolStore.appendEvent({
            kind: "event",
            type: "agent.execution.lifecycle",
            aggregate: "task",
            aggregate_id: fixture.taskID,
            task_id: null,
            session_id: fixture.child.id,
            source: "task-control-cross-process-dispatch-test",
            order_key: executionLifecycleOrderKey(
              fixture.child.id,
              fixture.descriptor.payload.messageAuthority.user_message_id,
            ),
            payload: {
              inputMessageID: fixture.descriptor.payload.messageAuthority.user_message_id,
              status: { type: "terminal", reason, error },
            },
          })
          await Database.awaitEffectIdle(30_000)

          await reconcileTaskControlPlane(fixture.taskID)
          await reconcileTaskControlPlane(fixture.taskID)

          const settlement = findDispatchSettlementByDispatchID({
            taskID: fixture.taskID,
            dispatchID: fixture.dispatchID,
          })
          const outcome = settlement?.payload.outcome
          if (outcome?.kind !== "infrastructure_failure" || !outcome.infrastructure_error) {
            throw new Error(`Expected a durable failure for ${fixture.dispatchID}`)
          }
          const sourceID = outcome.infrastructure_error.artifact_id
          const recoveryIngresses = Database.use((db) =>
            db
              .select({ sourceID: EngineTaskRootIngressTable.source_id })
              .from(EngineTaskRootIngressTable)
              .where(eq(EngineTaskRootIngressTable.task_id, fixture.taskID))
              .all()
              .filter((row) => row.sourceID === sourceID),
          )
          expect({
            reason,
            outcome,
            settlementSessionID: settlement?.payload.session_id,
            settlementLineageID: settlement?.payload.dispatch_lineage_id,
            recoveryIngresses,
          }).toMatchObject({
            reason,
            outcome: {
              kind: "infrastructure_failure",
              operation: "recover-terminal-agent-lifecycle",
              message: error,
              session_id: fixture.child.id,
              recovery_authority: {
                occurrence_status: "occurrence_committed",
                dispatch_lineage_id: fixture.lineage.artifactID,
                dispatch_id: fixture.dispatchID,
              },
              worker_turn: {
                descriptor_id: fixture.descriptor.id,
                descriptor_hash: fixture.descriptor.hash,
                input_message_id: fixture.descriptor.payload.messageAuthority.user_message_id,
                current_dispatch_id: fixture.dispatchID,
              },
              failure_issues: [{ code: reason, path: ["agent_execution_lifecycle", "status"], message: error }],
            },
            settlementSessionID: fixture.child.id,
            settlementLineageID: fixture.lineage.artifactID,
            recoveryIngresses: [{ sourceID }],
          })
        }
      },
    })
  }, 30_000)

  test("resolves an opaque owner identity error before delivering its exact terminal result", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await seedPeerOwnedDispatch(project.path)
        const historicalOwner = recordTestProcessIdentity(PEER, "dead")
        Database.use((db) =>
          db
            .update(EngineControlActivationLeaseTable)
            .set({ owner_occurrence_id: PEER })
            .where(eq(EngineControlActivationLeaseTable.id, historicalOwner.id))
            .run(),
        )
        using _owner = TaskControlTestHooks.replaceTerminalIngressDeliveryRuntime("runtime:this-backend")
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        const inputMessageID = fixture.descriptor.payload.messageAuthority.user_message_id
        const now = Date.now()
        const exactFinal = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: fixture.child.id,
          parentID: inputMessageID,
          role: "assistant",
          author: fixture.descriptor.payload.identity.agentID,
          agent: fixture.descriptor.payload.identity.agentID,
          providerID: "test",
          modelID: "test-model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          time: { created: now, completed: now + 1 },
          finish: "stop",
        })
        await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: fixture.child.id,
          parentID: inputMessageID,
          role: "assistant",
          author: fixture.descriptor.payload.identity.agentID,
          agent: fixture.descriptor.payload.identity.agentID,
          providerID: "test",
          modelID: "test-model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 2, completed: now + 3 },
          finish: "stop",
        })
        await ProtocolStore.appendEvent({
          kind: "event",
          type: "agent.execution.lifecycle",
          aggregate: "task",
          aggregate_id: fixture.taskID,
          task_id: null,
          session_id: fixture.child.id,
          source: "task-control-cross-process-dispatch-test",
          order_key: executionLifecycleOrderKey(fixture.child.id, inputMessageID),
          payload: {
            inputMessageID,
            status: {
              type: "terminal",
              reason: "error",
              error: "post-turn settlement failed",
              final_message_id: exactFinal.id,
            },
          },
        })
        await Database.awaitEffectIdle(30_000)

        await reconcileTaskControlPlane(fixture.taskID)
        await reconcileTaskControlPlane(fixture.taskID)

        expect(() => observeProcessLiveness(PEER)).toThrow(ProcessLivenessOwnerUnavailableError)
        Database.use((db) =>
          db
            .update(EngineControlActivationLeaseTable)
            .set({ owner_occurrence_id: historicalOwner.owner_occurrence_id })
            .where(eq(EngineControlActivationLeaseTable.id, historicalOwner.id))
            .run(),
        )
        expect(observeProcessLiveness(PEER)).toBe("dead_or_reused")
        await reconcileTaskControlPlane(fixture.taskID)
        await reconcileTaskControlPlane(fixture.taskID)

        const recoveryDeadline = Date.now() + 10_000
        while (true) {
          const recovered = findDispatchSettlementByDispatchID({ taskID: fixture.taskID, dispatchID: fixture.dispatchID })
          const sourceID = recovered?.payload.outcome.kind === "infrastructure_failure"
            ? recovered.payload.outcome.infrastructure_error?.artifact_id : undefined
          const delivered = sourceID && Database.use(db => db.select().from(EngineTaskRootIngressTable)
            .where(eq(EngineTaskRootIngressTable.task_id, fixture.taskID)).all().some(row => row.source_id === sourceID))
          if (delivered) break
          if (Date.now() > recoveryDeadline) throw new Error("The recovered exact terminal result and ingress must settle")
          await Bun.sleep(25)
        }

        const settlement = findDispatchSettlementByDispatchID({
          taskID: fixture.taskID,
          dispatchID: fixture.dispatchID,
        })
        const infrastructureArtifactID =
          settlement?.payload.outcome.kind === "infrastructure_failure"
            ? settlement.payload.outcome.infrastructure_error?.artifact_id
            : undefined
        const ingressSourceIDs = Database.use((db) =>
          db
            .select({ sourceID: EngineTaskRootIngressTable.source_id })
            .from(EngineTaskRootIngressTable)
            .where(eq(EngineTaskRootIngressTable.task_id, fixture.taskID))
            .all()
            .filter((row) => row.sourceID === infrastructureArtifactID),
        )
        expect({ outcome: settlement?.payload.outcome, ingressSourceIDs }).toMatchObject({
          outcome: {
            kind: "infrastructure_failure",
            final_message_id: exactFinal.id,
            worker_turn: {
              descriptor_id: fixture.descriptor.id,
              input_message_id: inputMessageID,
              current_dispatch_id: fixture.dispatchID,
            },
          },
          ingressSourceIDs: [{ sourceID: infrastructureArtifactID }],
        })
      },
    })
  }, 30_000)

  test("wakes the Orchestrator for a dispatch that settled but never reached it", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID, dispatchID, descriptor, child } = await seedPeerOwnedDispatch(project.path)
        recordTestProcessIdentity(PEER, "dead")
        // The outcome is recorded before it is handed over, so a failure in
        // between leaves a settled dispatch that woke nothing. Abandonment
        // recovery cannot see it: by definition it looks for unsettled work.
        const settlement = settleDispatchOrReturnExisting({
          taskID,
          dispatchID,
          outcome: DispatchOutcome.partial({
            sessionID: Database.use(
              (db) =>
                db
                  .select()
                  .from(EngineArtifactTable)
                  .all()
                  .find((row) => row.kind === "dispatch_lineage")!.payload as { child_session_id: string },
            ).child_session_id,
            finalMessageID: Identifier.ascending("message"),
            failedOperation: "deliver-terminal-lifecycle",
          }),
        })
        await ProtocolStore.appendEvent({
          kind: "event",
          type: "agent.execution.lifecycle",
          aggregate: "task",
          aggregate_id: taskID,
          task_id: null,
          session_id: child.id,
          source: "task-control-cross-process-dispatch-test",
          order_key: executionLifecycleOrderKey(child.id, descriptor.payload.messageAuthority.user_message_id),
          payload: {
            inputMessageID: descriptor.payload.messageAuthority.user_message_id,
            status: { type: "terminal", reason: "completed" },
          },
        })
        using _owner = TaskControlTestHooks.replaceTerminalIngressDeliveryRuntime("runtime:this-backend")
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        await reconcileTaskControlPlane(taskID)
        await reconcileTaskControlPlane(taskID)

        // Exactly one wake: the recovery ingress is keyed to the settlement
        // artifact, so replays collapse through the ingress source index.
        expect(recoveryIngressCount(taskID)).toBe(1)
      },
    })
  })

  test("returns a typed admission error when no current process liveness owner exists", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await expect(seedPeerOwnedDispatch(project.path, false)).rejects.toMatchObject({
          name: ProcessLivenessOwnerUnavailableError.name,
          code: "PROCESS_LIVENESS_OWNER_UNAVAILABLE",
        })
      },
    })
  })

  test("returns the exact SQLite contract error for malformed lineage Tool, workflow, and owner shapes", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await seedPeerOwnedDispatch(project.path)
        const initialPayload = (dispatchID: string) => {
          const { continuation_of_dispatch_id: _continuation, coordination_action_id: _action, ...payload } =
            fixture.lineage.payload
          return {
            ...payload,
            dispatch_id: dispatchID,
            workflow_binding: {
              kind: "direct" as const,
              package_revision: fixture.lineage.payload.workflow_binding.package_revision,
            },
            workflow_node_id: null,
            workflow_occurrence_id: dispatchID,
          }
        }
        const invalidOwners = [
          { kind: "runtime_process", process_occurrence_id: "" },
          { kind: "runtime_process", process_occurrence_id: "runtime", source: {} },
          {
            kind: "predecessor_epoch",
            source: { kind: "dispatch_settlement", artifact_id: "settlement", extra: true },
          },
        ]
        for (const [index, deliveryOwner] of invalidOwners.entries()) {
          expect(() =>
            Database.immediateTransaction((db) => {
              insertEngineArtifact(db, {
                id: `art_invalid_delivery_owner_${index}`,
                taskID: fixture.taskID,
                kind: "dispatch_lineage",
                label: "dispatch-agent",
                payload: {
                  ...initialPayload(`dispatch-invalid-owner-${index}`),
                  tool_name: "dispatch_agent",
                  delivery_owner: deliveryOwner,
                },
                timeCreated: Date.now(),
              })
            }),
          ).toThrow(
            "engine_artifact: dispatch_lineage requires exact Tool occurrence, workflow lineage, adapter_input and delivery_owner objects",
          )
        }
        const validOwner = { kind: "runtime_process", process_occurrence_id: "runtime" }
        const invalidImmutablePayloadShapes = [
          { alternate_delivery_authority: true },
          {
            projected_worker_identity: {
              ...fixture.lineage.payload.projected_worker_identity,
              alternate_projection_authority: true,
            },
          },
          {
            projected_worker_identity: {
              ...fixture.lineage.payload.projected_worker_identity,
              agentID: "shared",
            },
          },
          {
            projected_worker_identity: {
              ...fixture.lineage.payload.projected_worker_identity,
              baseRole: "unknown-runtime-template",
            },
          },
          {
            projected_worker_identity: {
              ...fixture.lineage.payload.projected_worker_identity,
              sessionKind: "build",
            },
          },
          {
            projected_worker_identity: {
              ...fixture.lineage.payload.projected_worker_identity,
              dispatchAdapterID: "build",
            },
          },
          { target_agent_id: "different-agent" },
          { work_scope: { kind: "task", alternate_scope: true } },
          { delivery_slice_revision_ids: ["not-a-goal-revision"] },
          { delivery_slice_revision_ids: ["GOL_uppercase"] },
          { time_created: 0 },
        ]
        for (const [index, invalidShape] of invalidImmutablePayloadShapes.entries()) {
          expect(() =>
            Database.immediateTransaction((db) => {
              insertEngineArtifact(db, {
                id: `art_invalid_dispatch_shape_${index}`,
                taskID: fixture.taskID,
                kind: "dispatch_lineage",
                label: "dispatch-agent",
                payload: {
                  ...initialPayload(`dispatch-invalid-shape-${index}`),
                  ...invalidShape,
                  delivery_owner: validOwner,
                },
                timeCreated: Date.now(),
              })
            }),
          ).toThrow(
            "engine_artifact: dispatch_lineage requires exact Tool occurrence, workflow lineage, adapter_input and delivery_owner objects",
          )
        }
        const invalidToolOccurrences = [
          { tool_name: null },
          { tool_name: "dispatch_agent", collection_member_index: 0, collection_member_count: 1 },
          { tool_name: "dispatch_agents", collection_member_index: 0 },
          { tool_name: "dispatch_agents", collection_member_index: 2, collection_member_count: 2 },
        ]
        for (const [index, toolOccurrence] of invalidToolOccurrences.entries()) {
          expect(() =>
            Database.immediateTransaction((db) => {
              insertEngineArtifact(db, {
                id: `art_invalid_dispatch_tool_${index}`,
                taskID: fixture.taskID,
                kind: "dispatch_lineage",
                label: "dispatch-agent",
                payload: {
                  ...initialPayload(`dispatch-invalid-tool-${index}`),
                  ...toolOccurrence,
                  delivery_owner: validOwner,
                },
                timeCreated: Date.now(),
              })
            }),
          ).toThrow(
            index === 1
              ? "engine_artifact: dispatch_lineage requires exact Tool occurrence, workflow lineage, adapter_input and delivery_owner objects"
              : "engine_artifact: dispatch_lineage requires exact Task-root Tool creator occurrence",
          )
        }
        const invalidWorkflowLineages = [
          {
            workflow_binding: { kind: "direct" },
            workflow_node_id: "unexpected-node",
          },
          {
            workflow_occurrence_id: "not-the-new-dispatch",
          },
          {
            workflow_binding: {
              kind: "virtual_workflow",
              workflow_id: "workflow-incomplete",
              package_revision: fixture.lineage.payload.workflow_binding.package_revision,
            },
            workflow_node_id: "node-a",
          },
          {
            workflow_binding: {
              kind: "virtual_workflow",
              workflow_id: "workflow-missing-initial",
              package_revision: fixture.lineage.payload.workflow_binding.package_revision,
              nodes: [{ node_id: "node-a", agent_id: "wrong-agent", depends_on: [] }],
            },
            workflow_node_id: "node-a",
          },
          {
            workflow_binding: {
              kind: "virtual_workflow",
              workflow_id: "workflow-missing-initial",
              package_revision: fixture.lineage.payload.workflow_binding.package_revision,
              nodes: [{ node_id: "node-a", agent_id: fixture.lineage.payload.target_agent_id, depends_on: [] }],
            },
            workflow_node_id: "node-a",
            workflow_occurrence_id: "unknown-initial",
            continuation_of_dispatch_id: "unknown-initial",
          },
          {
            workflow_binding: {
              kind: "virtual_workflow",
              workflow_id: "workflow-missing-initial",
              package_revision: fixture.lineage.payload.workflow_binding.package_revision,
              nodes: [{ node_id: "node-a", agent_id: fixture.lineage.payload.target_agent_id, depends_on: [] }],
            },
            workflow_node_id: "node-a",
            continuation_of_dispatch_id: "unknown-initial",
            coordination_action_id: "unrelated-action",
          },
          {
            workflow_occurrence_id: fixture.lineage.payload.workflow_occurrence_id,
            continuation_of_dispatch_id: fixture.lineage.dispatchID,
            child_session_id: "session-wrong-continuation",
          },
        ]
        for (const [index, workflowLineage] of invalidWorkflowLineages.entries()) {
          expect(() =>
            Database.immediateTransaction((db) => {
              insertEngineArtifact(db, {
                id: `art_invalid_dispatch_workflow_${index}`,
                taskID: fixture.taskID,
                kind: "dispatch_lineage",
                label: "dispatch-agent",
                payload: {
                  ...initialPayload(`dispatch-invalid-workflow-${index}`),
                  tool_part_id: `part-invalid-workflow-${index}`,
                  tool_call_id: `call-invalid-workflow-${index}`,
                  ...workflowLineage,
                  delivery_owner: validOwner,
                },
                timeCreated: Date.now(),
              })
            }),
          ).toThrow("engine_artifact: dispatch_lineage")
        }
      },
    })
  })
})
