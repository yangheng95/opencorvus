import z from "zod"
import { currentTaskObservationAnchor } from "@/engine/task-observation"
import { EngineService } from "@/task-api"
import * as providerLanguage from "@/provider/provider-language"
import { ExpertSquadConversationAuthoring } from "@/expert-squad/conversation-authoring"
import { buildExpertSquadAuthorDefinition } from "@/tool/expert-squad-author"
import { afterEach, expect, spyOn, test } from "bun:test"
import { MockLanguageModelV4, simulateReadableStream } from "ai/test"
import type { DispatchLineagePayload } from "@/engine/dispatch-lineage-facts"
import { Config } from "@/config/config"
import { Database, eq } from "@/storage/db"
import { EngineArtifactTable, EngineTaskTable } from "@/engine/engine.sql"
import { requireTask, sessionIDsForTask } from "@/engine/store"
import { TestHooks as Ingress, waitForIngressDeliveryHooksForTest } from "@/engine/task-root-ingress-delivery"
import { Orchestrator } from "@/orchestrator/agent"
import { readLatestTaskAcceptanceLedger } from "@/mission/acceptance-ledger"
import { ensureMissionSession } from "@/mission/session"
import { missionBoardProjection } from "@/mission/board"
import { openMissionExecutionWithWake, missionOperatorWakeReason } from "@/mission/execution-closure"
import { Provider } from "@/provider/provider"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { SessionPrompt } from "@/session/prompt"
import { SessionStatus } from "@/session/status"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { auditSchedulerSessionDeliverySettlement } from "@/protocol/delivery"
import { WorkerTurnDescriptorTable } from "@/session/session.sql"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { databaseSnapshot } from "../script/benchmark/external-agent/runtime-evidence"
import {
  advanceBenchmarkActivityWindow,
  auditMissionOutcome,
  auditMissionQuiescence,
  benchmarkActivitySignature,
  benchmarkObservationPollDelay,
  benchmarkSessionActivity,
} from "../script/benchmark/external-agent/contract"
import { Server } from "@/server/server"

const model = { providerID: "recovery-stream", modelID: "deterministic" }
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

// Only the model transport is scripted. Mission admission, tools, worker
// adapters, checkpoints, messages, claims, delivery and acceptance are real.
test(
  "a Mission recovers a committed side effect, corrects a stale continuation and starts its independent verifier",
  async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // This checker exercises recovery of an explicitly delegated two-member
        // contract. Base's ordinary production now belongs to the Task root.
        await ExpertSquadConversationAuthoring.author({
          projectDirectory: project.path,
          installationScope: "project",
          definition: buildExpertSquadAuthorDefinition({
            schema_version: 2,
            namespace: "test",
            id: "recovery-contract",
            name: "Delegated Recovery Contract",
            label: "Delegated Recovery Contract",
            description: "Verify preservation and independent review across a delegated worker disconnect.",
            version: "2026.09.30.1",
            product_pillars: ["work"],
            capability_sets: {},
            extra_files: {},
            readme: "# Delegated recovery contract\n",
            selector: {
              summary: "Exercise explicit delegated recovery.",
              selection_guidance: "Select for the local recovery checker.",
              instructions: "# Recovery contract\n",
            },
            scheduler: {
              prompt: "Coordinate the declared producer and independent reviewer through the same Task.",
              capability_refs: [
                "capability:capability_set:platform:tool-registry:orchestrator-base",
                "capability:capability_set:platform:tool-registry:scheduler-transport",
                "capability:tool:platform:tool-registry:dispatch_agent",
                "capability:tool:platform:tool-registry:manage_task",
              ],
            },
            agents: {
              "base-developer": {
                label: "Recovery Producer",
                description: "Own the assigned durable receipt.",
                base_role: "build",
                prompt:
                  "# Base Developer\nProduce the assigned durable receipt and preserve committed effects on continuation.",
                capability_refs: ["capability:capability_set:platform:tool-registry:build-base"],
              },
              "base-tester": {
                label: "Recovery Reviewer",
                description: "Independently review the repaired receipt.",
                base_role: "delegated-worker",
                prompt: "# Base Tester\nIndependently read and verify the assigned receipt.",
                capability_refs: ["capability:capability_set:platform:tool-registry:delegated-worker-base"],
              },
            },
            virtual_workflows: {
              "execution-verification": {
                label: "Delegated production and review",
                description: "Explicit producer dependency for this recovery contract.",
                nodes: {
                  "base-developer": {
                    agent_id: "base-developer",
                    description: "Produce durable receipt",
                    depends_on: [],
                  },
                  "base-tester": {
                    agent_id: "base-tester",
                    description: "Verify repaired receipt",
                    depends_on: ["base-developer"],
                  },
                },
              },
            },
          }),
        })
        await Config.updateProjectPatch({
          model: `${model.providerID}/${model.modelID}`,
          prompt_profile: { active: "recovery-contract" },
          provider: {
            [model.providerID]: {
              name: "Recovery transport",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                [model.modelID]: {
                  name: "Recovery transport",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 1_000_000, output: 4096 },
                },
              },
            },
          },
        })
        using _ingress = Ingress.replaceTaskIngressRunner({
          runner: async (input) => ({
            finalMessageID: await Orchestrator.processTask(
              input.taskID,
              input.event,
              input.signal,
              input.wakeID,
              input.activationID,
              input.predecessorID,
            ),
          }),
        })
        const mission = await ensureMissionSession({
          missionID: "streamed-recovery",
          defaultCwd: project.path,
          productPillar: "work",
          heldExpertSquadIDs: ["recovery-contract"],
        })
        let taskID = ""
        let missionStep = 0
        let developerStep = 0
        let testerStep = 0
        let rootStep = 0
        let sequence = 0
        let staleSourceAttempted = false
        let sourceCorrected = false
        const calls: string[] = []
        const rootDecisions: unknown[] = []
        const failures: string[] = []
        let selectedRef = ""
        const readRefs: string[] = []

        const stream = (chunks: import("@ai-sdk/provider").LanguageModelV4StreamPart[]) => ({
          stream: simulateReadableStream<import("@ai-sdk/provider").LanguageModelV4StreamPart>({
            chunks: [{ type: "stream-start", warnings: [] }, ...chunks],
          }),
        })
        const call = (toolName: string, input: unknown) => {
          calls.push(toolName)
          return stream([
            { type: "tool-call", toolCallId: `recovery-${++sequence}`, toolName, input: JSON.stringify(input) },
            { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
          ])
        }
        const answer = (text: string) =>
          stream([
            { type: "text-start", id: "answer" },
            { type: "text-delta", id: "answer", delta: text },
            { type: "text-end", id: "answer" },
            { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
          ])
        const published = (agent: string, phase: string) =>
          call("artifact_publish", {
            artifact_type: `recovery-contract/${agent === "developer" ? "development" : "test"}-report`,
            schema_version: 1,
            label: `${agent}-${phase}`,
            payload_json: JSON.stringify({ result: phase, verified: agent === "tester" }),
            resource_set: null,
            source_read_refs: [],
          })
        const lineage = (agent: string) =>
          Database.use((db) =>
            db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.task_id, taskID)).all(),
          )
            .filter((r) => r.kind === "dispatch_lineage")
            .map((r) => ({ id: r.id, ...(r.payload as DispatchLineagePayload) }))
            .filter((r) => r.target_agent_id === agent)
            .sort((a, b) => a.time_created - b.time_created)
            .at(-1)
        const dispatch = (agent: string, repair: boolean, sourceOverride?: string) => {
          const previous = lineage(agent)
          const obligation = repair ? { acceptance_gap_id: "gap-delivery", criterion_ids: ["deliver-and-verify"] } : {}
          return call("dispatch_agent", {
            dispatch: {
              target: agent,
              work_scope: { kind: "task" },
              turn: previous
                ? {
                    kind: "continuation",
                    authority: {
                      kind: "prior_dispatch",
                      continuation_dispatch_id: sourceOverride ?? previous.dispatch_id,
                    },
                    guidance: "Preserve the committed operation, finish delivery, and verify the final result.",
                    evidence_locators: [],
                    ...obligation,
                  }
                : {
                    kind: "initial",
                    workflow_subject: {
                      kind: "virtual_workflow",
                      workflow_id: "execution-verification",
                      node_id: agent,
                    },
                    use_worktree: false,
                    ...obligation,
                    input:
                      agent === "base-developer"
                        ? { goal_ids: [], reason: "Complete the requested result." }
                        : {
                            goal_ids: [],
                            instruction: "Independently verify the latest delivery.",
                            reason: "Delivery requires independent verification.",
                          },
                  },
            },
          })
        }
        const language = new MockLanguageModelV4({
          provider: model.providerID,
          modelId: model.modelID,
          async doStream(options) {
            const names = options.tools?.map((tool) => tool.name) ?? []
            const system = options.prompt
              .filter((p) => p.role === "system")
              .map((p) => p.content)
              .join("\n")
            if (sequence > 60) throw new Error(`Recovery exceeded its expected tool sequence: ${calls.join(",")}`)
            if (names.includes("dispatch_agent")) {
              rootStep++
              taskID ||= Database.use((db) => db.select().from(EngineTaskTable).get())!.id
              const developer = lineage("base-developer")
              const tester = lineage("base-tester")
              const repair = readLatestTaskAcceptanceLedger(taskID)
              if (repair) {
                const definition = options.tools?.find((candidate) => candidate.name === "dispatch_agent")
                expect(JSON.stringify(definition)).toContain(
                  "put `acceptance_gap_id` and `criterion_ids` inside `dispatch.turn`",
                )
                expect(JSON.stringify(definition)).toContain("deliver-and-verify")
              }
              const rows = Database.use((db) =>
                db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.task_id, taskID)).all(),
              )
              const outcome = (dispatchID: string) =>
                rows
                  .filter((r) => r.kind === "dispatch_settlement")
                  .map((r) => r.payload as { dispatch_id: string; outcome: { kind: string } })
                  .find((r) => r.dispatch_id === dispatchID)?.outcome
              rootDecisions.push({
                rootStep,
                developer,
                tester,
                repair: repair?.revision,
                settlements: rows.filter((row) => row.kind === "dispatch_settlement").map((row) => row.payload),
              })
              if (!developer) return dispatch("base-developer", false)
              if (!repair && outcome(developer.dispatch_id))
                return answer(
                  "The transport ended after a committed operation; independent verification is still owed.",
                )
              if (repair && !developer.continuation_of_dispatch_id) return dispatch("base-developer", true)
              if (repair && outcome(developer.dispatch_id)?.kind === "terminal_success" && !tester) {
                if (!staleSourceAttempted) {
                  staleSourceAttempted = true
                  const initial = rows
                    .filter((row) => row.kind === "dispatch_lineage")
                    .map((row) => row.payload as DispatchLineagePayload)
                    .find((row) => row.target_agent_id === "base-developer" && !row.continuation_of_dispatch_id)!
                  return dispatch("base-developer", true, initial.dispatch_id)
                }
                if (!sourceCorrected) {
                  const rootSession = (await Session.children(requireTask(taskID).session_id!)).find(
                    (row) => row.kind === "orchestrator",
                  )!
                  const errors = (await Session.messages({ sessionID: rootSession.id }))
                    .flatMap((message) => message.parts)
                    .filter(
                      (part) => part.type === "tool" && part.tool === "dispatch_agent" && part.state.status === "error",
                    )
                  expect(
                    errors.map((part) =>
                      part.type === "tool" && part.state.status === "error" ? part.state.failure.message : "",
                    ),
                  ).toEqual([expect.stringContaining(`exact current dispatch is ${developer.dispatch_id}`)])
                  sourceCorrected = true
                  return dispatch("base-developer", true)
                }
                return dispatch("base-tester", true)
              }
              if (tester && outcome(tester.dispatch_id)?.kind === "terminal_success")
                return answer("Recovered delivery independently verified.")
              return answer("Current Task update acknowledged.")
            }
            if (system.includes("# Base Developer")) {
              const step = developerStep++
              if (step === 0) return published("developer", "committed-before-disconnect")
              if (step === 1) {
                // The harness executes writes only after the model stream closes.
                // Interrupt the first request carrying the committed Tool receipt.
                const receipts = options.prompt.flatMap((message) =>
                  message.role === "tool"
                    ? message.content.filter(
                        (part) => part.type === "tool-result" && part.toolName === "artifact_publish",
                      )
                    : [],
                )
                expect(receipts).toHaveLength(1)
                const committed = Database.use((db) =>
                  db
                    .select({ label: EngineArtifactTable.label })
                    .from(EngineArtifactTable)
                    .where(eq(EngineArtifactTable.task_id, taskID))
                    .all(),
                )
                expect(committed.filter((row) => row.label === "developer-committed-before-disconnect")).toHaveLength(1)
                return {
                  stream: new ReadableStream<import("@ai-sdk/provider").LanguageModelV4StreamPart>({
                    start(controller) {
                      controller.enqueue({ type: "stream-start", warnings: [] })
                    },
                    pull(controller) {
                      controller.error(new Error("socket connection was closed unexpectedly"))
                    },
                  }),
                }
              }
              if (step === 2) return published("developer", "recovered-final-delivery")
              return answer("The prior committed operation was preserved and final delivery is ready.")
            }
            if (system.includes("# Base Tester")) {
              if (testerStep++ === 0) {
                const rows = Database.use((db) =>
                  db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.task_id, taskID)).all(),
                )
                expect(rows.filter((r) => r.label === "developer-committed-before-disconnect")).toHaveLength(1)
                expect(rows.filter((r) => r.label === "developer-recovered-final-delivery")).toHaveLength(1)
                return published("tester", "verified-final-delivery")
              }
              return answer("Verified the preserved operation and final delivery.")
            }
            // Compaction is also streamed through the real model boundary.
            if (!names.includes("panel_create_task"))
              return answer(
                "Preserve the committed operation and current acceptance obligation; verify the recovered delivery.",
              )
            const messages = await Session.messages({ sessionID: mission.id })
            const completed = messages
              .flatMap((m) => m.parts)
              .filter((p) => p.type === "tool" && p.state.status === "completed")
            const outputs = (name: string) =>
              completed
                .filter((p) => p.type === "tool" && p.tool === name)
                .map((p) => JSON.parse((p as { state: { output: string } }).state.output))
            const completion = outputs("panel_complete_mission").at(-1)
            if (completion) {
              if (completion.kind !== "mission_completed") throw new Error(JSON.stringify(completion))
              return answer("The Mission accepted the recovered delivery and independent verification.")
            }
            for (const m of messages)
              for (const p of m.parts)
                if (p.type === "tool" && p.state.status === "error") failures.push(JSON.stringify(p.state))
            if (failures.length) throw new Error(failures.join("\n"))
            taskID ||= outputs("panel_create_task").at(-1)?.task_id ?? ""
            const step = missionStep++
            if (step > 0 && taskID && requireTask(taskID).activity_status === "running") {
              missionStep--
              return answer("The Task is still running; its idle settlement owns the next acceptance decision.")
            }
            if (step === 4 && !names.includes("panel_resume_task")) {
              missionStep--
              return call("capability_search", {
                exact_refs: [
                  { kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: "panel_resume_task" },
                ],
              })
            }
            if (step === 0)
              return call("panel_create_task", {
                title: "Recover delivery and independently verify",
                request:
                  "Publish one durable operation receipt, preserve it across disconnection, and independently verify final delivery.",
                promptProfile: "recovery-contract",
              })
            if (!taskID)
              throw new Error(`Created Task identity unavailable: ${JSON.stringify(outputs("panel_create_task"))}`)
            if (step === 1 || step === 5) return call("panel_query_task", { taskIDs: [taskID] })
            if (step === 2 || step === 6)
              return call("panel_query_task_artifacts", {
                queries: [
                  {
                    taskID,
                    page_number: 1,
                    artifact_types: [
                      step === 2 ? "recovery-contract/development-report" : "recovery-contract/test-report",
                    ],
                  },
                ],
              })
            if (step === 3 || step === 7) {
              const batch = outputs("panel_query_task_artifacts").at(-1)
              expect(batch).toMatchObject({ complete: true, results: [{ request_index: 0 }] })
              const catalog = batch.results[0].value
              const entries = catalog.entries
              const entry = entries.find(
                (e: { artifact_type: string; artifact_locator_ref: string }) =>
                  e.artifact_type ===
                  (step === 3 ? "recovery-contract/development-report" : "recovery-contract/test-report"),
              )
              selectedRef = entry?.artifact_locator_ref
              if (!selectedRef) throw new Error(`Missing real catalog reference: ${JSON.stringify(catalog)}`)
              return call("panel_read_task_artifact", {
                reads: [
                  {
                    taskID,
                    artifact_transport_version: 2,
                    artifact_locator_ref: selectedRef,
                    byte_offset: 0,
                    max_bytes: 65536,
                    delivery: "inline",
                  },
                ],
              })
            }
            const readBatch = outputs("panel_read_task_artifact").at(-1)
            expect(readBatch).toMatchObject({ complete: true, results: [{ request_index: 0 }] })
            const read = readBatch.results[0].value
            if (!read?.complete) throw new Error(`Incomplete real acceptance read: ${JSON.stringify(read)}`)
            readRefs.push(read.artifact_read_ref)
            if (step === 4)
              return call("panel_resume_task", {
                taskID,
                acceptance_gap: {
                  gap_id: "gap-delivery",
                  current_ledger_revision_artifact_id: null,
                  criteria: [
                    {
                      criterion_id: "deliver-and-verify",
                      state: "open",
                      disposition: "failed",
                      finding: "The operation committed but delivery and independent verification remain incomplete.",
                      responsibility: {
                        kind: "workflow_node",
                        workflow_id: "execution-verification",
                        workflow_node_id: "base-developer",
                      },
                      observation_evidence_read_refs: [read.artifact_read_ref],
                      repair_evidence_read_refs: [],
                      resolution_evidence_read_refs: [],
                      invalidating_evidence_read_refs: [],
                      irreducible_blocker_evidence_read_refs: [],
                      repair_action: {
                        operation: "finish-and-verify",
                        target: "durable-delivery",
                        expected_evidence_kind: "independent-verification",
                        parameters: {},
                      },
                    },
                  ],
                },
              })
            return call("panel_complete_mission", {
              summary: "Recovered delivery verified.",
              task_acceptances: [{ task_id: taskID, evidence_read_refs: [read.artifact_read_ref] }],
            })
          },
        })
        await Provider.getModel(model.providerID, model.modelID)
        const resolve = providerLanguage.resolveLanguageRoute
        const languageSpy = spyOn(providerLanguage, "resolveLanguageRoute").mockImplementation(async (...args) => ({
          ...(await resolve(...args)),
          language: async () => language,
        }))
        try {
          const text =
            "Publish one durable operation receipt, preserve it across disconnection, and independently verify final delivery."
          await openMissionExecutionWithWake({
            missionID: mission.missionID,
            sessionID: mission.id,
            source: "mission.wake",
            requestID: "streamed-recovery-request",
            acceptedInput: {
              text,
              model: `${model.providerID}/${model.modelID}`,
              attachments: [],
              configPatch: { model: `${model.providerID}/${model.modelID}`, prompt_profile: null },
              context: { surface: "panel" },
            },
            wake: (admission) =>
              SessionWake.wakeWithReceipt({
                sessionID: mission.id,
                messageID: admission.messageID,
                textPartID: admission.textPartID,
                controlID: admission.controlID,
                prompt: text,
                author: "user",
                agent: "mission",
                model,
                surface: "panel",
                userAuthored: true,
                reason: missionOperatorWakeReason(admission, mission.missionID),
                commitBundle: admission.commitBundle,
                preflightBundle: admission.preflightBundle,
                ownerPreflight: admission.ownerPreflight,
                ownerLifecycle: admission.ownerLifecycle,
              }),
          })
          const inactivityMs = 75_000
          let activity = { signature: "", deadline: Date.now() + inactivityMs }
          let unchanged = 0
          for (;;) {
            const messages = await Session.messages({ sessionID: mission.id })
            const failed = messages.find(({ info }) => info.role === "assistant" && info.error)
            if (failed?.info.role === "assistant") throw new Error(JSON.stringify(failed.info.error))
            const workerSessionIDs = taskID ? sessionIDsForTask(taskID) : []
            const workerMessages = (
              await Promise.all(workerSessionIDs.map((sessionID) => Session.messages({ sessionID })))
            ).flat()
            const observed = benchmarkActivitySignature({
              board: { tasks: taskID ? [{ task_id: taskID, board: await EngineService.getBoard(taskID) }] : [] },
              transcript: [...messages, ...workerMessages].map(({ info, parts }) => ({
                info,
                parts: parts.map((part) => ({
                  id: part.id,
                  type: part.type,
                  ...(part.type === "text" ? { text: part.text } : {}),
                  ...(part.type === "tool" ? { state: { status: part.state.status, time: part.state.time } } : {}),
                })),
              })),
              trace: [],
              benchmarkEventCount: 0,
              sessionActivity: benchmarkSessionActivity({
                sessionIDs: [mission.id, ...workerSessionIDs],
                readActivity: SessionStatus.getActivity,
              }),
            })
            const advanced = advanceBenchmarkActivityWindow({
              now: Date.now(),
              currentDeadline: activity.deadline,
              inactivityMs,
              previousSignature: activity.signature,
              observedSignature: observed,
            })
            activity = advanced
            unchanged = advanced.changed ? 0 : unchanged + 1
            const errors = messages
              .flatMap((m) => m.parts)
              .filter((p) => p.type === "tool" && p.state.status === "error")
            if (errors.length) {
              throw new Error(
                JSON.stringify({
                  missionErrors: errors.map((p) => (p as { state: unknown }).state),
                  calls,
                  task: taskID ? { status: requireTask(taskID).activity_status } : null,
                  workerErrors: workerMessages
                    .flatMap((m) => [
                      { message: m.info.id, agent: m.info.agent, error: "error" in m.info ? m.info.error : undefined },
                      ...m.parts
                        .filter((p) => p.type === "tool" && p.state.status === "error")
                        .map((p) => ({
                          tool: (p as { tool: string }).tool,
                          error: (p as { state: { failure: unknown } }).state.failure,
                        })),
                    ])
                    .filter((x) => x.error),
                }),
              )
            }
            if (
              messages.some((m) =>
                m.parts.some(
                  (p) => p.type === "tool" && p.tool === "panel_complete_mission" && p.state.status === "completed",
                ),
              )
            )
              break
            if (Date.now() >= activity.deadline)
              throw new Error(
                JSON.stringify({
                  error: "RecoveryInactivityTimeout",
                  inactivityMs,
                  lastActivityAt: activity.deadline - inactivityMs,
                  observedAt: Date.now(),
                  task: taskID ? { status: requireTask(taskID).activity_status } : null,
                  sessionActivity: benchmarkSessionActivity({
                    sessionIDs: [mission.id, ...workerSessionIDs],
                    readActivity: SessionStatus.getActivity,
                  }),
                }),
              )
            await Bun.sleep(
              benchmarkObservationPollDelay({
                consecutiveUnchanged: unchanged,
                now: Date.now(),
                deadline: activity.deadline,
              }),
            )
          }
          await waitForIngressDeliveryHooksForTest()
          const occurrence = SessionStatus.executionOccurrence(mission.id)!
          await SessionStatus.waitForExecutionSettlement({
            sessionID: mission.id,
            inputMessageID: occurrence.inputMessageID,
            owner: occurrence.owner!,
          })
          expect(SessionStatus.getExecution(mission.id, occurrence.inputMessageID)).toMatchObject({ type: "idle" })
          expect(auditSchedulerSessionDeliverySettlement(mission.id).passed).toBe(true)
          const readProjection = async <T>(route: string) => {
            const url = new URL(route, "http://localhost")
            url.searchParams.set("directory", project.path)
            const response = await Server.App().request(url.toString(), {
              headers: { "x-opencorvus-directory": project.path },
            })
            expect(response.status).toBe(200)
            return response.json() as Promise<T>
          }
          const [missionRecords, missionStatus, missionTranscript, taskBoard, taskTranscript] = await Promise.all([
            readProjection<Array<Parameters<typeof auditMissionOutcome>[0]["missionRecord"]>>("/mission?limit=100"),
            readProjection<Parameters<typeof auditMissionOutcome>[0]["missionStatus"]>(
              `/mission/${mission.missionID}/status`,
            ),
            readProjection<
              Array<{
                info: { role: string; parentID: string; finish: string }
                parts: Array<{ type: string; tool: string; state: { status: string }; text: string }>
              }>
            >(`/session/${mission.id}/message`),
            readProjection<Parameters<typeof auditMissionQuiescence>[0]["taskBoards"][number]["board"]>(
              `/task/${taskID}/board?sync=0`,
            ),
            readProjection<Parameters<typeof auditMissionOutcome>[0]["missionTranscript"]>(
              `/task/${taskID}/transcript`,
            ),
          ])
          const missionRecord = missionRecords.find((item) => item.missionID === mission.missionID)
          const creationMessage = missionTranscript.find((message) =>
            message.parts.some(
              (part) => part.type === "tool" && part.tool === "panel_create_task" && part.state.status === "completed",
            ),
          )
          if (!creationMessage || !missionRecord) throw new Error("Missing Mission creation evidence")
          const postCreationReply = missionTranscript.find(
            (message) =>
              message.info.role === "assistant" &&
              message.info.parentID === creationMessage?.info.parentID &&
              message.info.finish === "stop" &&
              message.parts.some((part) => part.type === "text" && part.text.startsWith("The Task is still running;")),
          )
          expect(postCreationReply?.info).toMatchObject({
            role: "assistant",
            parentID: creationMessage.info.parentID,
            time: { completed: expect.any(Number) },
            finish: "stop",
          })
          expect(
            auditMissionOutcome({
              missionRecord,
              missionStatus,
              missionTranscript,
              taskTranscripts: [
                {
                  task_id: taskID,
                  observation: currentTaskObservationAnchor(taskID),
                  lifecycle_status: taskBoard.task.status,
                  transcript: taskTranscript,
                },
              ],
            }),
          ).toMatchObject({
            passed: true,
            scored_terminal: true,
            explicit_complete_mission: true,
            completion_receipt_matches: true,
          })
          expect(
            auditMissionQuiescence({
              missionRecord,
              missionStatus,
              taskBoards: [{ task_id: taskID, board: taskBoard }],
            }),
          ).toMatchObject({ passed: true, mission_completed: true, task_count: 1 })
          expect({ taskID, calls, failures, rootStep, developerStep, testerStep }).toMatchObject({
            taskID: expect.any(String),
            failures: [],
            // Initial publication, interrupted receipt, recovered publication,
            // final answer, explicit repair and corrected continuation.
            developerStep: 6,
            testerStep: 2,
          })
          expect(requireTask(taskID).activity_status).toBe("inactive")
          expect(readLatestTaskAcceptanceLedger(taskID)?.revision.revision).toBe(1)
          const descriptors = Database.use((db) =>
            db.select().from(WorkerTurnDescriptorTable).where(eq(WorkerTurnDescriptorTable.task_id, taskID)).all(),
          )
          expect(
            descriptors.map((d) => ({
              agent: d.agent,
              turn: (d.payload as { dispatchTurn: { kind: string } }).dispatchTurn.kind,
            })),
          ).toEqual([
            { agent: "base-developer", turn: "initial" },
            { agent: "base-developer", turn: "continuation" },
            { agent: "base-developer", turn: "continuation" },
            { agent: "base-tester", turn: "initial" },
          ])
          expect(
            missionBoardProjection(mission, {
              interruptible: false,
              pendingInteractions: 0,
              taskActivityStates: [{ activityStatus: "inactive", cancellationStatus: "none" }],
            }),
          ).toMatchObject({ lane: "completed" })
          const snapshot = databaseSnapshot(Database.Path())
          expect(
            z
              .array(z.object({ id: z.string() }))
              .parse(snapshot.tables.worker_turn_descriptor)
              .map((row) => row.id),
          ).toEqual(descriptors.map((d) => d.id))
          expect(
            z
              .array(z.object({ tool: z.string().nullable(), state_status: z.string().nullable() }))
              .parse(snapshot.tables.part)
              .filter((row) => row.tool === "artifact_publish")
              .map((row) => row.state_status),
          ).toEqual(["completed", "completed", "completed"])
        } catch (error) {
          const diagnostics = taskID
            ? await Promise.all(
                sessionIDsForTask(taskID).map(async (sessionID) => ({
                  sessionID,
                  messages: (await Session.messages({ sessionID })).map((message) => ({
                    id: message.info.id,
                    role: message.info.role,
                    agent: message.info.agent,
                    ...(message.info.role === "assistant"
                      ? { finish: message.info.finish, error: message.info.error }
                      : {}),
                    tools: message.parts.flatMap((part) =>
                      part.type === "tool"
                        ? [
                            {
                              tool: part.tool,
                              status: part.state.status,
                              ...(part.state.status === "error" ? { failure: part.state.failure } : {}),
                            },
                          ]
                        : [],
                    ),
                  })),
                })),
              )
            : []
          console.error(
            "RECOVERY_DIAGNOSTICS",
            JSON.stringify({
              missionStep,
              rootStep,
              developerStep,
              testerStep,
              calls,
              rootDecisions,
              taskActivity: taskID ? requireTask(taskID).activity_status : undefined,
              diagnostics,
            }),
          )
          if (taskID)
            console.error(
              "RECOVERY_ARTIFACT_FACTS",
              JSON.stringify(
                Database.use((db) =>
                  db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.task_id, taskID)).all(),
                ),
              ),
            )
          console.error("RECOVERY_FAILURE", error)
          throw error
        } finally {
          const sessions = [...new Set([mission.id, ...(taskID ? sessionIDsForTask(taskID) : [])])]
          for (const sessionID of sessions)
            SessionPrompt.cancel(
              sessionID,
              project.path,
              createExecutionCancellationOrigin({
                actor: "runtime",
                source: "process.shutdown",
                surface: "recovery-test",
                reason: "Release the isolated runtime after acceptance assertions.",
                targetSessionID: sessionID,
              }),
            )
          await Promise.all(sessions.map((sessionID) => SessionPrompt.waitForFinish(sessionID, project.path)))
          languageSpy.mockRestore()
        }
      },
    })
    // This fixture completes two real Task epochs; its independent 75-second
    // activity monitor still diagnoses stalled recovery within either epoch.
  },
  180_000 * 2,
)
