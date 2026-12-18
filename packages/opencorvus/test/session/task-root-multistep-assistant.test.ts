import { afterEach, expect, test } from "bun:test"
import { convertAsyncIteratorToReadableStream } from "@ai-sdk/provider-utils"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { Database } from "@/storage/db"
import type { LLM } from "@/session/llm"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionProcessor } from "@/session/processor"
import { Identifier } from "@/id/id"
import type { Provider } from "@/provider/provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"

const model = {
  id: "task-root-multistep",
  providerID: "test",
  name: "Task-root multi-step assistant",
  limit: { context: 100_000, input: 90_000, output: 4_096 },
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
  api: { id: "task-root-multistep", url: "https://task-root-multistep.test.invalid", npm: "@ai-sdk/openai" },
  options: {},
  headers: {},
  status: "active",
  release_date: "2026-08-15",
} as Provider.Model

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function activation(kind: "assistant" | "orchestrator", title: string) {
  const session = await Session.create({ kind, title })
  const user = Message.User.parse(await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id,
    role: "user", author: "orchestrator", agent: "orchestrator",
    model: { providerID: model.providerID, modelID: model.id }, time: { created: Date.now() },
  }))
  const assistant = Message.Assistant.parse(await Session.updateMessage({
    id: Identifier.ascending("message"), parentID: user.id, sessionID: session.id,
    role: "assistant", author: "orchestrator", agent: "orchestrator",
    path: { cwd: Instance.directory, root: Instance.worktree }, cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: model.id, providerID: model.providerID, time: { created: Date.now() },
  }))
  const abort = new AbortController().signal
  const agent = sessionRuntimeFromNativeAgent({ permission: [], options: {} })
  function process(message: Message.Assistant, retainAssistantForNextProviderStep?: () => Promise<boolean>) {
    return SessionProcessor.create({
      assistantMessage: message, sessionID: session.id, model, abort,
      retainAssistantOnToolContinuation: true, retainAssistantForNextProviderStep,
    }).process({
      user, agentID: "orchestrator", agent, abort, sessionID: session.id,
      system: [], messages: [], tools: {}, model,
    })
  }
  return { session, assistant, process }
}

function streamedStep(
  content: string | { toolCallId: string; toolName: string; input: Record<string, unknown> },
  inputTokens: number,
  outputTokens: number,
) {
  const usage = { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens }
  const finishReason = typeof content === "string" ? "stop" : "tool-calls"
  return {
    stream: convertAsyncIteratorToReadableStream<{ type: string }>((async function* () {
      yield { type: "start" }
      if (typeof content === "string") {
        yield { type: "text-start", id: "reply" }
        yield { type: "text-delta", id: "reply", text: content }
        yield { type: "text-end", id: "reply" }
      } else {
        yield { type: "tool-call", ...content }
        yield { type: "tool-result", ...content, output: { output: "catalog ready", title: "Artifact catalog", metadata: {} } }
      }
      yield { type: "finish-step", finishReason, usage }
      yield { type: "finish", finishReason, totalUsage: usage }
    })()),
  } as LLM.StreamResult
}

test("one activation completes one assistant Turn containing every streamed Provider step", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { session, assistant, process } = await activation("assistant", "Task-root multi-step assistant")
      let providerStep = 0
      const stream = mockPreparedStream(async () => ++providerStep === 1
        ? streamedStep({ toolCallId: "call_catalog", toolName: "artifact_search", input: {} }, 2, 1)
        : streamedStep("Ready for the scheduling decision.", 3, 2))
      try {
        expect(await process(assistant)).toBe("continue")
        const continuing = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
        if (continuing.info.role !== "assistant") throw new Error("Expected the activation-owned assistant Message")
        expect(await process(continuing.info)).toBe("continue")
      } finally {
        stream.mockRestore()
      }

      const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
      expect(providerStep).toBe(2)
      expect(persisted).toMatchObject({
        info: {
          id: assistant.id,
          finish: "stop",
          time: { completed: expect.any(Number) },
          tokens: { input: 5, output: 3, total: 8 },
        },
        parts: [
          { type: "tool", callID: "call_catalog", state: { status: "completed", output: "catalog ready" } },
          { type: "step-finish", reason: "tool-calls", tokens: { total: 3 } },
          { type: "text", text: "Ready for the scheduling decision." },
          { type: "step-finish", reason: "stop", tokens: { total: 5 } },
        ],
      })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const report = await SessionContextDiagnostics.inspect(session.id)
      expect(report).toMatchObject({
        assistantMessages: 1,
        tokens: { totalPromptTokens: 5 },
        latestStep: { messageID: assistant.id, totalPromptTokens: 3 },
        cacheHealth: { multiTurnSteps: 1, stalledCacheSteps: 1, uncachedInputTokens: 5, status: "cold" },
      })
    },
  })
})

test("an in-flight step keeps the last measured prompt and its subsequent output across reopen", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { session, assistant } = await activation("orchestrator", "Step boundaries")
    const identity = () => ({ id: Identifier.ascending("part"), sessionID: session.id, messageID: assistant.id })
    const start = () => Session.updatePart({ ...identity(), type: "step-start" })
    const finish = (input: number) => Session.updatePart({
      ...identity(), type: "step-finish", reason: "tool-calls", cost: 0,
      tokens: { input, output: 100, total: input + 100, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    const measure = async () => {
      const report = await SessionContextDiagnostics.inspect(session.id)
      return [report.latestStep?.totalPromptTokens, report.composition.totalTokens]
    }
    await start()
    await Session.updatePart({ ...identity(), type: "text", text: "a".repeat(400) })
    await finish(1000)
    const first = await measure()
    await start()
    await Database.awaitEffectIdle(10_000)
    Database.close()
    const open = await measure()
    await Session.updatePart({ ...identity(), type: "text", text: "b".repeat(400) })
    const streaming = await measure()
    await finish(1300)
    expect([first, open, streaming, await measure()]).toEqual([
      [1000, 1100], [1000, 1100], [1000, 1200], [1300, 1400],
    ])
  } })
})

test("one activation retains a clean decision gap for a bounded owned Provider continuation", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { session, assistant, process } = await activation("orchestrator", "Task-root decision repair")
      let providerStep = 0
      const stream = mockPreparedStream(async () =>
        streamedStep(++providerStep === 1 ? "Evidence inspected." : "Still no decision.", 1, 1))
      const keepOpen = async () => {
        const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
        return persisted.parts.filter((part) => part.type === "step-finish" && part.reason === "stop").length < 2
      }
      try {
        expect(await process(assistant, keepOpen)).toBe("continue")
        const retained = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
        if (retained.info.role !== "assistant") throw new Error("Expected retained assistant")
        expect(await process(retained.info, keepOpen)).toBe("continue")
      } finally {
        stream.mockRestore()
      }

      const completed = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
      if (completed.info.role !== "assistant") throw new Error("Expected completed assistant")
      const report = await SessionContextDiagnostics.inspect(session.id)
      expect(report.cacheHealth).toMatchObject({ multiTurnSteps: 1, stalledCacheSteps: 0, uncachedInputTokens: 2 })
      expect({
        providerStep,
        assistantID: completed.info.id,
        activationID: completed.info.activationID,
        completedAt: completed.info.time.completed,
        stopSteps: completed.parts.filter((part) => part.type === "step-finish" && part.reason === "stop").length,
      }).toEqual({
        providerStep: 2,
        assistantID: assistant.id,
        activationID: undefined,
        completedAt: expect.any(Number),
        stopSteps: 2,
      })
    },
  })
})

test("a durable Task-root decision settles a tool-finish Provider step", () => {
  expect(
    SessionProcessor.ContinuationTestHooks.continuationRetention({
      continuationIsSafe: true,
      retainAssistantOnToolContinuation: true,
      finishIncludesTool: true,
      ownedContinuationDecision: false,
    }),
  ).toEqual({
    toolContinuation: false,
    ownedContinuation: false,
    retainAssistant: false,
  })
})
