import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tool, type ModelMessage } from "ai"
import { MockLanguageModelV3, simulateReadableStream } from "ai/test"
import z from "zod"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { AgentProfileRegistry } from "@/agent/profile"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { createHarnessGrantSet } from "@/capability/harness-projection"
import {
  CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS,
  deferredRoutineToolNames,
  preferredPrimaryEditToolForModel,
  routineToolRefs,
} from "@/capability/routine-tools"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { isSpeculativeStreamReadOnlyBuiltin } from "@/permission/invocation"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { resolveRuntimeProfile } from "@/runtime/extension-host"
import { Session } from "@/session"
import { LLM } from "@/session/llm"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { bindToolExecutionMode, ToolTurnExecutionCoordinator } from "@/tool/execution-mode"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

function makeModel(overrides: { providerID: string; id: string; npm: string; url?: string }) {
  return {
    id: overrides.id,
    providerID: overrides.providerID,
    name: overrides.id,
    api: {
      id: overrides.id,
      url: overrides.url ?? "",
      npm: overrides.npm,
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: true,
      toolcall: true,
      interleaved: false,
      input: { text: true, image: true, audio: false, video: false, pdf: true },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 256_000, output: 32_000 },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-01",
  } as any
}

function testProviderConfig(providerID: string, modelID: string, npm = "@ai-sdk/openai") {
  return {
    model: `${providerID}/${modelID}`,
    provider: {
      [providerID]: {
        name: providerID,
        npm,
        api: "http://127.0.0.1:1/v1",
        models: {
          [modelID]: {
            name: modelID,
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
            limit: { context: 256_000, output: 32_000 },
          },
        },
      },
    },
  }
}

afterEach(resetMemoryDatabase)

describe("Wave 4 P1 SOTA Harness Overhaul", () => {
  test("P1-1a: isSpeculativeStreamReadOnlyBuiltin admits only side-effect-free workspace-internal built-in readers", async () => {
    await using project = await memoryProject("wave4-p1-1-classifier")
    const root = project.path
    const insideFile = path.join(root, "src", "index.ts")
    const outsideFile = path.resolve(root, "..", "outside-secret.txt")

    expect(isSpeculativeStreamReadOnlyBuiltin("read", { filePath: insideFile }, root)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("read", { filePath: "src/index.ts" }, root)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("read", { files: [{ filePath: "a.ts" }, { filePath: "b.ts" }] }, root)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("glob", { pattern: "**/*.ts" }, root)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("search_code", { pattern: "foo", path: "src" }, root)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("code_intel", { operation: "definition", filePath: "src/index.ts" }, root)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("todo", { action: "read" }, root)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("memory", { action: "search", query: "auth" }, root)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("skill", { name: "audit" }, root)).toBe(true)
    expect(isSpeculativeStreamReadOnlyBuiltin("mission_skill", { name: "plan" }, root)).toBe(true)

    expect(isSpeculativeStreamReadOnlyBuiltin("read", { filePath: outsideFile }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("read", { filePath: "src/a.png", asAttachment: true }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("read", { filePath: "attachment://att_1" }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("glob", { pattern: "*", path: outsideFile }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("search_code", { pattern: "foo", path: outsideFile }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("todo", { action: "write", todos: [] }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("memory", { action: "write", content: "x" }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("write", { filePath: insideFile, content: "x" }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("edit", { filePath: insideFile }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("apply_patch", { patchText: "" }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("bash", { command: "echo hi" }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("webfetch", { url: "https://example.com" }, root)).toBe(false)
    expect(isSpeculativeStreamReadOnlyBuiltin("sample_read", { id: "a" }, root)).toBe(false)
  })

  test("P1-1b: SessionProcessor overlaps leading workspace read-only tool calls during Phase 1 stream while keeping mutating and write-then-read calls in Phase 2 without double execution", async () => {
    await using project = await memoryProject("wave4-p1-1-streaming-overlap")
    const aPath = path.join(project.path, "a.txt")
    const bPath = path.join(project.path, "b.txt")
    await fs.writeFile(aPath, "alpha-on-disk")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const ref = { providerID: "wave4-p1-1", modelID: "gpt-5.4" }
        await Config.updateProjectPatch(testProviderConfig(ref.providerID, ref.modelID, "@ai-sdk/openai-compatible"))
        const model = await Provider.getModel(ref.providerID, ref.modelID)
        const agent = sessionRuntimeFromNativeAgent(
          await PrimaryAssistantRegistry.get("coding", { config: await Config.get() }),
        )
        const session = await Session.create({ kind: "assistant", title: "Wave 4 P1-1 Streaming Overlap" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          time: { created: Date.now() },
          model: ref,
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: user.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          providerID: ref.providerID,
          modelID: ref.modelID,
          time: { created: Date.now() },
        })
        if (user.role !== "user" || assistant.role !== "assistant") throw new Error("Expected user/assistant messages")

        const timeline: string[] = []
        let read1ExecCount = 0
        let resolveRead1Started!: () => void
        const read1Started = new Promise<void>((resolve) => {
          resolveRead1Started = resolve
        })

        const coordinator = new ToolTurnExecutionCoordinator()
        const readTool = bindToolExecutionMode(
          tool({
            description: "Read workspace file",
            inputSchema: z.object({ filePath: z.string() }),
            execute: async ({ filePath }) =>
              coordinator.run("ordinary", async () => {
                const name = path.basename(filePath)
                timeline.push(`exec:read:${name}`)
                if (name === "a.txt") {
                  read1ExecCount += 1
                  resolveRead1Started()
                }
                const content = await fs.readFile(filePath, "utf8")
                return { title: `Read ${name}`, output: content, metadata: {} }
              }),
          }),
          "ordinary",
        )
        const writeTool = bindToolExecutionMode(
          tool({
            description: "Write workspace file",
            inputSchema: z.object({ filePath: z.string(), content: z.string() }),
            execute: async ({ filePath, content }) =>
              coordinator.run("serialized", async () => {
                const name = path.basename(filePath)
                timeline.push(`exec:write:${name}`)
                await fs.writeFile(filePath, content, "utf8")
                return { title: `Write ${name}`, output: "wrote", metadata: {} }
              }),
          }),
          "serialized",
        )

        let step = 0
        using _providerSpy = spyOn(Provider, "getLanguage").mockResolvedValue(
          new MockLanguageModelV3({
            doStream: async () => {
              step += 1
              if (step === 1) {
                return {
                  stream: new ReadableStream({
                    async start(controller) {
                      controller.enqueue({ type: "stream-start", warnings: [] })
                      controller.enqueue({
                        type: "tool-call",
                        toolCallId: "call_read_a",
                        toolName: "read",
                        input: JSON.stringify({ filePath: aPath }),
                      })
                      // Wait until speculative Phase-1 execution of `read(a.txt)` actually starts BEFORE continuing stream.
                      await read1Started
                      timeline.push("stream:after-speculative-read-started")
                      controller.enqueue({
                        type: "tool-call",
                        toolCallId: "call_write_b",
                        toolName: "write",
                        input: JSON.stringify({ filePath: bPath, content: "written-in-phase2" }),
                      })
                      controller.enqueue({
                        type: "tool-call",
                        toolCallId: "call_read_b",
                        toolName: "read",
                        input: JSON.stringify({ filePath: bPath }),
                      })
                      controller.enqueue({
                        type: "finish",
                        finishReason: { unified: "tool-calls", raw: "tool_calls" },
                        usage: {
                          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                          outputTokens: { total: 5, text: 5, reasoning: 0 },
                        },
                      })
                      controller.close()
                    },
                  }),
                }
              }
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "stream-start", warnings: [] },
                    { type: "text-start", id: "t1" },
                    { type: "text-delta", id: "t1", delta: "all done" },
                    { type: "text-end", id: "t1" },
                    {
                      type: "finish",
                      finishReason: { unified: "stop", raw: "stop" },
                      usage: {
                        inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
                        outputTokens: { total: 2, text: 2, reasoning: 0 },
                      },
                    },
                  ],
                }),
              }
            },
          }),
        )

        const tools = { read: readTool, write: writeTool }

        const abort = new AbortController().signal
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort,
        })
        const outcome = await processor.process({
          user,
          agentID: "coding",
          agent,
          abort,
          sessionID: session.id,
          model,
          messages: [{ role: "user", content: "Read a.txt, write b.txt, then read b.txt." }],
          system: ["test"],
          tools,
          stream: {
            onChunk({ chunk }) {
              if (chunk.type === "finish" && step === 1) {
                timeline.push("stream:finish")
              }
            },
          },
        })

        expect(outcome).toBe("continue")
        expect(read1ExecCount).toBe(1)

        const readAIdx = timeline.indexOf("exec:read:a.txt")
        const afterSpecIdx = timeline.indexOf("stream:after-speculative-read-started")
        const finishIdx = timeline.indexOf("stream:finish")
        const writeBIdx = timeline.indexOf("exec:write:b.txt")
        const readBIdx = timeline.indexOf("exec:read:b.txt")

        expect(readAIdx).toBeGreaterThanOrEqual(0)
        expect(readAIdx).toBeLessThan(afterSpecIdx)
        expect(afterSpecIdx).toBeLessThan(finishIdx)
        expect(finishIdx).toBeLessThan(writeBIdx)
        expect(writeBIdx).toBeLessThan(readBIdx)

        const parts = await MessageStore.parts(assistant.id)
        const toolParts = parts.filter((part) => part.type === "tool")
        const byCallID = new Map(toolParts.map((part) => [part.callID, part]))
        expect(byCallID.get("call_read_a")?.state.status).toBe("completed")
        expect((byCallID.get("call_read_a")?.state as any).output).toBe("alpha-on-disk")
        expect(byCallID.get("call_write_b")?.state.status).toBe("completed")
        expect(byCallID.get("call_read_b")?.state.status).toBe("completed")
        expect((byCallID.get("call_read_b")?.state as any).output).toBe("written-in-phase2")
      },
    })
  }, 30_000)

  test("P1-1c: a stream failure settles the open speculative file before the processor publishes its failure", async () => {
    await using project = await memoryProject("wave4-p1-1-stream-drop-abort")
    const aPath = path.join(project.path, "slow.txt")
    await fs.writeFile(aPath, "slow-content")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const ref = { providerID: "openai", modelID: "gpt-5.4" }
        const started = Promise.withResolvers<void>()
        const server = Bun.serve({
          hostname: "127.0.0.1", port: 0,
          async fetch(request) {
            const body = await request.json() as { stream: boolean }
            expect(body.stream).toBe(true)
            const item = { id: "fc_read", call_id: "call_slow_read", type: "function_call", status: "completed",
              name: "read", arguments: JSON.stringify({ filePath: aPath }) }
            const enc = new TextEncoder()
            return new Response(new ReadableStream({
              async start(controller) {
                let sequence_number = 0
                const emit = (frame: object) => controller.enqueue(enc.encode("data: " +
                  JSON.stringify({ ...frame, sequence_number: sequence_number++ }) + "\n\n"))
                emit({ type: "response.created", response: { id: "resp_read", model: ref.modelID,
                  created_at: 1, output: [], status: "in_progress" } })
                emit({ type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "", status: "in_progress" } })
                emit({ type: "response.function_call_arguments.delta", output_index: 0, item_id: item.id, delta: item.arguments })
                emit({ type: "response.output_item.done", output_index: 0, item })
                await started.promise
                if (request.signal.aborted) return
                emit({ type: "error", error: { message: "Invalid stream frame", type: "invalid_request_error", code: "invalid_request" } })
                controller.close()
              },
            }), { headers: { "content-type": "text/event-stream" } })
          },
        })
        await using cleanup = { async [Symbol.asyncDispose]() {
          started.resolve()
          await server.stop(true)
        } }
        const config = testProviderConfig(ref.providerID, ref.modelID)
        await Config.updateProjectPatch({
          enabled_providers: [ref.providerID],
          provider: { openai: { ...config.provider.openai!, api: "http://127.0.0.1:" + server.port + "/v1",
            options: { apiKey: "local-read-fixture" } } },
        })
        const model = await Provider.getModel(ref.providerID, ref.modelID)
        const agent = sessionRuntimeFromNativeAgent(
          await PrimaryAssistantRegistry.get("coding", { config: await Config.get() }),
        )
        const session = await Session.create({ kind: "assistant", title: "Wave 4 P1-1 Stream Drop" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          time: { created: Date.now() },
          model: ref,
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: user.id,
          role: "assistant",
          author: "coding",
          agent: "coding",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          providerID: ref.providerID,
          modelID: ref.modelID,
          time: { created: Date.now() },
        })
        if (user.role !== "user" || assistant.role !== "assistant") throw new Error("Expected user/assistant messages")

        const timeline: string[] = []
        const closed = Promise.withResolvers<void>()
        const slowRead = bindToolExecutionMode(
          tool({
            description: "Slow read",
            inputSchema: z.object({ filePath: z.string() }),
            execute: async ({ filePath }, { abortSignal }) => {
              const file = await fs.open(filePath, "r")
              try {
                timeline.push(await file.readFile("utf8"))
                started.resolve()
                if (!abortSignal!.aborted) await new Promise<void>(resolve => {
                  abortSignal!.addEventListener("abort", () => resolve(), { once: true })
                })
                timeline.push("cancelled")
                throw abortSignal!.reason
              } finally {
                await Bun.sleep(450)
                await file.close()
                timeline.push("closed")
                closed.resolve()
              }
            },
          }),
          "ordinary",
        )

        const abort = new AbortController().signal
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort,
        })
        const outcome = await processor.process({
          user,
          agentID: "coding",
          agent,
          abort,
          sessionID: session.id,
          model,
          messages: [{ role: "user", content: "Read slow.txt" }],
          system: ["test"],
          tools: { read: slowRead },
        })

        timeline.push(outcome)
        if (timeline.includes("cancelled")) await closed.promise
        const parts = await MessageStore.parts(assistant.id)
        const toolPart = parts.find(part => part.type === "tool")
        expect(toolPart).toMatchObject({ callID: "call_slow_read", state: { status: "error" } })
        expect(timeline).toEqual(["slow-content", "cancelled", "closed", "stop"])
      },
    })
  }, 30_000)

  test("P1-2: the committed calendar preserves system[0] across midnight and database reopen while persisting live date updates once into history", async () => {
    await using project = await memoryProject("wave4-p1-2-calendar-blocks")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const day1Morning = new Date(2026, 11, 13, 9, 15, 0)
        const day1Evening = new Date(2026, 11, 13, 22, 45, 0)
        const day2Morning = new Date(2026, 11, 14, 8, 5, 0)
        const createdAt = day1Morning.getTime()

        // Real persisted session: Day 2 user message records one visible append-only calendar
        // context TextPart while `system[0]` stays 100% byte-identical across OpenAI and DeepSeek.
        const session = await Session.create({ kind: "assistant", title: "Calendar Persistence" })
        const { Database, eq } = await import("@/storage/db")
        const { SessionTable } = await import("@/session/session.sql")
        Database.use((db) =>
          db.update(SessionTable).set({ time_created: createdAt }).where(eq(SessionTable.id, session.id)).run(),
        )
        const modelRef = { providerID: "deepseek", modelID: "deepseek-reasoner" }
        const initial = SessionRuntimeContext.calendarBaseline(session.id, createdAt)
        const sameDayBaseline = initial.text
        expect(sameDayBaseline).toBe(SessionRuntimeContext.formatCalendar(day1Morning))
        Database.immediateTransaction(db => initial.commit!(db))
        await Database.awaitEffectIdle(10_000)
        Database.close()
        const afterRestartBaseline = SessionRuntimeContext.calendarBaseline(session.id, createdAt).text
        expect(afterRestartBaseline).toBe(sameDayBaseline)
        const day1UserID = Identifier.ascending("message")
        const day1Persisted = await Session.persistMessage({
          info: {
            id: day1UserID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: modelRef,
            time: { created: day1Evening.getTime() },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: day1UserID, type: "text", text: "Yesterday request" }],
        })
        expect(day1Persisted.parts).toHaveLength(1)

        const day2UserID = Identifier.ascending("message")
        const day2Persisted = await Session.persistMessage({
          info: {
            id: day2UserID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: modelRef,
            time: { created: day2Morning.getTime() },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: day2UserID, type: "text", text: "What is today's date?" }],
        })
        expect(day2Persisted.parts).toHaveLength(2)
        expect(day2Persisted.parts[1]).toMatchObject({
          type: "text",
          kind: "context",
          source: "system",
          text: expect.stringContaining(SessionRuntimeContext.formatCalendar(day2Morning)),
        })

        // Subsequent message on Day 2 emits zero duplicate calendar context parts.
        const day2SecondID = Identifier.ascending("message")
        const day2Second = await Session.persistMessage({
          info: {
            id: day2SecondID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: modelRef,
            time: { created: new Date(2026, 11, 14, 15, 30, 0).getTime() },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: day2SecondID, type: "text", text: "Follow up on Day 2" }],
        })
        expect(day2Second.parts).toHaveLength(1)

        const openaiModel = makeModel({ providerID: "openai", id: "gpt-5.4", npm: "@ai-sdk/openai" })
        const deepseekModel = makeModel({
          providerID: "deepseek",
          id: "deepseek-reasoner",
          npm: "@ai-sdk/openai-compatible",
          url: "https://api.deepseek.com",
        })
        const agent = { name: "coding", options: {} } as any

        const system1 = await LLM.composeSystem({
          agentID: "coding",
          agent,
          model: openaiModel,
          systemLabels: ["environment[0]", "environment:calendar"],
          system: ["STATIC_ENV", sameDayBaseline],
        })
        const system2 = await LLM.composeSystem({
          agentID: "coding",
          agent,
          model: openaiModel,
          systemLabels: ["environment[0]", "environment:calendar"],
          system: ["STATIC_ENV", afterRestartBaseline],
        })
        expect(system1).toHaveLength(1)
        expect(system2).toEqual(system1)

        const { Message } = await import("@/session/message")
        const projected = await Message.toModelMessages(await Session.messages({ sessionID: session.id }), deepseekModel)
        const deepseekWire = await ProviderTransform.message(
          [{ role: "system", content: system2[0]! }, ...projected],
          deepseekModel,
        )
        expect(deepseekWire[0]?.content).toBe(system1[0])
        const day2WireTexts = Array.isArray(deepseekWire[2]?.content)
          ? deepseekWire[2]!.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
          : typeof deepseekWire[2]?.content === "string"
            ? [deepseekWire[2].content]
            : []
        expect(day2WireTexts.join("\n")).toContain("<current_time_reminder>")
        expect(day2WireTexts.join("\n")).toContain(SessionRuntimeContext.formatCalendar(day2Morning))
      },
    })
  })

  test("P1-3a: AgentProfileRegistry exposes declarative routineCore and routineToolRefs selects model-aware primary editor with graceful fallback", () => {
    expect(AgentProfileRegistry.get("coding").toolSet.routineCore).toEqual(
      [...CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS].sort(),
    )
    expect(AgentProfileRegistry.get("chat").toolSet.routineCore).toEqual(
      [...CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS].sort(),
    )
    expect(AgentProfileRegistry.get("work").toolSet.routineCore).toEqual(
      [...CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS].sort(),
    )

    expect(preferredPrimaryEditToolForModel({ id: "team-model", api: { npm: "@ai-sdk/azure" } })).toBe("apply_patch")
    expect(preferredPrimaryEditToolForModel({ id: "team-model", api: { npm: "@ai-sdk/deepseek" } })).toBe("edit")

    const assignment = AgentToolPool.assignment("coding")
    const codingPool = [...assignment.global, ...assignment.private]
    const grants = createHarnessGrantSet({
      context: { kind: "conversation", agent_id: "coding" },
      owner_revision: "wave4-p1-3",
      grants: codingPool.map((toolID) => ({
        ref: capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: toolID }),
        access: "discover_execute" as const,
      })),
    })

    const gpt5Permanent = routineToolRefs({
      harness: grants,
      visibleToolIDs: codingPool,
      model: { id: "gpt-5.4", providerID: "openai", api: { npm: "@ai-sdk/openai" } },
      runtimeProfile: resolveRuntimeProfile("studio-full"),
    })
    const gpt5Names = gpt5Permanent.map((ref) => ref.local_ref)
    expect(gpt5Names).toEqual([...CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS].filter((id) => id !== "edit").sort())
    expect(
      deferredRoutineToolNames({
        harness: grants,
        visibleToolIDs: codingPool,
        permanentRefs: gpt5Permanent,
      }),
    ).toContain("edit")

    const claudePermanent = routineToolRefs({
      harness: grants,
      visibleToolIDs: codingPool,
      model: { id: "claude-sonnet-4-5", providerID: "anthropic" },
      runtimeProfile: resolveRuntimeProfile("studio-full"),
    })
    const claudeNames = claudePermanent.map((ref) => ref.local_ref)
    expect(claudeNames).toEqual([...CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS].filter((id) => id !== "apply_patch").sort())
    expect(
      deferredRoutineToolNames({
        harness: grants,
        visibleToolIDs: codingPool,
        permanentRefs: claudePermanent,
      }),
    ).toContain("apply_patch")

    // When the preferred editor is disabled by policy, keep the remaining authorized editor active.
    const gpt5WithoutApplyPatch = routineToolRefs({
      harness: grants,
      visibleToolIDs: codingPool.filter((id) => id !== "apply_patch"),
      model: { id: "gpt-5.4", providerID: "openai", api: { npm: "@ai-sdk/openai" } },
      runtimeProfile: resolveRuntimeProfile("studio-full"),
    }).map((ref) => ref.local_ref)
    expect(gpt5WithoutApplyPatch).toContain("edit")

    // cli-minimal converges to 8 core primitives matching the adapter.
    const minimalGpt5 = routineToolRefs({
      harness: grants,
      visibleToolIDs: codingPool,
      model: { id: "gpt-5.4", providerID: "openai", api: { npm: "@ai-sdk/openai" } },
      runtimeProfile: resolveRuntimeProfile("cli-minimal"),
    }).map((ref) => ref.local_ref)
    expect(minimalGpt5).toEqual([...CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS].filter((id) => id !== "edit").sort())
    expect(minimalGpt5).toHaveLength(8)

    const minimalDeepSeek = routineToolRefs({
      harness: grants,
      visibleToolIDs: codingPool,
      model: { id: "deepseek-reasoner", providerID: "deepseek" },
      runtimeProfile: resolveRuntimeProfile("cli-minimal"),
    }).map((ref) => ref.local_ref)
    expect(minimalDeepSeek).toEqual([...CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS].filter((id) => id !== "apply_patch").sort())
    expect(minimalDeepSeek).toHaveLength(8)
  })

  test("P1-3b: SessionPrompt uses edit for DeepSeek and selects the model-specific editor among eight cli-minimal tools", async () => {
    await using project = await memoryDirectory()
    const prevProfile = process.env.OPENCORVUS_RUNTIME_PROFILE
    try {
      process.env.OPENCORVUS_RUNTIME_PROFILE = "studio-full"
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: "deepseek/deepseek-reasoner",
            provider: {
              deepseek: {
                name: "DeepSeek",
                npm: "@ai-sdk/openai-compatible",
                api: "http://127.0.0.1:1/v1",
                models: {
                  "deepseek-reasoner": {
                    name: "DeepSeek Reasoner",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 128_000, output: 32_000 },
                  },
                },
              },
              openai: {
                name: "OpenAI",
                npm: "@ai-sdk/openai",
                api: "http://127.0.0.1:1/v1",
                models: {
                  "gpt-5.4": {
                    name: "GPT-5.4",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 256_000, output: 32_000 },
                  },
                },
              },
            },
          })
        },
      })

      const captureWire = async (providerID: string, modelID: string) => {
        return Instance.provide({
          directory: project.path,
          fn: async () => {
            let toolNames: string[] = []
            let system0 = ""
            using _spy = spyOn(Provider, "getLanguage").mockResolvedValue(
              new MockLanguageModelV3({
                doStream: async (options) => {
                  toolNames = Array.isArray(options.tools) ? options.tools.map((t: any) => t.name).sort() : []
                  const firstSystem = options.prompt.find((m) => m.role === "system")
                  system0 =
                    typeof firstSystem?.content === "string"
                      ? firstSystem.content
                      : JSON.stringify(firstSystem?.content ?? "")
                  return {
                    stream: simulateReadableStream({
                      chunks: [
                        { type: "stream-start", warnings: [] },
                        { type: "text-start", id: "t1" },
                        { type: "text-delta", id: "t1", delta: "ok" },
                        { type: "text-end", id: "t1" },
                        {
                          type: "finish",
                          finishReason: { unified: "stop", raw: "stop" },
                          usage: {
                            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                            outputTokens: { total: 1, text: 1, reasoning: 0 },
                          },
                        },
                      ],
                    }),
                  }
                },
              }),
            )
            const session = await Session.create({ kind: "assistant", title: `${resolveRuntimeProfile().id} ${modelID}` })
            await SessionPrompt.prompt({
              sessionID: session.id,
              agent: "coding",
              author: "user",
              model: { providerID, modelID },
              parts: [{ type: "text", text: "hi" }],
            })
            return { toolNames, system0 }
          },
        })
      }

      const deepseekFull = await captureWire("deepseek", "deepseek-reasoner")
      expect(deepseekFull.toolNames).toEqual(
        [...CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS].filter((id) => id !== "apply_patch").sort(),
      )
      expect(deepseekFull.system0).toContain("Use capability_search for missing specialists and extensions.")

      // A profile change remounts the extension host. Model selection belongs to each session.
      await Instance.disposeAll()
      process.env.OPENCORVUS_RUNTIME_PROFILE = "cli-minimal"
      const deepseekMinimal = await captureWire("deepseek", "deepseek-reasoner")
      expect(deepseekMinimal.toolNames).toEqual(["bash", "edit", "glob", "list", "process", "read", "search_code", "write"])
      expect(deepseekMinimal.system0).toContain(
        "The tools declared in your active tool definitions are the complete callable surface for this role.",
      )

      const gpt5Minimal = await captureWire("openai", "gpt-5.4")
      expect(gpt5Minimal.toolNames).toEqual(["apply_patch", "bash", "glob", "list", "process", "read", "search_code", "write"])
      expect(gpt5Minimal.system0).toContain(
        "The tools declared in your active tool definitions are the complete callable surface for this role.",
      )
    } finally {
      if (prevProfile === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
      else process.env.OPENCORVUS_RUNTIME_PROFILE = prevProfile
    }
  }, 30_000)
})
