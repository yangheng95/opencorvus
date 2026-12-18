import { sourcePackageVersion } from "./capability-grant-fixture"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { WorkerTurnDescriptor } from "../../src/agent/worker-turn-descriptor"
import { Config } from "../../src/config/config"
import { EffectiveConfig } from "../../src/config/effective"
import { describeTask, renderTaskDescription } from "../../src/engine/describe"
import {
  detectOwnedPathOverlaps,
  PersistedDispatchAgentsInputSchema,
  renderTeamCharterPrompt,
} from "../../src/engine/dispatch-collection-contract"
import {
  dispatchCollectionWakeDecisionInTransaction,
  dispatchRecoveryCandidatesInTransaction,
} from "../../src/engine/dispatch-delivery-disposition"
import { createDispatchLineageOrigin, listDispatchLineage } from "../../src/engine/dispatch-lineage"
import { selectedWorkflowBinding } from "../../src/engine/workflow-binding"
import { recordDispatchSettlement } from "../../src/engine/dispatch-settlement"
import { listTaskConversationAgentSessions } from "../../src/orchestrator/task-event"
import { compileBoard } from "../../src/workbench/board"
import { recordTestDispatchLineage } from "../fixture/dispatch-lineage"
import { persistEstablishedTask } from "../fixture/engine-task"
import { EngineTaskRootIngressTable } from "../../src/engine/engine.sql"
import { acquireTaskRootIngressLease } from "../../src/engine/task-root-fact-store"
import { requireTask } from "../../src/engine/store"
import {
  TestHooks as IngressTestHooks,
  waitForIngressDeliveryHooksForTest,
} from "../../src/engine/task-root-ingress-delivery"
import { prepareTaskProcessBinding } from "../../src/engine/task-execution-capsule-binding"
import { ExpertSquadPackageManager } from "../../src/expert-squad/manager"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { ExpertSquadRegistry } from "../../src/expert-squad/registry"
import { Identifier } from "../../src/id/id"
import { persistNaturalTaskReply } from "../fixture/task-root-reply"
import { currentOrchestratorControlMessage } from "../../src/orchestrator/agent"
import {
  createDispatchAgentTool,
  waitForDetachedDispatchPipelinesForTest,
} from "../../src/orchestrator/dispatch-agent-tool"
import { createDispatchAgentsTool } from "../../src/orchestrator/dispatch-agents-tool"
import { taskRequestSHA256 } from "../../src/orchestrator/dispatch-turn-projection"
import { createDelegatedWorkerTool } from "../../src/orchestrator/delegated-worker-tool"
import { createReadAgentMessageTool } from "../../src/tool/read-agent-message"
import { Instance } from "../../src/project/instance"
import { currentRuntimeOccurrenceID } from "../../src/runtime/process-occurrence"
import { Provider } from "../../src/provider/provider"
import type { Provider as ProviderType } from "../../src/provider/provider"
import { ProtocolStore } from "../../src/protocol/store"
import { Session } from "../../src/session"
import { MessageStore } from "../../src/session/message-store"
import { SessionProcessor } from "../../src/session/processor"
import { withPreparedProcessorStep } from "../fixture/prepared-stream"
import { SessionStatus } from "../../src/session/status"
import { Database, eq } from "../../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { allCapabilityGrants } from "./capability-grant-fixture"

const packageRoot = path.resolve(import.meta.dir, "../../../../expert-squads/builtin/dynamic")
const skillRef = "dynamic/shared/method"
const model = { providerID: "test", modelID: "dynamic-parallel-dispatch" }

function providerModel(): ProviderType.Model {
  return {
    id: model.modelID,
    providerID: model.providerID,
    name: "Dynamic Parallel Dispatch Test",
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
    api: { id: model.modelID, url: "https://dynamic-dispatch.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-08-29",
  } as ProviderType.Model
}

async function requireWithin<T>(promise: Promise<T>, label: string): Promise<T> {
  return await Promise.race([
    promise,
    Bun.sleep(10_000).then(() => {
      throw new Error(`Timed out waiting for ${label}`)
    }),
  ])
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Dynamic Expert Squad package", () => {
  test("resolves the embedded default with full scheduler control plane and three orthogonal capability envelopes", async () => {
    const source = await ExpertSquadRegistry.loadSourcePackage(packageRoot)
    expect(source.manifest).toMatchObject({
      namespace: "builtin",
      id: "dynamic",
      version: sourcePackageVersion(packageRoot),
      product_pillars: ["code", "work"],
      capability_projection: {
        agents: {
          "dynamic-generalist": { base_role: "delegated-worker" },
          "dynamic-builder": { base_role: "build" },
          "dynamic-verifier": { base_role: "delegated-worker" },
        },
      },
    })
    expect([...source.packageSkills.keys()]).toEqual([skillRef])
    expect(allCapabilityGrants(source.manifest).map((grant) => grant.packageSkillRefs)).toEqual([
      [skillRef],
      [skillRef],
      [skillRef],
      [skillRef],
    ])

    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), {})
        const revision = await PromptProfileResolver.resolveActivePackageRevision({
          projectDirectory: project.path,
          config,
        })
        const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: project.path,
          config,
          packageRevision: revision,
        })
        const generalist = await PromptProfileResolver.resolveWorkerCapability({
          projectDirectory: project.path,
          config,
          packageRevision: revision,
          agentID: "dynamic-generalist",
        })
        const builder = await PromptProfileResolver.resolveWorkerCapability({
          projectDirectory: project.path,
          config,
          packageRevision: revision,
          agentID: "dynamic-builder",
        })
        const verifier = await PromptProfileResolver.resolveWorkerCapability({
          projectDirectory: project.path,
          config,
          packageRevision: revision,
          agentID: "dynamic-verifier",
        })

        expect(scheduler.productionSkills.map((entry) => entry.ref)).toEqual([skillRef])
        expect(scheduler.builtInToolIDs).toEqual(
          expect.arrayContaining([
            "artifact_read",
            "artifact_search",
            "artifact_select",
            "artifact_snapshot",
            "capability_search",
            "cancel_subagent",
            "dispatch_agents",
            "evolve_expert_squad_from_feedback",
            "glob",
            "list",
            "manage_task",
            "memory",
            "publish_interactive_artifact",
            "read",
            "read_agent_message",
            "read_context",
            "read_task_message",
            "respond_agent_coordination",
            "scheduler_message",
            "search_code",
            "skill",
            "team_collab",
            "todo",
            "wait",
          ]),
        )
        expect(scheduler.promptOverlay).toContain("dynamic-verifier")
        expect(scheduler.promptOverlay).toContain("team_collab")
        expect({
          generalist: {
            identity: generalist.identity,
            skillRefs: generalist.productionSkills.map((entry) => entry.ref),
          },
          builder: {
            identity: builder.identity,
            skillRefs: builder.productionSkills.map((entry) => entry.ref),
          },
          verifier: {
            identity: verifier.identity,
            skillRefs: verifier.productionSkills.map((entry) => entry.ref),
          },
        }).toMatchObject({
          generalist: {
            identity: { agentID: "dynamic-generalist", baseRole: "delegated-worker" },
            skillRefs: [skillRef],
          },
          builder: {
            identity: { agentID: "dynamic-builder", baseRole: "build" },
            skillRefs: [skillRef],
          },
          verifier: {
            identity: { agentID: "dynamic-verifier", baseRole: "delegated-worker" },
            skillRefs: [skillRef],
          },
        })
        expect([...generalist.builtInToolIDs].sort()).toEqual(
          [
            "artifact_search",
            "artifact_read",
            "artifact_select",
            "artifact_snapshot",
            "artifact_publish",
            "publish_interactive_artifact",
            "capability_search",
            "code_intel",
            "external_code_search",
            "glob",
            "list",
            "memory",
            "read",
            "read_agent_message",
            "request_orchestrator_decision",
            "search_code",
            "send_mailbox_message",
            "skill",
            "team_collab",
            "todo",
            "vision_inspect",
            "webfetch",
            "websearch",
          ].sort(),
        )
        expect(builder.builtInToolIDs).toEqual(
          expect.arrayContaining([
            "apply_patch",
            "artifact_search",
            "artifact_publish",
            "bash",
            "browser_observe",
            "edit",
            "team_collab",
            "vision_inspect",
            "work_artifact_author",
            "work_artifact_deliver",
            "work_artifact_inspect",
            "work_artifact_validate",
            "write",
          ]),
        )
        expect([...verifier.builtInToolIDs].sort()).toEqual(
          [
            "artifact_publish",
            "artifact_read",
            "artifact_search",
            "artifact_select",
            "artifact_snapshot",
            "bash",
            "browser_act",
            "browser_eval",
            "browser_observe",
            "browser_preview",
            "browser_session",
            "capability_search",
            "code_intel",
            "external_code_search",
            "glob",
            "list",
            "memory",
            "process",
            "publish_interactive_artifact",
            "read",
            "read_agent_message",
            "request_orchestrator_decision",
            "run_script",
            "search_code",
            "send_mailbox_message",
            "skill",
            "team_collab",
            "todo",
            "vision_inspect",
            "webfetch",
            "websearch",
          ].sort(),
        )
      },
    })
  })

  test.each([false, true])("runs repeated generated members as overlapping direct-dispatch sibling Sessions (early failure: %s)", async failEarly => {
    await using project = await memoryProject()
    const ingressRunner = {
      runner: async ({ taskID, wakeID, predecessorID, activationID }) => {
        if (!wakeID || !predecessorID || !activationID) throw new Error("Dynamic lifecycle delivery lost its exact ingress identity")
        const task = requireTask(taskID)
        if (!task.session_id) throw new Error(`Task ${taskID} has no root Session`)
        const orchestrator = await Session.create({
          kind: "orchestrator",
          parentID: task.session_id,
          title: "Dynamic lifecycle receiver",
        })
        return persistNaturalTaskReply({
          projectPath: project.path, orchestratorSessionID: orchestrator.id, taskID, wakeID, predecessorID, activationID,
        })
      },
    } satisfies Parameters<typeof IngressTestHooks.replaceTaskIngressRunner>[0]

    const failure = new Error("Interrupted while inspecting both Dynamic workers")
    let ingressRunnerLease: Disposable | undefined
    let providerSpy: ReturnType<typeof spyOn> | undefined
    let processorSpy: ReturnType<typeof spyOn> | undefined
    try {
      const execution = Instance.provide({
        directory: project.path,
        fn: async () => {
          ingressRunnerLease = IngressTestHooks.replaceTaskIngressRunner(ingressRunner)
          const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), {
            prompt_profile: { active: "dynamic" },
          })
          const packageRevision = await PromptProfileResolver.resolveActivePackageRevision({
            projectDirectory: project.path,
            config,
          })
          const skillProjection = await PromptProfileResolver.resolveSkillProjection({
            projectDirectory: project.path,
            config,
            packageRevision,
          })
          const taskID = Identifier.ascending("task")
          const taskRequest = "Investigate two independent surfaces and synthesize the result"
          const root = Session.prepareRootNext({
            kind: "root",
            directory: Instance.directory,
            title: "Dynamic generated team",
            metadata: {
              configOverlay: {
                model: `${model.providerID}/${model.modelID}`,
                prompt_profile: { active: packageRevision.id },
              },
            },
          })
          const now = Date.now()
          persistEstablishedTask({
            taskID,
            rootSession: root,
            now,
            title: "Dynamic generated team",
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
          const creatorIngress = Database.use((db) =>
            db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.task_id, taskID)).get(),
          )
          if (!creatorIngress) throw new Error("Dynamic fixture has no Task creation ingress")
          const activation = acquireTaskRootIngressLease({
            ingressID: creatorIngress.id,
            ownerOccurrenceID: currentRuntimeOccurrenceID(),
            now: now + 1,
            leaseMilliseconds: 120_000,
            assertControlOwnerInTransaction: () => undefined,
          })
          if (!activation.acquired) throw new Error("Dynamic fixture could not acquire its creator ingress")
          const orchestrator = await Session.create({
            kind: "orchestrator",
            parentID: root.id,
            title: "Dynamic direct dispatch",
          })
          const control = currentOrchestratorControlMessage(
            { taskCreation: { taskID } },
            taskID,
            creatorIngress.id,
            creatorIngress.id,
          )
          if (!control) throw new Error("Dynamic fixture has no canonical creator control Message")
          const parentMessageID = control.messageID
          const orchestratorMessageID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: parentMessageID,
              sessionID: orchestrator.id,
              role: "user",
              author: "orchestrator",
              extra: control.extra,
              time: { created: now + 1 },
              agent: "orchestrator",
              model,
            },
            parts: [
              {
                id: control.partID,
                sessionID: orchestrator.id,
                messageID: parentMessageID,
                type: "text",
                text: control.text,
                kind: "control",
                source: "system",
              },
            ],
          })
          await Session.persistMessage({
            info: {
              id: orchestratorMessageID,
              sessionID: orchestrator.id,
              parentID: parentMessageID,
              role: "assistant",
              author: "orchestrator",
              time: { created: now + 2 },
              activationID: activation.activationID,
              agent: "orchestrator",
              providerID: model.providerID,
              modelID: model.modelID,
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
            },
            parts: [],
          })

          const workerLabel = "dynamic-generalist (delegated-worker): "
          const firstTopic = "source-a: inspect partition A"
          const secondTopic = "source-b: check receipts for ".padEnd(76 - workerLabel.length, "乙")
          const requests = [
            {
              dispatch: {
                target: "dynamic-generalist",
                work_scope: { kind: "task" },
                turn: {
                  kind: "initial",

                  use_worktree: false,
                  input: {
                    goal_ids: [],
                    instruction: firstTopic + "\nKeep partition B separate.",
                    reason: "The generated workflow makes source-a independently ready",
                  },
                },
              },
            },
            {
              dispatch: {
                target: "dynamic-generalist",
                work_scope: { kind: "task" },
                turn: {
                  kind: "initial",

                  use_worktree: false,
                  input: {
                    goal_ids: [],
                    instruction: secondTopic + "🧾 without overlapping partition A",
                    reason: "The generated workflow makes source-b independently ready",
                  },
                },
              },
            },
          ]
          const frontierInput = {
            team: [
              {
                name: "source-a",
                target: "dynamic-generalist",
                responsibility: "Inspect evidence partition A",
                boundary: "Read only partition A and do not overlap partition B",
                expected_result: "Return cited findings from partition A",
                depends_on: [],
              },
              {
                name: "source-b",
                target: "dynamic-generalist",
                responsibility: "Inspect evidence partition B",
                boundary: "Read only partition B and do not overlap partition A",
                expected_result: "Return cited findings from partition B",
                depends_on: [],
              },
            ],
            dispatches: requests,
          }
          const frontierPartID = Identifier.ascending("part")
          await Session.updatePart({
            id: frontierPartID,
            sessionID: orchestrator.id,
            messageID: orchestratorMessageID,
            type: "tool",
            callID: frontierPartID,
            tool: "dispatch_agents",
            state: {
              status: "running",
              input: frontierInput,
              time: { start: Date.now() },
            },
          })

          let starts = 0
          let finishes = 0
          let resolveStarted!: () => void
          let resolveFinished!: () => void
          const allStarted = new Promise<void>((resolve) => (resolveStarted = resolve))
          const allFinished = new Promise<void>((resolve) => (resolveFinished = resolve))
          const release = Promise.withResolvers<void>()
          // The lease waits for both workers when this callback exits.
          using workerRelease = { [Symbol.dispose]: () => release.resolve() }
          providerSpy = spyOn(Provider, "getModel").mockResolvedValue(providerModel())
          processorSpy = spyOn(SessionProcessor, "create").mockImplementation((input: any) => {
            const assistant = input.assistantMessage
            return {
              message: assistant,
              partFromToolCall() {
                return undefined
              },
              process: withPreparedProcessorStep(async () => {
                starts++
                if (starts === 2) resolveStarted()
                await release.promise
                await Session.updatePart({
                  id: Identifier.ascending("part"),
                  sessionID: assistant.sessionID,
                  messageID: assistant.id,
                  type: "text",
                  text: `completed ${assistant.sessionID}`,
                })
                assistant.finish = "stop"
                assistant.time.completed = Date.now()
                await Session.updateMessage(assistant)
                finishes++
                if (finishes === 2) resolveFinished()
                return "stop"
              }),
            } as any
          })

          const workerTool = createDelegatedWorkerTool({
            taskID,
            agentSessionID: orchestrator.id,
            requireCurrentTaskAndAgentSessionLineage: async () => requireTask(taskID),
          }).delegated_worker
          const dispatchTool = createDispatchAgentTool({
            taskID,
            projectedAgents: skillProjection.projectedAgents,
            adapterTool: id => id === "delegated_worker" ? workerTool : {
              execute: async () => { throw new Error(`unexpected ${id} adapter execution`) },
            },
            runDetached: async (run) => run(),
            runDetachedRecovery: async (run) => run(),
            runInWorktree: async ({ run }) => run(),
            openLineage({
              targetAgentID,
              projectedAgent,
              workScope,
              deliverySliceRevisionIDs,
              workflowBinding,
              workflowNodeID,
              adapterInput,
              toolOptions,
            }) {
              if (!adapterInput) throw new Error("Dynamic dispatch requires its current adapter input")
              if (!workflowBinding || workflowBinding.kind !== "direct" || workflowNodeID !== null) {
                throw new Error("Dynamic dispatch must retain direct workflow authority")
              }
              const execution = (
                toolOptions as
                  | {
                      opencorvus?: {
                        toolPartID?: unknown
                        toolCallID?: unknown
                        visibleToolName?: unknown
                        collectionMember?: { index?: unknown; count?: unknown }
                      }
                    }
                  | undefined
              )?.opencorvus
              const toolPartID = typeof execution?.toolPartID === "string" ? execution.toolPartID : ""
              const toolCallID = typeof execution?.toolCallID === "string" ? execution.toolCallID : ""
              if (!toolPartID || !toolCallID) {
                throw new Error(`Dynamic dispatch ${targetAgentID} lost its visible Tool Part authority`)
              }
              if (
                execution?.visibleToolName !== "dispatch_agents" ||
                !Number.isInteger(execution.collectionMember?.index) ||
                !Number.isInteger(execution.collectionMember?.count)
              ) {
                throw new Error(`Dynamic dispatch ${targetAgentID} lost its collection member authority`)
              }
              const dispatchID = Identifier.ascending("artifact")
              const origin = createDispatchLineageOrigin({
                dispatchID,
                taskID,
                orchestratorSessionID: orchestrator.id,
                orchestratorMessageID,
                toolPartID,
                toolCallID,
                toolName: "dispatch_agents",
                collectionMemberIndex: execution.collectionMember!.index as number,
                collectionMemberCount: execution.collectionMember!.count as number,
                targetAgentID,
                projectedWorkerIdentity: projectedAgent.identity,
                workScope,
                deliverySliceRevisionIDs,
                workflowBinding,
                workflowNodeID,
                adapterInput,
              })
              const childSessionID = Identifier.deterministic("session", `dynamic-frontier\0${origin.dispatchID}`)
              const lineage = recordTestDispatchLineage({ origin, childSessionID })
              return {
                dispatchID,
                deliverySliceRevisionIDs,
                adapterInput,
                newSessionID: childSessionID,
                signal: new AbortController().signal,
                ...(execution.collectionMember?.member && execution.collectionMember?.roster
                  ? {
                      teamCharter: {
                        member: execution.collectionMember.member as any,
                        roster: execution.collectionMember.roster as any,
                        joinMode: (execution.collectionMember.joinMode ?? "all") as "all" | "any",
                        ownershipOverlaps: (execution.collectionMember.ownershipOverlaps ?? []) as any,
                      },
                    }
                  : {}),
                turn: {
                  kind: "initial",
                  current_dispatch_id: dispatchID,
                  workflow_binding: workflowBinding,
                  workflow_node_id: workflowNodeID,
                  workflow_occurrence_id: origin.workflowOccurrenceID!,
                  delivery_slice_revision_ids: deliverySliceRevisionIDs,
                  evidence_locators: [],
                  task_authority: {
                    task_id: taskID,
                    root_session_id: root.id,
                    request_sha256: taskRequestSHA256(taskRequest),
                    initial_control_text_parts: [],
                  },
                },
                observeSession() {},
                commitSession(sessionID: string, descriptor: WorkerTurnDescriptor.Info) {
                  if (sessionID !== childSessionID) throw new Error("Dynamic dispatch Session identity drift")
                  return { artifactID: lineage.artifactID }
                },
                releaseAdmission() {},
                settlePreparationFailure(outcome) {
                  return recordDispatchSettlement({ taskID, dispatchID, outcome }).payload.outcome
                },
              }
            },
          })
          if (!dispatchTool.execute) throw new Error("dispatch_agent has no production executor")
          const frontierTool = createDispatchAgentsTool(dispatchTool)
          if (!frontierTool.execute) throw new Error("dispatch_agents has no production executor")
          const frontierResult = (await frontierTool.execute(
            frontierInput as never,
            {
              toolCallId: frontierPartID,
              opencorvus: {
                sessionID: orchestrator.id,
                messageID: orchestratorMessageID,
                toolCallID: frontierPartID,
                toolPartID: frontierPartID,
                visibleToolName: "dispatch_agents",
              },
            } as never,
          )) as { output: string; title: string; metadata: { members: any[] } }
          await Session.updatePart({
            id: frontierPartID,
            sessionID: orchestrator.id,
            messageID: orchestratorMessageID,
            type: "tool",
            callID: frontierPartID,
            tool: "dispatch_agents",
            state: {
              status: "completed",
              input: frontierInput,
              output: frontierResult.output,
              title: frontierResult.title,
              metadata: frontierResult.metadata,
              time: { start: now + 3, end: Date.now() },
            },
          })
          const receipts = frontierResult.metadata.members.map((member) => {
            if (member.status !== "completed") {
              throw new Error(`Expected completed Dynamic collection member, got ${JSON.stringify(member)}`)
            }
            return member.outcome
          })
          for (const receipt of receipts) {
            if (receipt.kind !== "accepted") {
              throw new Error(`Expected accepted Dynamic dispatch, got ${JSON.stringify(receipt)}`)
            }
          }
          expect(receipts.map((receipt) => receipt.kind)).toEqual(["accepted", "accepted"])
          expect(await MessageStore.parts(orchestratorMessageID)).toMatchObject([
            {
              id: frontierPartID,
              messageID: orchestratorMessageID,
              type: "tool",
              callID: frontierPartID,
              tool: "dispatch_agents",
              state: { status: "completed", input: frontierInput },
            },
          ])
          await requireWithin(allStarted, "two overlapping Dynamic members")
          if (failEarly) throw failure
          const childSessionIDs = receipts.map((receipt) => {
            if (receipt.kind !== "accepted") throw new Error(`Expected accepted dispatch, got ${receipt.kind}`)
            return receipt.session_id
          })
          expect(new Set(childSessionIDs).size).toBe(2)
          expect(
            (await Promise.all(childSessionIDs.map((sessionID) => Session.get(sessionID)))).map((session) => ({
              kind: session.kind,
              title: session.title,
              parentID: session.parentID,
              directory: session.directory,
            })),
          ).toEqual([firstTopic, secondTopic + "..."].map(topic => ({
            kind: "delegated-worker", title: workerLabel + topic, parentID: orchestrator.id, directory: project.path,
          })))
          release.resolve()
          await requireWithin(allFinished, "two completed Dynamic members")
          const lineages = listDispatchLineage(taskID)
          expect(new Set(lineages.map((lineage) => lineage.dispatchID)).size).toBe(2)
          expect(lineages.map((lineage) => lineage.payload.target_agent_id).sort()).toEqual([
            "dynamic-generalist",
            "dynamic-generalist",
          ])
          expect(lineages.map((lineage) => lineage.payload.workflow_binding.kind)).toEqual(["direct", "direct"])
          expect(lineages.map((lineage) => lineage.payload.orchestrator_message_id)).toEqual([
            orchestratorMessageID,
            orchestratorMessageID,
          ])
          expect(lineages.map((lineage) => lineage.payload.tool_part_id)).toEqual([frontierPartID, frontierPartID])
          expect(lineages.map((lineage) => lineage.payload.tool_name)).toEqual(["dispatch_agents", "dispatch_agents"])
          expect(lineages.map((lineage) => lineage.payload.collection_member_index).toSorted()).toEqual([0, 1])
          expect(lineages.map((lineage) => lineage.payload.collection_member_count).toSorted()).toEqual([2, 2])
          expect(
            childSessionIDs.map(
              (sessionID) => WorkerTurnDescriptor.latestForSession(sessionID)?.payload.identity.agentID,
            ),
          ).toEqual(["dynamic-generalist", "dynamic-generalist"])

          await requireWithin(waitForDetachedDispatchPipelinesForTest(), "detached Dynamic dispatch pipelines")
          await requireWithin(waitForIngressDeliveryHooksForTest(), "Dynamic lifecycle ingress deliveries")
          const readAgentMessage = createReadAgentMessageTool({ taskID }).read_agent_message
          if (!readAgentMessage.execute) throw new Error("read_agent_message has no production executor")
          const finalMessages: { sessionID: string; messageID: string }[] = []
          for (const sessionID of childSessionIDs) {
            const descriptor = WorkerTurnDescriptor.latestForSession(sessionID)
            expect(descriptor).toBeDefined()
            const finalMessage = (await Session.messages({ sessionID }))
              .filter((message) => message.info.role === "assistant")
              .at(-1)
            if (!finalMessage) throw new Error(`Dynamic worker ${sessionID} has no final assistant Message`)
            finalMessages.push({ sessionID, messageID: finalMessage.info.id })
            expect(
              ProtocolStore.latestSessionOccurrenceEvent(
                sessionID,
                "agent.execution.lifecycle",
                descriptor!.payload.messageAuthority.user_message_id,
              ),
            ).toMatchObject({
              sessionID,
              payload: {
                status: {
                  type: "terminal",
                  reason: "completed",
                  final_message_id: finalMessage.info.id,
                },
              },
            })
          }
          const exactMessages = await readAgentMessage.execute(
            {
              sources: finalMessages.map((message) => ({
                kind: "dispatch_result" as const,
                message_id: message.messageID,
              })),
            },
            {
              toolCallId: Identifier.ascending("call"),
              messages: [], context: {},
              abortSignal: new AbortController().signal,
            },
          )
          expect(JSON.parse(String(exactMessages)).messages).toMatchObject(
            finalMessages.map((message) => ({
              session_id: message.sessionID,
              message_id: message.messageID,
              role: "assistant",
              author: "dynamic-generalist",
              text: [`completed ${message.sessionID}`],
            })),
          )

          const foreignTaskID = Identifier.ascending("task")
          const foreignRoot = Session.prepareRootNext({
            kind: "root",
            directory: Instance.directory,
            title: "Foreign Dynamic Task",
          })
          const foreignNow = Date.now()
          persistEstablishedTask({
            taskID: foreignTaskID,
            rootSession: foreignRoot,
            now: foreignNow,
            title: "Foreign Dynamic Task",
            request: "Produce one foreign Task message",
            productPillar: "work",
            source: "test",
            priority: "normal",
            metadata: {},
            projectID: Instance.project.id,
            packageRevision,
            executionCapsuleBinding: await prepareTaskProcessBinding({
              mode: "native",
              taskID: foreignTaskID,
              projectID: Instance.project.id,
              rootDirectory: Instance.directory,
              packageRevisionSHA256: packageRevision.packageDigest,
              timeCreated: foreignNow,
            }),
          })
          const foreignWorker = await Session.create({
            kind: "delegated-worker",
            parentID: foreignRoot.id,
            title: "Foreign worker",
          })
          const foreignInputID = Identifier.ascending("message")
          const foreignFinalID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: foreignInputID,
              sessionID: foreignWorker.id,
              role: "user",
              author: "orchestrator",
              time: { created: foreignNow + 1 },
              agent: "dynamic-generalist",
              model,
            },
            parts: [],
          })
          await Session.persistMessage({
            info: {
              id: foreignFinalID,
              sessionID: foreignWorker.id,
              parentID: foreignInputID,
              role: "assistant",
              author: "dynamic-generalist",
              time: { created: foreignNow + 2, completed: foreignNow + 3 },
              agent: "dynamic-generalist",
              providerID: model.providerID,
              modelID: model.modelID,
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
              finish: "stop",
            },
            parts: [],
          })
          await expect(
            readAgentMessage.execute(
              { sources: [{ kind: "dispatch_result" as const, message_id: foreignFinalID }] },
              {
                toolCallId: Identifier.ascending("call"),
                messages: [], context: {},
                abortSignal: new AbortController().signal,
              },
            ),
          ).rejects.toMatchObject({
            name: "TaskEvidenceSourceError",
            code: "TASK_EVIDENCE_SOURCE_INVALID",
            message: `Message ${foreignFinalID} is not a physically settled worker final for Task ${taskID}`,
          })

          // Verify Dynamic member charter projection across Session metadata,
          // initial prompt, describeTask, conversation ledger, and compileBoard.
          const firstSession = await Session.get(childSessionIDs[0]!)
          expect(firstSession.metadata?.dynamicMember).toMatchObject({
            name: "source-a",
            target: "dynamic-generalist",
            responsibility: "Inspect evidence partition A",
          })
          const firstMessages = await Session.messages({ sessionID: firstSession.id })
          const firstUserText = firstMessages
            .find((msg) => msg.info.role === "user")!
            .parts.filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n")
          expect(firstUserText).toContain("## Team Charter & Active Roster")
          expect(firstUserText).toContain("- Member name: source-a")
          expect(firstUserText).toContain("**source-b** (dynamic-generalist)")

          const desc = await describeTask(taskID)
          expect(desc.dispatch_execution?.dispatches.map((d) => d.member_name)).toEqual(["source-a", "source-b"])
          expect(renderTaskDescription(desc)).toContain("member=source-a")
          expect(renderTaskDescription(desc)).toContain("member=source-b")

          const ledger = listTaskConversationAgentSessions(taskID)
          expect(
            ledger
              .filter((row) => row.memberName)
              .map((row) => ({ agentID: row.agentID, memberName: row.memberName }))
              .sort((a, b) => a.memberName!.localeCompare(b.memberName!)),
          ).toEqual([
            { agentID: "dynamic-generalist", memberName: "source-a" },
            { agentID: "dynamic-generalist", memberName: "source-b" },
          ])

          const board = compileBoard({ taskID })
          expect(board.team?.members.map((member) => member.memberName).sort()).toEqual(["source-a", "source-b"])
        },
      })
      if (failEarly) await expect(execution).rejects.toBe(failure)
      else await execution
    } finally {
      await requireWithin(waitForDetachedDispatchPipelinesForTest(), "Dynamic cleanup dispatch pipelines").catch(
        () => undefined,
      )
      await requireWithin(waitForIngressDeliveryHooksForTest(), "Dynamic cleanup ingress deliveries").catch(
        () => undefined,
      )
      processorSpy?.mockRestore()
      providerSpy?.mockRestore()
      ingressRunnerLease?.[Symbol.dispose]()
    }
  })

  test("validates member owned_paths, model, max_steps, self-dependency, path overlaps, and join_mode='any' wake semantics", async () => {
    const valid = PersistedDispatchAgentsInputSchema.parse({
      join_mode: "any",
      team: [
        {
          name: "api-builder",
          target: "dynamic-builder",
          responsibility: "Update API handler",
          boundary: "Only edit src/api/**",
          expected_result: "API tests pass",
          depends_on: [],
          owned_paths: ["src/api/**"],
          model: "openai/gpt-5",
          max_steps: 25,
        },
        {
          name: "ui-builder",
          target: "dynamic-builder",
          responsibility: "Update UI panel",
          boundary: "Only edit src/api/types.ts and src/ui/**",
          expected_result: "UI compiles cleanly",
          depends_on: [],
          owned_paths: ["src/api/types.ts", "src/ui/**"],
          max_steps: 15,
        },
      ],
      dispatches: [
        {
          dispatch: {
            target: "dynamic-builder",
            work_scope: { kind: "task" },
            turn: { kind: "initial", use_worktree: true, input: { goal_ids: [], reason: "build api" } },
          },
        },
        {
          dispatch: {
            target: "dynamic-builder",
            work_scope: { kind: "task" },
            turn: { kind: "initial", use_worktree: true, input: { goal_ids: [], reason: "build ui" } },
          },
        },
      ],
    })
    expect(valid.join_mode).toBe("any")
    expect(valid.team[0]?.model).toBe("openai/gpt-5")
    expect(valid.team[0]?.max_steps).toBe(25)

    const overlaps = detectOwnedPathOverlaps(
      valid.team.map((member) => ({
        name: member.name,
        target: member.target,
        ownedPaths: member.owned_paths,
        writable: true,
      })),
    )
    expect(overlaps).toEqual([
      {
        memberA: "api-builder",
        targetA: "dynamic-builder",
        pathA: "src/api/**",
        memberB: "ui-builder",
        targetB: "dynamic-builder",
        pathB: "src/api/types.ts",
      },
    ])

    const charterText = renderTeamCharterPrompt(
      {
        member: valid.team[0]!,
        roster: valid.team,
        joinMode: "any",
        ownershipOverlaps: overlaps,
      },
      { hasTeamCollab: true },
    )
    expect(charterText).toContain("Declared owned_paths: src/api/**")
    expect(charterText).toContain("Step budget: at most 25 steps")
    expect(charterText).toContain("Ownership Overlap Warning")
    expect(charterText).toContain("Use `team_collab`")

    const selfDep = PersistedDispatchAgentsInputSchema.safeParse({
      team: [
        {
          name: "loop-self",
          target: "dynamic-generalist",
          responsibility: "Check self",
          boundary: "None",
          expected_result: "Done",
          depends_on: ["loop-self"],
        },
      ],
      dispatches: [
        {
          dispatch: {
            target: "dynamic-generalist",
            work_scope: { kind: "task" },
            turn: { kind: "initial", use_worktree: false, input: { goal_ids: [], instruction: "x", reason: "y" } },
          },
        },
      ],
    })
    expect(selfDep.success).toBe(false)

    // Verify join_mode="any" routes each settled member to direct incremental wake
    // and keeps sibling recovery candidates independent.
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), {
          prompt_profile: { active: "dynamic" },
        })
        const packageRevision = await PromptProfileResolver.resolveActivePackageRevision({
          projectDirectory: project.path,
          config,
        })
        const generalist = await PromptProfileResolver.resolveWorkerCapability({
          projectDirectory: project.path,
          config,
          packageRevision,
          agentID: "dynamic-generalist",
        })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        const root = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "Dynamic join_mode=any test",
          metadata: {
            configOverlay: {
              model: `${model.providerID}/${model.modelID}`,
              prompt_profile: { active: packageRevision.id },
            },
          },
        })
        persistEstablishedTask({
          taskID,
          rootSession: root,
          now,
          title: "Join mode any",
          request: "Run two fast/slow investigators with incremental wake",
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
        const creatorIngress = Database.use((db) =>
          db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.task_id, taskID)).get(),
        )
        if (!creatorIngress) throw new Error("Join mode fixture has no creator ingress")
        const activation = acquireTaskRootIngressLease({
          ingressID: creatorIngress.id,
          ownerOccurrenceID: currentRuntimeOccurrenceID(),
          now: now + 1,
          leaseMilliseconds: 120_000,
          assertControlOwnerInTransaction: () => undefined,
        })
        if (!activation.acquired) throw new Error("Join mode fixture could not acquire creator ingress")
        const orchestrator = await Session.create({
          kind: "orchestrator",
          parentID: root.id,
          title: "Orchestrator",
        })
        const control = currentOrchestratorControlMessage(
          { taskCreation: { taskID } },
          taskID,
          creatorIngress.id,
          creatorIngress.id,
        )
        if (!control) throw new Error("Join mode fixture has no creator control message")
        const orchMsgID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: control.messageID,
            sessionID: orchestrator.id,
            role: "user",
            author: "orchestrator",
            extra: control.extra,
            time: { created: now + 1 },
            agent: "orchestrator",
            model,
          },
          parts: [
            {
              id: control.partID,
              sessionID: orchestrator.id,
              messageID: control.messageID,
              type: "text",
              text: control.text,
              kind: "control",
              source: "system",
            },
          ],
        })
        await Session.persistMessage({
          info: {
            id: orchMsgID,
            sessionID: orchestrator.id,
            parentID: control.messageID,
            role: "assistant",
            author: "orchestrator",
            time: { created: now + 2 },
            activationID: activation.activationID,
            agent: "orchestrator",
            providerID: model.providerID,
            modelID: model.modelID,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          },
          parts: [],
        })
        const partID = Identifier.ascending("part")
        await Session.updatePart({
          id: partID,
          sessionID: orchestrator.id,
          messageID: orchMsgID,
          type: "tool",
          callID: partID,
          tool: "dispatch_agents",
          state: {
            status: "running",
            input: {
              join_mode: "any",
              team: [
                {
                  name: "fast-scout",
                  target: "dynamic-generalist",
                  responsibility: "Fast check",
                  boundary: "Read A",
                  expected_result: "Result A",
                  depends_on: [],
                },
                {
                  name: "slow-scout",
                  target: "dynamic-generalist",
                  responsibility: "Slow check",
                  boundary: "Read B",
                  expected_result: "Result B",
                  depends_on: [],
                },
              ],
              dispatches: [
                {
                  dispatch: {
                    target: "dynamic-generalist",
                    work_scope: { kind: "task" },
                    turn: { kind: "initial", use_worktree: false, input: { goal_ids: [], instruction: "A", reason: "A" } },
                  },
                },
                {
                  dispatch: {
                    target: "dynamic-generalist",
                    work_scope: { kind: "task" },
                    turn: { kind: "initial", use_worktree: false, input: { goal_ids: [], instruction: "B", reason: "B" } },
                  },
                },
              ],
            },
            time: { start: now + 2 },
          },
        })
        const dispatchA = Identifier.ascending("artifact")
        const dispatchB = Identifier.ascending("artifact")
        const sessionA = (await Session.create({ kind: "delegated-worker", parentID: orchestrator.id, title: "A" })).id
        const sessionB = (await Session.create({ kind: "delegated-worker", parentID: orchestrator.id, title: "B" })).id
        const binding = selectedWorkflowBinding({
          projection: { packageRevision, virtualWorkflows: {} },
          workflowID: null,
        })
        recordTestDispatchLineage({
          origin: createDispatchLineageOrigin({
            dispatchID: dispatchA,
            taskID,
            orchestratorSessionID: orchestrator.id,
            orchestratorMessageID: orchMsgID,
            toolPartID: partID,
            toolCallID: partID,
            toolName: "dispatch_agents",
            collectionMemberIndex: 0,
            collectionMemberCount: 2,
            targetAgentID: "dynamic-generalist",
            projectedWorkerIdentity: generalist.identity,
            workScope: { kind: "task" },
            deliverySliceRevisionIDs: [],
            workflowBinding: binding,
            workflowNodeID: null,
            adapterInput: { goal_ids: [], instruction: "A", reason: "A" },
          }),
          childSessionID: sessionA,
        })
        recordTestDispatchLineage({
          origin: createDispatchLineageOrigin({
            dispatchID: dispatchB,
            taskID,
            orchestratorSessionID: orchestrator.id,
            orchestratorMessageID: orchMsgID,
            toolPartID: partID,
            toolCallID: partID,
            toolName: "dispatch_agents",
            collectionMemberIndex: 1,
            collectionMemberCount: 2,
            targetAgentID: "dynamic-generalist",
            projectedWorkerIdentity: generalist.identity,
            workScope: { kind: "task" },
            deliverySliceRevisionIDs: [],
            workflowBinding: binding,
            workflowNodeID: null,
            adapterInput: { goal_ids: [], instruction: "B", reason: "B" },
          }),
          childSessionID: sessionB,
        })
        const msgA = Identifier.ascending("message")
        const settlementA = recordDispatchSettlement({
          taskID,
          dispatchID: dispatchA,
          outcome: { kind: "terminal_success", session_id: sessionA, final_message_id: msgA },
        })
        const decisionA = Database.use((db) =>
          dispatchCollectionWakeDecisionInTransaction(db, {
            taskID,
            sessionID: sessionA,
            dispatchID: dispatchA,
          }),
        )
        expect(decisionA).toEqual({ kind: "direct" })

        // Even after A's settlement is delivered via ingress, B remains an independent recovery candidate.
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskRootIngressTable)
            .values({
              id: Identifier.ascending("artifact"),
              task_id: taskID,
              project_id: Instance.project.id,
              execution_epoch: creatorIngress.execution_epoch,
              sequence: creatorIngress.sequence + 1,
              source: "engine_artifact",
              source_id: settlementA.artifactID,
              policy_id: creatorIngress.policy_id,
              time_accepted: now + 10,
            })
            .run()
        })
        const remaining = Database.use((db) =>
          dispatchRecoveryCandidatesInTransaction(db, {
            descriptors: [
              { taskID, sessionID: sessionA, dispatchID: dispatchA },
              { taskID, sessionID: sessionB, dispatchID: dispatchB },
            ],
          }),
        )
        expect(
          remaining.map((row) => ({
            taskID: row.taskID,
            sessionID: row.payload.child_session_id,
            dispatchID: row.dispatchID,
          })),
        ).toEqual([{ taskID, sessionID: sessionB, dispatchID: dispatchB }])
      },
    })
  })
})
