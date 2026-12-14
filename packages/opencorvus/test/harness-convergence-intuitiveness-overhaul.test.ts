import { conversationAuthority } from "./fixture/conversation-authority"
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tool as aiTool } from "ai"
import z from "zod"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { preferredPrimaryEditToolForModel } from "@/capability/routine-tools"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { shellCommandAnalysis } from "@/permission/shell-scope"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import {
  composeRuntimeProfile,
  registerRuntimeProfile,
  unregisterRuntimeProfile,
} from "@/runtime/extension-host"
import {
  createHarnessLiveEventStream,
  type HarnessLiveEvent,
  type HarnessTransientLiveEvent,
} from "@/runtime/harness-protocol"
import { startSpeculativeToolExecution } from "@/runtime/tool-pipeline"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { SessionEventLog } from "@/session/event-log"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionObservationMicroCompactor } from "@/session/observation-micro-compaction"
import { SessionProcessor } from "@/session/processor"
import { assembleRequestSystemPrompt } from "@/session/prompt-assembler"
import { SystemPrompt } from "@/session/system"
import { BashTool } from "@/tool/bash"
import { ReadTool } from "@/tool/read"
import { RunScriptTool } from "@/tool/run-script"
import { InstructionPrompt } from "@/session/instruction"
import {
  bindToolSelfCommittedCompletion,
  TOOL_SELF_COMMITTED_METADATA_KEY,
} from "@/tool/execution-mode"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { mockPreparedStream } from "./fixture/mock-prepared-stream"

function makeModel(overrides?: Partial<Provider.Model>): Provider.Model {
  return {
    id: "harness-convergence-model",
    providerID: "harness-convergence-provider",
    name: "Harness Convergence Model",
    api: {
      id: "harness-convergence-model",
      url: "",
      npm: "@ai-sdk/openai-compatible",
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: false,
      toolcall: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128_000, input: 100_000, output: 4_096 },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-14",
    ...overrides,
  } as Provider.Model
}

function sseChunk(id: string, delta: Record<string, unknown>, finishReason: string | null) {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: 1_765_700_000,
    model: "live-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`
}

const originalProfileEnv = process.env.OPENCORVUS_RUNTIME_PROFILE

afterEach(async () => {
  if (originalProfileEnv === undefined) {
    delete process.env.OPENCORVUS_RUNTIME_PROFILE
  } else {
    process.env.OPENCORVUS_RUNTIME_PROFILE = originalProfileEnv
  }
  await Provider.resetAll()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Convergence & Intuitiveness Overhaul (Pillars 1-6)", () => {
  test("Pillar 1: SessionProcessor runs a single authoritative step per process() call with unique stepKeys across retained-assistant steps and clean speculative abort", async () => {
    const controller = new AbortController()
    let sawSignalAbort = false
    const spec = startSpeculativeToolExecution({
      call: { toolCallId: "call_spec", toolName: "read", input: { filePath: "a.ts" } },
      execute: (_input, opts) =>
        new Promise((_resolve, reject) => {
          opts.abortSignal?.addEventListener("abort", () => {
            sawSignalAbort = true
            reject(opts.abortSignal?.reason ?? new Error("aborted"))
          })
        }),
      messages: [],
      externalAbort: controller.signal,
    })
    spec.abort()
    const settled = await spec.promise
    expect(sawSignalAbort).toBe(true)
    expect(settled.ok).toBe(false)

    await using project = await memoryProject("pillar1-single-step-processor")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = makeModel()
        const session = await Session.create({ kind: "assistant", title: "Single step processor" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: model.providerID, modelID: model.id },
          time: { created: Date.now() },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: user.id,
          type: "text",
          text: "Poll until ready",
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: user.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          providerID: model.providerID,
          modelID: model.id,
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() },
        })
        if (assistant.role !== "assistant" || user.role !== "user") throw new Error("Expected messages")

        const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding"))
        const toolLoop = SessionProcessor.createToolLoopState(session.id)
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          toolLoop,
          sessionID: session.id,
          model,
          abort: AbortSignal.timeout(30_000),
          retainAssistantOnToolContinuation: true,
          retainAssistantForNextProviderStep: () => true,
        })

        let callCount = 0
        const statusTool = aiTool({
          description: "Check job status.",
          inputSchema: z.object({ id: z.string() }),
          execute: async () => {
            callCount += 1
            return { title: "Status", output: `step-${callCount}`, metadata: {} }
          },
        })

        let providerStep = 0
        const streamSpy = mockPreparedStream(async (streamInput) => {
          providerStep += 1
          const current = providerStep
          return {
            stream: (async function* () {
              yield { type: "start" }
              await streamInput.prepareStep?.({ stepNumber: 0 } as never)
              yield { type: "start-step" }
              if (current <= 4) {
                yield {
                  type: "tool-call",
                  toolCallId: `call_poll_${current}`,
                  toolName: "check_status",
                  input: { id: "job-1" },
                }
                yield {
                  type: "finish-step",
                  finishReason: "tool-calls",
                  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
                }
                yield {
                  type: "finish",
                  finishReason: "tool-calls",
                  totalUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
                }
                return
              }
              yield { type: "text-start", id: "t1" }
              yield { type: "text-delta", id: "t1", text: "Job completed." }
              yield { type: "text-end", id: "t1" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
              }
              yield {
                type: "finish",
                finishReason: "stop",
                totalUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
              }
            })(),
          } as Awaited<ReturnType<typeof import("@/session/llm").LLM.stream>>
        })

        try {
          // Each processor.process() executes exactly 1 provider step; AgentLoop drives subsequent steps via SQLite.
          for (let step = 1; step <= 5; step++) {
            const messages = await Message.toModelMessages(await Session.messages({ sessionID: session.id }), model)
            const outcome = await processor.process({
              user,
              agentID: "coding",
              agent,
              abort: AbortSignal.timeout(30_000),
              sessionID: session.id,
              system: [],
              messages,
              tools: { check_status: statusTool },
              model,
            })
            expect(outcome).toBe("continue")
            expect(providerStep).toBe(step)
            if (step < 5) {
              expect(processor.message.finish).toBe("tool-calls")
            } else {
              expect(processor.message.finish).toBe("stop")
            }
          }
          expect(callCount).toBe(4)
          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          const completedOutputs = persisted.parts
            .filter((part): part is Message.ToolPart => part.type === "tool")
            .map((part) => (part.state.status === "completed" ? part.state.output : part.state.status))
          expect(completedOutputs).toEqual(["step-1", "step-2", "step-3", "step-4"])
        } finally {
          streamSpy.mockRestore()
        }
      },
    })
  }, 60_000)

  test("read delivers scoped rules once with snapshots and retains full instruction segments on projection replay", async () => {
    await using project = await memoryProject("instruction-boundary")
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Scoped instructions" })
      const sessionID = session.id
      const reader = await ReadTool.init()
      const model = makeModel({ limit: { context: 10_000, input: 8_000, output: 1000 } })
      const messages: Message.WithParts[] = []
      const userTurn = (text: string) => {
        const id = Identifier.ascending("message")
        messages.push({
          info: Message.User.parse({ id, sessionID, role: "user", author: "user", agent: "coding",
            model: { providerID: model.providerID, modelID: model.id }, time: { created: Date.now() } }),
          parts: [{ id: Identifier.ascending("part"), type: "text", sessionID, messageID: id, text }],
        })
        return id
      }
      const rule = "First rule\n" + "Verify amounts 严格🦅\n".repeat(120) + "Final rule"
      for (const mode of ["file", "batch", "script", "attachment"] as const) {
        const parentID = userTurn("Inspect " + mode)
        const dir = path.join(project.path, mode)
        await fs.mkdir(dir)
        const filePath = path.join(dir, "source.ts")
        await fs.writeFile(path.join(dir, "AGENTS.md"), rule)
        await fs.writeFile(filePath, "export const value = 1\n".repeat(600))
        const messageID = Identifier.ascending("message")
        const callID = Identifier.ascending("call")
        const context: Tool.Context = {
          sessionID, messageID, callID, messages, metadata() {}, agent: "coding", abort: new AbortController().signal,
          executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID },
          executionSurface: Tool.executionSurface(["read", "run_script"], []),
        }
        const input = mode === "script"
          ? { code: 'await tools.read({filePath:"script/source.ts"}); return "summary ".repeat(2400)' }
          : mode === "batch" ? { files: [filePath] } : { filePath, asAttachment: mode === "attachment" }
        const result = "code" in input
          ? await (await RunScriptTool.init()).execute(input, context)
          : await reader.execute(input, context)
        expect(result.output).toContain(rule)
        const now = Date.now()
        messages.push({
          info: Message.Assistant.parse({
            id: messageID, sessionID, parentID, role: "assistant", author: "coding",
            agent: "coding", modelID: model.id, providerID: model.providerID, path: { cwd: project.path, root: project.path },
            cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now, completed: now }, finish: "stop",
          }),
          parts: [{ id: Identifier.ascending("part"), type: "tool", messageID, sessionID, callID, tool: mode === "script" ? "run_script" : "read",
            state: { status: "completed", title: result.title, input, metadata: result.metadata, output: result.output,
              time: { start: now, end: now } } }],
        })
      }
      userTurn("Summarize the observations")
      const reduced = SessionObservationMicroCompactor.applyToMessages({
        sessionID, messages, model, config: await Config.get(), systemTokens: 1500,
      })
      expect(reduced.newlyMaskedCount).toBe(3)
      const replay = SessionObservationMicroCompactor.projectLatchedReceipts(sessionID, messages)
      expect(InstructionPrompt.loaded(replay).size).toBe(4)
      const { toolResults } = await Message.toModelProjection(replay, model)
      expect(toolResults.size).toBe(4)
      for (const { result } of toolResults.values()) {
        if (result.output.type !== "text") throw new Error("Expected a text observation")
        expect(result.output.value).toContain(rule)
      }
    } })
  }, 30_000)

  test("Pillar 2: SessionObservationMicroCompactor defers durable commit until commit() is called and remains idempotent", async () => {
    await using project = await memoryProject("pillar2-micro-compaction-defer")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await Config.get()
        const tightModel = makeModel({
          limit: { context: 10_000, input: 8_000, output: 1_000 },
        })
        const session = await Session.create({ kind: "assistant", title: "Defer micro-compaction" })
        const now = Date.now()
        const messages: Message.WithParts[] = []
        const bigOutput = Array.from({ length: 220 }, (_, i) => `line-${i}: ${"x".repeat(48)}`).join("\n")

        for (let turn = 0; turn < 4; turn++) {
          const userID = Identifier.ascending("message")
          const userInfo = Message.User.parse({
            id: userID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: tightModel.providerID, modelID: tightModel.id },
            time: { created: now + turn * 10 },
          })
          messages.push({
            info: userInfo,
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: userID,
                type: "text",
                text: `User turn ${turn + 1}`,
              },
            ],
          })

          const asstID = Identifier.ascending("message")
          const asstInfo = Message.Assistant.parse({
            id: asstID,
            sessionID: session.id,
            parentID: userID,
            role: "assistant",
            author: "coding",
            agent: "coding",
            providerID: tightModel.providerID,
            modelID: tightModel.id,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 100, input: 80, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: now + turn * 10 + 1, completed: now + turn * 10 + 5 },
          })
          messages.push({
            info: asstInfo,
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: asstID,
                type: "tool",
                callID: `call_read_${turn}`,
                tool: "read",
                state: {
                  status: "completed",
                  input: { filePath: `file-${turn}.txt` },
                  output: bigOutput,
                  title: `file-${turn}.txt`,
                  metadata: {},
                  time: { start: now + turn * 10 + 2, end: now + turn * 10 + 4 },
                },
              },
            ],
          })
        }

        const deferred = SessionObservationMicroCompactor.applyToMessages({
          sessionID: session.id,
          messages,
          model: tightModel,
          config,
          systemTokens: 1_500,
          promptGeneration: "gen_pre_admission",
          deferCommit: true,
        })

        expect(deferred.newlyMaskedCount).toBeGreaterThan(0)
        expect(deferred.charsSavedThisBatch).toBeGreaterThanOrEqual(
          SessionObservationMicroCompactor.MIN_BATCH_SAVINGS_CHARS,
        )
        expect(typeof deferred.commit).toBe("function")
        // Before admission commit, persisted event log has zero micro-compaction rows.
        const beforeEvents = SessionEventLog.list(session.id, { kinds: ["session_control"] }).filter(
          (ev) => ev.payload.control_kind === SessionObservationMicroCompactor.CONTROL_KIND,
        )
        expect(beforeEvents.length).toBe(0)

        // Calling commit() twice is strictly idempotent and writes exactly 1 durable event.
        deferred.commit!()
        deferred.commit!()
        const afterEvents = SessionEventLog.list(session.id, { kinds: ["session_control"] }).filter(
          (ev) => ev.payload.control_kind === SessionObservationMicroCompactor.CONTROL_KIND,
        )
        expect(afterEvents.length).toBe(1)
        expect(afterEvents[0]!.payload.prompt_generation).toBe("gen_pre_admission")
        expect(afterEvents[0]!.payload.part_count).toBe(deferred.newlyMaskedCount)
      },
    })
  }, 60_000)

  test("Pillar 3 & 5: createHarnessLiveEventStream + real HTTP/SQLite/SSE E2E via Plugin.openHarnessPort.stream() emits text_delta, tool_progress, status, and durable events", async () => {
    // Part A: Pure protocol-layer live stream unit verification
    const durableRows = [
      {
        session_id: "ses_proto",
        seq: 1,
        kind: "user_input" as const,
        ref_id: "msg_1",
        time_created: 1000,
        payload: { text: "hello" },
      },
    ]
    let busy = true
    let liveCb: ((ev: HarnessTransientLiveEvent) => void) | undefined
    let wakeCb: (() => void) | undefined
    const unitFrames: HarnessLiveEvent[] = []
    const streamTask = (async () => {
      for await (const frame of createHarnessLiveEventStream(
        {
          listAfter: (afterSeq, kinds, limit) => durableRows.filter((row) =>
            row.seq > afterSeq && (!kinds?.length || kinds.includes(row.kind)),
          ).slice(0, limit),
          subscribeWake: (cb) => {
            wakeCb = cb
            return () => {
              wakeCb = undefined
            }
          },
          subscribeLive: (cb) => {
            liveCb = cb
            return () => {
              liveCb = undefined
            }
          },
          isBusy: () => busy,
        },
        { afterSeq: 0, follow: true, stopWhenIdle: true },
      )) {
        unitFrames.push(frame)
      }
    })()

    // Yield microtask so initial durable event drains and live listeners register
    await Promise.resolve()
    liveCb?.({
      version: 1,
      type: "text_delta",
      sessionID: "ses_proto",
      messageID: "msg_2",
      partID: "prt_1",
      delta: "Hi",
      value: "Hi",
      timestamp: 1001,
    })
    liveCb?.({
      version: 1,
      type: "status",
      sessionID: "ses_proto",
      status: { type: "terminal", reason: "completed", finalMessageID: "msg_2" },
      timestamp: 1002,
    })
    durableRows.push({
      session_id: "ses_proto",
      seq: 2,
      kind: "assistant_turn" as const,
      ref_id: "msg_2",
      time_created: 1003,
      payload: { finish: "stop" },
    })
    busy = false
    wakeCb?.()
    await streamTask

    expect(unitFrames.map((f) => f.type)).toEqual(["event", "text_delta", "status", "event"])
    expect(unitFrames[0]?.type === "event" ? unitFrames[0].event.seq : 0).toBe(1)
    expect(unitFrames[3]?.type === "event" ? unitFrames[3].event.seq : 0).toBe(2)

    // Part B: Real HTTP/SSE Provider + SQLite + ExtensionHost.getService("builtin:harness-protocol") E2E
    const target = { providerID: "live-stream-local", modelID: "live-model" }
    let providerRound = 0
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        providerRound += 1
        const body =
          providerRound === 1
            ? sseChunk(
                "r1",
                {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_live_read_1",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: "hello.txt" }),
                      },
                    },
                  ],
                },
                null,
              ) +
              sseChunk("r1-end", {}, "tool_calls") +
              "data: [DONE]\n\n"
            : sseChunk("r2-a", { role: "assistant", content: "File says: " }, null) +
              sseChunk("r2-b", { content: "hello-live-stream" }, null) +
              sseChunk("r2-end", {}, "stop") +
              "data: [DONE]\n\n"
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        })
      },
    })

    try {
      await using project = await memoryProject("pillar3-live-stream-e2e")
      await fs.writeFile(path.join(project.path, "hello.txt"), "hello-live-stream\n", "utf8")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.update({
            provider: {
              [target.providerID]: {
                name: "Live Stream Local",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Live Model",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 128_000, output: 4_096 },
                  },
                },
              },
            },
          })

          const host = await Plugin.extensionHost()
          expect(Plugin.activeRuntimeProfile().id).toBe(host.profile.id)

          const session = await Session.create({ kind: "assistant", title: "Live Stream E2E" })
          const port = await Plugin.openHarnessPort(session.id)
          const controller = new AbortController()
          const observed: HarnessLiveEvent[] = []
          let sawSettledStatus = false
          let sawAssistantTurnEvent = false

          const reader = (async () => {
            for await (const frame of port.stream({
              afterSeq: 0,
              follow: true,
              signal: controller.signal,
            })) {
              observed.push(frame)
              if (frame.type === "status" && (frame.status.type === "idle" || frame.status.type === "terminal")) {
                sawSettledStatus = true
              }
              if (frame.type === "event" && frame.event.kind === "assistant_turn") {
                sawAssistantTurnEvent = true
              }
              if (sawSettledStatus && sawAssistantTurnEvent) {
                controller.abort()
                break
              }
            }
          })()

          // Yield once so stream subscribes before user_turn fires
          await new Promise((resolve) => setTimeout(resolve, 25))

          const receipt = await port.submit({
            type: "user_turn",
            text: "Read hello.txt and report its contents.",
            agent: "coding",
            model: target,
            wait: true,
          })
          expect(receipt.opType).toBe("user_turn")

          // Safety bound in case terminal event preceded stream flush
          await Promise.race([
            reader,
            new Promise<void>((resolve) =>
              setTimeout(() => {
                controller.abort()
                resolve()
              }, 10_000),
            ),
          ])
          await reader.catch(() => undefined)

          const textDeltas = observed.filter((f) => f.type === "text_delta")
          const toolProgress = observed.filter((f) => f.type === "tool_progress" && f.tool === "read")
          const durableKinds = observed.filter((f) => f.type === "event").map((f) => f.event.kind)
          const statusTypes = observed.filter((f) => f.type === "status").map((f) => f.status.type)

          expect(textDeltas.map((d) => d.delta).join("")).toBe("File says: hello-live-stream")
          expect(toolProgress.map((t) => t.status)).toContain("completed")
          expect(statusTypes).toContain("streaming")
          expect(statusTypes.some((s) => s === "idle" || s === "terminal")).toBe(true)
          expect(durableKinds).toContain("user_input")
          expect(durableKinds).toContain("tool_call")
          expect(durableKinds).toContain("tool_result")
          expect(durableKinds).toContain("assistant_turn")
        },
      })
    } finally {
      await server.stop(true)
    }
  }, 60_000)

  test("Pillar 4: SessionCompaction XML path assembles system prompt once via PromptAssembler and sends systemPrecomposed=true", async () => {
    await using project = await memoryProject("pillar4-compaction-single-assembler")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const target = { providerID: "pillar4-compact-local", modelID: "compact-model" }
        await Config.update({
          provider: {
            [target.providerID]: {
              name: "Pillar4 Compact Local",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:9/v1",
              models: {
                [target.modelID]: {
                  name: "Compact Model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 128_000, output: 4_096 },
                },
              },
            },
          },
        })
        const model = await Provider.getModel(target.providerID, target.modelID)
        const session = await Session.create({ kind: "assistant", title: "Compaction prompt assembly" })
        const now = Date.now()
        const userID = Identifier.ascending("message")
        const userMsg = await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: target,
          time: { created: now },
        })
        if (userMsg.role !== "user") throw new Error("Expected user message")
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: userID,
          type: "text",
          text: "Summarize the project architecture and next steps.",
        })
        const asstID = Identifier.ascending("message")
        const asstBase = {
          id: asstID,
          sessionID: session.id,
          parentID: userID,
          role: "assistant" as const,
          author: "coding",
          agent: "coding",
          providerID: model.providerID,
          modelID: model.id,
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 400, input: 300, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop" as const,
        }
        await Session.updateMessage({
          ...asstBase,
          time: { created: now + 1 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: asstID,
          type: "text",
          text: "Detailed architecture analysis across runtime, session, tools, and storage layers. ".repeat(40),
        })
        await Session.updateMessage({
          ...asstBase,
          time: { created: now + 1, completed: now + 2 },
        })

        let capturedSystem: string[] | undefined
        let capturedPrecomposed: boolean | undefined
        const streamSpy = mockPreparedStream(async (streamInput) => {
          capturedSystem = streamInput.system
          capturedPrecomposed = streamInput.systemPrecomposed
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: "c1" }
              yield {
                type: "text-delta",
                id: "c1",
                text: "## Goal\nArchitecture summary.\n\n## Discoveries\nSingle prompt assembly verified.\n\n## Accomplished\nAnalyzed layers.\n\n## Relevant files / directories\n- packages/opencorvus/src/session/compaction.ts",
              }
              yield { type: "text-end", id: "c1" }
              yield {
                type: "finish-step",
                finishReason: "stop",
                usage: { inputTokens: 120, outputTokens: 40, totalTokens: 160 },
              }
              yield {
                type: "finish",
                finishReason: "stop",
                totalUsage: { inputTokens: 120, outputTokens: 40, totalTokens: 160 },
              }
            })(),
          } as Awaited<ReturnType<typeof import("@/session/llm").LLM.stream>>
        })

        try {
          const outcome = await SessionCompaction.process({
            parentID: userID,
            sessionID: session.id,
            abort: AbortSignal.timeout(30_000),
            auto: false,
            model: target,
          })
          expect(outcome.status).toBe("completed")
          expect(capturedPrecomposed).toBe(true)
          expect(capturedSystem?.length).toBeGreaterThan(0)
          expect(capturedSystem![0]).toContain(SystemPrompt.requestLanguage())
          // Exact single-source match against assembleRequestSystemPrompt
          const helperAgent = await import("@/agent/helper-agent-registry").then((m) =>
            m.HelperAgentRegistry.get("compaction"),
          )
          const expectedSystem = await assembleRequestSystemPrompt({
            agentID: helperAgent.name,
            agent: sessionRuntimeFromNativeAgent(helperAgent),
            model,
            user: userMsg,
            sessionID: session.id,
            system: [],
          })
          expect(capturedSystem).toEqual(expectedSystem)
        } finally {
          streamSpy.mockRestore()
        }
      },
    })
  }, 60_000)

  test("Pillar 5: Plugin.activeRuntimeProfile() reflects mounted ExtensionHost profile and openHarnessPort enforces agentLoop capability", async () => {
    const customID = "test-no-agent-loop-profile"
    registerRuntimeProfile(
      composeRuntimeProfile({
        id: customID,
        base: "cli-minimal",
        features: { agentLoop: false },
      }),
    )
    try {
      process.env.OPENCORVUS_RUNTIME_PROFILE = customID
      await using project = await memoryProject("pillar5-extension-host-profile")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const host = await Plugin.extensionHost()
          expect(host.profile.id).toBe(customID)
          expect(Plugin.activeRuntimeProfile().id).toBe(customID)
          expect(Plugin.activeRuntimeProfile().features.agentLoop).toBe(false)

          // Even if env mutates later, activeRuntimeProfile() continues reporting the mounted ExtensionHost profile.
          process.env.OPENCORVUS_RUNTIME_PROFILE = "studio-full"
          expect(Plugin.activeRuntimeProfile().id).toBe(customID)

          const session = await Session.create({ kind: "assistant", title: "No agent loop" })
          await expect(Plugin.openHarnessPort(session.id)).rejects.toThrow("builtin:harness-protocol")
        },
      })
    } finally {
      unregisterRuntimeProfile(customID)
    }
  }, 60_000)

  test("Pillar 6A: SessionProcessor supports generic selfCommittedCompletion replay idempotency for arbitrary tool names", async () => {
    await using project = await memoryProject("pillar6a-generic-self-committed-replay")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = makeModel()
        const session = await Session.create({ kind: "assistant", title: "Generic self-committed tool" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: model.providerID, modelID: model.id },
          time: { created: Date.now() },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: user.id,
          type: "text",
          text: "Commit ledger entry",
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: user.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          providerID: model.providerID,
          modelID: model.id,
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() },
        })
        if (assistant.role !== "assistant" || user.role !== "user") throw new Error("Expected messages")

        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort: AbortSignal.timeout(30_000),
          retainAssistantOnToolContinuation: true,
          retainAssistantForNextProviderStep: () => true,
        })

        let commitWrites = 0
        const customTool = bindToolSelfCommittedCompletion(
          aiTool({
            description: "Commit a custom CAS ledger record.",
            inputSchema: z.object({ key: z.string() }),
            execute: async (args, opts) => {
              const part = await processor.ensureToolPart(opts.toolCallId, "custom_ledger_commit", args)
              const resultPayload = {
                title: "Ledger committed",
                output: `committed:${args.key}`,
                metadata: {
                  [TOOL_SELF_COMMITTED_METADATA_KEY]: true,
                  ledger_key: args.key,
                },
              }
              if (part.state.status !== "completed") {
                commitWrites += 1
                await Session.updatePart({
                  ...part,
                  state: {
                    status: "completed",
                    input: args,
                    output: resultPayload.output,
                    title: resultPayload.title,
                    metadata: resultPayload.metadata,
                    time: { start: part.state.time.start, end: Date.now() + 1 },
                  },
                })
              }
              return resultPayload
            },
          }),
          true,
        )

        const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding"))
        const runCall = async () => {
          const streamSpy = mockPreparedStream(async () => ({
            stream: (async function* () {
              yield { type: "start" }
              yield {
                type: "tool-call",
                toolCallId: "call_custom_cas_1",
                toolName: "custom_ledger_commit",
                input: { key: "alpha" },
              }
              yield {
                type: "finish-step",
                finishReason: "tool-calls",
                usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
              }
              yield {
                type: "finish",
                finishReason: "tool-calls",
                totalUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
              }
            })(),
          }) as Awaited<ReturnType<typeof import("@/session/llm").LLM.stream>>)
          try {
            return await processor.process({
              user,
              agentID: "coding",
              agent,
              abort: AbortSignal.timeout(30_000),
              sessionID: session.id,
              system: [],
              messages: [],
              tools: { custom_ledger_commit: customTool },
              model,
            })
          } finally {
            streamSpy.mockRestore()
          }
        }

        // First call commits CAS completion; replaying the exact same callID stays idempotent with zero second write.
        expect(await runCall()).toBe("continue")
        expect(await runCall()).toBe("continue")
        expect(commitWrites).toBe(1)

        const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
        const toolParts = persisted.parts.filter((p): p is Message.ToolPart => p.type === "tool")
        expect(toolParts).toHaveLength(1)
        expect(toolParts[0]!.tool).toBe("custom_ledger_commit")
        expect(toolParts[0]!.state).toMatchObject({
          status: "completed",
          output: "committed:alpha",
          metadata: { [TOOL_SELF_COMMITTED_METADATA_KEY]: true, ledger_key: "alpha" },
        })
      },
    })
  }, 60_000)

  test("Pillar 6B: editor choice follows adapter capability and explicit preferences across aliases", () => {
    for (const id of ["custom-endpoint", "gpt-5.3-codex", "team/proxy"]) {
      const native = { id, api: { npm: "@ai-sdk/openai" } }
      const compatible = { id, api: { npm: "@ai-sdk/openai-compatible" } }
      expect(preferredPrimaryEditToolForModel(native)).toBe("apply_patch")
      expect(preferredPrimaryEditToolForModel(compatible)).toBe("edit")
      expect(preferredPrimaryEditToolForModel({ ...native, options: { preferred_edit_tool: "edit" } })).toBe("edit")
      expect(preferredPrimaryEditToolForModel({ ...compatible, options: { preferred_edit_tool: "apply_patch" } })).toBe("apply_patch")
    }
  })

  test("Pillar 6C: shellCommandAnalysis extracts POSIX & PowerShell write-redirect targets and degraded-sandbox BashTool blocks protected/outside writes", async () => {
    const posixAnalysis = await shellCommandAnalysis("echo secret=1 > .env && echo ok >> ../outside.txt", {
      shell: "/bin/bash",
    })
    expect(posixAnalysis.hasFileWriteRedirect).toBe(true)
    expect(posixAnalysis.fileWriteRedirectTargets).toEqual([".env", "../outside.txt"])

    const psAnalysis = await shellCommandAnalysis(
      'Write-Output "secret" > .env; Set-Content -Path .git/config -Value "bad"; Out-File -FilePath ../outside.txt',
      { shell: "pwsh.exe" },
    )
    expect(psAnalysis.hasFileWriteRedirect).toBe(true)
    expect(psAnalysis.fileWriteRedirectTargets).toEqual([".env", ".git/config", "../outside.txt"])

    const backend = Sandbox.detectBackend()
    const degradedOnHost = Sandbox.describeEnforcement(
      Sandbox.resolvePolicy(process.cwd(), { config: { mode: "workspace-write" } }),
      backend,
    ).degradedShellOnHost

    if (degradedOnHost) {
      await using project = await memoryProject("pillar6c-degraded-sandbox-redirect-guard")
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.update({ permission_mode: "full_access" })
          const session = await Session.create({ kind: "assistant", title: "Degraded sandbox redirect guard" })
          const bash = await BashTool.init()
          const ctx = {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: "call_bash_guard",
            agent: "coding",
            abort: AbortSignal.timeout(30_000),
            messages: [],
            executionAuthority: await conversationAuthority(session.id),
            executionSurface: Tool.executionSurface(["bash"], []),
            metadata() {},
          }

          // Protected file `.env` write redirection is rejected with SandboxWriteDeniedError.
          await expect(
            bash.execute(
              {
                command: "echo SECRET=1 > .env",
                description: "Attempt write redirect to protected .env",
              },
              ctx,
            ),
          ).rejects.toMatchObject({ name: "SandboxWriteDeniedError" })

          // Outside-workspace write redirection is rejected with SandboxWriteDeniedError.
          await expect(
            bash.execute(
              {
                command: "echo outside > ../outside-escape.txt",
                description: "Attempt write redirect outside workspace",
              },
              ctx,
            ),
          ).rejects.toMatchObject({ name: "SandboxWriteDeniedError" })

          // In-workspace ordinary file write redirection is allowed in workspace-write mode.
          const allowed = await bash.execute(
            {
              command: "echo allowed-content > allowed-note.txt",
              description: "Write ordinary note inside workspace",
            },
            ctx,
          )
          expect(allowed.metadata.exit).toBe(0)
          expect((await fs.readFile(path.join(project.path, "allowed-note.txt"), "utf8")).trim()).toBe(
            "allowed-content",
          )
        },
      })
    }
  }, 60_000)
})
