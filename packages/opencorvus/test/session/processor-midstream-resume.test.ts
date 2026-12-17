import { afterEach, describe, expect, spyOn, test } from "bun:test"
import type { TextStreamPart, ToolSet } from "ai"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { Config } from "../../src/config/config"
import { Identifier } from "../../src/id/id"
import { DefaultLLMActivityPolicy } from "../../src/llm/activity"
import { Instance } from "../../src/project/instance"
import type { Provider } from "../../src/provider/provider"
import { buildHardErrorFromFinalMessage } from "../../src/runtime/run-error"
import { Session } from "../../src/session"
import type { LLM } from "../../src/session/llm"
import { Message } from "../../src/session/message"
import { MessageStore } from "../../src/session/message-store"
import { SessionProcessor } from "../../src/session/processor"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"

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

async function createTurn(title: string) {
  const model = providerModel()
  const config = await Config.get()
  const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding", { config }))
  const session = await Session.create({ kind: "assistant", title })
  const user = Message.User.parse(await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id,
    role: "user", author: "coding", agent: "coding", time: { created: Date.now() },
    model: { providerID: model.providerID, modelID: model.id },
  }))
  return { model, agent, session, user }
}

function interruptedToolStream(
  call: { toolCallId: string; toolName: string; input: object },
  title: string,
  output: string,
  partial?: string,
): LLM.StreamResult {
  const chunks: TextStreamPart<ToolSet>[] = [
    { type: "start" },
    { type: "tool-call", ...call },
    { type: "tool-result", ...call, output: { title, output, metadata: {} } },
  ]
  if (partial) chunks.push(
    { type: "text-start", id: "partial-text" },
    { type: "text-delta", id: "partial-text", text: partial },
  )
  const stream = new ReadableStream<TextStreamPart<ToolSet>>({
    pull(controller) {
      const next = chunks.shift()
      if (next) controller.enqueue(next)
      else controller.error(Object.assign(new Error("Cannot connect to API: The socket connection was closed unexpectedly"), {
        code: "ECONNRESET",
      }))
    },
  }, { highWaterMark: 0 })
  return { stream } as LLM.StreamResult
}

async function createAssistantMessage(input: {
  sessionID: string
  parentID: string
  directory: string
  model: Provider.Model
}) {
  return Message.Assistant.parse(await Session.updateMessage({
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
  }))
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SessionProcessor mid-stream transient tool continuation", () => {
  test("an expired model deadline remains a failed run after reading the persisted assistant", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { model, agent, session, user } = await createTurn("Deadline outcome")
      const assistant = await createAssistantMessage({ sessionID: session.id, parentID: user.id, directory: project.path, model })
      const abort = new AbortController().signal
      const processor = SessionProcessor.create({ assistantMessage: assistant, sessionID: session.id, model, abort })
      using stream = mockPreparedStream(async input => {
        input.abort.throwIfAborted()
        return new Promise<never>((_, reject) => input.abort.addEventListener(
          "abort", () => reject(input.abort.reason), { once: true },
        ))
      })
      const totalMs = DefaultLLMActivityPolicy.totalMs
      try {
        DefaultLLMActivityPolicy.totalMs = 250
        expect(await processor.process({
          user, agentID: "coding", agent, abort, sessionID: session.id, system: [], messages: [], tools: {}, model,
        })).toBe("stop")
      } finally {
        DefaultLLMActivityPolicy.totalMs = totalMs
      }
      const finalMessage = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
      expect(finalMessage.info).toMatchObject({
        finish: "error", failureOccurrence: { assistant_message_id: assistant.id, error_name: "APIError" },
        error: { name: "APIError", data: { metadata: { code: "total_timeout" }, isRetryable: false } },
      })
      expect(buildHardErrorFromFinalMessage({ kind: session.kind, agentName: "coding", finalMessage }))
        .toMatchObject({ name: "AgentRunError", cause: { name: "APIError" } })
    } })
  }, 60_000)

  test("seals persisted tool outcomes as tool-calls and returns continue after a transient post-tool stream drop", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { model, agent, session, user } = await createTurn("Midstream transient resume")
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
        const streamSpy = mockPreparedStream(async () => {
          streamAttempts += 1
          return interruptedToolStream(
            { toolCallId: "call_committed_1", toolName: "write_once", input: { value: 1 } },
            "Wrote once", "persisted-value-1", "Halfway before socket reset",
          )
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
        }
      },
    })
  })

  test("retains an open Task-root assistant message on mid-stream transient recovery", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { model, agent, session, user } = await createTurn("Task-root midstream resume")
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
        const streamSpy = mockPreparedStream(async () => interruptedToolStream(
          { toolCallId: "call_root_1", toolName: "dispatch_agent", input: { target: "a" } },
          "Dispatched", "accepted",
        ))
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
        } finally {
          streamSpy.mockRestore()
          backoffSpy.mockRestore()
        }
      },
    })
  })

  test("a new owner gets its own continuation budget and stops at its cap across processor steps", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { model, agent, session, user } = await createTurn("Midstream cap")
        const previous = new AbortController()
        const current = new AbortController()
        const backoffSpy = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockReturnValue(0)
        let callIndex = 0
        const streamSpy = mockPreparedStream(async () => {
          callIndex += 1
          const id = `call_cap_${callIndex}`
          return interruptedToolStream({ toolCallId: id, toolName: "ping", input: {} }, "Ping", `ok-${callIndex}`)
        })
        try {
          const cap = SessionProcessor.MidStreamContinuationTestHooks.MAX_MID_STREAM_TOOL_CONTINUATIONS
          const previousLoop = SessionProcessor.createToolLoopState(session.id)
          const currentLoop = SessionProcessor.createToolLoopState(session.id)
          const results: string[] = []
          let lastError: Message.Assistant["error"]
          for (let i = 0; i <= cap + 1; i++) {
            if (i === 1) previous.abort()
            const abort = i === 0 ? previous.signal : current.signal
            const assistant = await createAssistantMessage({
              sessionID: session.id,
              parentID: user.id,
              directory: project.path,
              model,
            })
            const processor = SessionProcessor.create({
              assistantMessage: assistant,
              sessionID: session.id,
              toolLoop: i === 0 ? previousLoop : currentLoop,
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
            const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
            lastError = Message.Assistant.parse(persisted.info).error
          }
          expect(results).toEqual(["continue", ...Array(cap).fill("continue"), "stop"])
          expect(lastError).toMatchObject({
            name: "UnknownError",
            data: { message: expect.stringContaining("ProcessorUnsafeRetryError") },
          })
        } finally {
          streamSpy.mockRestore()
          backoffSpy.mockRestore()
        }
      },
    })
  })

  test.each(["cleanup", "backoff"] as const)("honors an external abort arriving during mid-stream continuation %s", async phase => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { model, agent, session, user } = await createTurn(`Midstream abort during ${phase}`)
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
        const cancel = () => controller.abort(new DOMException("User cancelled", "AbortError"))
        const backoffSpy = spyOn(DefaultLLMActivityPolicy, "backoffMs").mockImplementation(() => {
          if (phase === "cleanup") queueMicrotask(cancel)
          else setTimeout(cancel, 40)
          return 5_000
        })
        const streamSpy = mockPreparedStream(async () => interruptedToolStream(
          { toolCallId: "call_abort_backoff", toolName: "ping", input: {} }, "Ping", "ok",
        ))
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
            error: { name: "MessageAbortedError", data: { message: "User cancelled" } },
          })
          expect(persisted.parts.filter(part => part.type === "tool")).toMatchObject([
            { callID: "call_abort_backoff", state: { status: "completed", output: "ok" } },
          ])
        } finally {
          streamSpy.mockRestore()
          backoffSpy.mockRestore()
        }
      },
    })
  })
})
