import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { listDispatchLineage } from "@/engine/dispatch-lineage"
import { findDispatchSettlementByDispatchID } from "@/engine/dispatch-settlement"
import { EngineTaskTable } from "@/engine/engine.sql"
import { taskLifecycleProjection } from "@/engine/task-lifecycle"
import {
  reconcileTaskControlPlane,
  TestHooks as IngressTestHooks,
  waitForIngressDeliveryHooksForTest,
} from "@/engine/task-root-ingress-delivery"
import { Identifier } from "@/id/id"
import { Orchestrator } from "@/orchestrator/agent"
import { waitForDetachedDispatchPipelinesForTest } from "@/orchestrator/dispatch-agent-tool"
import { noActionTaskObservation } from "@/orchestrator/no-action-tool"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { hostGit } from "@/util/git"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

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

function sseResponse(chunks: string): Response {
  return new Response(chunks + "data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  })
}

function sseText(
  id: string,
  model: string,
  content: string,
  usage = { prompt_tokens: 120, completion_tokens: 32, total_tokens: 152 },
): Response {
  return sseResponse(
    sseChunk(id, model, { role: "assistant", content }, null) + sseChunk(id, model, {}, "stop", usage),
  )
}

function sseToolCall(
  id: string,
  model: string,
  callID: string,
  name: string,
  args: unknown,
  options: {
    prefixText?: string
    usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
  } = {},
): Response {
  const usage = options.usage ?? { prompt_tokens: 120, completion_tokens: 32, total_tokens: 152 }
  return sseResponse(
    (options.prefixText ? sseChunk(id, model, { role: "assistant", content: options.prefixText }, null) : "") +
      sseChunk(
        id,
        model,
        {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: callID,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        null,
      ) +
      sseChunk(id, model, {}, "tool_calls", usage),
  )
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Single-agent and Expert Squad combined interruption recovery & context-pressure stress", () => {
  test("single-agent SessionInbox preserves dual-lane steering across auto-compaction, parks on Stop, recovers dead-owner claims, and resumes cleanly", async () => {
    await using project = await memoryProject("single-agent-inbox-compaction-stress")
    const target = { providerID: "single-stress-provider", modelID: "stress-model" }
    const evidencePath = path.join(project.path, "evidence.txt")
    const traceToken = "TRACE-SINGLE-INBOX-901 next_offset=88421"
    const steerCorrection =
      "CRITICAL-STEER-901: region=EU-WEST; permission=read-only. Preserve trace and stop after verifying."
    await fs.writeFile(evidencePath, `${traceToken}\n` + "evidence-payload-line-0123456789\n".repeat(1200))

    let sessionID = ""
    let normalStep = 0
    let compactionCalls = 0
    const observedNormalBodies: Array<{ step: number; serialized: string }> = []
    let signalStep1Started!: () => void
    const step1Started = new Promise<void>((resolve) => {
      signalStep1Started = resolve
    })
    let releaseStep1!: () => void
    const step1Gate = new Promise<void>((resolve) => {
      releaseStep1 = resolve
    })
    let signalTurn2Started!: () => void
    const turn2Started = new Promise<void>((resolve) => {
      signalTurn2Started = resolve
    })

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const body = (await request.json()) as any
        const tools = (body.tools ?? []).map((tool: any) => tool.function.name) as string[]
        const reqID = `single-${normalStep}-${compactionCalls}`
        const isCompactionRequest =
          tools.length === 0 &&
          Array.isArray(body.messages) &&
          body.messages.some((msg: any) =>
            (typeof msg?.content === "string" ? msg.content : JSON.stringify(msg?.content ?? "")).includes(
              "You write a concise, self-contained natural-language continuation summary",
            ),
          )

        // Real automatic compaction checkpoint request (zero-tool single-step summary).
        if (isCompactionRequest) {
          compactionCalls += 1
          return sseText(
            reqID,
            target.modelID,
            [
              "Compaction checkpoint summary:",
              `- Verified project evidence trace: ${traceToken}`,
              "- File inspected: evidence.txt (read-only).",
              "- Continue with active user directives and preserve exact trace and cursor.",
            ].join("\n"),
          )
        }

        // Title generation or helper call with no tools.
        if (tools.length === 0) {
          return sseText(reqID, target.modelID, "Single-agent stress session")
        }

        normalStep += 1
        const serialized = JSON.stringify(body.messages ?? [])
        observedNormalBodies.push({ step: normalStep, serialized })

        // Step 1: Turn 1 reads heavy evidence and reports high prompt usage to trigger auto-compaction.
        if (normalStep === 1) {
          signalStep1Started()
          await step1Gate
          return sseToolCall(reqID, target.modelID, "read_evidence_1", "read", { filePath: evidencePath }, {
            prefixText: "Inspecting heavy evidence payload before checkpoint. ".repeat(400),
            usage: { prompt_tokens: 195_000, completion_tokens: 120, total_tokens: 195_120 },
          })
        }

        // Step 2: IMMEDIATELY after auto-compaction, the mid-turn next_step steer MUST already be visible
        // (zero wasted pre-steer LLM step), while FOLLOWUP-TURN-2 stays queued for the next turn.
        if (normalStep === 2) {
          return sseText(
            reqID,
            target.modelID,
            `Steered post-compaction reply: ${traceToken}; region=EU-WEST; permission=read-only.`,
          )
        }

        // Step 3: Turn 2 (FOLLOWUP-TURN-2) streams a partial chunk and stays open until operator Stop aborts it.
        if (normalStep === 3) {
          const encoder = new TextEncoder()
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  sseChunk(reqID, target.modelID, { role: "assistant", content: "Turn 2 streaming before stop..." }, null),
                ),
              )
              signalTurn2Started()
              const onAbort = () => {
                try {
                  controller.close()
                } catch {}
              }
              if (request.signal.aborted) onAbort()
              else request.signal.addEventListener("abort", onAbort, { once: true })
            },
          })
          return new Response(stream, { headers: { "content-type": "text/event-stream" } })
        }

        // Step 4: Turn 3 (FOLLOWUP-TURN-3) after explicit resumeParked following Stop + dead-owner claim recovery.
        if (normalStep === 4) {
          return sseText(
            reqID,
            target.modelID,
            `Resumed Turn 3 final read-only sign-off for ${traceToken} under EU-WEST read-only rule.`,
          )
        }

        throw new Error(`Unexpected single-agent Provider request step ${normalStep}`)
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            small_model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            permission_mode: "full_access",
            compaction: { tail_turns: 0 },
            provider: {
              [target.providerID]: {
                name: "Single-agent stress transport",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Stress Model",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 200_000, output: 4_096 },
                  },
                },
              },
            },
          })
          await Auth.set(target.providerID, { type: "api", key: "single-stress-key" })

          const session = await Session.create({ kind: "assistant", title: "Single-agent inbox + compaction stress" })
          sessionID = session.id

          // Launch Turn 1 -> wait until Step 1 hits the Provider -> enqueue dual-lane follow-ups & steer inside Instance context.
          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            requestID: "stress-turn-1",
            lane: "next_turn",
            model: target,
            parts: [{ type: "text", text: "Read evidence.txt and preserve its exact trace and cursor." }],
          })

          await step1Started
          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            requestID: "stress-turn-2",
            lane: "next_turn",
            model: target,
            parts: [{ type: "text", text: "FOLLOWUP-TURN-2: inspect post-compaction state" }],
          })
          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            requestID: "stress-turn-3",
            lane: "next_turn",
            model: target,
            parts: [{ type: "text", text: "FOLLOWUP-TURN-3: finalize read-only sign-off" }],
          })
          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            requestID: "stress-steer-1",
            lane: "next_step",
            model: target,
            parts: [{ type: "text", text: steerCorrection }],
          })
          releaseStep1()

          await turn2Started

          // Verify one-send-one-turn: while Turn 2 is executing, Turn 3 remains queued in next_turn.
          const duringTurn2 = SessionInbox.view(session.id)
          if (duringTurn2.nextTurn.map((item) => item.requestID).join(",") !== "stress-turn-3") {
            throw new Error(
              `Test1 diag: normalStep=${normalStep} compactionCalls=${compactionCalls} view=${JSON.stringify(duringTurn2)} bodies=${JSON.stringify(
                observedNormalBodies.map((b) => ({
                  step: b.step,
                  hasTrace: b.serialized.includes(traceToken),
                  hasSteer: b.serialized.includes(steerCorrection),
                  hasTurn2: b.serialized.includes("FOLLOWUP-TURN-2"),
                  hasTurn3: b.serialized.includes("FOLLOWUP-TURN-3"),
                })),
              )}`,
            )
          }
          expect(duringTurn2.nextTurn.map((item) => item.requestID)).toEqual(["stress-turn-3"])
          expect(duringTurn2.nextStep).toEqual([])

          // Operator clicks Stop during Turn 2 -> Turn 3 MUST stay parked (NOT auto-executed).
          const abortResult = await SessionInboxRunner.abortSession({
            session,
            origin: createExecutionCancellationOrigin({
              actor: "user",
              source: "session.abort",
              surface: "session",
              reason: "operator stop during stress Turn 2",
              targetSessionID: session.id,
            }),
          })
          await SessionInboxRunner.waitForDrainForTest(session.id)

          expect(abortResult.view.parked).toBe(true)
          expect(abortResult.view.nextTurn.map((item) => item.requestID)).toEqual(["stress-turn-3"])
          expect(SessionPromptOwner.activeExecution(session.id)).toBeUndefined()
          expect(normalStep).toBe(3)
          expect(compactionCalls).toBe(1)

          // Simulate dead-owner process crash right after claiming Turn 3 before admission commits.
          const stranded = SessionInbox.claim({
            sessionID: session.id,
            target: "next_turn",
            ownerGeneration: "dead-owner-generation-stress-901",
          })
          expect(stranded?.claim.items.map((item) => item.requestID)).toEqual(["stress-turn-3"])
          expect(SessionInbox.view(session.id).nextTurn).toEqual([])

          expect(SessionInbox.recoverDeadOwnerClaim(session.id)).toBe(true)
          const recoveredView = SessionInbox.view(session.id)
          expect(recoveredView.parked).toBe(true)
          expect(recoveredView.nextTurn.map((item) => item.requestID)).toEqual(["stress-turn-3"])

          // Explicitly resume parked queue -> Turn 3 runs with compacted checkpoint + steer correction preserved.
          const resumed = SessionInboxRunner.resumeParked({
            sessionID: session.id,
            directory: session.directory,
          })
          expect(resumed.resumed).toBe(true)
          await SessionInboxRunner.waitForDrainForTest(session.id)

          expect(normalStep).toBe(4)
          expect(SessionInbox.view(session.id).nextTurn).toEqual([])
          expect(SessionInbox.view(session.id).parked).toBe(false)

          // Step 2 (immediately after compaction) saw BOTH compacted trace AND mid-turn steer (zero wasted pre-steer call).
          expect(observedNormalBodies[1]!.serialized).toContain(traceToken)
          expect(observedNormalBodies[1]!.serialized).toContain(steerCorrection)
          // Step 3 (Turn 2) ran with FOLLOWUP-TURN-2.
          expect(observedNormalBodies[2]!.serialized).toContain("FOLLOWUP-TURN-2")
          // Step 4 (resumed Turn 3) preserved BOTH compacted trace AND prior steer correction + FOLLOWUP-TURN-3.
          expect(observedNormalBodies[3]!.serialized).toContain(traceToken)
          expect(observedNormalBodies[3]!.serialized).toContain(steerCorrection)
          expect(observedNormalBodies[3]!.serialized).toContain("FOLLOWUP-TURN-3")

          // Verify durable SQLite transcript invariants: compaction marker + steered user message + final reply intact.
          const history = await Session.messages({ sessionID: session.id })
          expect(history.some((m) => m.parts.some((p) => p.type === "compaction"))).toBe(true)
          const steeredUser = history.find(
            (m) => m.info.role === "user" && m.info.deliveryLane === "next_step",
          )
          expect(steeredUser).toBeDefined()
          const lastAssistant = history.findLast((m) => m.info.role === "assistant")!
          expect(lastAssistant.info.role === "assistant" && lastAssistant.info.finish).toBe("stop")
        },
      })
      } finally {
        releaseStep1()
        server.stop(true)
      }
  }, 60_000)

  test("multi-member Expert Squad runs parallel workers with heavy outputs, survives Orchestrator compaction + mid-execution interruption without duplicate dispatch, and converges to completed", async () => {
    await using project = await memoryProject("squad-parallel-compaction-recovery-stress")
    const target = { providerID: "squad-stress-provider", modelID: "squad-model" }
    const inputPath = path.join(project.path, "squad-input.txt")
    const inputTrace = "TRACE-SQUAD-INPUT-770"
    const researcherTrace = "TRACE-WORKER-RESEARCHER-771"
    const developerTrace = "TRACE-WORKER-DEVELOPER-772"
    const testerTrace = "TRACE-WORKER-TESTER-773"
    await fs.writeFile(inputPath, `${inputTrace}\nmode=parallel-verification\n`)
    await fs.writeFile(path.join(project.path, ".gitignore"), ".opencorvus/\n")
    for (const args of [
      ["add", "squad-input.txt", ".gitignore"],
      ["commit", "-m", "Add squad stress input and ignore runtime metadata"],
    ]) {
      const result = await hostGit(args, { cwd: project.path, timeoutProfile: "default" })
      if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim() || `git ${args.join(" ")} failed`)
    }

    let taskID = ""
    let orchestratorStep = 0
    let compactionCalls = 0
    let workerCallCount = 0
    let interruptedOnce = false
    let activeAttemptAbort: AbortController | undefined
    let targetsAtInterruption: string[] = []
    const recoveredOrchestratorBodies: string[] = []

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const body = (await request.json()) as any
        const tools = (body.tools ?? []).map((tool: any) => tool.function.name) as string[]
        const reqID = `squad-${orchestratorStep}-${workerCallCount}-${compactionCalls}`
        const isCompactionRequest =
          tools.length === 0 &&
          Array.isArray(body.messages) &&
          body.messages.some((msg: any) =>
            (typeof msg?.content === "string" ? msg.content : JSON.stringify(msg?.content ?? "")).includes(
              "You write a concise, self-contained natural-language continuation summary",
            ),
          )

        // Orchestrator auto-compaction request (zero-tool single-step summary).
        if (isCompactionRequest) {
          compactionCalls += 1
          return sseText(
            reqID,
            target.modelID,
            [
              "Orchestrator compaction checkpoint:",
              `- Planner completed plan for ${inputTrace}.`,
              `- Parallel worker base-researcher settled with exact evidence ${researcherTrace}.`,
              `- Parallel worker base-developer settled with exact evidence ${developerTrace}.`,
              "- Next remaining workflow node: base-tester verification, then complete_task. Do not re-dispatch completed workers.",
            ].join("\n"),
          )
        }

        if (tools.length === 0) {
          return sseText(reqID, target.modelID, "Parallel squad stress task")
        }

        taskID ||= Database.use((db) => db.select().from(EngineTaskTable).get())!.id

        // Orchestrator turns (identified by dispatch_agents tool surface).
        if (tools.includes("dispatch_agents")) {
          if (taskLifecycleProjection(taskID).status !== "active") {
            return sseToolCall(reqID, target.modelID, `no_action_${orchestratorStep}`, "no_action", {
              observed_task: noActionTaskObservation(taskLifecycleProjection(taskID)),
              reason: "Task already reached terminal completed status.",
            })
          }

          orchestratorStep += 1
          const serialized = JSON.stringify(body.messages ?? [])
          const lineages = listDispatchLineage(taskID)

          // Step 1: Dispatch base-planner (root of planner-parallel-delivery).
          if (orchestratorStep === 1) {
            return sseToolCall(reqID, target.modelID, "dispatch_planner", "dispatch_agents", {
              team: [
                {
                  name: "planner",
                  target: "base-planner",
                  responsibility: "Partition input into research and implementation work",
                  boundary: "Read squad-input.txt only",
                  expected_result: "Bounded parallel execution plan",
                  depends_on: [],
                },
              ],
              dispatches: [
                {
                  dispatch: {
                    target: "base-planner",
                    work_scope: { kind: "task" },
                    turn: {
                      kind: "initial",
                      workflow_subject: {
                        kind: "virtual_workflow",
                        workflow_id: "planner-parallel-delivery",
                        node_id: "base-planner",
                      },
                      use_worktree: false,
                      input: {
                        goal_ids: [],
                        instruction: `Read ${inputPath} and publish the bounded parallel partition for ${inputTrace}.`,
                        reason: "Plan parallel specialist frontier.",
                      },
                    },
                  },
                },
              ],
            })
          }

          // Step 2: Launch PARALLEL 2-member frontier (base-researcher + base-developer) in one dispatch_agents call!
          if (orchestratorStep === 2) {
            return sseToolCall(reqID, target.modelID, "dispatch_parallel_pair", "dispatch_agents", {
              team: [
                {
                  name: "researcher",
                  target: "base-researcher",
                  responsibility: "Produce heavy evidence research report",
                  boundary: "Read-only evidence inspection",
                  expected_result: "Research report carrying exact trace",
                  depends_on: ["base-planner"],
                },
                {
                  name: "developer",
                  target: "base-developer",
                  responsibility: "Produce heavy implementation report",
                  boundary: "Task workspace implementation",
                  expected_result: "Implementation report carrying exact trace",
                  depends_on: ["base-planner"],
                },
              ],
              dispatches: [
                {
                  dispatch: {
                    target: "base-researcher",
                    work_scope: { kind: "task" },
                    turn: {
                      kind: "initial",
                      workflow_subject: {
                        kind: "virtual_workflow",
                        workflow_id: "planner-parallel-delivery",
                        node_id: "base-researcher",
                      },
                      use_worktree: false,
                      input: {
                        question: `Inspect ${inputPath} and report ${researcherTrace} with full evidence details.`,
                        reason: "Parallel research partition.",
                      },
                    },
                  },
                },
                {
                  dispatch: {
                    target: "base-developer",
                    work_scope: { kind: "task" },
                    turn: {
                      kind: "initial",
                      workflow_subject: {
                        kind: "virtual_workflow",
                        workflow_id: "planner-parallel-delivery",
                        node_id: "base-developer",
                      },
                      use_worktree: false,
                      input: {
                        goal_ids: [],
                        request: `Implement verification notes for ${inputTrace} and report ${developerTrace}.`,
                        reason: "Parallel implementation partition.",
                      },
                    },
                  },
                },
              ],
            })
          }

          // Step 3: Read BOTH parallel workers' heavy outputs and trigger Orchestrator auto-compaction via high usage.
          if (orchestratorStep === 3) {
            const parallelLineages = lineages.filter(
              (item) =>
                item.payload.target_agent_id === "base-researcher" ||
                item.payload.target_agent_id === "base-developer",
            )
            const sources = parallelLineages.map((item) => {
              const outcome = findDispatchSettlementByDispatchID({ taskID, dispatchID: item.dispatchID })!.payload
                .outcome
              if (!("final_message_id" in outcome)) throw new Error(`Expected worker message: ${outcome.kind}`)
              return { kind: "dispatch_result", message_id: outcome.final_message_id }
            })
            return sseToolCall(reqID, target.modelID, "read_parallel_results", "read_agent_message", { sources }, {
              prefixText: "Synthesizing heavy parallel worker outputs before compaction. ".repeat(500),
              usage: { prompt_tokens: 240_000, completion_tokens: 96, total_tokens: 240_096 },
            })
          }

          // Step 4: First post-compaction step -> simulate mid-stream interruption right before dispatching tester!
          if (orchestratorStep === 4 && !interruptedOnce) {
            interruptedOnce = true
            targetsAtInterruption = lineages.map((item) => item.payload.target_agent_id).toSorted()
            const encoder = new TextEncoder()
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  encoder.encode(
                    sseChunk(
                      reqID,
                      target.modelID,
                      { role: "assistant", content: "Post-compaction orchestrator partial chunk before interruption..." },
                      null,
                    ),
                  ),
                )
                setTimeout(() => {
                  activeAttemptAbort?.abort(new Error("Simulated post-compaction Orchestrator interruption"))
                  try {
                    controller.close()
                  } catch {}
                }, 40)
              },
            })
            return new Response(stream, { headers: { "content-type": "text/event-stream" } })
          }

          // Step 5 (Recovered Attempt 2): Verify compacted checkpoint preserved BOTH parallel worker traces
          // and dispatch ONLY the remaining base-tester node (zero duplicate planner/researcher/developer dispatches).
          if (orchestratorStep === 5) {
            recoveredOrchestratorBodies.push(serialized)
            return sseToolCall(reqID, target.modelID, "dispatch_tester_after_recovery", "dispatch_agents", {
              team: [
                {
                  name: "tester",
                  target: "base-tester",
                  responsibility: "Verify settled parallel outputs after Orchestrator recovery",
                  boundary: "Read-only verification",
                  expected_result: "Independent criterion-by-criterion verification",
                  depends_on: ["base-developer"],
                },
              ],
              dispatches: [
                {
                  dispatch: {
                    target: "base-tester",
                    work_scope: { kind: "task" },
                    turn: {
                      kind: "initial",
                      workflow_subject: {
                        kind: "virtual_workflow",
                        workflow_id: "planner-parallel-delivery",
                        node_id: "base-tester",
                      },
                      use_worktree: false,
                      input: {
                        goal_ids: [],
                        instruction: `Verify ${researcherTrace} and ${developerTrace} and emit ${testerTrace}.`,
                        reason: "Post-recovery independent verification.",
                      },
                    },
                  },
                },
              ],
            })
          }

          // Step 6: Read base-tester's verification message before completing the Task.
          if (orchestratorStep === 6) {
            const tester = lineages.find((item) => item.payload.target_agent_id === "base-tester")!
            const outcome = findDispatchSettlementByDispatchID({ taskID, dispatchID: tester.dispatchID })!.payload
              .outcome
            if (!("final_message_id" in outcome)) throw new Error(`Expected tester message: ${outcome.kind}`)
            return sseToolCall(reqID, target.modelID, "read_tester_result", "read_agent_message", {
              sources: [{ kind: "dispatch_result", message_id: outcome.final_message_id }],
            })
          }

          // Step 7: Complete the Task referencing orchestrator + all settled worker messages.
          if (orchestratorStep === 7) {
            const tester = lineages.find((item) => item.payload.target_agent_id === "base-tester")!
            const researcher = lineages.find((item) => item.payload.target_agent_id === "base-researcher")!
            const developer = lineages.find((item) => item.payload.target_agent_id === "base-developer")!
            const evidenceLocators: Array<Record<string, string>> = [
              { source: "session", session_id: tester.payload.orchestrator_session_id },
            ]
            for (const member of [researcher, developer, tester]) {
              const outcome = findDispatchSettlementByDispatchID({ taskID, dispatchID: member.dispatchID })!.payload
                .outcome
              if (!("final_message_id" in outcome)) throw new Error(`Expected worker message: ${outcome.kind}`)
              evidenceLocators.push({
                source: "session_message",
                session_id: member.payload.child_session_id,
                message_id: outcome.final_message_id,
              })
            }
            return sseToolCall(reqID, target.modelID, "complete_squad_task", "manage_task", {
              action: "complete_task",
              summary: `Parallel squad completed cleanly after compaction and interruption recovery (${researcherTrace}, ${developerTrace}, ${testerTrace}).`,
              workflow_id: "planner-parallel-delivery",
              evidence_locators: evidenceLocators,
              deliverable_artifact_locators: [],
              accepted_delivery_slice_revision_ids: [],
            })
          }

          const lastTool = (body.messages ?? []).findLast((m: any) => m.role === "tool")
          throw new Error(
            `Unexpected Orchestrator step ${orchestratorStep}; lastTool=${String(lastTool?.content ?? "").slice(0, 800)}`,
          )
        }

        // Delegated Squad Worker turns (base-planner, base-researcher, base-developer, base-tester).
        workerCallCount += 1
        const promptText = JSON.stringify(body.messages ?? [])
        if (promptText.includes(researcherTrace)) {
          return sseText(
            reqID,
            target.modelID,
            `Researcher heavy report (${researcherTrace}):\n` + "research-evidence-block-0123456789\n".repeat(1400),
          )
        }
        if (promptText.includes(developerTrace)) {
          return sseText(
            reqID,
            target.modelID,
            `Developer heavy report (${developerTrace}):\n` + "developer-implementation-block-9876543210\n".repeat(1400),
          )
        }
        if (promptText.includes(testerTrace)) {
          return sseText(
            reqID,
            target.modelID,
            `Tester verification passed (${testerTrace}): verified ${researcherTrace} and ${developerTrace}.`,
          )
        }
        return sseText(
          reqID,
          target.modelID,
          `Planner bounded parallel plan for ${inputTrace}: assign base-researcher and base-developer in parallel, then base-tester.`,
        )
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            small_model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            prompt_profile: { active: "base" },
            permission_mode: "full_access",
            compaction: { tail_turns: 0 },
            provider: {
              [target.providerID]: {
                name: "Squad stress transport",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Squad Stress Model",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 1_000_000, output: 16_000 },
                  },
                },
              },
            },
          })
          await Auth.set(target.providerID, { type: "api", key: "squad-stress-key" })

          let attempts = 0
          using _runner = IngressTestHooks.replaceTaskIngressRunner({
            runner: async (input) => {
              attempts += 1
              const localAbort = new AbortController()
              activeAttemptAbort = localAbort
              const combined = AbortSignal.any([input.signal, localAbort.signal])
              return {
                finalMessageID: await Orchestrator.processTask(
                  input.taskID,
                  input.event,
                  combined,
                  input.wakeID,
                  input.activationID,
                  input.predecessorID,
                ),
              }
            },
          })

          taskID = await EngineService.createTask(
            {
              requestID: Identifier.ascending("artifact"),
              title: "Parallel Squad compaction + interruption recovery stress",
              request: `Run planner-parallel-delivery over ${inputPath}, preserve all worker evidence through compaction and interruption, and verify cleanly.`,
              productPillar: "work",
              promptProfile: "base",
              model: `${target.providerID}/${target.modelID}`,
            },
            { actor: "user" },
          )

          // Drive planner -> parallel researcher+developer -> read -> compaction -> interruption -> recovery -> tester -> complete_task.
          for (let round = 0; round < 10 && taskLifecycleProjection(taskID).status !== "completed"; round++) {
            await waitForIngressDeliveryHooksForTest()
            await waitForDetachedDispatchPipelinesForTest()
            if (interruptedOnce && taskLifecycleProjection(taskID).status === "active") {
              await reconcileTaskControlPlane(taskID)
            }
          }
          await Database.awaitEffectIdle(30_000)

          // Verify interruption occurred AFTER compaction and AFTER all 3 prior workers settled!
          expect(interruptedOnce).toBe(true)
          expect(compactionCalls).toBeGreaterThanOrEqual(1)
          expect(targetsAtInterruption).toEqual(["base-developer", "base-planner", "base-researcher"])

          // Verify clean convergence to completed with ZERO duplicate dispatches!
          expect(attempts).toBeGreaterThanOrEqual(2)
          expect(taskLifecycleProjection(taskID)).toMatchObject({ status: "completed", epoch: 1 })
          const afterRecovery = listDispatchLineage(taskID)
          expect(afterRecovery.map((item) => item.payload.target_agent_id).toSorted()).toEqual([
            "base-developer",
            "base-planner",
            "base-researcher",
            "base-tester",
          ])
          expect(new Set(afterRecovery.map((item) => item.payload.child_session_id)).size).toBe(4)
          expect(workerCallCount).toBe(4)

          // Recovered Orchestrator request carried BOTH parallel worker traces across the compaction checkpoint.
          expect(recoveredOrchestratorBodies).toHaveLength(1)
          expect(recoveredOrchestratorBodies[0]).toContain(researcherTrace)
          expect(recoveredOrchestratorBodies[0]).toContain(developerTrace)
        },
      })
    } finally {
      server.stop(true)
    }
  }, 150_000)
})
