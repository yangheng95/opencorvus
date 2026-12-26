import { afterEach, expect, spyOn, test } from "bun:test"
import { MockLanguageModelV3, simulateReadableStream } from "ai/test"
import { dynamicTool, tool } from "ai"
import z from "zod"
import fs from "node:fs/promises"
import path from "node:path"
import { withTimeout } from "@/util/await-with-timeout"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { EngineConfig } from "@/engine/config"
import { Identifier } from "@/id/id"
import { DefaultLLMActivityPolicy } from "@/llm/activity"
import { Provider } from "@/provider/provider"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionProcessor } from "@/session/processor"
import { ExecutionCancellationError, createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { ProviderActivityOutcomeTable, ToolPartOutcomeTable } from "@/session/session.sql"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { Bus } from "@/bus"
import { Message } from "@/session/message"
import { Snapshot } from "@/snapshot"
import { MessageStore } from "@/session/message-store"
import { buildHardErrorFromFinalMessage } from "@/runtime/run-error"
import { LLM } from "@/session/llm"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { ProtocolStore } from "@/protocol/store"
import { EngineTaskTable } from "@/engine/engine.sql"
import { AgentTrace } from "@/trace"
import { completedReadResult } from "../fixture/completed-read-result"
import { controlledProviderDefinition, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { createToolExecutionDeadline } from "@/tool/execution-deadline"
import { bindToolExecutionMode } from "@/tool/execution-mode"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"
import { resolveTestCapabilityTools } from "../fixture/capability-occurrence"
import { FileTime } from "@/file/time"
import { FileWriteConflictError } from "@/file/content-revision"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Tool } from "@/tool/tool"
import { WriteTool } from "@/tool/write"

// These producer-boundary substitutes expose a local stream through both public
// request entry points; their partial SDK results are local lifecycle contracts.
afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("a nested discriminator reports the actual branch when both versions share the first literal", async () => {
  const input = { version: 1, target: "task", change: { action: "unknown" } }
  const provider = startControlledStreamingProvider({
    autoRelease: true, promptToolCalls: [{ id: "nested", name: "select_change", arguments: input }],
  })
  try {
    await processorFixture(async ({ process, processor }) => {
      await process({
        select_change: tool({
          inputSchema: z.discriminatedUnion("target", [
            z.object({ version: z.literal(1), target: z.literal("file"), change: z.discriminatedUnion("action", [
              z.object({ action: z.literal("read") }), z.object({ action: z.literal("write") }),
            ]) }),
            z.object({ version: z.literal(1), target: z.literal("task"), change: z.discriminatedUnion("action", [
              z.object({ action: z.literal("pause") }), z.object({ action: z.literal("resume") }),
            ]) }),
          ]),
          execute: async value => value.change.action,
        }),
      })
      const call = (await MessageStore.parts(processor.message.id)).find(part => part.type === "tool" && part.callID === "nested")
      if (call?.type !== "tool" || call.state.status !== "error") throw new Error("Expected a rejected nested operation")
      expect(call.state.input).toEqual(input)
      expect(call.state.failure.message).toContain("pause")
      expect(JSON.parse(call.state.failure.message)).toMatchObject([{
        code: "invalid_union", discriminator: "action", path: ["change", "action"], options: ["pause", "resume"],
      }])
    }, { provider: controlledProviderDefinition("deterministic", provider.apiURL) })
  } finally {
    await provider.server.stop(true)
  }
}, 60_000)

test("an exact tool name with a missing argument keeps its own input error across case collisions", async () => {
  await processorFixture(async ({ process, processor }) => {
    using provider = useStreamLanguage(toolCallModel(["Lookup", "lookup"]))
    await process({
      lookup: tool({ inputSchema: z.object({}), execute: async () => "List all" }),
      Lookup: tool({ inputSchema: z.object({ item: z.string() }), execute: async ({ item }) => item }),
    })
    const parts = (await MessageStore.parts(processor.message.id)).filter(part => part.type === "tool")
    expect(parts.find(part => part.callID === "Lookup-call")).toMatchObject({
      tool: "Lookup", state: { status: "error", failure: {
        classification: "tool-input-invalid", message: expect.stringContaining('"path":["item"]'),
      } },
    })
    expect(parts.find(part => part.callID === "lookup-call")).toMatchObject({
      tool: "lookup", state: { status: "completed", output: "List all" },
    })
  }, { bindTask: true })
}, 60_000)

test("real SDK input rejection and dynamic execution failures persist their actual failure stage", async () => {
  await processorFixture(async ({ process, processor }) => {
    const names = ["dynamic-execution", "static-input", "dynamic-input", "static-execution", "branch-input", "successful"]
    using provider = useStreamLanguage(toolCallModel(names))
    await process({
      "dynamic-execution": dynamicTool({
        inputSchema: z.object({}),
        execute: async () => { throw new Error("Actual dynamic source execution failed") },
      }),
      "static-input": tool({
        inputSchema: z.object({ filename: z.string() }),
        execute: async ({ filename }) => ({ title: filename, output: filename, metadata: {} }),
      }),
      "dynamic-input": dynamicTool({
        inputSchema: z.object({ query: z.string() }),
        execute: async (input) => ({ title: "Source", output: JSON.stringify(input), metadata: {} }),
      }),
      "branch-input": tool({
        inputSchema: z.discriminatedUnion("action", [
          z.object({ action: z.literal("open") }),
          z.object({ action: z.literal("close") }),
        ]),
        execute: async ({ action }) => ({ title: action, output: action, metadata: {} }),
      }),
      "static-execution": tool({
        inputSchema: z.object({}),
        execute: async (): Promise<string> => { throw new Error("Actual static source execution failed") },
      }),
      successful: dynamicTool({
        inputSchema: z.object({}),
        execute: async () => ({ title: "Source", output: "Actual successful source", metadata: {} }),
      }),
    })
    const parts = (await MessageStore.parts(processor.message.id)).filter((part) => part.type === "tool")
    const outcomes = Database.use((db) => db.select().from(ToolPartOutcomeTable).all())
    for (const name of names.slice(0, -1)) {
      const classification = name.endsWith("input") ? "tool-input-invalid" : "tool-execution"
      const part = parts.find((part) => part.tool === name)!
      expect(part).toMatchObject({
        callID: `${name}-call`,
        state: { status: "error", input: {}, failure: {
          kind: classification, classification, originSite: "session.processor.tool-error",
          data: { toolCallId: `${name}-call`, toolName: name },
        } },
      })
      if (part.state.status !== "error") throw new Error(`Expected a failure for ${name}`)
      const outcome = outcomes.find((row) => row.request_part_id === part.id)
      expect(outcome?.data).toMatchObject({ outcome: "failed", failure: part.state.failure })
      if (name === "branch-input") {
        expect(JSON.parse(part.state.failure.message)).toMatchObject([{
          code: "invalid_union", path: ["action"], options: ["open", "close"],
        }])
      } else if (classification === "tool-input-invalid") {
        expect(JSON.parse(part.state.failure.message)).toMatchObject([{
          code: "invalid_type", path: [name === "static-input" ? "filename" : "query"], expected: "string",
        }])
      }
    }
    expect(parts.find((part) => part.tool === "dynamic-execution")).toMatchObject({
      state: { failure: { name: "Error", message: "Actual dynamic source execution failed" } },
    })
    expect(parts.find((part) => part.tool === "static-execution")).toMatchObject({
      state: { failure: { name: "Error", message: "Actual static source execution failed" } },
    })
    expect(parts.find((part) => part.tool === "successful")).toMatchObject({
      callID: "successful-call", state: { status: "completed", input: {}, output: "Actual successful source" },
    })
  })
}, 30_000)

for (const boundary of ["tool-error", "consumer-error"] as const) {
  test(`${boundary} preserves the actual successful permission result`, async () => {
    await processorFixture(async ({ directory, sessionID, processor, process }) => {
      const filePath = path.join(path.dirname(directory), `${Identifier.ascending("part")}.txt`)
      await fs.writeFile(filePath, "completed effect evidence\n")
      try {
        const value = await completedReadResult({
          mode: "ask", filePath, session: await Session.get(sessionID), message: processor.message,
        })
        using stream = mockPreparedStream(async () => ({
          stream: (async function* () {
            yield { type: "start" }
            const error = new HostProcessingFaultError("Completed effect transport failed")
            if (boundary === "tool-error") {
              yield { type: "tool-error", toolCallId: value.callID, toolName: "read", input: value.args, error }
            } else yield { type: "error", error }
          })(),
        }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
        await process({})
        const parts = await MessageStore.parts(processor.message.id)
        expect(parts.find((part) => part.id === value.part.id)).toMatchObject({
          state: { status: "completed", output: value.result.output },
        })
        expect(parts.filter((part) => part.type === "source-file")).toMatchObject(value.result.sources!)
        expect(value.executeCount()).toBe(1)
      } finally { await fs.unlink(filePath) }
    })
  }, 30_000)
}

test("real idle retry scopes pending JSON observations to each actual attempt before external cancellation", async () => {
  await processorFixture(async ({ controller, processor, process, taskID, sessionID }) => {
    if (!taskID) throw new Error("Expected actual Task binding")
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const recorded: Parameters<typeof AgentTrace.recordLLMStreamObservation>[0][] = []
    const original = AgentTrace.recordLLMStreamObservation
    using recorder = spyOn(AgentTrace, "recordLLMStreamObservation").mockImplementation((input) => {
      recorded.push(structuredClone(input))
      original(input)
    })
    using engine = spyOn(EngineConfig, "get").mockResolvedValue({
      ...EngineConfig.defaults,
      activity: { ...EngineConfig.defaults.activity, session_llm_idle_ms: 150 },
    })
    using backoff = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
    using stream = mockPreparedStream(async (input) => ({
      stream: (async function* () {
        const attempt = input.activity?.attempt
        if (attempt !== 0 && attempt !== 1) throw new Error("Expected actual initial or retry attempt")
        const id = attempt === 0 ? "first-draft" : "retry-draft"
        yield { type: "start" }
        yield { type: "tool-input-start", id, toolName: "echo" }
        yield { type: "tool-input-delta", id, delta: attempt === 0 ? '{"a":1,"b":2}' : '{"n":null}' }
        if (attempt === 0) {
          await new Promise<never>((_, reject) => {
            if (input.abort.aborted) reject(input.abort.reason)
            else input.abort.addEventListener("abort", () => reject(input.abort.reason), { once: true })
          })
        } else yield { type: "tool-input-end", id }
      })(),
    }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    const running = process({}, { onChunk: async ({ chunk }: { chunk: { type: string } }) => {
      if (chunk.type === "tool-input-end") { entered.resolve(); await release.promise }
    } })
    try {
      await entered.promise
      controller.abort(new DOMException("Close the owned retry input observation", "AbortError"))
      const aborted = recorded.filter((entry) => entry.phase === "aborted")
      const activityID = aborted[0]!.activity.id
      expect(aborted.map((entry) => ({ taskID: entry.taskID, sessionID: entry.sessionID, activity: entry.activity }))).toEqual(
        [0, 1].map((attempt) => ({ taskID, sessionID, activity: { id: activityID, attempt, assistantMessageID: processor.message.id } })),
      )
      expect(aborted.map((entry) => entry.pendingToolInputs)).toEqual([
        {
          pendingCount: 1, totalUTF16Length: 13, observedUTF16Length: 13, trimmedUTF16Length: 13,
          nonWhitespaceUTF16Length: 13, trailingWhitespaceUTF16Length: 0, rootFieldCount: 2,
          states: { complete_json: 1, syntax_error: 0, non_object: 0, empty: 0, unobserved_size_limit: 0 },
          valueTypes: { null: 0, array: 0, object: 0, string: 0, number: 2, boolean: 0 },
          bookkeepingFailures: 0, sourceUTF16Budget: Math.floor(AgentTrace.eventByteBudget() / 2),
        },
        {
          pendingCount: 1, totalUTF16Length: 10, observedUTF16Length: 10, trimmedUTF16Length: 10,
          nonWhitespaceUTF16Length: 10, trailingWhitespaceUTF16Length: 0, rootFieldCount: 1,
          states: { complete_json: 1, syntax_error: 0, non_object: 0, empty: 0, unobserved_size_limit: 0 },
          valueTypes: { null: 1, array: 0, object: 0, string: 0, number: 0, boolean: 0 },
          bookkeepingFailures: 0, sourceUTF16Budget: Math.floor(AgentTrace.eventByteBudget() / 2),
        },
      ])
      release.resolve()
      expect(await running).toBe("stop")
      expect(processor.message.error).toMatchObject({ name: "MessageAbortedError" })
      expect(AgentTrace.readTaskEvents(taskID).filter((event) => event.kind === "llm_stream_observation")
        .map((event) => event.payload)).toEqual(recorded.map(({ taskID: _task, sessionID: _session, ...entry }) => entry))
    } finally {
      controller.abort(new DOMException("Release owned retry fixture", "AbortError"))
      release.resolve()
      await running
    }
  }, { bindTask: true })
}, 30_000)

const toolIdleMs = 1_000

test("a silent managed Tool finishes beyond the parent pause observation window", async () => {
  await processorFixture(async ({ directory, process, processor, controller }) => {
    const file = path.join(directory, "managed-result.txt")
    using provider = useStreamLanguage(toolCallModel(["managed"]))
    using backoff = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
    try {
      await process({
        managed: tool({
          inputSchema: z.object({}),
          execute: async (_args, options) => {
            using deadline = createToolExecutionDeadline({
              timeoutMs: 5_000,
              settlementMs: 100,
              signal: options.abortSignal!,
            })
            processor.holdToolExecutionDeadline(options.toolCallId, deadline)
            await waitOwned(toolIdleMs + 250, deadline.signal)
            await fs.writeFile(file, "managed execution completed\n")
            return { title: "Managed", output: "managed execution completed", metadata: {} }
          },
        }),
      })
      const parts = await MessageStore.parts(processor.message.id)
      expect(parts.filter((part) => part.type === "tool").map((part) => part.state)).toMatchObject([
        { status: "completed", output: "managed execution completed" },
      ])
      expect(await fs.readFile(file, "utf8")).toBe("managed execution completed\n")
    } finally {
      controller.abort(new DOMException("Release the owned managed Tool test", "AbortError"))
    }
  }, { toolIdleMs })
}, 30_000)

test.each(["preparation", "execution"])("an unmanaged SDK Tool reports the timeout during %s", async phase => {
  await processorFixture(async ({ process, processor, controller }) => {
    using provider = useStreamLanguage(toolCallModel(["unmanaged"]))
    const track = Snapshot.track
    using preparation = spyOn(Snapshot, "track").mockImplementation(async () => {
      if (phase === "preparation") await Bun.sleep(toolIdleMs + 250)
      return track()
    })
    using backoff = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
    try {
      await process({
        unmanaged: tool({
          inputSchema: z.object({}),
          execute: async (_args, options) => {
            await waitOwned(toolIdleMs + 250, options.abortSignal!)
            return { title: "Unmanaged", output: "Completed", metadata: {} }
          },
        }),
      })
      const finalMessage = await MessageStore.get({ sessionID: processor.message.sessionID, messageID: processor.message.id })
      expect(finalMessage.parts.filter(part => part.type === "step-finish")).toMatchObject([
        { reason: "tool-calls", tokens: { input: 1, output: 1 } },
      ])
      const message = phase === "preparation"
        ? `stream idle > ${toolIdleMs}ms (session-tool)`
        : `stream paused > ${toolIdleMs}ms without resume (session-tool; owners: tool-call:unmanaged-call)`
      const failure = buildHardErrorFromFinalMessage({ kind: "assistant", agentName: "coding", finalMessage })
      const error = { name: "UnknownError", data: { message } }
      expect(finalMessage.info).toMatchObject({ finish: "error", error, failureOccurrence: { error_name: error.name } })
      expect(failure).toMatchObject({ name: "AgentRunError", cause: error })
      expect(finalMessage.parts.filter(part => part.type === "tool").map(part => part.state)).toMatchObject([
        { status: "error", failure: { classification: "tool-execution", name: error.name, message } },
      ])
    } finally {
      controller.abort(new DOMException("Close the owned unmanaged Tool case", "AbortError"))
    }
  }, { toolIdleMs })
}, 30_000)

test("parallel SDK calls retain their own finite execution owners", async () => {
  await processorFixture(async ({ directory, process, processor, controller }) => {
    using provider = useStreamLanguage(toolCallModel(["first", "second"]))
    const tools = Object.fromEntries(
      ["first", "second"].map((name, index) => [
        name,
        tool({
          inputSchema: z.object({}),
          execute: async (_args, options) => {
            using deadline = createToolExecutionDeadline({
              timeoutMs: 5_000,
              settlementMs: 100,
              signal: options.abortSignal!,
            })
            processor.holdToolExecutionDeadline(options.toolCallId, deadline)
            await waitOwned(toolIdleMs + 250 + index * 100, deadline.signal)
            await fs.writeFile(path.join(directory, `${name}.txt`), name)
            return { title: name, output: name, metadata: {} }
          },
        }),
      ]),
    )
    try {
      await process(tools)
      const parts = (await MessageStore.parts(processor.message.id)).filter((part) => part.type === "tool")
      expect(
        parts
          .map((part) => part.state)
          .sort((a, b) =>
            (a.status === "completed" ? a.output : "").localeCompare(b.status === "completed" ? b.output : ""),
          ),
      ).toMatchObject([
        { status: "completed", output: "first" },
        { status: "completed", output: "second" },
      ])
      expect(
        await Promise.all(["first", "second"].map((name) => fs.readFile(path.join(directory, `${name}.txt`), "utf8"))),
      ).toEqual(["first", "second"])
    } finally {
      controller.abort(new DOMException("Close the owned parallel Tool case", "AbortError"))
    }
  }, { toolIdleMs })
}, 30_000)

test("Stream-then-Execute ToolPipeline preserves a Tool's direct AsyncIterable output", async () => {
  await processorFixture(async ({ process, processor }) => {
    const observed: string[] = []
    using provider = useStreamLanguage(toolCallModel(["progress"]))
    await process({
      progress: tool({
        inputSchema: z.object({}),
        execute: async function* () {
          observed.push("first observed output")
          yield { title: "Partial", output: "first observed output", metadata: {} }
          observed.push("final observed output")
          yield { title: "Final", output: "final observed output", metadata: {} }
        },
      }),
    })
    expect(observed).toEqual(["first observed output", "final observed output"])
    expect(
      (await MessageStore.parts(processor.message.id)).filter((part) => part.type === "tool").map((part) => part.state),
    ).toMatchObject([{ status: "completed", output: "final observed output" }])
  })
}, 30_000)

function waitOwned(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener("abort", abort)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
  })
}

test("terminal settlement targets the outstanding calls in request order with their latest progress", async () => {
  await processorFixture(async ({ process, processor, sessionID }) => {
    const messageID = processor.message.id
    const first = await processor.ensureToolPart("first", "echo", { value: 1 })
    const completed = await processor.ensureToolPart("completed", "echo", { value: 2 })
    await Session.updatePart({
      ...completed,
      state: {
        status: "completed", input: completed.state.input, output: "done", title: "Echo", metadata: {},
        time: { start: completed.state.time.start, end: Date.now() + 1 },
      },
    })
    const last = await processor.ensureToolPart("last", "echo", { value: 3 })
    for (const step of [1, 2]) {
      await Session.appendToolProgress({ sessionID, messageID, partID: first.id, title: "Reading", metadata: { step } })
    }
    expect(MessageStore.openToolParts({ sessionID, messageID })).toMatchObject([
      { id: first.id, state: { status: "running", title: "Reading", metadata: { step: 2 } } },
      { id: last.id, state: { status: "running", input: { value: 3 } } },
    ])
    using stream = mockPreparedStream(async () => ({ stream: (async function* () {
      yield { type: "start" }
      yield { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    })() }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    await expect(process({})).rejects.toMatchObject({ name: "ProcessorLostPartsError", partIDs: [first.id, last.id] })
    const failed = { status: "error", failure: { kind: "lost-open-tool-parts" } }
    expect((await MessageStore.parts(messageID)).filter(part => part.type === "tool")).toMatchObject([
      { id: first.id, state: { ...failed, metadata: { step: 2 } } },
      { id: completed.id, state: { status: "completed", output: "done" } },
      { id: last.id, state: failed },
    ])
  })
}, 60_000)

test("a redelivered Tool call executes once while distinct call IDs keep their own results", async () => {
  await processorFixture(async ({ directory, process, processor }) => {
    const file = path.join(directory, "receipts.txt")
    using provider = useStreamLanguage(
      toolCallModel(["first", "first", "second"].map(id => ({ name: "append", id }))),
    )
    await process({
      append: bindToolExecutionMode(tool({
        inputSchema: z.object({}),
        execute: async (_, { toolCallId }) => {
          await fs.appendFile(file, toolCallId + "\n")
          return { title: "Appended", output: toolCallId, metadata: {} }
        },
      }), "serialized"),
    })
    expect(await fs.readFile(file, "utf8")).toBe("first\nsecond\n")
    const parts = await MessageStore.parts(processor.message.id)
    expect(parts.filter(part => part.type === "tool")).toMatchObject([
      { callID: "first", state: { status: "completed", output: "first" } },
      { callID: "second", state: { status: "completed", output: "second" } },
    ])
  })
}, 60_000)

function useStreamLanguage(language: MockLanguageModelV3) {
  return spyOn(Provider, "getLanguage").mockResolvedValue(language)
}

function toolCallModel(calls: (string | { name: string; id: string })[]) {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "stream-start", warnings: [] },
          ...calls.map(call => ({
            type: "tool-call" as const,
            toolCallId: typeof call === "string" ? `${call}-call` : call.id,
            toolName: typeof call === "string" ? call : call.name,
            input: "{}",
          })),
          {
            type: "finish",
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          },
        ],
      }),
    }),
  })
}

async function processorFixture(
  run: (input: {
    directory: string
    sessionID: string
    taskID?: string
    controller: AbortController
    processor: ReturnType<typeof SessionProcessor.create>
    process: (
      tools: LLM.StreamInput["tools"],
      stream?: LLM.StreamInput["stream"],
      prepareStep?: Parameters<ReturnType<typeof SessionProcessor.create>["process"]>[0]["prepareStep"],
    ) => ReturnType<ReturnType<typeof SessionProcessor.create>["process"]>
  }) => Promise<void>,
  options: { bindTask?: boolean; toolIdleMs?: number; userContent?: string; provider?: Config.Provider } = {},
) {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ref = { providerID: "producer-boundary", modelID: "deterministic" }
      await Config.updateProjectPatch({
        model: `${ref.providerID}/${ref.modelID}`,
        ...(options.toolIdleMs && { assistant: { activity: { session_tool_idle_ms: options.toolIdleMs } } }),
        provider: {
          [ref.providerID]: options.provider ?? {
            name: "Producer boundary",
            npm: "@ai-sdk/openai-compatible",
            api: "http://127.0.0.1:1/v1",
            models: {
              [ref.modelID]: {
                name: "Producer boundary",
                tool_call: true,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 32000, output: 4096 },
              },
            },
          },
        },
      })
      const model = await Provider.getModel(ref.providerID, ref.modelID)
      const agent = sessionRuntimeFromNativeAgent(
        await PrimaryAssistantRegistry.get("coding", { config: await Config.get() }),
      )
      const session = await Session.create({ kind: "assistant", title: "Producer boundary" })
      const taskID = options.bindTask ? Identifier.ascending("task") : undefined
      if (taskID) Database.immediateTransaction((db) => {
        const now = Date.now()
        db.insert(EngineTaskTable).values({ id: taskID, project_id: Instance.project.id, session_id: session.id,
          source: "test", product_pillar: "code", title: "Processor observation", request: "Qualify processor observation", time_created: now }).run()
      })
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "coding",
        time: { created: Date.now() },
        model: ref,
      })
      if (options.userContent) {
        await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: session.id, messageID: user.id,
          type: "text", kind: "user_content", text: options.userContent,
        })
      }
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
      const controller = new AbortController()
      if (user.role !== "user" || assistant.role !== "assistant")
        throw new Error("Processor fixture participant roles are invalid")
      const processor = SessionProcessor.create({
        assistantMessage: assistant,
        sessionID: session.id,
        model,
        abort: controller.signal,
      })
      await run({
        directory: project.path,
        sessionID: session.id,
        controller,
        taskID,
        processor,
        process: (tools, stream, prepareStep) =>
          processor.process({
            user,
            agentID: "coding",
            agent,
            abort: controller.signal,
            sessionID: session.id,
            system: [],
            messages: [{ role: "user", content: options.userContent ?? "Commit the requested operation." }],
            tools,
            model,
            stream,
            prepareStep,
          }),
      })
    },
  })
}

test("Stream-then-Execute defers local side effects until stream completion so an idle stream retries cleanly", async () => {
  await processorFixture(async ({ directory, processor, process, controller }) => {
    const file = path.join(directory, "effect.txt")
    let streamCalls = 0
    let executeCount = 0
    let observedCountDuringFirstToolCall = -1
    const language = new MockLanguageModelV3({
      doStream: async () => {
        streamCalls += 1
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "stream-start", warnings: [] },
              { type: "tool-call", toolCallId: "commit-once", toolName: "commit", input: "{}" },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 1, text: 1, reasoning: 0 },
                },
              },
            ],
          }),
        }
      },
    })
    const provider = useStreamLanguage(language)
    const engine = spyOn(EngineConfig, "get").mockResolvedValue({
      ...EngineConfig.defaults,
      activity: { ...EngineConfig.defaults.activity, session_llm_idle_ms: 150 },
    })
    const backoff = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
    try {
      const result = await process(
        {
          commit: tool({
            inputSchema: z.object({}),
            execute: async () => {
              executeCount += 1
              await fs.appendFile(file, "committed\n")
              return { title: "Committed", output: "Persisted one operation", metadata: {} }
            },
          }),
        },
        {
          onChunk: async ({ chunk }) => {
            if (chunk.type === "tool-call" && streamCalls === 1) {
              observedCountDuringFirstToolCall = executeCount
              await Bun.sleep(250)
            }
          },
        },
      )
      expect({
        result,
        streamCalls,
        observedCountDuringFirstToolCall,
        executeCount,
        bytes: await fs.readFile(file, "utf8"),
        error: processor.message.error,
      }).toEqual({
        result: "continue",
        streamCalls: 2,
        observedCountDuringFirstToolCall: 0,
        executeCount: 1,
        bytes: "committed\n",
        error: undefined,
      })
    } finally {
      controller.abort(new DOMException("Release the owned producer fixture", "AbortError"))
      provider.mockRestore()
      engine.mockRestore()
      backoff.mockRestore()
    }
  })
}, 30_000)

test("processor observation records accepted and rejected current event identities in the canonical Task trace", async () => {
  await processorFixture(async ({ processor, process, taskID, sessionID }) => {
    if (!taskID) throw new Error("Expected actual Task binding")
    const recorded: Parameters<typeof AgentTrace.recordLLMStreamObservation>[0][] = []
    const originalRecord = AgentTrace.recordLLMStreamObservation
    const recorder = spyOn(AgentTrace, "recordLLMStreamObservation").mockImplementation((input) => {
      recorded.push(structuredClone(input)); originalRecord(input)
    })
    const stream = mockPreparedStream(async () => ({ stream: (async function* () {
      yield { type: "start" }
      yield { type: "reasoning-start", id: "reasoning-one" }
      yield { type: "reasoning-start", id: "reasoning-one" }
      yield { type: "reasoning-end", id: "reasoning-one" }
      yield { type: "text-start", id: "text-one" }
      yield { type: "text-delta", id: "different-text", text: "ignored identity" }
      yield { type: "text-delta", id: "text-one", text: "actual answer" }
      yield { type: "text-delta", id: "text-one", text: " " }
      yield { type: "text-end", id: "text-one" }
      yield { type: "tool-input-start", id: "known-call", toolName: "echo" }
      yield { type: "tool-input-delta", id: "known-call", delta: "{}" }
      yield { type: "tool-input-start", id: "known-call", toolName: "echo" }
      yield { type: "tool-input-delta", id: "known-call", delta: " " }
      yield { type: "tool-input-delta", id: "unknown-call", delta: "{}" }
      yield { type: "tool-input-delta", delta: "{}" }
      yield { type: "tool-call", toolCallId: "known-call", toolName: "echo", input: {} }
      yield { type: "tool-input-delta", id: "known-call", delta: "late" }
      yield { type: "tool-result", toolCallId: "known-call", toolName: "echo", input: {}, output: { title: "Echo", output: "actual result", metadata: {} } }
      yield { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    })() }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    try {
      await process({})
      const settled = recorded.find((entry) => entry.phase === "settled")
      expect(settled).toMatchObject({ taskID, sessionID, activity: { assistantMessageID: processor.message.id, attempt: 0 },
        observation: { phase: "awaiting_event", received: 19, finished: 19,
          types: { "tool-input-start": 2, "tool-input-delta": 5, "text-delta": 3, "reasoning-start": 2 },
          acceptedTypes: { "tool-input-start": 1, "tool-input-delta": 2, "text-delta": 2, "reasoning-start": 1 },
          heartbeatTypes: { "tool-input-start": 1, "tool-input-delta": 1, "text-delta": 1, "text-start": 1, "text-end": 1 },
          reasons: { missing_id: 1, unknown_tool: 1, not_pending: 1, stream_mismatch: 1, duplicate_start: 2, nonsemantic: 2 } } })
      expect(await MessageStore.parts(processor.message.id)).toContainEqual(expect.objectContaining({ type: "text", text: "actual answer " }))
      expect(AgentTrace.readTaskEvents(taskID)).toContainEqual(expect.objectContaining({ kind: "llm_stream_observation",
        taskID, sessionID, payload: expect.objectContaining({ phase: "settled", observation: settled!.observation }) }))
    } finally { stream.mockRestore(); recorder.mockRestore() }
  }, { bindTask: true })
}, 30_000)

test("abort during an awaited caller hook publishes its immediate hook phase and a separately settled observation", async () => {
  await processorFixture(async ({ controller, processor, process, taskID }) => {
    if (!taskID) throw new Error("Expected actual Task binding")
    const hookEntered = Promise.withResolvers<void>()
    const hookRelease = Promise.withResolvers<void>()
    const abortRecorded = Promise.withResolvers<void>()
    const recorded: Parameters<typeof AgentTrace.recordLLMStreamObservation>[0][] = []
    const originalRecord = AgentTrace.recordLLMStreamObservation
    const recorder = spyOn(AgentTrace, "recordLLMStreamObservation").mockImplementation((input) => {
      recorded.push(structuredClone(input)); originalRecord(input)
      if (input.phase === "aborted") abortRecorded.resolve()
    })
    const stream = mockPreparedStream(async () => ({ stream: (async function* () {
      yield { type: "start" }
    })() }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    const running = process({}, { onChunk: async () => { hookEntered.resolve(); await hookRelease.promise } })
    try {
      await hookEntered.promise
      controller.abort(new DOMException("Cancel the held caller hook", "AbortError"))
      await abortRecorded.promise
      expect(recorded.find((entry) => entry.phase === "aborted")).toMatchObject({ taskID,
        observation: { phase: "hook", received: 1, finished: 0 } })
      hookRelease.resolve()
      expect(await running).toBe("stop")
      expect(processor.message.error).toMatchObject({ name: "MessageAbortedError" })
      expect(recorded.find((entry) => entry.phase === "settled")).toMatchObject({ taskID,
        observation: { phase: "aborted", received: 1, finished: 1, failures: { abort: 1 } } })
      expect(AgentTrace.readTaskEvents(taskID).filter((entry) => entry.kind === "llm_stream_observation").map((entry) => { if (!entry.payload) throw new Error("Expected canonical stream observation payload"); return entry.payload.phase }))
        .toEqual(["aborted", "settled"])
    } finally { hookRelease.resolve(); await running; stream.mockRestore(); recorder.mockRestore() }
  }, { bindTask: true })
}, 30_000)

test("an aborted current attempt records its exact pending JSON structure through the canonical Trace owner", async () => {
  await processorFixture(async ({ controller, processor, process, taskID }) => {
    if (!taskID) throw new Error("Expected actual Task binding")
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const recorded: Parameters<typeof AgentTrace.recordLLMStreamObservation>[0][] = []
    const original = AgentTrace.recordLLMStreamObservation
    const recorder = spyOn(AgentTrace, "recordLLMStreamObservation").mockImplementation((input) => {
      recorded.push(structuredClone(input))
      original(input)
    })
    const stream = mockPreparedStream(async () => ({ stream: (async function* () {
      yield { type: "start" }
      yield { type: "tool-input-start", id: "complete-input", toolName: "echo" }
      yield { type: "tool-input-delta", id: "complete-input", delta: '{"n":null} \n' }
      yield { type: "tool-input-start", id: "partial-input", toolName: "echo" }
      yield { type: "tool-input-delta", id: "partial-input", delta: '{"x":' }
      yield { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    })() }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    const running = process({}, { onChunk: async ({ chunk }) => {
      if (chunk.type === "finish") { entered.resolve(); await release.promise }
    } })
    try {
      await entered.promise
      controller.abort(new DOMException("Close the owned pending input observation", "AbortError"))
      const aborted = recorded.find((entry) => entry.phase === "aborted")
      expect(aborted).toMatchObject({ taskID, activity: { assistantMessageID: processor.message.id, attempt: 0 },
        observation: { phase: "hook" }, pendingToolInputs: { pendingCount: 2, totalUTF16Length: 17,
          observedUTF16Length: 17, trimmedUTF16Length: 15, nonWhitespaceUTF16Length: 15,
          trailingWhitespaceUTF16Length: 2, rootFieldCount: 1, valueTypes: { null: 1 },
          states: { complete_json: 1, syntax_error: 1 }, bookkeepingFailures: 0,
          sourceUTF16Budget: Math.floor(AgentTrace.eventByteBudget() / 2) } })
      release.resolve()
      expect(await running).toBe("stop")
      expect(processor.message.error).toMatchObject({ name: "MessageAbortedError" })
      expect(recorded.find((entry) => entry.phase === "settled")).toMatchObject({ pendingToolInputs: aborted!.pendingToolInputs })
      expect(AgentTrace.readTaskEvents(taskID)).toContainEqual(expect.objectContaining({ kind: "llm_stream_observation",
        payload: expect.objectContaining({ phase: "aborted", pendingToolInputs: aborted!.pendingToolInputs }) }))
    } finally { release.resolve(); await running; stream.mockRestore(); recorder.mockRestore() }
  }, { bindTask: true })
}, 30_000)

for (const boundary of ["complete", "cancel"] as const) {
  test(`overlapping text and reasoning preserve each stream through ${boundary}`, async () => {
    await processorFixture(async ({ controller, process, processor }) => {
      const snapshot = Promise.withResolvers<string>()
      let observed: string | undefined
      const stop = Bus.subscribe(Message.Event.PartUpdated, ({ properties: { part } }) => {
        if (part.messageID === processor.message.id && part.type === "text" && part.text === "first") {
          snapshot.resolve(part.text)
        }
      })
      const stream = mockPreparedStream(async () => ({ stream: (async function* () {
        yield { type: "start" }
        yield { type: "text-start", id: "a" }
        yield { type: "text-delta", id: "a", text: "first" }
        yield { type: "text-start", id: "a" }
        yield { type: "reasoning-start", id: "a" }
        yield { type: "reasoning-delta", id: "a", text: "same identifier" }
        yield { type: "text-start", id: "b" }
        yield { type: "text-delta", id: "b", text: "second\n" }
        yield { type: "text-end", id: "b", providerMetadata: { local: { itemId: "b" } } }
        observed = await withTimeout(snapshot.promise, 1_500, `First text snapshot before ${boundary}`)
        yield { type: "text-delta", id: "a", text: " piece\t" }
        yield { type: "reasoning-delta", id: "a", text: " \n" }
        if (boundary === "cancel") {
          controller.abort(new DOMException("Stop interleaved output", "AbortError"))
          return
        }
        yield { type: "reasoning-end", id: "a" }
        yield { type: "text-end", id: "a" }
        yield { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
      })() }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
      try {
        await process({})
        if (boundary === "cancel") expect(processor.message.error).toMatchObject({ name: "MessageAbortedError" })
        const parts = await MessageStore.parts(processor.message.id)
        expect(parts.filter(part => part.type === "text" || part.type === "reasoning")).toMatchObject([
          { type: "text", text: "first piece\t", time: { end: expect.any(Number) } },
          { type: "reasoning", text: "same identifier \n", time: { end: expect.any(Number) } },
          { type: "text", text: "second\n", time: { end: expect.any(Number) }, metadata: { local: { itemId: "b" } } },
        ])
        expect(observed).toBe("first")
      } finally { stop(); stream.mockRestore() }
    })
  }, 30_000)
}

test("a throwing diagnostic trace recorder preserves the original successful processor output", async () => {
  await processorFixture(async ({ process, processor }) => {
    const recorder = spyOn(AgentTrace, "recordLLMStreamObservation").mockImplementation(() => { throw new Error("Owned diagnostic writer failed") })
    const stream = mockPreparedStream(async () => ({ stream: (async function* () {
      yield { type: "start" }
      yield { type: "text-start", id: "answer" }
      yield { type: "text-delta", id: "answer", text: "Original successful output" }
      yield { type: "text-end", id: "answer" }
      yield { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    })() }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    try {
      expect(await process({})).toBe("continue")
      expect(recorder.mock.calls.length).toBeGreaterThanOrEqual(1)
      expect(await MessageStore.parts(processor.message.id)).toContainEqual(expect.objectContaining({ type: "text", text: "Original successful output" }))
    } finally { stream.mockRestore(); recorder.mockRestore() }
  }, { bindTask: true })
}, 30_000)

for (const boundary of ["complete", "cancel"] as const) {
  test(`pending Tool input publishes its real partial snapshot before ${boundary}`, async () => {
    await processorFixture(async ({ controller, processor, process, sessionID }) => {
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const events: Array<{ type: string; part?: Message.ToolPart; partID?: string }> = []
      ensureTaskMessageProtocolBridge()
      const visible: unknown[] = []
      const stopProtocol = ProtocolStore.subscribeEvents((event) => {
        visible.push(event.payload)
      }, { sessionID })
      const stopUpdated = Bus.subscribe(Message.Event.PartUpdated, ({ properties }) => {
        if (properties.part.sessionID === sessionID && properties.part.type === "tool") {
          events.push({ type: "updated", part: structuredClone(properties.part) })
        }
      })
      const stopRemoved = Bus.subscribe(Message.Event.PartRemoved, ({ properties }) => {
        if (properties.sessionID === sessionID) events.push({ type: "removed", partID: properties.partID })
      })
      const stream = mockPreparedStream(async (input) => ({
        stream: (async function* () {
          yield { type: "start" }
          yield { type: "tool-input-start", id: "partial-input", toolName: "echo" }
          yield { type: "tool-input-delta", id: "partial-input", delta: '{"value":"' }
          yield { type: "tool-input-start", id: "partial-input", toolName: "echo" }
          yield { type: "tool-input-delta", id: "partial-input", delta: "visible" }
          yield { type: "tool-input-start", id: "parallel-input", toolName: "echo" }
          yield { type: "tool-input-delta", id: "parallel-input", delta: '{"value":"second' }
          entered.resolve()
          await release.promise
          input.abort.throwIfAborted()
          yield { type: "tool-input-delta", id: "partial-input", delta: '"}' }
          yield { type: "tool-input-end", id: "partial-input" }
          // The SDK execution callback may admit input before stream's
          // consumer receives tool-call; both paths share one per-call lock.
          await processor.ensureToolPart("partial-input", "echo", { value: "visible" })
          yield { type: "tool-call", toolCallId: "partial-input", toolName: "echo", input: { value: "visible" } }
          yield {
            type: "tool-result", toolCallId: "partial-input", toolName: "echo", input: { value: "visible" },
            output: { title: "Echo", output: "visible", metadata: {} },
          }
          yield { type: "tool-input-delta", id: "parallel-input", delta: '"}' }
          yield { type: "tool-call", toolCallId: "parallel-input", toolName: "echo", input: { value: "second" } }
          yield {
            type: "tool-result", toolCallId: "parallel-input", toolName: "echo", input: { value: "second" },
            output: { title: "Echo", output: "second", metadata: {} },
          }
          yield { type: "finish", finishReason: "tool-calls", totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
        })(),
      }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
      const running = process({})
      try {
        await entered.promise
        await Bun.sleep(350)
        expect(events).toContainEqual({
          type: "updated",
          part: expect.objectContaining({
            sessionID, messageID: processor.message.id, tool: "echo", callID: "partial-input",
            orderKey: expect.any(String), state: expect.objectContaining({ status: "pending", raw: '{"value":"visible' }),
          }),
        })
        expect(visible).toContainEqual(expect.objectContaining({
          part: expect.objectContaining({ tool: "echo", state: expect.objectContaining({ status: "pending", raw: '{"value":"visible' }) }),
        }))
        expect(events).toContainEqual({ type: "updated", part: expect.objectContaining({
          callID: "parallel-input", state: expect.objectContaining({ status: "pending", raw: '{"value":"second' }),
        }) })
        if (boundary === "cancel") controller.abort(new DOMException("Cancel partial Tool input", "AbortError"))
        release.resolve()
        await running
        const pending = events.find((event) => event.part?.state.status === "pending")!.part!
        expect(events).toContainEqual({ type: "removed", partID: pending.id })
        const parallel = events.find((event) => event.part?.callID === "parallel-input")!.part!
        expect(events).toContainEqual({ type: "removed", partID: parallel.id })
        if (boundary === "complete") {
          const completed = (await MessageStore.parts(processor.message.id)).find((part) => part.type === "tool")
          expect(completed).toMatchObject({ id: pending.id, type: "tool", state: { status: "completed", input: { value: "visible" }, output: "visible" } })
          expect(await MessageStore.parts(processor.message.id)).toContainEqual(expect.objectContaining({
            id: parallel.id, state: expect.objectContaining({ status: "completed", input: { value: "second" }, output: "second" }),
          }))
          expect(events.findIndex((event) => event.type === "removed")).toBeLessThan(
            events.findIndex((event) => event.part?.state.status === "running"),
          )
        } else {
          expect(processor.message.error).toMatchObject({ name: "MessageAbortedError" })
        }
      } finally {
        release.resolve()
        controller.abort()
        await running
        stopUpdated()
        stopRemoved()
        stopProtocol()
        stream.mockRestore()
      }
    })
  }, 30_000)
}

test("reasoning fragments retain separators across sibling closure and terminal flush", async () => {
  await processorFixture(async ({ process, processor }) => {
    const updates: [string, string][] = []
    const stop = Bus.subscribe(Message.Event.PartDelta, ({ properties: part }) => {
      if (part.messageID === processor.message.id && part.partType === "reasoning") {
        updates.push([part.delta, part.value])
      }
    })
    const stream = mockPreparedStream(async () => ({ stream: (async function* () {
      yield { type: "start" }
      yield { type: "reasoning-start", id: "main" }
      for (const [id, text] of [["first", "early"], ["separator", "\n[] \t"], ["last", "-latest"]]) {
        yield { type: "reasoning-delta", id: "main", text }
        yield { type: "reasoning-start", id }
        yield { type: "reasoning-end", id }
      }
      yield { type: "reasoning-delta", id: "main", text: "\r\n" }
      yield { type: "reasoning-end", id: "main" }
      yield { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    })() }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    try {
      await process({})
      expect(updates).toEqual([
        ["early", "early"],
        ["\n[] \t-latest", "early\n[] \t-latest"],
        ["\r\n", "early\n[] \t-latest\r\n"],
      ])
    } finally { stop(); stream.mockRestore() }
  })
}, 30_000)

test("slow reasoning publication keeps batch values aligned and delivers new deltas before stream end", async () => {
  await processorFixture(async ({ process, processor }) => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const delivered = Promise.withResolvers<void>()
    const events: [string, string][] = []
    let live: [string, string][] = []
    const stop = Bus.subscribe(Message.Event.PartDelta, async ({ properties: part }) => {
      if (part.messageID !== processor.message.id || part.partType !== "reasoning") return
      events.push([part.delta, part.value])
      if (part.delta === "early") {
        started.resolve()
        await release.promise
      }
      if (part.value === "other-later") delivered.resolve()
    })
    const stream = mockPreparedStream(async () => ({ stream: (async function* () {
      yield { type: "start" }
      yield { type: "reasoning-start", id: "constructor" }
      yield { type: "reasoning-start", id: "second" }
      yield { type: "reasoning-delta", id: "constructor", text: "early" }
      yield { type: "reasoning-delta", id: "second", text: "other" }
      try {
        await withTimeout(started.promise, 2_000, "Early reasoning delta subscriber")
        yield { type: "reasoning-delta", id: "constructor", text: "-latest" }
        yield { type: "reasoning-delta", id: "second", text: "-later" }
      } finally {
        release.resolve()
      }
      await withTimeout(delivered.promise, 2_000, "Latest reasoning delta delivery")
      live = events.slice()
      yield { type: "reasoning-end", id: "constructor" }
      yield { type: "reasoning-end", id: "second" }
      yield { type: "finish", finishReason: "stop", totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    })() }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    try {
      await process({})
      expect(live).toEqual([
        ["early", "early"], ["other", "other"],
        ["-latest", "early-latest"], ["-later", "other-later"],
      ])
      const parts = await MessageStore.parts(processor.message.id)
      expect(parts.filter(part => part.type === "reasoning").map(part => part.text)).toEqual(["early-latest", "other-later"])
    } finally { release.resolve(); stop(); stream.mockRestore() }
  })
}, 30_000)

test("a delta received during slow draft publication produces a complete latest snapshot", async () => {
  await processorFixture(async ({ controller, process, sessionID }) => {
    const publishing = Promise.withResolvers<void>()
    const subscriberRelease = Promise.withResolvers<void>()
    const lastDelta = Promise.withResolvers<void>()
    const providerRelease = Promise.withResolvers<void>()
    const latest = Promise.withResolvers<void>()
    const rawValues: string[] = []
    const stop = Bus.subscribe(Message.Event.PartUpdated, async ({ properties: { part } }) => {
      if (part.sessionID !== sessionID || part.type !== "tool" || part.state.status !== "pending") return
      rawValues.push(part.state.raw)
      if (part.state.raw === '{"value":"first') {
        publishing.resolve()
        await subscriberRelease.promise
      }
      if (part.state.raw === '{"value":"first-last') latest.resolve()
    })
    const stream = mockPreparedStream(async (input) => ({
      stream: (async function* () {
        yield { type: "start" }
        yield { type: "tool-input-start", id: "slow-publication", toolName: "echo" }
        yield { type: "tool-input-delta", id: "slow-publication", delta: '{"value":"first' }
        await publishing.promise
        yield { type: "tool-input-delta", id: "slow-publication", delta: "-last" }
        lastDelta.resolve()
        await providerRelease.promise
        input.abort.throwIfAborted()
      })(),
    }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    const running = process({})
    try {
      await withTimeout(lastDelta.promise, 2_000, "Final tool input delta during draft publication")
      subscriberRelease.resolve()
      await withTimeout(latest.promise, 1_000, "Latest tool input snapshot delivery")
      expect(rawValues).toContain('{"value":"first-last')
    } finally {
      subscriberRelease.resolve()
      publishing.resolve()
      controller.abort(new DOMException("End partial input test", "AbortError"))
      providerRelease.resolve()
      try {
        await running
      } finally {
        stop()
        stream.mockRestore()
      }
    }
  })
}, 30_000)

test("cancelling paused step preparation settles its activity only after the producer relinquishes it", async () => {
  await processorFixture(async ({ controller, processor, process, sessionID }) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let releasedAt = 0
    const provider = useStreamLanguage(
      new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: [] }) }) }),
    )
    try {
      const running = process({}, undefined, async () => {
        entered.resolve()
        await release.promise
        releasedAt = Date.now()
        return undefined
      })
      await entered.promise
      controller.abort(
        new ExecutionCancellationError({
          source: "session_prompt",
          sessionID,
          message: "Cancel the paused preparation",
          origin: createExecutionCancellationOrigin({
            actor: "runtime",
            source: "process.shutdown",
            surface: "producer-test",
            reason: "Cancel the paused preparation",
            targetSessionID: sessionID,
          }),
        }),
      )
      await Bun.sleep(20)
      release.resolve()
      const result = await running
      const outcomes = Database.use((db) => db.select().from(ProviderActivityOutcomeTable).all())
      expect(outcomes[0]!.time_created).toBeGreaterThanOrEqual(releasedAt)
      expect({ result, error: processor.message.error, outcomes }).toMatchObject({
        result: "stop",
        error: { name: "MessageAbortedError" },
        outcomes: [
          expect.objectContaining({
            data: expect.objectContaining({ outcome: "aborted", error_class: "external_abort", attempt_count: 1 }),
          }),
        ],
      })
    } finally {
      release.resolve()
      provider.mockRestore()
    }
  })
}, 30_000)

test("a speculative batch publishes only the read delivered after stream retry", async () => {
  await processorFixture(async ({ directory, sessionID, processor, process }) => {
    const target = path.join(directory, "panel.txt")
    const neighbor = path.join(directory, "caption.txt")
    const previous = FileTime.read(sessionID, target, Buffer.from("previously delivered"))
    await fs.writeFile(target, "external change")
    await fs.writeFile(neighbor, "not yet delivered")
    const config = await Config.get()
    const { tools } = await resolveTestCapabilityTools({
      config, session: await Session.get(sessionID), assistant: processor.message, processor,
      model: await Provider.getModel(processor.message.providerID, processor.message.modelID),
      agent: sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding", { config })),
      agentID: "coding", messages: await Session.messages({ sessionID }),
    })
    const firstRead = Promise.withResolvers<unknown>()
    const execute = tools.read!.execute!
    tools.read!.execute = async (args, opts) => {
      try {
        const value = await execute(args, opts)
        if (opts.toolCallId === "preview") firstRead.resolve(value)
        return value
      } catch (error) {
        if (opts.toolCallId === "preview") firstRead.reject(error)
        throw error
      }
    }
    let attempt = 0
    const observations: (string | undefined)[] = []
    using backoff = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
    using stream = mockPreparedStream(async () => ({
      stream: (async function* () {
        attempt++
        yield { type: "start" }
        if (attempt === 1) {
          yield { type: "tool-call", toolCallId: "preview", toolName: "read", input: { files: ["panel.txt", "caption.txt"] } }
          await firstRead.promise
          observations.push(FileTime.get(sessionID, target))
          throw Object.assign(new Error("ECONNRESET: The socket connection was closed unexpectedly."), { code: "ECONNRESET" })
        }
        observations.push(FileTime.get(sessionID, target))
        yield { type: "tool-call", toolCallId: "delivered", toolName: "read", input: { filePath: "caption.txt" } }
        yield { type: "finish-step", finishReason: "tool-calls", usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 } }
        yield { type: "finish", finishReason: "tool-calls", totalUsage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 } }
      })(),
    }) as unknown as Awaited<ReturnType<typeof LLM.stream>>)
    await process(tools)
    const parts = await MessageStore.parts(processor.message.id)
    const delivered = parts.find(part => part.type === "tool" && part.callID === "delivered")
    expect(delivered).toMatchObject({
      state: {
        status: "completed", output: expect.stringContaining("1: not yet delivered"),
        metadata: { revisions: [FileTime.get(sessionID, neighbor)] },
      },
    })
    expect(await firstRead.promise).toMatchObject({ output: expect.stringContaining("1: external change") })
    const writer = await WriteTool.init()
    const ctx: Tool.Context = {
      sessionID, messageID: processor.message.id, agent: "coding", abort: new AbortController().signal,
      executionAuthority: await resolveSessionExecutionAuthority({
        sessionID, projectID: Instance.project.id, expected: { kind: "conversation" },
      }),
      executionSurface: Tool.executionSurface(["write"], []), messages: [], metadata() {},
    }
    await expect(writer.execute({ filePath: target, content: "overwrite" }, ctx)).rejects.toBeInstanceOf(FileWriteConflictError)
    expect(await fs.readFile(target, "utf8")).toBe("external change")
    expect(observations).toEqual([previous, previous])
    await writer.execute({ filePath: neighbor, content: "edited after delivery" }, ctx)
    expect(await fs.readFile(neighbor, "utf8")).toBe("edited after delivery")
  }, { userContent: "Review panel.txt and caption.txt." })
}, 30_000)

test("Phase-1 ECONNRESET after handled local and speculative tool-call chunks retries cleanly and settles Attempt 2 tools", async () => {
  await processorFixture(async ({ directory, processor, process, controller }) => {
    const targetFile = path.join(directory, "retry-effect.txt")
    await fs.writeFile(path.join(directory, "seed.txt"), "seed-payload\n")
    let streamCalls = 0
    let commitExecutions = 0
    let speculativeReadStartedOnAttempt1 = false
    const specStarted = Promise.withResolvers<void>()
    const backoff = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
    const stream = mockPreparedStream(async () => {
      streamCalls += 1
      const attempt = streamCalls
      return {
        stream: (async function* () {
          yield { type: "start" }
          yield { type: "text-start", id: `txt-${attempt}` }
          yield { type: "text-delta", id: `txt-${attempt}`, text: `attempt-${attempt}-note` }
          yield { type: "text-end", id: `txt-${attempt}` }
          yield { type: "tool-input-start", id: `read-${attempt}`, toolName: "read" }
          yield { type: "tool-input-delta", id: `read-${attempt}`, delta: '{"filePath":"seed.txt"}' }
          yield {
            type: "tool-call",
            toolCallId: `read-${attempt}`,
            toolName: "read",
            input: { filePath: "seed.txt" },
            providerMetadata: { openai: { itemId: `fc_read_${attempt}` } },
          }
          if (attempt === 1) {
            await specStarted.promise
          }
          yield {
            type: "tool-call",
            toolCallId: `commit-${attempt}`,
            toolName: "commit",
            input: { tag: `run-${attempt}` },
            providerMetadata: { openai: { itemId: `fc_commit_${attempt}` } },
          }
          if (attempt === 1) {
            throw Object.assign(
              new Error("Cannot connect to API: ECONNRESET: The socket connection was closed unexpectedly."),
              { code: "ECONNRESET" },
            )
          }
          yield {
            type: "finish-step",
            finishReason: "tool-calls",
            usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 },
          }
          yield {
            type: "finish",
            finishReason: "tool-calls",
            totalUsage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 },
          }
        })(),
      } as unknown as Awaited<ReturnType<typeof LLM.stream>>
    })

    try {
      const outcome = await process({
        read: bindToolExecutionMode(
          tool({
            inputSchema: z.object({ filePath: z.string() }),
            execute: async ({ filePath }, opts) => {
              await processor.ensureToolPart(opts.toolCallId, "read", { filePath })
              if (streamCalls === 1) {
                speculativeReadStartedOnAttempt1 = true
                specStarted.resolve()
              }
              const text = await fs.readFile(path.join(directory, filePath), "utf8")
              return { title: "Read seed", output: text.trim(), metadata: {} }
            },
          }),
          "ordinary",
        ),
        commit: bindToolExecutionMode(
          tool({
            inputSchema: z.object({ tag: z.string() }),
            execute: async ({ tag }, opts) => {
              await processor.ensureToolPart(opts.toolCallId, "commit", { tag })
              commitExecutions += 1
              await fs.appendFile(targetFile, `${tag}\n`)
              return { title: "Committed", output: `saved:${tag}`, metadata: {} }
            },
          }),
          "serialized",
        ),
      })

      const parts = await MessageStore.parts(processor.message.id)
      const textParts = parts.filter((part) => part.type === "text")
      const toolParts = parts.filter((part) => part.type === "tool")

      expect(outcome).toBe("continue")
      expect(streamCalls).toBe(2)
      expect(speculativeReadStartedOnAttempt1).toBe(true)
      expect(commitExecutions).toBe(1)
      expect(await fs.readFile(targetFile, "utf8")).toBe("run-2\n")
      expect(processor.message.finish).toBe("tool-calls")
      expect(textParts.map((part) => part.text)).toEqual(["attempt-2-note"])
      expect(toolParts).toMatchObject([
        {
          callID: "read-2",
          tool: "read",
          metadata: { openai: { itemId: "fc_read_2" } },
          state: { status: "completed", input: { filePath: "seed.txt" }, output: "seed-payload" },
        },
        {
          callID: "commit-2",
          tool: "commit",
          metadata: { openai: { itemId: "fc_commit_2" } },
          state: { status: "completed", input: { tag: "run-2" }, output: "saved:run-2" },
        },
      ])
    } finally {
      specStarted.resolve()
      controller.abort(new DOMException("Release Phase-1 retry fixture", "AbortError"))
      stream.mockRestore()
      backoff.mockRestore()
    }
  })
}, 30_000)

test.each(["cancelled", "fatal"])("%s local batch persists the observed provider finish and usage exactly once", async exit => {
  await processorFixture(async ({ process, processor, controller, sessionID }) => {
    using provider = useStreamLanguage(toolCallModel(["cancel"]))
    await process({
      cancel: tool({
        inputSchema: z.object({}),
        execute: async (): Promise<string> => {
          if (exit === "fatal") {
            throw Object.assign(new Error("catalog changed"), { name: "McpCatalogBindingStaleError" })
          }
          controller.abort(new DOMException("Cancelled in local execution", "AbortError"))
          throw controller.signal.reason
        },
      }),
    })
    const message = await MessageStore.get({ sessionID, messageID: processor.message.id })
    const phases = message.parts.filter(part => part.type === "step-start" || part.type === "step-finish")
    expect(phases.map(part => part.type)).toEqual(["step-start", "step-finish"])
    expect(phases[1]).toMatchObject({ reason: "tool-calls", tokens: { input: 1, output: 1 } })
    if (message.info.role !== "assistant") throw new Error("Expected assistant usage")
    expect(phases[1]).toMatchObject({ cost: message.info.cost, tokens: message.info.tokens })
    expect(message.info.time.completed).toEqual(expect.any(Number))
  })
})

for (const boundary of ["before", "during", "end hook"] as const) {
  test(`staged calls retain draft retirement and provider finish evidence across ${boundary}`, async () => {
    await processorFixture(async ({ controller, process, processor, sessionID }) => {
      const drafts = new Set<string>()
      const removed: string[] = []
      const abort = () => controller.abort(new DOMException("cancel staged execution", "AbortError"))
      const updated = Bus.subscribe(Message.Event.PartUpdated, ({ properties: { part } }) => {
        if (part.sessionID === sessionID && part.type === "tool" && part.state.status === "pending") drafts.add(part.id)
      })
      const retired = Bus.subscribe(Message.Event.PartRemoved, ({ properties }) => {
        if (properties.sessionID === sessionID && properties.partType === "tool") {
          removed.push(properties.partID)
          if (boundary === "during") abort()
        }
      })
      using stream = mockPreparedStream(async () => ({
        stream: (async function* () {
          yield { type: "start" }
          for (const id of ["one", "two"]) {
            yield { type: "tool-input-start", id, toolName: "echo" }
            yield { type: "tool-input-delta", id, delta: "{}" }
            yield { type: "tool-input-end", id }
            yield { type: "tool-call", toolCallId: id, toolName: "echo", input: {} }
          }
          const usage = { inputTokens: 23, outputTokens: 5, totalTokens: 28 }
          yield { type: "finish-step", finishReason: "tool-calls", usage }
          yield { type: "finish", finishReason: "tool-calls", totalUsage: usage }
        })(),
      }) as unknown as LLM.StreamResult)
      try {
        await process({
          echo: tool({ inputSchema: z.object({}), execute: async () => ({ title: "Echo", output: "ok", metadata: {} }) }),
        }, { onEnd: async () => {
          if (boundary === "before") abort()
          if (boundary === "end hook") throw new HostProcessingFaultError("late stream end rejection")
        } }).catch(error => {
          if (!controller.signal.aborted && boundary !== "end hook") throw error
        })
        expect(drafts.size).toBe(2)
        expect(removed.sort()).toEqual([...drafts].sort())
        const parts = await MessageStore.parts(processor.message.id)
        expect(parts.filter(p => p.type === "step-finish")).toMatchObject([
          { reason: "tool-calls", tokens: { input: 23, output: 5 } },
        ])
        expect(parts.filter(p => p.type === "tool").map(p => [p.callID, p.state.status])).toEqual([
          ["one", "error"], ["two", "error"],
        ])
      } finally {
        updated()
        retired()
      }
    })
  }, 30_000)
}
