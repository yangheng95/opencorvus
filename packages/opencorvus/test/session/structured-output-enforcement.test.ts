import { afterEach, describe, expect, test } from "bun:test"
import { Instance } from "@/project/instance"
import type { Provider as ProviderType } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import {
  STRUCTURED_OUTPUT_DESCRIPTION,
  STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY,
  readStructuredOutputEnforcement,
  structuredOutputToolChoice,
} from "@/runtime/turn-budget"
import { Session } from "@/session"
import { completedReplyToUserMessage, settledRecoveryReplyExistsInTransaction } from "@/session/completed-reply"
import { Database } from "@/storage/db"
import { SessionPrompt } from "@/session/prompt"
import { startControlledStreamingProvider, writeControlledProject } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

const testModel: ProviderType.Model = {
  id: "structured-enforcement-model",
  providerID: "structured-enforcement-provider",
  name: "Structured Enforcement Model",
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
  api: { id: "structured-enforcement-model", url: "https://test.invalid", npm: "@ai-sdk/openai" },
  options: {},
  headers: {},
  status: "active",
  release_date: "2026-12-01",
} as ProviderType.Model

const answerSchema = {
  type: "object",
  properties: {
    summary: { type: "string" },
    score: { type: "number" },
  },
  required: ["summary", "score"],
  additionalProperties: false,
} as const

const model = { providerID: "local-structured", modelID: "session-prompt-owner-model" }
const answer = { summary: "Recovered structured answer", score: 98 }
const forced = { type: "function", function: { name: "StructuredOutput" } }

async function submit(retryCount: number, responses: (Record<string, unknown> | undefined)[], failPromptFrom?: number) {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    failPromptFrom,
    promptToolCalls: responses.map((args, index) =>
      args && { id: `answer_${index}`, name: "StructuredOutput", arguments: args },
    ),
  })
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    return await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Structured recovery" })
        const recoveryStates = (ids: string[]) => Database.transaction((db) => ids.map((messageID) => ({
          messageID,
          state: settledRecoveryReplyExistsInTransaction(db, { sessionID: session.id, messageID }) ? "settled" : "needs_recovery",
        })))
        const recovery: ReturnType<typeof recoveryStates>[] = []
        const reply = await SessionPrompt.withStepHook(session.id, async ({ turn }) => {
          if (turn !== "restart") return
          const history = await Session.messages({ sessionID: session.id })
          const inputs = history.filter(({ info }) => info.role === "user").map(({ info }) => info.id)
          recovery.push(recoveryStates(inputs))
        }, () => SessionPrompt.prompt({
          sessionID: session.id,
          author: "user",
          agent: "coding",
          model,
          format: { type: "json_schema", schema: answerSchema, retryCount },
          parts: [{ type: "text", text: "Evaluate the release readiness and return JSON." }],
        }))
        await SessionPrompt.waitForFinish(session.id, project.path)
        Database.close()
        Database.Client()
        const history = await Session.messages({ sessionID: session.id })
        const ids = history.filter(({ info }) => info.role === "user").map(({ info }) => info.id)
        recovery.push(recoveryStates(ids))
        expect(recovery).toEqual([
          ...ids.slice(1).map((_, index) => ids.slice(0, index + 2).map((messageID) => ({ messageID, state: "needs_recovery" }))),
          ids.map((messageID) => ({ messageID, state: "settled" })),
        ])
        for (const id of ids) {
          const replay = await completedReplyToUserMessage(session.id, id, true)
          expect(replay?.info.id).toBe(reply.info.id)
        }
        expect(reply.info).toMatchObject({ acceptedInputMessageIDs: ids, parentID: ids.at(-1) })
        const requests = provider.promptRequests().map(({ body }) => body as {
          stream: boolean
          model: string
          tools: { function: { name: string; description: string } }[]
          tool_choice?: unknown
        })
        for (const request of requests) expect(request).toMatchObject({ stream: true, model: model.modelID })
        return { reply, history, requests }
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}

afterEach(resetMemoryDatabase)

describe("StructuredOutput json_schema enforcement", () => {
  test("recovers via a visible orchestrator control step with forced toolChoice and invariant Byte-0 tools when the model ends with plain prose", async () => {
    const { reply, requests, history } = await submit(2, [undefined, answer])
    expect(requests).toHaveLength(2)
    const [first, retry] = requests
    expect(first!.tools.find((tool) => tool.function.name === "StructuredOutput")?.function.description)
      .toBe(STRUCTURED_OUTPUT_DESCRIPTION)
    expect(retry!.tools).toEqual(first!.tools)
    expect(requests.map((request) => request.tool_choice)).toEqual(["auto", forced])
    expect(reply.info).toMatchObject({ role: "assistant", finish: "stop", structured: answer })
    const stored = history.find((message) => message.info.id === reply.info.id)!
    expect(stored.info).toMatchObject({ role: "assistant", finish: "stop", structured: answer })
    expect(stored.parts.find((part) => part.type === "step-finish")).toMatchObject({ reason: "tool-calls" })
    const control = history.find(({ info }) =>
      info.role === "user" && readStructuredOutputEnforcement(info)?.attempt === 1,
    )!
    expect(control.info).toMatchObject({
      extra: { [STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY]: { attempt: 1, max_retries: 2 } },
    })
    expect(control.parts[0]).toMatchObject({ type: "text", kind: "control", source: "system" })
  }, 30_000)

  test("retries after an Ajv schema validation error on a forced step and captures the corrected structured payload", async () => {
    const { reply, requests, history } = await submit(2, [undefined, { ...answer, score: "ninety-eight" }, answer])
    expect(requests.map((request) => request.tool_choice)).toEqual(["auto", forced, forced])
    const calls = history.flatMap(({ parts }) => parts.filter((part) => part.type === "tool"))
    expect(calls.map((call) => [call.callID, call.tool, call.state.status])).toEqual([
      ["answer_1", "StructuredOutput", "error"],
      ["answer_2", "StructuredOutput", "completed"],
    ])
    expect(reply.info).toMatchObject({ role: "assistant", finish: "stop", structured: answer })
  }, 30_000)

  test("retries a forced prose response through the next visible control with the same origin", async () => {
    const { reply, requests, history } = await submit(2, [undefined, undefined, answer])
    expect(requests.map((request) => request.tool_choice)).toEqual(["auto", forced, forced])
    const users = history.flatMap(({ info }) => info.role === "user" ? [info] : [])
    const attempts = history.flatMap(({ info }) => info.role === "assistant" ? [info] : [])
    expect(users.slice(1).map(readStructuredOutputEnforcement)).toEqual(
      [1, 2].map((attempt) => ({
        attempt, max_retries: 2, origin_user_message_id: users[0]!.id, previous_assistant_id: attempts[attempt - 1]!.id,
      })),
    )
    expect(reply.info).toMatchObject({ role: "assistant", finish: "stop", structured: answer, parentID: users[2]!.id })
  }, 30_000)

  test("preserves a provider rejection on a forced retry as the original request failure", async () => {
    const { reply, requests, history } = await submit(2, [undefined], 2)
    expect(requests.map((request) => request.tool_choice)).toEqual(["auto", forced])
    const terminal = {
      finish: "error",
      error: { name: "APIError", data: { statusCode: 400, isRetryable: false } },
      failureOccurrence: { assistant_message_id: reply.info.id, error_name: "APIError" },
    }
    expect(reply.info).toMatchObject(terminal)
    expect(history.find(({ info }) => info.id === reply.info.id)?.info).toMatchObject(terminal)
  }, 30_000)

  for (const retryCount of [0, 1]) {
    test(`fails with typed StructuredOutputPayloadError after ${retryCount} forced retries`, async () => {
      const { reply, requests, history } = await submit(retryCount, [])
      expect(requests).toHaveLength(retryCount + 1)
      const terminal = { role: "assistant", finish: "error", error: { name: "StructuredOutputPayloadError" } }
      expect(reply.info).toMatchObject(terminal)
      const stored = history.find(({ info }) => info.id === reply.info.id)!
      expect(stored.info).toMatchObject(terminal)
      expect(stored.parts.find((part) => part.type === "step-finish")).toMatchObject({ reason: "stop" })
    }, 30_000)
  }

  test("structuredOutputToolChoice and ProviderTransform.optionsForToolRequest avoid thinking conflicts on DeepSeek, Zhipu, and DashScope Kimi", () => {
    const schemaFormat = { type: "json_schema" as const, schema: answerSchema, retryCount: 2 }
    expect(structuredOutputToolChoice(schemaFormat)).toBeUndefined()
    expect(structuredOutputToolChoice(schemaFormat, { force: true })).toEqual({
      type: "tool",
      toolName: "StructuredOutput",
    })
    expect(structuredOutputToolChoice({ type: "text" }, { force: true })).toBeUndefined()

    const forcedChoice = { type: "tool" as const, toolName: "StructuredOutput" }

    const deepseekReasoner = {
      ...testModel,
      id: "deepseek-reasoner",
      providerID: "deepseek",
      api: { id: "deepseek-reasoner", url: "https://api.deepseek.com", npm: "@ai-sdk/openai-compatible" },
      capabilities: { ...testModel.capabilities, reasoning: true },
    } as ProviderType.Model
    expect(
      ProviderTransform.optionsForToolRequest(deepseekReasoner, { temperature: 0 }, { toolChoice: forcedChoice, activeToolCount: 3 }),
    ).toEqual({ temperature: 0, thinking: { type: "disabled" } })
    expect(
      ProviderTransform.optionsForToolRequest(deepseekReasoner, { temperature: 0 }, { toolChoice: undefined, activeToolCount: 3 }),
    ).toEqual({ temperature: 0 })

    const zhipuModel = {
      ...testModel,
      id: "glm-4.6",
      providerID: "zhipuai",
      api: { id: "glm-4.6", url: "https://open.bigmodel.cn/api/paas/v4", npm: "@ai-sdk/openai-compatible" },
      capabilities: { ...testModel.capabilities, reasoning: true },
    } as ProviderType.Model
    expect(
      ProviderTransform.optionsForToolRequest(
        zhipuModel,
        { thinking: { type: "enabled", clear_thinking: false } },
        { toolChoice: forcedChoice, activeToolCount: 3 },
      ),
    ).toEqual({ thinking: { type: "disabled" } })

    const kimiDashScope = {
      ...testModel,
      id: "kimi-k2.5",
      providerID: "dashscope",
      api: { id: "kimi-k2.5", url: "https://dashscope.aliyuncs.com/compatible-mode/v1", npm: "@ai-sdk/openai-compatible" },
      capabilities: { ...testModel.capabilities, reasoning: true },
    } as ProviderType.Model
    expect(
      ProviderTransform.optionsForToolRequest(
        kimiDashScope,
        { enable_thinking: true },
        { toolChoice: forcedChoice, activeToolCount: 3 },
      ),
    ).toEqual({ enable_thinking: false })
  })
})
