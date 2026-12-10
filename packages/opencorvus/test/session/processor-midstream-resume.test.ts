import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { Config } from "../../src/config/config"
import { Identifier } from "../../src/id/id"
import { DefaultLLMActivityPolicy } from "../../src/llm/activity"
import { Instance } from "../../src/project/instance"
import type { Provider } from "../../src/provider/provider"
import { Session } from "../../src/session"
import { LLM } from "../../src/session/llm"
import { Message } from "../../src/session/message"
import { MessageStore } from "../../src/session/message-store"
import { SessionProcessor } from "../../src/session/processor"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

function providerModel(): Provider.Model {
  return {
    id: "midstream-resume-model",
    providerID: "midstream-resume-provider",
    name: "Midstream Resume Model",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    api: { id: "midstream-resume", npm: "@ai-sdk/anthropic" },
    options: {},
  } as Provider.Model
}

async function createAssistantMessage(input: {
  sessionID: string
  parentID: string
  directory: string
  model: Provider.Model
}) {
  return Session.updateMessage({
    id: Identifier.ascending("message"),
    parentID: input.parentID,
    sessionID: input.sessionID,
    role: "assistant",
    author: "coding",
    agent: "coding",
    path: { cwd: input.directory, root: input.directory },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: input.model.id,
    providerID: input.model.providerID,
    time: { created: Date.now() },
  })
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SessionProcessor mid-stream transient tool continuation", () => {
  test("seals persisted tool outcomes as tool-calls and returns continue after a transient post-tool stream drop", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = providerModel()
        const config = await Config.get()
        const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
        const agent = sessionRuntimeFromNativeAgent(nativeAgent)
        const session = await Session.create({ kind: "assistant", title: "Midstream transient resume" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "coding",
          agent: "coding",
          time: { created: Date.now() },
          model: { providerID: model.providerID, modelID: model.id },
        })
        const assistant = await createAssistantMessage({
          sessionID: session.id,
          parentID: user.id,
          directory: project.path,
          model,
        })
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort,
          allowMidStreamToolContinuation: true,
        })
        const backoffSpy = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
        let streamAttempts = 0
        const streamSpy = spyOn(LLM, "stream").mockImplementation(async () => {
          streamAttempts += 1
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "tool-call", toolCallId: "call_committed_1", toolName: "write_once", input: { value: 1 } }
              yield {
                type: "tool-result",
                toolCallId: "call_committed_1",
                input: { value: 1 },
                output: { title: "Wrote once", output: "persisted-value-1", metadata: {} },
              }
              yield { type: "text-start", id: "partial-text" }
              yield { type: "text-delta", id: "partial-text", text: "Halfway before socket reset" }
              throw Object.assign(new Error("Cannot connect to API: The socket connection was closed unexpectedly"), {
                code: "ECONNRESET",
              })
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })
        try {
          const outcome = await processor.process({
            user,
            agentID: "coding",
            agent,
            abort,
            sessionID: session.id,
            system: [],
            messages: [],
            tools: {},
            model,
          })
          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          const toolPart = persisted.parts.find((part) => part.type === "tool")
          expect(outcome).toBe("continue")
          expect(streamAttempts).toBe(1)
          expect(persisted.info.error).toBeUndefined()
          expect(persisted.info).toMatchObject({
            finish: "tool-calls",
            time: { completed: expect.any(Number) },
          })
          expect(toolPart).toMatchObject({
            type: "tool",
            callID: "call_committed_1",
            tool: "write_once",
            state: { status: "completed", output: "persisted-value-1" },
          })
        } finally {
          streamSpy.mockRestore()
          backoffSpy.mockRestore()
          SessionProcessor.MidStreamContinuationTestHooks.forgetMidStreamToolContinuations(session.id)
        }
      },
    })
  })

  test("retains an open Task-root assistant message on mid-stream transient recovery", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = providerModel()
        const config = await Config.get()
        const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
        const agent = sessionRuntimeFromNativeAgent(nativeAgent)
        const session = await Session.create({ kind: "assistant", title: "Task-root midstream resume" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "coding",
          agent: "coding",
          time: { created: Date.now() },
          model: { providerID: model.providerID, modelID: model.id },
        })
        const assistant = await createAssistantMessage({
          sessionID: session.id,
          parentID: user.id,
          directory: project.path,
          model,
        })
        const abort = new AbortController().signal
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort,
          retainAssistantOnToolContinuation: true,
          stopAfterAssistantCompletion: true,
          allowMidStreamToolContinuation: true,
        })
        const backoffSpy = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
        const streamSpy = spyOn(LLM, "stream").mockImplementation(async () => ({
          stream: (async function* () {
            yield { type: "start" }
            yield { type: "tool-call", toolCallId: "call_root_1", toolName: "dispatch_agent", input: { target: "a" } }
            yield {
              type: "tool-result",
              toolCallId: "call_root_1",
              input: { target: "a" },
              output: { title: "Dispatched", output: "accepted", metadata: {} },
            }
            throw Object.assign(new Error("Cannot connect to API: The socket connection was closed unexpectedly"), {
              code: "ECONNRESET",
            })
          })(),
        }) as Awaited<ReturnType<typeof LLM.stream>>)
        try {
          const outcome = await processor.process({
            user,
            agentID: "coding",
            agent,
            abort,
            sessionID: session.id,
            system: [],
            messages: [],
            tools: {},
            model,
          })
          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          expect(outcome).toBe("continue")
          expect(processor.message.finish).toBe("tool-calls")
          expect(persisted.info.error).toBeUndefined()
          expect(persisted.info.time.completed).toBeUndefined()
        } finally {
          streamSpy.mockRestore()
          backoffSpy.mockRestore()
          SessionProcessor.MidStreamContinuationTestHooks.forgetMidStreamToolContinuations(session.id)
        }
      },
    })
  })

  test("trips into ProcessorUnsafeRetryError once consecutive mid-stream drops exceed the continuation cap", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = providerModel()
        const config = await Config.get()
        const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
        const agent = sessionRuntimeFromNativeAgent(nativeAgent)
        const session = await Session.create({ kind: "assistant", title: "Midstream cap" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "coding",
          agent: "coding",
          time: { created: Date.now() },
          model: { providerID: model.providerID, modelID: model.id },
        })
        const abort = new AbortController().signal
        const backoffSpy = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
        let callIndex = 0
        const streamSpy = spyOn(LLM, "stream").mockImplementation(async () => {
          callIndex += 1
          const id = `call_cap_${callIndex}`
          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "tool-call", toolCallId: id, toolName: "ping", input: {} }
              yield {
                type: "tool-result",
                toolCallId: id,
                input: {},
                output: { title: "Ping", output: `ok-${callIndex}`, metadata: {} },
              }
              throw Object.assign(new Error("Cannot connect to API: The socket connection was closed unexpectedly"), {
                code: "ECONNRESET",
              })
            })(),
          } as Awaited<ReturnType<typeof LLM.stream>>
        })
        try {
          const cap = SessionProcessor.MidStreamContinuationTestHooks.MAX_MID_STREAM_TOOL_CONTINUATIONS
          const results: string[] = []
          let lastError: Message.Assistant["error"]
          for (let i = 0; i <= cap; i++) {
            const assistant = await createAssistantMessage({
              sessionID: session.id,
              parentID: user.id,
              directory: project.path,
              model,
            })
            const processor = SessionProcessor.create({
              assistantMessage: assistant,
              sessionID: session.id,
              model,
              abort,
              allowMidStreamToolContinuation: true,
            })
            results.push(
              await processor.process({
                user,
                agentID: "coding",
                agent,
                abort,
                sessionID: session.id,
                system: [],
                messages: [],
                tools: {},
                model,
              }),
            )
            lastError = (await MessageStore.get({ sessionID: session.id, messageID: assistant.id })).info.error
          }
          expect(results).toEqual([...Array(cap).fill("continue"), "stop"])
          expect(lastError).toMatchObject({
            name: "UnknownError",
            data: { message: expect.stringContaining("ProcessorUnsafeRetryError") },
          })
        } finally {
          streamSpy.mockRestore()
          backoffSpy.mockRestore()
          SessionProcessor.MidStreamContinuationTestHooks.forgetMidStreamToolContinuations(session.id)
        }
      },
    })
  })

  test("honors an external abort arriving during mid-stream continuation backoff", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const model = providerModel()
        const config = await Config.get()
        const nativeAgent = await PrimaryAssistantRegistry.get("coding", { config })
        const agent = sessionRuntimeFromNativeAgent(nativeAgent)
        const session = await Session.create({ kind: "assistant", title: "Midstream abort during backoff" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "coding",
          agent: "coding",
          time: { created: Date.now() },
          model: { providerID: model.providerID, modelID: model.id },
        })
        const assistant = await createAssistantMessage({
          sessionID: session.id,
          parentID: user.id,
          directory: project.path,
          model,
        })
        const controller = new AbortController()
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort: controller.signal,
          allowMidStreamToolContinuation: true,
        })
        const backoffSpy = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(5_000)
        const streamSpy = spyOn(LLM, "stream").mockImplementation(async () => ({
          stream: (async function* () {
            yield { type: "start" }
            yield { type: "tool-call", toolCallId: "call_abort_backoff", toolName: "ping", input: {} }
            yield {
              type: "tool-result",
              toolCallId: "call_abort_backoff",
              input: {},
              output: { title: "Ping", output: "ok", metadata: {} },
            }
            setTimeout(() => controller.abort(new DOMException("User cancelled", "AbortError")), 40)
            throw Object.assign(new Error("Cannot connect to API: The socket connection was closed unexpectedly"), {
              code: "ECONNRESET",
            })
          })(),
        }) as Awaited<ReturnType<typeof LLM.stream>>)
        try {
          const startedAt = Date.now()
          const outcome = await processor.process({
            user,
            agentID: "coding",
            agent,
            abort: controller.signal,
            sessionID: session.id,
            system: [],
            messages: [],
            tools: {},
            model,
          })
          const elapsedMs = Date.now() - startedAt
          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          expect(outcome).toBe("stop")
          expect(elapsedMs).toBeLessThan(1_500)
          expect(persisted.info).toMatchObject({
            finish: "error",
            error: { name: "MessageAbortedError" },
          })
        } finally {
          streamSpy.mockRestore()
          backoffSpy.mockRestore()
          SessionProcessor.MidStreamContinuationTestHooks.forgetMidStreamToolContinuations(session.id)
        }
      },
    })
  })
})
