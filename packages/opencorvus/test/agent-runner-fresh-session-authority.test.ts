import { afterEach, expect, spyOn, test } from "bun:test"
import { recordEngineArtifact } from "@/engine/artifact"
import { currentTaskObservationAnchor } from "@/engine/task-observation"
import { currentTaskAcceptanceRepairInTransaction } from "@/mission/acceptance-ledger"
import { exactEngineArtifactLocator } from "@/artifact-catalog"
import { DispatchTurnSchema } from "@/orchestrator/dispatch-turn-projection"
import { DelegatedWorkerAgent } from "@/delegated-worker/agent"
import { isAgentCoordinationHandoffResult, WorkerTurnSettlementError } from "@/agent/runner"
import {
  commitDispatchLineageSession,
  createDispatchLineageOrigin,
  listDispatchLineage,
} from "@/engine/dispatch-lineage"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import {
  reconcileTerminalAgentLifecycleDelivery,
  TestHooks as IngressTestHooks,
  waitForIngressDeliveryHooksForTest,
} from "@/engine/task-root-ingress-delivery"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { assertTaskWorkflowPackageInTransaction } from "@/engine/workflow-binding-facts"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { withPreparedProcessorStep } from "./fixture/prepared-stream"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionRuntimeContractBusyError, SessionRuntimeContractStore } from "@/session/runtime-contract"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { materializeUserMessage, preparedUserMessageFromPreflight } from "@/session/prompt/parts"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { prepareProjectedPermissionRuntime } from "@/agent/projected-permission-runtime"
import { taskRequestSHA256 } from "@/orchestrator/dispatch-turn-projection"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { Database, and, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { findArtifact, requireTask } from "@/engine/store"
import { persistNaturalTaskReply } from "./fixture/task-root-reply"

const model = { providerID: "test", modelID: "fresh-runner-authority" }

function providerModel(): ProviderType.Model {
  return {
    id: model.modelID,
    providerID: model.providerID,
    name: "Fresh Runner Authority Test",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    api: { id: model.modelID, url: "https://fresh-runner.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-08-09",
  } as ProviderType.Model
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test.each(["regular", "repair", "replacement"])(
  "fresh worker commits its input and settles the accepted dispatch (%s)",
  async (mode) => {
  const withRepair = mode === "repair"
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      using _ingressRunner = IngressTestHooks.replaceTaskIngressRunner({
        runner: async ({ taskID, wakeID, predecessorID, activationID }) => {
          if (!wakeID || !predecessorID || !activationID) throw new Error("Lifecycle delivery requires its exact Task ingress identity")
          const task = requireTask(taskID)
          if (!task.session_id) throw new Error(`Task ${taskID} has no root Session`)
          const orchestrator = await Session.create({
            kind: "orchestrator",
            parentID: task.session_id,
            title: "Fresh worker lifecycle receiver",
          })
          return persistNaturalTaskReply({
            projectPath: project.path, orchestratorSessionID: orchestrator.id, taskID, wakeID, predecessorID, activationID,
          })
        },
      })
      const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), {
        prompt_profile: { active: "base" },
      })
      const packageRevision = await PromptProfileResolver.resolveActivePackageRevision({
        projectDirectory: Instance.project.worktree,
        config,
      })
      const projection = await PromptProfileResolver.resolveWorkerTurnProjection({
        projectDirectory: Instance.project.worktree,
        config,
        agentID: "base-planner",
        packageRevision,
      })
      const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
        projectDirectory: Instance.project.worktree,
        config,
        packageRevision,
      })
      const skillProjection = await PromptProfileResolver.resolveSkillProjection({
        projectDirectory: Instance.project.worktree,
        config,
        packageRevision,
      })
      const workflowBinding = selectedWorkflowBinding({
        projection: {
          packageRevision,
          virtualWorkflows: scheduler.virtualWorkflows,
        },
        workflowID: "planner-parallel-delivery",
      })
      const taskID = Identifier.ascending("task")
      const taskRequest = "Publish the bounded research charter"
      const root = Session.prepareRootNext({
        kind: "root",
        directory: Instance.directory,
        title: "Fresh worker authority",
        metadata: { configOverlay: { prompt_profile: { active: packageRevision.id } } },
      })
      const now = Date.now()
      persistTask({
        taskID,
        rootSession: root,
        now,
        title: "Fresh worker authority",
        request: taskRequest,
        productPillar: "work",
        source: "test",
        priority: "normal",
        metadata: {},
        projectID: Instance.project.id,
        packageRevision,
        executionCapsuleBinding: await prepareTaskProcessBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: Instance.directory,
          packageRevisionSHA256: packageRevision.packageDigest,
          timeCreated: now,
        }),
      })

      const dispatchID = Identifier.ascending("artifact")
      const freshSessionID = Identifier.deterministic("session", `fresh-runner-authority\0${dispatchID}`)
      const baseTurn = {
        kind: "initial" as const,
        current_dispatch_id: dispatchID,
        workflow_binding: workflowBinding,
        workflow_node_id: "base-planner",
        workflow_occurrence_id: dispatchID,
        delivery_slice_revision_ids: [],
        evidence_locators: [],
        task_authority: {
          task_id: taskID,
          root_session_id: root.id,
          request_sha256: taskRequestSHA256(taskRequest),
          initial_control_text_parts: [],
        },
      }
      let turn = DispatchTurnSchema.parse(baseTurn)
      if (withRepair) {
          const evidenceID = recordEngineArtifact({
            taskID,
            kind: "expert_output",
            label: "reviewed source",
            payload: { result: "requires verification" },
            timeCreated: now,
          })
        const criterion = {
            criterion_id: "verify-charter",
            state: "open",
            disposition: "unresolved",
            finding: "Verify the charter.",
            responsibility: {
              kind: "workflow_node",
              workflow_id: "planner-parallel-delivery",
              workflow_node_id: "base-planner",
            },
          observation_evidence_locators: [exactEngineArtifactLocator({ taskID, artifactID: evidenceID })],
            repair_evidence_locators: [],
            resolution_evidence_locators: [],
            invalidating_evidence_locators: [],
            irreducible_blocker_evidence_locators: [],
            repair_action: {
              operation: "verify",
              target: "charter",
              expected_evidence_kind: "verified-charter",
              parameters: {},
              identity_sha256: "a".repeat(64),
            },
          }
          const gap = {
            gap_id: "gap-first-worker",
            reviewed_task_observation: currentTaskObservationAnchor(taskID),
            criteria: [criterion],
        }
          const ledgerID = recordEngineArtifact({
            taskID,
            kind: "task_acceptance_ledger",
            label: "current acceptance obligation",
            payload: {
              protocol: "task-acceptance-ledger-v3",
              revision: 1,
              task_id: taskID,
              base_settlement_event_id: null,
              previous_revision_artifact_id: null,
              gap,
              time_recorded: now,
            },
            timeCreated: now,
          })
          expect(Database.use((db) => currentTaskAcceptanceRepairInTransaction(db, taskID))).toMatchObject({
            artifactID: ledgerID,
            ledgerRevision: 1,
            revision: { gap },
          })
          turn = DispatchTurnSchema.parse({
            ...baseTurn,
            evidence_locators: criterion.observation_evidence_locators,
            acceptance_repair: {
              gap_id: gap.gap_id,
              ledger_revision_artifact_id: ledgerID,
              ledger_revision: 1,
              criteria: [criterion],
              checkpoint_required: false,
            },
          })
      }
      const origin = createDispatchLineageOrigin({
        dispatchID,
        taskID,
        orchestratorSessionID: root.id,
        orchestratorMessageID: Identifier.ascending("message"),
        toolPartID: Identifier.ascending("part"),
        toolCallID: "call_fresh_runner_authority",
        targetAgentID: projection.workerCapability.identity.agentID,
        projectedWorkerIdentity: projection.workerCapability.identity,
        workScope: { kind: "task" },
        workflowBinding,
        workflowNodeID: "base-planner",
        workflowOccurrenceID: dispatchID,
        adapterInput: { instruction: taskRequest },
      })
      const lineage = recordTestDispatchLineage({ origin, childSessionID: freshSessionID })

      const observations: string[] = []
      let processorStarts = 0
      let canonicalFinalMessageID: string | undefined
      let committedSessionID: string | undefined
      let lineageArtifactID: string | undefined
      const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(providerModel())
      const runtimeDisposeSpy = spyOn(SessionRuntimeContractStore, "dispose")
      const processorSpy = spyOn(SessionProcessor as {
        create(input: Parameters<typeof SessionProcessor.create>[0]): Pick<SessionProcessor.Info, "message" | "process" | "partFromToolCall">
      }, "create").mockImplementation((input) => {
        observations.push(`processor-started:${input.sessionID}`)
        processorStarts++
        const assistant = input.assistantMessage
        return {
          message: assistant,
          partFromToolCall() {
            return undefined
          },
          process: withPreparedProcessorStep(async () => {
            if (withRepair) {
              const source = await MessageStore.get({ sessionID: assistant.sessionID, messageID: assistant.parentID })
                const text = source.parts
                  .filter((part) => part.type === "text")
                  .map((part) => part.text)
                  .join("\n")
              expect(text).toContain(taskRequest)
              expect(text).toContain("gap-first-worker")
            }
            const firstStep = processorStarts === 1
            if (!firstStep) canonicalFinalMessageID = assistant.id
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: assistant.sessionID,
              messageID: assistant.id,
              type: "text",
              text: firstStep ? "intermediate tool evidence" : "canonical charter complete",
            })
            assistant.finish = firstStep ? "tool-calls" : "stop"
            assistant.time.completed = Date.now()
            await Session.updateMessage(assistant)
            return firstStep ? "continue" : "stop"
          }),
        }
      })

      const appendSuccessor = async (descriptor: WorkerTurnDescriptor.Info) => {
        const newInput = async (text: string) => {
          const info = await Session.updateMessage({
            id: Identifier.ascending("message"), sessionID: freshSessionID, role: "user", author: "orchestrator",
            agent: descriptor.payload.identity.agentID, model, time: { created: Date.now() },
          })
          if (info.role !== "user") throw new Error("Expected worker input")
          const part = await Session.updatePart({
            id: Identifier.ascending("part"), sessionID: freshSessionID, messageID: info.id, type: "text", text,
          })
          return { info, control: { part_id: part.id, text_sha256: taskRequestSHA256(text) } }
        }
        const supplement = await newInput("Preserve the original scope")
        const later = await newInput("Review the next scope")
        const nextDispatch = Identifier.ascending("artifact")
        const successor = recordTestDispatchLineage({
          origin: createDispatchLineageOrigin({
            ...origin, dispatchID: nextDispatch, continuationOfDispatchID: dispatchID,
            orchestratorMessageID: Identifier.ascending("message"),
            toolPartID: Identifier.ascending("part"), toolCallID: Identifier.ascending("tool"),
            adapterInput: { instruction: "Review the next scope" },
          }),
          childSessionID: freshSessionID,
        })
        const next = WorkerTurnDescriptor.create({
          sessionID: freshSessionID,
          payload: {
            ...descriptor.payload,
            dispatchTurn: DispatchTurnSchema.parse({
              ...baseTurn, kind: "continuation", current_dispatch_id: nextDispatch,
              source_dispatch_id: dispatchID, child_session_id: freshSessionID,
            }),
            messageAuthority: { user_message_id: later.info.id, control_text_parts: [later.control] },
          },
        })
        commitDispatchLineageSession(successor)
        await Session.updateMessage({ ...later.info, extra: { workerTurnDescriptor: { id: next.id, hash: next.hash } } })
        return { supplement, later, next }
      }
      let replacement: Disposable | undefined
      try {
        const run = DelegatedWorkerAgent.run({
          agentID: projection.workerCapability.identity.agentID,
          packageRevision,
          instruction: taskRequest,
          newSessionID: freshSessionID,
          taskID,
          workScope: { kind: "task" },
          parentSessionID: root.id,
          dispatchTurn: turn,
          model,
          onDispatchAuthorityCommit(sessionID, descriptor) {
            expect(WorkerTurnDescriptor.get({ id: descriptor.id, sessionID })).toEqual(descriptor)
            commitDispatchLineageSession(lineage)
            lineageArtifactID = lineage.artifactID
            observations.push(`lineage-committed:${sessionID}`)
          },
          async onSessionCreated(sessionID) {
            committedSessionID = sessionID
            observations.push(`session-created:${sessionID}`)
            expect(observations).toEqual([`lineage-committed:${sessionID}`, `session-created:${sessionID}`])
            const session = await Session.get(sessionID)
            const messages = await Session.messages({ sessionID })
            const descriptor = WorkerTurnDescriptor.latestForSession(sessionID)
            expect(SessionRuntimeContractStore.get(sessionID)).toMatchObject({
              identity: {
                identityKind: "projected-worker",
                sessionID,
                workerTurnDescriptorID: descriptor?.id,
                workerTurnDescriptorHash: descriptor?.hash,
              },
            })
            const mismatchPrompt = {
              sessionID,
              messageID: Identifier.ascending("message"),
              author: "orchestrator" as const,
              agent: projection.workerCapability.identity.agentID,
              model,
              parts: [{ type: "text" as const, text: "mismatched host authority" }],
            }
            const mismatchIdentity = await resolveSessionMessageIdentity({
              session,
              requestedAgentID: projection.workerCapability.identity.agentID,
              config,
            })
            const mismatchPrepared = preparedUserMessageFromPreflight({
              prompt: mismatchPrompt,
              config,
              session,
              identity: mismatchIdentity,
              modelPreflight: { model },
            })
            await expect(
              materializeUserMessage(mismatchPrompt, {
                prepared: mismatchPrepared,
                executionAuthorityResolution: {
                  expected: { kind: "conversation" },
                },
              }),
            ).rejects.toThrow(`User message execution authority does not match runtime Task ${taskID}`)
            expect({ session, messages, descriptor }).toMatchObject({
              session: {
                id: sessionID, parentID: root.id, kind: "delegated-worker",
                title: `base-planner (delegated-worker): ${taskRequest}`,
              },
              messages: [
                {
                  info: { id: descriptor?.payload.messageAuthority.user_message_id, role: "user" },
                    parts: expect.arrayContaining([
                      expect.objectContaining({
                        type: "text",
                        text: expect.stringContaining("Publish the bounded research charter"),
                      }),
                      expect.objectContaining({ type: "text", text: expect.stringContaining("# Dispatch evidence") }),
                      ...(withRepair
                        ? [expect.objectContaining({ type: "text", text: expect.stringContaining("gap-first-worker") })]
                        : []),
                    ]),
                },
              ],
              descriptor: {
                payload: {
                  dispatchTurn: {
                    kind: "initial",
                    current_dispatch_id: dispatchID,
                    workflow_occurrence_id: dispatchID,
                  },
                },
              },
            })
            expect(listDispatchLineage(taskID)).toMatchObject([
              { dispatchID, payload: { child_session_id: sessionID, workflow_occurrence_id: dispatchID } },
            ])
          },
          async onRuntimeReady(sessionID) {
            if (mode !== "replacement") return
            const first = WorkerTurnDescriptor.findForDispatch({ sessionID, dispatchID })!
            const { next } = await appendSuccessor(first)
            expect(WorkerTurnDescriptor.latestForSession(sessionID)?.id).toBe(next.id)
            replacement = SessionPromptState.claimPromptSettlementReservation(sessionID, Instance.directory)
            throw new Error("First runtime failed while its replacement held settlement")
          },
        })

        if (mode === "replacement") {
          const error = await run.catch((cause: unknown) => cause)
          if (!(error instanceof WorkerTurnSettlementError)) throw error
          const first = WorkerTurnDescriptor.findForDispatch({ sessionID: freshSessionID, dispatchID })!
          const inputMessageID = first.payload.messageAuthority.user_message_id
          expect({
            sessionID: error.sessionID, operation: error.operation, evidence: error.evidence,
            artifact: findArtifact({ taskID, artifactID: error.infrastructureArtifactID! })?.payload,
          }).toMatchObject({
            sessionID: freshSessionID, operation: "settle-prompt-owner",
            evidence: { descriptorID: first.id, descriptorHash: first.hash, inputMessageID, currentDispatchID: dispatchID },
            artifact: {
              component: "worker-runtime", operation: error.operation, sessionID: freshSessionID,
              context: {
                outcome: "failed", worker_turn_descriptor_id: first.id, worker_turn_descriptor_hash: first.hash,
                input_message_id: inputMessageID, current_dispatch_id: dispatchID,
              },
            },
          })
          return
        }
        const result = await run
        if (isAgentCoordinationHandoffResult(result)) throw new Error("Expected the worker's completed final message")
        expect(result).toEqual({ sessionID: committedSessionID!, finalMessageID: canonicalFinalMessageID! })
        expect(processorStarts).toBe(2)
        expect(observations).toEqual([
          `lineage-committed:${freshSessionID}`, `session-created:${freshSessionID}`,
          `processor-started:${freshSessionID}`, `processor-started:${freshSessionID}`,
        ])
        expect(await MessageStore.get({ sessionID: committedSessionID!, messageID: result.finalMessageID })).toMatchObject({
          info: { id: canonicalFinalMessageID, parentID: expect.any(String), finish: "stop" },
          parts: [{ type: "text", text: "canonical charter complete" }],
        })
        expect(runtimeDisposeSpy).toHaveBeenCalledTimes(1)
        expect(SessionPromptState.TestHooks.promptResourceSnapshot(committedSessionID!)).toEqual({
          promptOwners: 0,
          messageOwnerRegistries: 0,
          startReservations: 0,
          cancellationReceipts: 0,
        })
        const descriptor = WorkerTurnDescriptor.findForDispatch({
          sessionID: committedSessionID!,
          dispatchID,
        })
        const lifecycle = ProtocolStore.latestSessionOccurrenceEvent(
          committedSessionID!,
          "agent.execution.lifecycle",
          descriptor!.payload.messageAuthority.user_message_id,
        )
        expect(lifecycle).toMatchObject({
          sessionID: committedSessionID,
          payload: {
            status: {
              type: "terminal",
              reason: "completed",
              final_message_id: canonicalFinalMessageID,
            },
          },
        })
        expect(
          await reconcileTerminalAgentLifecycleDelivery({ taskID, sessionID: committedSessionID!, dispatchID }),
        ).toBe("delivered")
        expect(
          await reconcileTerminalAgentLifecycleDelivery({ taskID, sessionID: committedSessionID!, dispatchID }),
        ).toBe("already_delivered")

        if (!descriptor) throw new Error("Missing committed worker descriptor")
        const session = await Session.get(freshSessionID)
        const assistant = MessageStore.info({ sessionID: session.id, messageID: result.finalMessageID })
        if (assistant.role !== "assistant") throw new Error("Expected worker reply")
        const { supplement, later, next } = await appendSuccessor(descriptor)
        const request = { id: Identifier.ascending("permission"), toolName: "read" }
        const recover = async (reply: typeof assistant) => {
          const runtime = await prepareProjectedPermissionRuntime({ session, request, assistant: reply })
          await using owned = await runtime.reconstruct?.(config)
          return (owned?.contract ?? runtime.contract)?.identity
        }
        const oldID = descriptor.payload.messageAuthority.user_message_id
        expect(WorkerTurnDescriptor.latestForSession(session.id)?.id).toBe(next.id)
        const successorReply = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID: session.id, parentID: later.info.id,
          role: "assistant", author: assistant.author, agent: assistant.agent, time: { created: Date.now() },
          providerID: assistant.providerID, modelID: assistant.modelID, path: assistant.path,
          tokens: assistant.tokens, cost: 0,
        })
        if (successorReply.role !== "assistant") throw new Error("Expected a continuation reply")
        {
          const runtime = await prepareProjectedPermissionRuntime({ session, assistant: successorReply, request })
          await using active = await runtime.reconstruct?.(config)
          expect(active?.contract.identity).toMatchObject({ workerTurnDescriptorID: next.id })
          await expect(recover(assistant)).rejects.toBeInstanceOf(SessionRuntimeContractBusyError)
          expect(await recover(successorReply)).toBe(active!.contract.identity)
          expect(SessionRuntimeContractStore.get(session.id)).toBe(active!.contract)
        }
        expect(await recover(assistant)).toMatchObject({
          workerTurnDescriptorID: descriptor.id, workerTurnDescriptorHash: descriptor.hash,
        })
        expect(await recover({ ...assistant, parentID: supplement.info.id, acceptedInputMessageIDs: [oldID, supplement.info.id] }))
          .toMatchObject({ workerTurnDescriptorID: descriptor.id })
        await expect(recover({ ...assistant, parentID: later.info.id, acceptedInputMessageIDs: [oldID, later.info.id] }))
          .rejects.toThrow("worker_descriptor_ambiguous")
        await expect(recover({ ...assistant, parentID: supplement.info.id, acceptedInputMessageIDs: [supplement.info.id] }))
          .rejects.toThrow("worker_descriptor_reference_missing")
      } finally {
        replacement?.[Symbol.dispose]()
        if (replacement) await SessionRuntimeContractStore.dispose(freshSessionID)
        runtimeDisposeSpy.mockRestore()
        processorSpy.mockRestore()
        providerSpy.mockRestore()
      }
    },
  })
  // The accepted lifecycle delivery owns an independent project lease. Join
  // it only after the setup/contract assertion lease has been released.
  await waitForIngressDeliveryHooksForTest()
  },
  60_000,
)
