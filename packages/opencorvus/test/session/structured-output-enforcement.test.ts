import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import type { Provider as ProviderType } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import {
  STRUCTURED_OUTPUT_DESCRIPTION,
  STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY,
  readStructuredOutputEnforcement,
  structuredOutputToolChoice,
} from "@/runtime/turn-budget"
import { Session } from "@/session"
import type { LLM } from "@/session/llm"
import { SessionPrompt } from "@/session/prompt"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"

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

function textStopStream(text: string): Awaited<ReturnType<typeof LLM.stream>> {
  return {
    stream: (async function* () {
      yield { type: "start" }
      yield { type: "text-start", id: "txt_1" }
      yield { type: "text-delta", id: "txt_1", text }
      yield { type: "text-end", id: "txt_1" }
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
  } as Awaited<ReturnType<typeof LLM.stream>>
}

function toolCallStream(callID: string, toolName: string, input: Record<string, unknown>): Awaited<ReturnType<typeof LLM.stream>> {
  return {
    stream: (async function* () {
      yield { type: "start" }
      yield { type: "tool-call", toolCallId: callID, toolName, input }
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
  } as Awaited<ReturnType<typeof LLM.stream>>
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("StructuredOutput json_schema enforcement", () => {
  test("recovers via a visible orchestrator control step with forced toolChoice and invariant Byte-0 tools when the model ends with plain prose", async () => {
    await using project = await memoryProject("structured-enforce-recover")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.get()
        const session = await Session.create({ kind: "assistant", title: "Structured recovery" })
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        const observedSteps: Array<{
          toolNames: string[]
          toolChoice: LLM.StreamInput["toolChoice"]
          description: string | undefined
        }> = []

        const streamSpy = mockPreparedStream(async (input) => {
          const toolNames = Object.keys(input.tools).sort()
          if (!toolNames.includes("StructuredOutput")) {
            return textStopStream("ignored")
          }
          observedSteps.push({
            toolNames,
            toolChoice: input.toolChoice,
            description: input.tools.StructuredOutput?.description,
          })
          if (observedSteps.length === 1) {
            return textStopStream("Here is my plain-text summary without calling StructuredOutput.")
          }
          return toolCallStream("call_structured_recovered", "StructuredOutput", {
            summary: "Recovered structured answer",
            score: 98,
          })
        })

        try {
          const reply = await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            format: {
              type: "json_schema",
              schema: answerSchema,
              retryCount: 2,
            },
            parts: [{ type: "text", text: "Evaluate the release readiness and return JSON." }],
          })
          await SessionPrompt.waitForFinish(session.id, project.path)

          expect(observedSteps).toHaveLength(2)
          expect(observedSteps[0]!.description).toBe(STRUCTURED_OUTPUT_DESCRIPTION)
          expect(observedSteps[0]!.description).toContain("REQUIRED:")
          expect(observedSteps[0]!.toolChoice).toBeUndefined()
          // Step 2 keeps the exact Byte-0 tools table intact and enforces StructuredOutput via toolChoice.
          expect(observedSteps[1]!.toolNames).toEqual(observedSteps[0]!.toolNames)
          expect(observedSteps[1]!.toolChoice).toEqual({ type: "tool", toolName: "StructuredOutput" })

          expect(reply.info.role).toBe("assistant")
          if (reply.info.role !== "assistant") throw new Error("Expected assistant reply")
          expect(reply.info.error).toBeUndefined()
          expect(reply.info.finish).toBe("stop")
          expect(reply.info.structured).toEqual({
            summary: "Recovered structured answer",
            score: 98,
          })

          // Persisted history includes the visible orchestrator control message (no hidden wire-only prompt).
          const history = await Session.messages({ sessionID: session.id })
          const enforcementMsg = history.find(
            (m) =>
              m.info.role === "user" &&
              m.info.author === "orchestrator" &&
              readStructuredOutputEnforcement(m.info.extra)?.attempt === 1,
          )
          expect(enforcementMsg).toBeDefined()
          expect(enforcementMsg!.parts[0]).toMatchObject({
            type: "text",
            kind: "control",
            source: "system",
          })
          expect(enforcementMsg!.info.role === "user" ? enforcementMsg!.info.extra?.[STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY] : undefined).toMatchObject({
            attempt: 1,
            max_retries: 2,
          })
        } finally {
          streamSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("retries after an Ajv schema validation error on a forced step and captures the corrected structured payload", async () => {
    await using project = await memoryProject("structured-enforce-invalid-then-valid")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.get()
        const session = await Session.create({ kind: "assistant", title: "Structured validation retry" })
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        const observedChoices: Array<LLM.StreamInput["toolChoice"]> = []
        let step = 0

        const streamSpy = mockPreparedStream(async (input) => {
          if (!Object.keys(input.tools).includes("StructuredOutput")) return textStopStream("ignored")
          step += 1
          observedChoices.push(input.toolChoice)
          if (step === 1) {
            // Miss StructuredOutput completely on step 1.
            return textStopStream("Plain text first.")
          }
          if (step === 2) {
            // Call StructuredOutput with invalid field type on forced retry step.
            return toolCallStream("call_bad_schema", "StructuredOutput", {
              summary: "Wrong score type",
              score: "ninety-eight",
            })
          }
          return toolCallStream("call_good_schema", "StructuredOutput", {
            summary: "Fixed score type",
            score: 98,
          })
        })

        try {
          const reply = await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            format: {
              type: "json_schema",
              schema: answerSchema,
              retryCount: 2,
            },
            parts: [{ type: "text", text: "Return score and summary." }],
          })
          await SessionPrompt.waitForFinish(session.id, project.path)

          expect(step).toBe(3)
          expect(observedChoices).toEqual([
            undefined,
            { type: "tool", toolName: "StructuredOutput" },
            { type: "tool", toolName: "StructuredOutput" },
          ])
          expect(reply.info.role).toBe("assistant")
          if (reply.info.role !== "assistant") throw new Error("Expected assistant reply")
          expect(reply.info.error).toBeUndefined()
          expect(reply.info.structured).toEqual({ summary: "Fixed score type", score: 98 })
        } finally {
          streamSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("fails with typed StructuredOutputPayloadError when retryCount is exhausted or zero", async () => {
    await using project = await memoryProject("structured-enforce-exhausted")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.get()
        const providerSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel)
        let callCount = 0
        const streamSpy = mockPreparedStream(async (input) => {
          if (!Object.keys(input.tools).includes("StructuredOutput")) return textStopStream("ignored")
          callCount += 1
          return textStopStream(`Refusal #${callCount} without calling StructuredOutput.`)
        })

        try {
          // Case A: retryCount = 1 -> initial attempt + 1 forced retry, then explicit StructuredOutputPayloadError.
          const session1 = await Session.create({ kind: "assistant", title: "Structured retry exhausted" })
          const reply1 = await SessionPrompt.prompt({
            sessionID: session1.id,
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            format: { type: "json_schema", schema: answerSchema, retryCount: 1 },
            parts: [{ type: "text", text: "Return structured score." }],
          })
          await SessionPrompt.waitForFinish(session1.id, project.path)

          expect(callCount).toBe(2)
          expect(reply1.info.role).toBe("assistant")
          if (reply1.info.role !== "assistant") throw new Error("Expected assistant")
          expect(reply1.info.finish).toBe("error")
          expect(reply1.info.error?.name).toBe("StructuredOutputPayloadError")
          expect(reply1.info.structured).toBeUndefined()

          // Case B: retryCount = 0 -> immediate StructuredOutputPayloadError on step 1 plain-text stop.
          callCount = 0
          const session2 = await Session.create({ kind: "assistant", title: "Structured zero retries" })
          const reply2 = await SessionPrompt.prompt({
            sessionID: session2.id,
            author: "user",
            agent: "coding",
            model: { providerID: testModel.providerID, modelID: testModel.id },
            format: { type: "json_schema", schema: answerSchema, retryCount: 0 },
            parts: [{ type: "text", text: "Return structured score immediately." }],
          })
          await SessionPrompt.waitForFinish(session2.id, project.path)

          expect(callCount).toBe(1)
          expect(reply2.info.role).toBe("assistant")
          if (reply2.info.role !== "assistant") throw new Error("Expected assistant")
          expect(reply2.info.finish).toBe("error")
          expect(reply2.info.error?.name).toBe("StructuredOutputPayloadError")
        } finally {
          streamSpy.mockRestore()
          providerSpy.mockRestore()
        }
      },
    })
  }, 30_000)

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
