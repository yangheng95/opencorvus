import { afterAll, describe, expect, test } from "bun:test"
import { DispatchOutcome } from "../src/agent/dispatch-outcome"
import { Config } from "../src/config/config"
import { createDispatchLineageOrigin, resolveDispatchOccurrenceAuthority } from "../src/engine/dispatch-lineage"
import { resolveConcurrentWriteWorktreeUsage } from "../src/orchestrator/dispatch-agent-tool"
import { Database } from "../src/storage/db"
import { EngineProtocol } from "../src/engine/protocol"
import { Event } from "../src/engine/model"
import { latestTaskIngressFrontierInTransaction } from "../src/engine/task-stop-fence"
import { acceptTaskRootIngressInTransaction } from "../src/engine/task-root-fact-store"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { describeTask } from "../src/engine/describe"
import { recordDispatchSettlement } from "../src/engine/dispatch-settlement"
import { requireTask } from "../src/engine/store"
import { selectedWorkflowBinding } from "../src/engine/workflow-binding"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { PromptProfileResolver } from "../src/expert-squad/prompt-profile-resolver"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(async () => {
  await resetMemoryDatabase()
})

describe("dispatch occurrence recovery authority", () => {
  test("derives initial or exact continuation authority from immutable dispatch lineage", async () => {
    await using project = await memoryProject()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = Config.Info.parse({
          prompt_profile: { active: "base" },
        })
        const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: project.path,
          config,
        })
        const worker = await PromptProfileResolver.resolveWorkerCapability({
          projectDirectory: project.path,
          config,
          packageRevision: scheduler.packageRevision,
          agentID: "base-developer",
        })
        const taskID = Identifier.ascending("task")
        const request = "Prove the immutable authority boundary for dispatch recovery"
        const root = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "Dispatch occurrence recovery authority",
          metadata: { configOverlay: { prompt_profile: { active: scheduler.packageRevision.id } } },
        })
        const now = Date.now()
        persistTask({
          taskID,
          rootSession: root,
          now,
          title: "Dispatch occurrence recovery authority",
          request,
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

        const dispatchID = Identifier.ascending("artifact")
        const beforeCommit = resolveDispatchOccurrenceAuthority({ taskID, dispatchID })
        expect(
          DispatchOutcome.infrastructureFailure({
            operation: "project_runtime_projection",
            message: "The physical Session was created before dispatch authority committed",
            recoveryAuthority: beforeCommit,
          }),
        ).toMatchObject({
          kind: "infrastructure_failure",
          recovery_authority: { occurrence_status: "occurrence_not_committed" },
        })

        const task = requireTask(taskID)
        const record = (dispatchID: string) => recordTestDispatchLineage({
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
            workflowBinding: selectedWorkflowBinding({
              projection: {
                packageRevision: scheduler.packageRevision,
                virtualWorkflows: scheduler.virtualWorkflows,
              },
              workflowID: null,
            }),
            workflowNodeID: null,
            adapterInput: {},
          }),
          childSessionID: Identifier.ascending("session"),
        })
        const lineage = record(dispatchID)
        const placement = (id: string) => resolveConcurrentWriteWorktreeUsage({
          taskID, dispatchID: id, adapterID: worker.identity.dispatchAdapterID, requestedUseWorktree: false, isGitVcs: true,
        })
        const peerID = Identifier.ascending("artifact")
        const concurrent = { useWorktree: true, upgradedReason: "active_task_write_dispatch" as const }
        expect(placement(dispatchID)).toEqual({ useWorktree: false })
        expect(placement(peerID)).toEqual(concurrent)
        const afterCommit = resolveDispatchOccurrenceAuthority({ taskID, dispatchID })
        expect(
          DispatchOutcome.infrastructureFailure({
            operation: "persist_worker_result",
            message: "The committed worker occurrence requires another Turn",
            recoveryAuthority: afterCommit,
          }),
        ).toMatchObject({
          kind: "infrastructure_failure",
          recovery_authority: {
            occurrence_status: "occurrence_committed",
            dispatch_lineage_id: lineage.artifactID,
            dispatch_id: dispatchID,
          },
        })

        const partialOutcome = DispatchOutcome.partial({
          sessionID: lineage.payload.child_session_id,
          finalMessageID: Identifier.ascending("message"),
          failedOperation: "persist_domain_artifact",
        })
        const settlement = recordDispatchSettlement({ taskID, dispatchID, outcome: partialOutcome })
        expect(recordDispatchSettlement({ taskID, dispatchID, outcome: partialOutcome })).toEqual(settlement)

        const snapshot = await describeTask(taskID)
        expect(snapshot.dispatch_execution).toMatchObject({
          dispatches: [
            {
              artifact_id: lineage.artifactID,
              dispatch_id: dispatchID,
              terminal_success: false,
              settlement: {
                artifact_id: settlement.artifactID,
                outcome_kind: "partial",
                final_message_id: "final_message_id" in partialOutcome ? partialOutcome.final_message_id : undefined,
              },
            },
          ],
        })
        expect(placement(peerID)).toEqual({ useWorktree: false })
        record(peerID)
        const nextID = Identifier.ascending("artifact")
        expect(placement(nextID)).toEqual(concurrent)
        Database.immediateTransaction(db => {
          const { epoch, sequence } = latestTaskIngressFrontierInTransaction(db, taskID)
          const boundary = {
            taskID, stopped_through_epoch: epoch, stopped_through_sequence: sequence, reason: "Operator stop",
          }
          const source = { source: "task.cancel", correlationID: peerID, emittedAt: Date.now() }
          const request = EngineProtocol.emitInTransaction(Event.TaskStopRequested, {
            ...boundary, actor: "user", surface: "api", summary: "Stop the active worker",
          }, source)
          EngineProtocol.emitInTransaction(Event.TaskStopSettled, { ...boundary, summary: "Stopped" },
            { ...source, causationID: request.id })
        })
        await Database.awaitEffectIdle(30_000)
        Database.close()
        Database.Client()
        expect(placement(nextID)).toEqual({ useWorktree: false })
        Database.immediateTransaction(db => acceptTaskRootIngressInTransaction(db, {
          taskID, executionEpoch: 1, source: "inline", sourceID: "after-stop",
          inlinePayload: { note: "Continue after the completed stop" },
          semanticTurnLimit: 1, activationLimit: 1, now: Date.now(),
        }))
        record(Identifier.ascending("artifact"))
        expect(placement(nextID)).toEqual(concurrent)
      },
    })
  }, 20_000)
})
